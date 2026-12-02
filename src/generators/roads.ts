import { RNG } from '../core/rng';
import {
  circlePoly,
  cleanPoly,
  diffPolys,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  simplifyPoly,
  unionPolysWithHoles,
} from '../core/poly';
import {
  nearestOnPolyline,
  polylineLength,
  polylineToRibbon,
  resamplePolyline,
  sampleCatmullRom,
} from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
  dot,
  lerp,
  mid,
  norm,
  perp,
  pointToSegmentDist,
  rotate,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  Bridge,
  CitadelData,
  CityConfig,
  Gate,
  HeightMapData,
  InnerWallData,
  Plaza,
  Polygon,
  PolygonWithHoles,
  RiverData,
  Road,
  RoadNode,
  SeaData,
  Vec2,
} from '../types';
import { sampleElevation } from './terrain_height';

export interface RoadsResult {
  roadNodes: RoadNode[];
  roads: Road[];
  pavedSurface: PolygonWithHoles[];
  junctionDisks: Polygon[];
  riverBridges: Bridge[];
}

function rayHitPoly(origin: Vec2, dir: Vec2, poly: Polygon, maxDist = 340): Vec2 | null {
  const far = add(origin, scale(dir, maxDist));
  let best: Vec2 | null = null;
  let bestD = Infinity;
  for (const [e1, e2] of polyEdges(poly)) {
    const hit = segmentIntersection(origin, far, e1, e2);
    if (hit) {
      const d = dist(origin, hit);
      if (d > 0.25 && d < bestD) {
        bestD = d;
        best = hit;
      }
    }
  }
  return best;
}

function extendToMapBorder(pos: Vec2, outward: Vec2, W: number, H: number): Vec2 {
  const border: Polygon = [
    { x: -1.5, y: -1.5 },
    { x: W + 1.5, y: -1.5 },
    { x: W + 1.5, y: H + 1.5 },
    { x: -1.5, y: H + 1.5 },
  ];
  return rayHitPoly(pos, outward, border, Math.max(W, H) * 2) ?? add(pos, scale(outward, 8));
}

function makeBridgePoly(center: Vec2, angle: number, length: number, width: number): Polygon {
  const hl = length * 0.5;
  const hw = width * 0.5;
  const local: Vec2[] = [
    { x: -hl, y: -hw },
    { x: hl, y: -hw },
    { x: hl, y: hw },
    { x: -hl, y: hw },
  ];
  return ensurePositiveWinding(local.map((p) => add(center, rotate(p, angle))));
}

function isInWater(pt: Vec2, river: RiverData | null, sea: SeaData | null): boolean {
  if (sea && pointInPoly(pt, sea.waterPoly)) return true;
  if (!river) return false;
  if (river.islandPolys.some((isl) => pointInPoly(pt, isl))) return false;
  return river.waterPolys.some((wp) => pointInPoly(pt, wp));
}

function segmentCrossesWater(
  a: Vec2,
  b: Vec2,
  river: RiverData | null,
  sea: SeaData | null
): boolean {
  if (!river && !sea) return false;
  const steps = Math.max(4, Math.ceil(dist(a, b) / 0.9));
  for (let i = 0; i <= steps; i++) {
    if (isInWater(lerp(a, b, i / steps), river, sea)) return true;
  }
  return false;
}

function segmentCrossesAnyPoly(a: Vec2, b: Vec2, polys: Polygon[]): boolean {
  if (polys.length === 0) return false;
  const steps = Math.max(4, Math.ceil(dist(a, b) / 1.4));
  for (let i = 1; i < steps; i++) {
    const pt = lerp(a, b, i / steps);
    for (const poly of polys) {
      if (poly.length >= 3 && pointInPoly(pt, poly)) return true;
    }
  }
  return false;
}

/** Огибает замки по касательной, если прямая дорога задевает их стену */
function routeAroundCitadels(a: Vec2, b: Vec2, citadels: CitadelData[]): Vec2[] {
  if (citadels.length === 0) return [a, b];
  const keepOuts = citadels.map((c) => offsetPoly(c.outerPoly, -2.0)).filter((p) => p.length >= 3);
  if (!segmentCrossesAnyPoly(a, b, keepOuts)) return [a, b];

  // Находим первый замок на пути и пускаем точку обхода с ближней стороны
  for (const ko of keepOuts) {
    if (!segmentCrossesAnyPoly(a, b, [ko])) continue;
    const c = polyCentroid(ko);
    const bnd = polyBounds(ko);
    const clearR = Math.hypot(bnd.w, bnd.h) * 0.54 + 2.6;
    const dir = norm(sub(b, a));
    const n = perp(dir);
    const p1 = add(c, scale(n, clearR));
    const p2 = add(c, scale(n, -clearR));
    const d1 = dist(a, p1) + dist(p1, b);
    const d2 = dist(a, p2) + dist(p2, b);
    return [a, d1 <= d2 ? p1 : p2, b];
  }
  return [a, b];
}

/** Строит плавно изогнутую (или прямую) трассу между A и B с обходом замков */
function buildStyledAxis(
  a: Vec2,
  b: Vec2,
  curviness: number,
  citadels: CitadelData[],
  rng: RNG
): Vec2[] {
  const base = routeAroundCitadels(a, b, citadels);
  if (base.length > 2) return base;

  const d = dist(a, b);
  if (d < 10 || curviness < 0.05) return [a, b];

  const dir = norm(sub(b, a));
  const n = perp(dir);
  const segs = d > 48 ? 2 : 1;
  const amp = Math.min(d * 0.09, 5.2) * curviness;
  const sgn = rng.chance(0.5) ? 1 : -1;

  const ctrl: Vec2[] = [a];
  for (let i = 1; i <= segs; i++) {
    const t = i / (segs + 1);
    const wave = segs === 2 ? (i === 1 ? 1 : -0.75) * sgn : sgn;
    const pt = add(lerp(a, b, t), scale(n, wave * amp * rng.range(0.45, 0.95)));
    const hitsCit = citadels.some((c) => pointInPoly(pt, offsetPoly(c.outerPoly, -2.0)));
    ctrl.push(hitsCit ? lerp(a, b, t) : pt);
  }
  ctrl.push(b);
  return ctrl;
}

function sliceLineThroughPoly(
  poly: Polygon,
  origin: Vec2,
  dir: Vec2
): [Vec2, Vec2] | null {
  const farA = add(origin, scale(dir, -340));
  const farB = add(origin, scale(dir, 340));
  const hits: { pt: Vec2; t: number }[] = [];

  for (const [e1, e2] of polyEdges(poly)) {
    const h = segmentIntersection(farA, farB, e1, e2);
    if (h) {
      const t = dot(sub(h, origin), dir);
      if (!hits.some((x) => Math.abs(x.t - t) < 0.25)) {
        hits.push({ pt: h, t });
      }
    }
  }
  if (hits.length < 2) return null;
  hits.sort((a, b) => a.t - b.t);

  for (let i = 0; i < hits.length - 1; i++) {
    const midPt = lerp(hits[i].pt, hits[i + 1].pt, 0.5);
    if (hits[i].t <= 0.1 && hits[i + 1].t >= -0.1 && pointInPoly(midPt, poly)) {
      return [hits[i].pt, hits[i + 1].pt];
    }
  }

  let best: [Vec2, Vec2] | null = null;
  let bestLen = 0;
  for (let i = 0; i < hits.length - 1; i++) {
    const midPt = lerp(hits[i].pt, hits[i + 1].pt, 0.5);
    if (!pointInPoly(midPt, poly)) continue;
    const l = dist(hits[i].pt, hits[i + 1].pt);
    if (l > bestLen) {
      bestLen = l;
      best = [hits[i].pt, hits[i + 1].pt];
    }
  }
  return best;
}

function computePrincipalAxis(poly: Polygon): {
  center: Vec2;
  axis: Vec2;
  spanMajor: number;
  spanMinor: number;
} {
  const c = polyCentroid(poly);
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  let wSum = 0;

  for (const [a, b] of polyEdges(poly)) {
    const segLen = dist(a, b);
    const steps = Math.max(1, Math.ceil(segLen / 1.5));
    for (let s = 0; s < steps; s++) {
      const p = lerp(a, b, (s + 0.5) / steps);
      const dx = p.x - c.x;
      const dy = p.y - c.y;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
      wSum += 1;
    }
  }

  const theta = wSum > 0 ? 0.5 * Math.atan2(2 * cxy, cxx - cyy) : 0;
  const axis: Vec2 = { x: Math.cos(theta), y: Math.sin(theta) };
  const crossAxis = perp(axis);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of poly) {
    const r = sub(p, c);
    const u = dot(r, axis);
    const v = dot(r, crossAxis);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  return { center: c, axis, spanMajor: maxU - minU, spanMinor: maxV - minV };
}

function clipPolygonByHalfPlane(poly: Polygon, origin: Vec2, inwardNormal: Vec2): Polygon {
  if (poly.length < 3) return [];
  const out: Polygon = [];
  const n = poly.length;
  const signedDist = (p: Vec2) => dot(sub(p, origin), inwardNormal);

  for (let i = 0; i < n; i++) {
    const cur = poly[i];
    const nxt = poly[(i + 1) % n];
    const dCur = signedDist(cur);
    const dNxt = signedDist(nxt);
    if (dCur >= 0 && dNxt >= 0) {
      out.push(nxt);
    } else if (dCur >= 0 && dNxt < 0) {
      out.push(lerp(cur, nxt, dCur / (dCur - dNxt + 1e-12)));
    } else if (dCur < 0 && dNxt >= 0) {
      out.push(lerp(cur, nxt, dCur / (dCur - dNxt + 1e-12)));
      out.push(nxt);
    }
  }
  return out;
}

/** Точные мосты строго от берега до берега по факту пересечения каждой дороги с водой */
function buildExactBridgesFromRoads(
  roads: Road[],
  river: RiverData | null,
  sea: SeaData | null
): Bridge[] {
  if (!river) return [];
  const bridges: Bridge[] = [];

  const sorted = [
    ...roads.filter((r) => r.tier === 'main'),
    ...roads.filter((r) => r.tier === 'street'),
    ...roads.filter((r) => r.tier === 'alley'),
  ];

  for (const r of sorted) {
    const dense = resamplePolyline(r.points, 0.4);
    if (dense.length < 3) continue;

    let inSpan = false;
    let startIdx = 0;

    for (let i = 0; i < dense.length; i++) {
      const wet = isInWater(dense[i], river, sea);
      if (wet && !inSpan) {
        inSpan = true;
        startIdx = Math.max(0, i - 1);
      } else if (!wet && inSpan) {
        inSpan = false;
        const pStart = dense[startIdx];
        const pEnd = dense[i];
        const spanLen = dist(pStart, pEnd);

        if (spanLen >= 1.2 && spanLen <= 34) {
          const c = mid(pStart, pEnd);
          if (!bridges.some((ex) => dist(ex.center, c) < 4.2)) {
            const ang = angleOf(sub(pEnd, pStart));
            const totalLen = spanLen + 2.0;
            const wid = Math.max(1.85, r.width * 0.98);
            bridges.push({
              center: c,
              angle: ang,
              length: totalLen,
              width: wid,
              style: r.tier === 'alley' ? 'wood' : 'stone',
              polygon: makeBridgePoly(c, ang, totalLen, wid),
            });
          }
        }
      }
    }
  }

  return bridges;
}

/**
 * НОВЫЙ ОСЕВОЙ ДВИЖОК УЛИЦ ("МЕТОД ДЕБИЛА"):
 * 1. Главные оси: каждые ворота гарантированно соединяются сквозным трактом с Главной площадью
 *    (образуя сквозные магистрали Ворота 1 ↔ Площадь ↔ Ворота 2 и т. д. через весь город!).
 * 2. Все замки (1 или 2), вторичные площади и портовая набережная напрямую подключаются к сети.
 * 3. Далее выбранный алгоритм ЧЕСТНО и РАЗЛИЧИМО заполняет ВЕСЬ город от края до края —
 *    и с кольцевой дорогой, и БЕЗ неё (никаких пустых половин города!):
 *    - `radial`: настоящие 8–10 лучей-радианов от главной площади до стен + 2 концентрических круга!
 *    - `linear`: перпендикулярные переулки вверх и вниз от главной оси + параллельные поперечные улицы!
 *    - `organic`: Т-образные ветвления и рекурсивное Т-деление всех кварталов до самих стен!
 *    - `chaotic`: извилистые тракты + хаотичные ветвящиеся улочки под углами 65–115° + жилые тупики!
 *    - `grid`: чистая ортогональная сетка, привязанная к главной площади!
 *    - `voronoi`: ячейки Вороного поверх осевого каркаса!
 *    - `desire_paths`: графовый A* по рельефу, покрывающий все сектора города!
 */
export function generateRoads(
  config: CityConfig,
  wallInnerPoly: Polygon,
  gates: Gate[],
  innerWall: InnerWallData | null,
  plazas: Plaza[],
  river: RiverData | null,
  sea: SeaData | null,
  citadels: CitadelData[],
  heightMap: HeightMapData,
  rng: RNG
): RoadsResult {
  const W = config.gridWidth;
  const H = config.gridHeight;

  const mainW = clamp(config.mainRoadWidth, 2.2, 5.2);
  const streetW = clamp(config.streetWidth, 1.4, mainW * 0.92);
  const alleyW = clamp(config.alleyWidth, 0.95, streetW * 0.9);

  const cityCenter = polyCentroid(wallInnerPoly);
  const bounds = polyBounds(wallInnerPoly);
  const hubPt = plazas[0]?.center ?? cityCenter;
  const citKeepOuts = citadels
    .map((c) => offsetPoly(c.outerPoly, -1.3))
    .filter((p) => p.length >= 3);

  const totalLandmarks = Object.values(config.landmarkCounts).reduce((a, b) => a + b, 0);
  const landmarkBonus = clamp((totalLandmarks - 4) * 0.85, 0, 5.0);

  const roads: Road[] = [];
  const roadNodes: RoadNode[] = [];
  let roadSeq = 0;
  let nodeSeq = 0;

  const addNode = (pos: Vec2, kind: RoadNode['kind'], radius: number): RoadNode => {
    const n: RoadNode = { id: `rn_${nodeSeq++}`, pos, kind, radius };
    roadNodes.push(n);
    return n;
  };

  /** Добавляет дорогу, автоматически обрезая участки, попадающие внутрь цитадели или моря */
  const pushRoad = (
    tier: Road['tier'],
    width: number,
    rawCtrl: Vec2[],
    smooth = true,
    allowRiver = false
  ): Road | null => {
    const sampled = smooth
      ? resamplePolyline(sampleCatmullRom(rawCtrl, 10), 1.35)
      : resamplePolyline(rawCtrl, 1.35);
    if (sampled.length < 2 || polylineLength(sampled) < 2.0) return null;

    if (!allowRiver && river) {
      for (const p of sampled) {
        if (isInWater(p, river, sea)) return null;
      }
    }
    if (sea) {
      for (const p of sampled) {
        if (pointInPoly(p, sea.waterPoly)) return null;
      }
    }

    const nA = addNode(sampled[0], 'junction', width * 0.5);
    const nB = addNode(sampled[sampled.length - 1], 'junction', width * 0.5);
    const road: Road = {
      id: `r_${tier}_${roadSeq++}`,
      tier,
      width,
      points: sampled,
      polygon: polylineToRibbon(sampled, width * 0.5),
      fromNodeId: nA.id,
      toNodeId: nB.id,
    };
    roads.push(road);
    return road;
  };

  /** Добавляет ломаную, аккуратно разбивая её на чистые сухие куски при встрече с замком/водой/морем */
  const pushClippedPolyline = (
    tier: Road['tier'],
    width: number,
    pts: Vec2[],
    allowRiver = false
  ): void => {
    const dense = resamplePolyline(pts, 1.4);
    let seg: Vec2[] = [];
    const flush = () => {
      if (seg.length >= 2 && polylineLength(seg) >= 5.5) {
        pushRoad(tier, width, seg, false, allowRiver);
      }
      seg = [];
    };

    for (const p of dense) {
      const blocked =
        !pointInPoly(p, wallInnerPoly) ||
        citKeepOuts.some((ko) => pointInPoly(p, ko)) ||
        (sea !== null && pointInPoly(p, sea.waterPoly)) ||
        (!allowRiver && isInWater(p, river, sea));
      if (blocked) flush();
      else seg.push(p);
    }
    flush();
  };

  for (const pl of plazas) {
    addNode(pl.center, 'plaza', pl.radius);
  }

  // --- ШАГ 1 ("МЕТОД ДЕБИЛА"): СКВОЗНЫЕ ГЛАВНЫЕ ОСИ ОТ КАЖДЫХ ВОРОТ ЧЕРЕЗ ГЛАВНУЮ ПЛОЩАДЬ! ---
  const axisCurv =
    config.layout === 'grid' || config.layout === 'linear'
      ? 0.0
      : config.layout === 'radial'
        ? config.roadCurviness * 0.18
        : config.layout === 'chaotic'
          ? clamp(config.roadCurviness * 1.15 + 0.15, 0.2, 1.0)
          : config.roadCurviness * 0.65;

  const gateInnerAnchors: Vec2[] = [];
  for (const g of gates) {
    const outerPt = extendToMapBorder(g.pos, g.normal, W, H);
    const inward = scale(g.normal, -1);
    const innerPt = add(g.pos, scale(inward, config.wallThickness * 0.5 + 3.2));
    gateInnerAnchors.push(innerPt);

    // Внешний подъезд + проезд через ворота + главный тракт до Главной площади!
    const route = buildStyledAxis(innerPt, hubPt, axisCurv, citadels, rng);
    pushRoad('main', mainW, [outerPt, g.pos, ...route], axisCurv > 0.05, true);
  }

  // Если город портовый — прокладываем главный торговый тракт от Главной площади прямо к гавани и пирсам!
  if (sea && sea.piers.length > 0) {
    const midPier = sea.piers[Math.floor(sea.piers.length / 2)];
    const harborTarget = rayHitPoly(hubPt, norm(sub(midPier.start, hubPt)), wallInnerPoly, Math.max(W, H));
    if (harborTarget) {
      const route = buildStyledAxis(hubPt, harborTarget, axisCurv * 0.4, citadels, rng);
      pushRoad('main', mainW, route, axisCurv > 0.05, true);
    }
    // Вдоль портовой стороны города пускаем набережную улицу для торговли у причалов
    const quayRoadPts = sea.coastLine
      .map((p) => {
        const inward =
          sea.side === 'south'
            ? { x: 0, y: -5.5 }
            : sea.side === 'north'
              ? { x: 0, y: 5.5 }
              : sea.side === 'east'
                ? { x: -5.5, y: 0 }
                : { x: 5.5, y: 0 };
        return add(p, inward);
      })
      .filter((p) => pointInPoly(p, offsetPoly(wallInnerPoly, 1.8).length >= 3 ? offsetPoly(wallInnerPoly, 1.8) : wallInnerPoly));
    if (quayRoadPts.length >= 4) {
      pushClippedPolyline('street', streetW * 1.1, quayRoadPts, false);
    }
  }

  // Соединяем вторичные площади с Главной площадью (сквозной магистралью, через реку — с мостом!)
  for (let i = 1; i < plazas.length; i++) {
    const route = buildStyledAxis(plazas[i].center, hubPt, axisCurv * 0.6, citadels, rng);
    pushRoad('main', mainW * 0.92, route, axisCurv > 0.05, true);
  }

  // Подключаем КАЖДЫЙ замок (и главный, и второй форт) от его ворот к ближайшей главной дороге/площади
  for (const cit of citadels) {
    const gPos = cit.gate.pos;
    const approach = add(gPos, scale(cit.gate.normal, 3.2));
    let bestPt = hubPt;
    let bestD = dist(approach, hubPt);
    for (const r of roads) {
      const hit = nearestOnPolyline(approach, r.points);
      if (hit.dist < bestD && !segmentCrossesAnyPoly(approach, hit.point, citKeepOuts)) {
        bestD = hit.dist;
        bestPt = hit.point;
      }
    }
    pushRoad('main', Math.max(streetW, mainW * 0.88), [gPos, approach, bestPt], false, true);
  }

  // Гарантируем хотя бы 1–2 чистых перпендикулярных моста через каждый крупный остров/русло,
  // если главные оси ещё не пересекли его
  if (river && config.riverMode !== 'edge' && config.maxBridges > 0) {
    for (const isl of river.islandPolys) {
      if (polyArea(isl) < 40) continue;
      const ic = polyCentroid(isl);
      if (!pointInPoly(ic, wallInnerPoly)) continue;
      const alreadyServed = roads.some((r) => nearestOnPolyline(ic, r.points).dist < 9.5);
      if (alreadyServed) continue;

      const { axis: islAxis } = computePrincipalAxis(isl);
      const crossDir = perp(islAxis);
      const findBank = (dir: Vec2): Vec2 | null => {
        let crossed = false;
        for (let d = 1.0; d <= 36; d += 0.7) {
          const pt = add(ic, scale(dir, d));
          if (!pointInPoly(pt, wallInnerPoly)) break;
          const wet = isInWater(pt, river, sea);
          if (wet) crossed = true;
          else if (crossed) return add(pt, scale(dir, 2.4));
        }
        return null;
      };
      const bA = findBank(crossDir);
      const bB = findBank(scale(crossDir, -1));
      if (bA && bB && !segmentCrossesAnyPoly(bA, bB, citKeepOuts)) {
        pushRoad('street', streetW * 1.05, [bA, ic, bB], false, true);
      }
    }
  }

  // --- ОПЦИОНАЛЬНАЯ КОЛЬЦЕВАЯ ДОРОГА ВДОЛЬ ВНЕШНЕЙ СТЕНЫ ---
  const wallBandDepth = clamp(config.minHouseSize * 1.45, 7.6, 10.6);
  const outerRingPoly = simplifyPoly(offsetPoly(wallInnerPoly, wallBandDepth), 0.35);
  if (config.hasRingRoad && outerRingPoly.length >= 3 && polyArea(outerRingPoly) > 150) {
    const loop = resamplePolyline([...outerRingPoly, outerRingPoly[0]], 1.8);
    pushClippedPolyline('street', streetW * 1.04, loop, false);
  }

  // --- ШАГ 2: ЧЕСТНАЯ ГЕНЕРАЦИЯ ВТОРИЧНЫХ УЛИЦ ПО ВЫБРАННОМУ АЛГОРИТМУ (ПО ВСЕМУ ГОРОДУ!) ---
  const streetDomain =
    config.hasRingRoad && outerRingPoly.length >= 3
      ? outerRingPoly
      : offsetPoly(wallInnerPoly, 2.0).length >= 3
        ? offsetPoly(wallInnerPoly, 2.0)
        : wallInnerPoly;

  const getDryDomains = (basePoly: Polygon): Polygon[] => {
    const obs: Polygon[] = [...citKeepOuts];
    if (river) {
      for (const bp of river.bankPolys) obs.push(bp);
    }
    if (sea) obs.push(sea.waterPoly);
    return diffPolys([basePoly], obs);
  };

  if (config.layout === 'radial') {
    // === РАДИАЛЬНАЯ: 8–12 чётких лучей от Главной площади до самых стен + 2–3 концентрических кольца! ===
    const maxR = Math.hypot(bounds.w, bounds.h) * 0.56;
    const spokeCount = clamp(Math.round(6 + config.streetDensity * 6), 6, 12);
    const startAng = rng.range(0, (Math.PI * 2) / spokeCount);

    for (let i = 0; i < spokeCount; i++) {
      const a = startAng + (i / spokeCount) * Math.PI * 2;
      const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
      // Не дублируем луч, если совсем рядом уже идёт главный тракт от ворот
      const nearGateRay = gates.some((g) => {
        const gd = norm(sub(g.pos, hubPt));
        return dot(dir, gd) > 0.94;
      });
      if (nearGateRay) continue;

      const hit = rayHitPoly(hubPt, dir, wallInnerPoly, maxR);
      if (!hit || dist(hubPt, hit) < 12) continue;
      const endPt = add(hit, scale(dir, -1.5));
      pushClippedPolyline('street', streetW, [hubPt, endPt], true);
    }

    // Концентрические круги вокруг Главной площади (радиусы по пропорциям города)
    const ringCount = clamp(Math.round(1.5 + config.streetDensity * 2.0), 2, 3);
    const minRad = Math.max(15, (plazas[0]?.radius ?? 6) + 12);
    const maxRad = Math.min(bounds.w, bounds.h) * 0.44;

    for (let rIdx = 0; rIdx < ringCount; rIdx++) {
      const frac = (rIdx + 1) / (ringCount + 0.35);
      const rad = minRad + (maxRad - minRad) * frac;
      const circlePts = circlePoly(hubPt, rad, 36);
      pushClippedPolyline('street', streetW, [...circlePts, circlePts[0]], false);
    }
  } else if (config.layout === 'linear') {
    // === ЛИНЕЙНАЯ: определяем главную ось (Ворота 1 ↔ Ворота 2), вверх и вниз — перпендикулярные переулки,
    //     а между ними — параллельные поперечные улицы по всей ширине города! ===
    let mainAxisDir: Vec2 = bounds.w >= bounds.h ? { x: 1, y: 0 } : { x: 0, y: 1 };
    if (gates.length >= 2) {
      let maxD = 0;
      for (let i = 0; i < gates.length; i++) {
        for (let j = i + 1; j < gates.length; j++) {
          const d = dist(gates[i].pos, gates[j].pos);
          if (d > maxD) {
            maxD = d;
            mainAxisDir = norm(sub(gates[j].pos, gates[i].pos));
          }
        }
      }
    }
    const crossDir = perp(mainAxisDir);

    // Проводим саму главную продольную ось через весь город (если её ещё не перекрывают ворота)
    const mainChord = sliceLineThroughPoly(streetDomain, hubPt, mainAxisDir);
    if (mainChord) {
      pushClippedPolyline('main', mainW, [mainChord[0], mainChord[1]], true);
    }

    // 1. Перпендикулярные переулки вверх и вниз от главной оси до самых стен
    const perpStep = clamp(21 - config.streetDensity * 8.0 + landmarkBonus * 0.7, 13.5, 24.0);
    const halfSpanAlong = Math.max(bounds.w, bounds.h) * 0.55;
    for (let u = -halfSpanAlong; u <= halfSpanAlong; u += perpStep) {
      if (Math.abs(u) < 4.5) continue;
      const orig = add(hubPt, scale(mainAxisDir, u));
      const chord = sliceLineThroughPoly(streetDomain, orig, crossDir);
      if (chord && dist(chord[0], chord[1]) > 10) {
        pushClippedPolyline('street', streetW, [chord[0], chord[1]], false);
      }
    }

    // 2. Параллельные улицы сверху и снизу от главной оси (соединяют перпендикулярные переулки!)
    const parStep = clamp(23 - config.streetDensity * 7.5 + landmarkBonus * 0.7, 15.0, 26.0);
    const halfSpanAcross = Math.max(bounds.w, bounds.h) * 0.48;
    for (let v = parStep; v <= halfSpanAcross; v += parStep) {
      for (const sgn of [-1, 1]) {
        const orig = add(hubPt, scale(crossDir, sgn * v));
        const chord = sliceLineThroughPoly(streetDomain, orig, mainAxisDir);
        if (chord && dist(chord[0], chord[1]) > 14) {
          pushClippedPolyline('street', streetW * 0.94, [chord[0], chord[1]], false);
        }
      }
    }
  } else if (config.layout === 'grid') {
    // === РЕГУЛЯРНАЯ СЕТКА: ровные ортогональные кварталы, привязанные к Главной площади ===
    const step = clamp(23 - config.streetDensity * 7.5 + landmarkBonus, 15.0, 27.0);
    const landZones = getDryDomains(streetDomain);

    for (const lz of landZones) {
      if (polyArea(lz) < 140) continue;
      const cb = polyBounds(lz);

      const xStart = hubPt.x - Math.ceil((hubPt.x - cb.minX) / step) * step;
      for (let x = xStart; x <= cb.maxX; x += step) {
        if (x < cb.minX + 3.5 || x > cb.maxX - 3.5) continue;
        const chord = sliceLineThroughPoly(lz, { x, y: (cb.minY + cb.maxY) * 0.5 }, { x: 0, y: 1 });
        if (!chord || dist(chord[0], chord[1]) < 9) continue;
        const isMain = Math.abs(x - hubPt.x) < step * 0.35;
        pushRoad(isMain ? 'main' : 'street', isMain ? mainW : streetW, [chord[0], chord[1]], false, false);
      }

      const yStart = hubPt.y - Math.ceil((hubPt.y - cb.minY) / step) * step;
      for (let y = yStart; y <= cb.maxY; y += step) {
        if (y < cb.minY + 3.5 || y > cb.maxY - 3.5) continue;
        const chord = sliceLineThroughPoly(lz, { x: (cb.minX + cb.maxX) * 0.5, y }, { x: 1, y: 0 });
        if (!chord || dist(chord[0], chord[1]) < 9) continue;
        const isMain = Math.abs(y - hubPt.y) < step * 0.35;
        pushRoad(isMain ? 'main' : 'street', isMain ? mainW : streetW, [chord[0], chord[1]], false, false);
      }
    }
  } else if (config.layout === 'voronoi') {
    // === ВОРОНОЙ: просторные 5-6-угольные кварталы во всех сухих зонах вокруг главных осей ===
    const spacing = clamp(26 - config.streetDensity * 9.0 + landmarkBonus, 16.5, 30.0);
    const landZones = getDryDomains(streetDomain);

    for (const dom of landZones) {
      if (polyArea(dom) < 150) continue;
      const b = polyBounds(dom);
      const seeds: Vec2[] = [];
      for (let att = 0; att < 420; att++) {
        const pt: Vec2 = { x: rng.range(b.minX, b.maxX), y: rng.range(b.minY, b.maxY) };
        if (!pointInPoly(pt, dom)) continue;
        if (seeds.some((s) => dist(s, pt) < spacing * 0.88)) continue;
        seeds.push(pt);
      }
      if (seeds.length < 3) continue;

      const makeCells = (pts: Vec2[]) =>
        pts.map((s, i) => {
          let cell = dom.slice();
          for (let j = 0; j < pts.length; j++) {
            if (i === j) continue;
            cell = clipPolygonByHalfPlane(cell, mid(s, pts[j]), norm(sub(s, pts[j])));
            if (cell.length < 3) break;
          }
          return cleanPoly(cell, 0.1);
        });

      let curSeeds = seeds;
      for (let it = 0; it < 2; it++) {
        const cs = makeCells(curSeeds);
        curSeeds = curSeeds.map((s, idx) =>
          cs[idx].length >= 3 ? lerp(s, polyCentroid(cs[idx]), 0.72) : s
        );
      }
      const cells = makeCells(curSeeds);

      const seen = new Set<string>();
      const kPt = (p: Vec2) => `${Math.round(p.x * 2)},${Math.round(p.y * 2)}`;
      for (const cell of cells) {
        if (cell.length < 3) continue;
        for (const [a, bPt] of polyEdges(cell)) {
          if (dist(a, bPt) < 2.2) continue;
          const k1 = `${kPt(a)}|${kPt(bPt)}`;
          const k2 = `${kPt(bPt)}|${kPt(a)}`;
          if (seen.has(k1) || seen.has(k2)) continue;
          seen.add(k1);

          const m = mid(a, bPt);
          const onBound = polyEdges(dom).some(([d1, d2]) => pointToSegmentDist(m, d1, d2) < 0.85);
          if (onBound) continue;
          pushRoad('street', streetW, [a, bPt], false, false);
        }
      }
    }
  } else if (config.layout === 'desire_paths') {
    // === ПРОТОПТАННЫЕ ТРОПЫ (A* + рельеф по планарному графу на ВСЕ сектора города!) ===
    const spacing = clamp(23 - config.streetDensity * 7.5 + landmarkBonus * 0.5, 14.5, 25.0);
    const b = polyBounds(streetDomain);
    const nodes: Vec2[] = [];
    const majorIdx: number[] = [];

    const addGNode = (pt: Vec2, isMajor: boolean, minD: number): number => {
      for (let i = 0; i < nodes.length; i++) {
        if (dist(nodes[i], pt) < minD) {
          if (isMajor && !majorIdx.includes(i)) majorIdx.push(i);
          return i;
        }
      }
      const idx = nodes.length;
      nodes.push(pt);
      if (isMajor) majorIdx.push(idx);
      return idx;
    };

    addGNode(hubPt, true, 4.0);
    for (const a of gateInnerAnchors) addGNode(a, true, 4.0);
    for (const pl of plazas) addGNode(pl.center, true, 4.0);
    for (const c of citadels) addGNode(add(c.gate.pos, scale(c.gate.normal, 3.2)), true, 4.0);

    // Опорные точки по всем секторам периметра (чтобы агенты протоптали ВСЕ уголки города, не оставляя пустырей!)
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const dir: Vec2 = { x: Math.cos(ang), y: Math.sin(ang) };
      const hit = rayHitPoly(hubPt, dir, streetDomain, Math.max(W, H));
      if (!hit) continue;
      const sectorPt = lerp(hubPt, hit, 0.78);
      if (
        pointInPoly(sectorPt, streetDomain) &&
        !isInWater(sectorPt, river, sea) &&
        !citKeepOuts.some((ko) => pointInPoly(sectorPt, ko))
      ) {
        addGNode(sectorPt, true, 14.0);
      }
    }

    for (let att = 0; att < 420; att++) {
      const pt: Vec2 = { x: rng.range(b.minX, b.maxX), y: rng.range(b.minY, b.maxY) };
      if (!pointInPoly(pt, streetDomain)) continue;
      if (isInWater(pt, river, sea)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
      addGNode(pt, false, spacing * 0.85);
    }

    const N = nodes.length;
    interface ERec { u: number; v: number; len: number; slope: number; traffic: number }
    const edges: ERec[] = [];
    const adj: number[][] = Array.from({ length: N }, () => []);
    const pairs: { u: number; v: number; d: number }[] = [];
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const d = dist(nodes[i], nodes[j]);
        if (d <= spacing * 2.0) pairs.push({ u: i, v: j, d });
      }
    }
    pairs.sort((a, bP) => a.d - bP.d);

    for (const cp of pairs) {
      if (adj[cp.u].length >= 4 && adj[cp.v].length >= 4) continue;
      const pA = nodes[cp.u];
      const pB = nodes[cp.v];
      if (segmentCrossesWater(pA, pB, river, sea)) continue;
      if (segmentCrossesAnyPoly(pA, pB, citKeepOuts)) continue;
      let cross = false;
      for (const ex of edges) {
        if (ex.u === cp.u || ex.v === cp.u || ex.u === cp.v || ex.v === cp.v) continue;
        if (segmentIntersection(pA, pB, nodes[ex.u], nodes[ex.v])) {
          cross = true;
          break;
        }
      }
      if (cross) continue;
      const dE = Math.abs(sampleElevation(heightMap, pB) - sampleElevation(heightMap, pA));
      const idx = edges.length;
      edges.push({ u: cp.u, v: cp.v, len: cp.d, slope: dE * 12 * config.hillStrength, traffic: 0 });
      adj[cp.u].push(idx);
      adj[cp.v].push(idx);
    }

    const runAgent = (s: number, g: number, wgt: number) => {
      const dArr = new Float32Array(N).fill(1e9);
      const pE = new Int32Array(N).fill(-1);
      const vis = new Uint8Array(N);
      dArr[s] = 0;
      for (let it = 0; it < N; it++) {
        let u = -1;
        let best = 1e9;
        for (let i = 0; i < N; i++) {
          if (!vis[i] && dArr[i] < best) {
            best = dArr[i];
            u = i;
          }
        }
        if (u === -1 || u === g) break;
        vis[u] = 1;
        for (const eIdx of adj[u]) {
          const e = edges[eIdx];
          const v = e.u === u ? e.v : e.u;
          if (vis[v]) continue;
          const wear = 1.0 / (1.0 + e.traffic * 0.6);
          const cost = (e.len + e.slope) * (0.28 + 0.72 * wear);
          if (dArr[u] + cost < dArr[v]) {
            dArr[v] = dArr[u] + cost;
            pE[v] = eIdx;
          }
        }
      }
      if (pE[g] === -1) return;
      let cur = g;
      let guard = 0;
      while (cur !== s && guard++ < N) {
        const eIdx = pE[cur];
        if (eIdx < 0) break;
        edges[eIdx].traffic += wgt;
        cur = edges[eIdx].u === cur ? edges[eIdx].v : edges[eIdx].u;
      }
    };

    for (let i = 0; i < majorIdx.length; i++) {
      for (let j = i + 1; j < majorIdx.length; j++) {
        runAgent(majorIdx[i], majorIdx[j], 2.0);
      }
    }
    for (let k = 0; k < 24; k++) {
      const a = rng.int(0, N - 1);
      const bI = rng.pick(majorIdx) ?? rng.int(0, N - 1);
      if (a !== bI) runAgent(a, bI, 1.0);
    }

    for (const e of edges) {
      if (e.traffic < 0.9) continue;
      const tier: Road['tier'] = e.traffic >= 6.0 ? 'main' : e.traffic >= 2.0 ? 'street' : 'alley';
      const w = tier === 'main' ? mainW * 0.94 : tier === 'street' ? streetW : alleyW;
      const pA = nodes[e.u];
      const pB = nodes[e.v];
      const pts =
        config.roadCurviness > 0.1 && e.len > 9
          ? [pA, add(mid(pA, pB), scale(perp(norm(sub(pB, pA))), rng.range(-0.9, 0.9) * config.roadCurviness)), pB]
          : [pA, pB];
      pushRoad(tier, w, pts, pts.length > 2, false);
    }
  } else {
    // === ОРГАНИЧЕСКАЯ (Т-перекрёстки) И ХАОТИЧНАЯ (лабиринт с кривыми ветвями и тупиками) ===
    // Запускаем живой рост Т-ветвей от главных осей по ВСЕЙ территории города + рекурсивное Т-деление всех оставшихся больших карманов!
    const isChaotic = config.layout === 'chaotic';

    // Фаза A: Выпускаем Т-образные отростки с обеих сторон всех главных трактов до границ города или соседней дороги
    const seedRoads = roads.filter((r) => r.tier === 'main').slice();
    const branchStep = clamp((isChaotic ? 14 : 18) - config.streetDensity * 5.5 + landmarkBonus * 0.5, 11.5, 22);

    const castBranch = (
      origin: Vec2,
      rawDir: Vec2,
      width: number,
      tier: Road['tier'],
      depth: number
    ) => {
      if (depth > (isChaotic ? 3 : 2)) return;
      const dir = norm(rawDir);
      let endPt = origin;
      const stepD = 1.5;
      const maxSteps = Math.ceil((isChaotic ? 34 : 52) / stepD);
      let hitExisting = false;

      for (let s = 2; s <= maxSteps; s++) {
        const probe = add(origin, scale(dir, s * stepD));
        if (!pointInPoly(probe, streetDomain)) {
          endPt = add(origin, scale(dir, Math.max(0, (s - 1.5) * stepD)));
          break;
        }
        if (isInWater(probe, river, sea) || citKeepOuts.some((ko) => pointInPoly(probe, ko))) {
          endPt = add(origin, scale(dir, Math.max(0, (s - 2.0) * stepD)));
          break;
        }
        // Т-стыковка с любой существующей дорогой или площадью!
        const hitRoad = roads.find(
          (r) =>
            dist(origin, r.points[0]) > 2.5 &&
            nearestOnPolyline(probe, r.points).dist < r.width * 0.5 + 0.9
        );
        if (hitRoad && s >= 4) {
          endPt = nearestOnPolyline(probe, hitRoad.points).point;
          hitExisting = true;
          break;
        }
        const hitPlaza = plazas.find((pl) => dist(probe, pl.center) < pl.radius + 0.6);
        if (hitPlaza && s >= 4) {
          endPt = probe;
          hitExisting = true;
          break;
        }
        endPt = probe;
      }

      const segLen = dist(origin, endPt);
      if (segLen < (isChaotic ? 7.5 : 10.0)) return;
      // В органическом режиме не создаём короткие бесцельные огрызки (но в хаотичном жилые тупики — фишка!)
      if (!isChaotic && !hitExisting && segLen < 14.0) return;

      const ctrl =
        isChaotic && segLen > 10
          ? [
              origin,
              add(
                mid(origin, endPt),
                scale(perp(dir), rng.range(-2.2, 2.2) * Math.max(0.35, config.roadCurviness))
              ),
              endPt,
            ]
          : [origin, endPt];

      const created = pushRoad(tier, width, ctrl, ctrl.length > 2, false);
      if (!created) return;

      // Вторичные Т-ответвления от только что построенной улицы
      const subStep = isChaotic ? 12.5 : 17.5;
      if (segLen > subStep * 1.4 && depth < (isChaotic ? 2 : 1)) {
        const subCount = Math.min(3, Math.floor(segLen / subStep));
        for (let k = 1; k <= subCount; k++) {
          const frac = k / (subCount + 1);
          const sp = lerp(origin, endPt, frac);
          const side = (k + depth) % 2 === 0 ? 1 : -1;
          const jitterAng = isChaotic ? rng.range(-0.42, 0.42) : rng.range(-0.1, 0.1);
          const bDir = rotate(scale(perp(dir), side), jitterAng);
          castBranch(sp, bDir, depth >= 1 ? alleyW : streetW * 0.92, depth >= 1 ? 'alley' : 'street', depth + 1);
        }
      }
    };

    for (const sr of seedRoads) {
      const len = polylineLength(sr.points);
      if (len < 14) continue;
      const count = Math.max(2, Math.floor(len / branchStep));
      for (let i = 1; i < count; i++) {
        const frac = i / count;
        const idx = clamp(Math.floor(frac * (sr.points.length - 1)), 1, sr.points.length - 2);
        const pt = sr.points[idx];
        if (!pointInPoly(pt, streetDomain) || isInWater(pt, river, sea)) continue;
        const tang = norm(sub(sr.points[idx + 1], sr.points[idx - 1]));

        for (const side of [-1, 1]) {
          // В органическом режиме чередуем стороны (чистые Т-перекрёстки без 4-сторонних крестов!)
          if (!isChaotic && (i % 2 === 0 ? side === 1 : side === -1) && rng.chance(0.55)) {
            continue;
          }
          const jitterAng = isChaotic ? rng.range(-0.45, 0.45) : rng.range(-0.1, 0.1);
          const bDir = rotate(scale(perp(tang), side), jitterAng);
          castBranch(pt, bDir, streetW, 'street', 0);
        }
      }
    }

    // Фаза B: Рекурсивное Т-деление всех оставшихся крупных пустых кварталов (0 пустырей!)
    const getObs = (): Polygon[] => [
      ...roads.map((r) => r.polygon),
      ...plazas.map((p) => p.polygon),
      ...citKeepOuts,
      ...(river ? river.bankPolys : []),
      ...(sea ? [sea.waterPoly] : []),
    ];

    const targetWardArea =
      (isChaotic ? 420 : 520) - config.streetDensity * 180 + landmarkBonus * 25;
    const minKeepArea = 155 + landmarkBonus * 14;

    const subdividePocket = (ward: Polygon, depth: number) => {
      if (depth >= 3) return;
      if (polyArea(ward) < Math.max(240, targetWardArea)) return;
      const { center, axis, spanMajor, spanMinor } = computePrincipalAxis(ward);
      if (spanMajor < 20 || spanMinor < 13) return;

      const angleVar = isChaotic ? 0.3 : 0.09;
      const cutDir = rotate(perp(axis), rng.range(-angleVar, angleVar));
      const chord = sliceLineThroughPoly(ward, center, cutDir);
      if (!chord || dist(chord[0], chord[1]) < 10) return;

      const dir = norm(sub(chord[1], chord[0]));
      const pA = add(chord[0], scale(dir, -0.8));
      const pB = add(chord[1], scale(dir, 0.8));
      const w = depth >= 1 ? alleyW : streetW;
      const subWards = diffPolys([ward], [polylineToRibbon([pA, pB], w * 0.5)]);
      if (subWards.length < 2 || subWards.some((sw) => polyArea(sw) < minKeepArea)) return;

      const r = pushRoad(depth >= 1 ? 'alley' : 'street', w, [pA, pB], false, false);
      if (!r) return;
      for (const sw of subWards) subdividePocket(sw, depth + 1);
    };

    const pockets = diffPolys([streetDomain], getObs());
    for (const pk of pockets) subdividePocket(pk, 0);
  }

  // --- ШАГ 3: ТОЧНЫЕ МОСТЫ ОТ БЕРЕГА ДО БЕРЕГА ---
  const riverBridges = buildExactBridgesFromRoads(roads, river, sea);

  const junctionDisks = roadNodes
    .filter((n) => n.kind !== 'plaza')
    .map((n) => circlePoly(n.pos, n.radius, 10));

  const pavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...roads.map((r) => r.polygon),
  ]);

  void innerWall;

  return {
    roadNodes,
    roads,
    pavedSurface,
    junctionDisks,
    riverBridges,
  };
}
