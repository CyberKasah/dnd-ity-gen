import { RNG } from '../core/rng';
import {
  circlePoly,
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
  norm,
  perp,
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
  Plaza,
  Polygon,
  PolygonWithHoles,
  RiverData,
  Road,
  RoadNode,
  Vec2,
} from '../types';

export interface RoadsResult {
  roadNodes: RoadNode[];
  roads: Road[];
  pavedSurface: PolygonWithHoles[];
  junctionDisks: Polygon[];
  riverBridges: Bridge[];
}

function rayHitPoly(origin: Vec2, dir: Vec2, poly: Polygon, maxDist = 300): Vec2 | null {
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

function isInRiverWater(pt: Vec2, river: RiverData | null): boolean {
  if (!river) return false;
  return river.waterPolys.some((wp) => pointInPoly(pt, wp));
}

/** Оценивает, какую долю пути дорога едет внутри русла (чтобы улицы НИКОГДА не шли вдоль реки!) */
function riverOverlapRatio(pts: Vec2[], river: RiverData | null): number {
  if (!river || pts.length < 2) return 0;
  let inWater = 0;
  for (const p of pts) {
    if (isInRiverWater(p, river)) inWater++;
  }
  return inWater / pts.length;
}

/** Проверяет, пересекает ли отрезок воду под слишком острым (пологим) углом */
function hasObliqueRiverCrossing(pts: Vec2[], river: RiverData | null): boolean {
  if (!river || pts.length < 2) return false;
  let crossings = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const rDir = norm(sub(b, a));
    for (const br of river.branches) {
      for (let k = 0; k < br.centerline.length - 1; k++) {
        const hit = segmentIntersection(a, b, br.centerline[k], br.centerline[k + 1]);
        if (!hit) continue;
        crossings++;
        const rivDir = norm(sub(br.centerline[k + 1], br.centerline[k]));
        const sinA = Math.abs(rDir.x * rivDir.y - rDir.y * rivDir.x);
        // Угол пересечения с рекой меньше ~30° — это дорога вдоль русла, бракуем
        if (sinA < 0.5) return true;
      }
    }
  }
  return crossings > 2;
}

/** Обводит точку мимо цитадели и чужих площадей */
function pushAroundObstacles(
  pt: Vec2,
  avoidPlazas: Plaza[],
  citadelKeepOut: Polygon,
  fallbackNormal: Vec2
): Vec2 {
  let out = pt;
  for (const pl of avoidPlazas) {
    const dp = dist(out, pl.center);
    const minC = pl.radius + 2.6;
    if (dp < minC) {
      const push = dp > 0.01 ? norm(sub(out, pl.center)) : fallbackNormal;
      out = add(pl.center, scale(push, minC));
    }
  }
  if (citadelKeepOut.length >= 3 && pointInPoly(out, citadelKeepOut)) {
    const cc = polyCentroid(citadelKeepOut);
    const bnd = polyBounds(citadelKeepOut);
    const rad = Math.hypot(bnd.w, bnd.h) * 0.54 + 2.0;
    const push = norm(sub(out, cc));
    out = add(cc, scale(push, rad));
  }
  return out;
}

function buildSmoothCurve(
  a: Vec2,
  b: Vec2,
  curviness: number,
  avoidPlazas: Plaza[],
  citadelKeepOut: Polygon,
  rng: RNG
): Vec2[] {
  const d = dist(a, b);
  if (d < 4 || curviness < 0.03) return [a, b];

  const dir = norm(sub(b, a));
  const n = perp(dir);
  const segs = d > 34 ? 2 : 1;
  const maxOff = Math.min(d * 0.14, 6.5) * curviness;
  const sign = rng.chance(0.5) ? 1 : -1;

  const ctrl: Vec2[] = [a];
  for (let i = 1; i <= segs; i++) {
    const t = i / (segs + 1);
    const wave = segs === 2 ? (i === 1 ? 1 : -0.68) * sign : sign;
    let pt = add(lerp(a, b, t), scale(n, wave * maxOff * rng.range(0.45, 0.98)));
    pt = pushAroundObstacles(pt, avoidPlazas, citadelKeepOut, n);
    ctrl.push(pt);
  }
  ctrl.push(b);
  return ctrl;
}

/** Определяет главную ось вытянутости квартала */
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

  return {
    center: c,
    axis,
    spanMajor: maxU - minU,
    spanMinor: maxV - minV,
  };
}

function sliceLineThroughPoly(
  poly: Polygon,
  origin: Vec2,
  dir: Vec2
): [Vec2, Vec2] | null {
  const farA = add(origin, scale(dir, -260));
  const farB = add(origin, scale(dir, 260));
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

export function generateRoads(
  config: CityConfig,
  wallInnerPoly: Polygon,
  gates: Gate[],
  plazas: Plaza[],
  river: RiverData | null,
  citadel: CitadelData | null,
  rng: RNG
): RoadsResult {
  const W = config.gridWidth;
  const H = config.gridHeight;

  const mainW = clamp(config.mainRoadWidth, 2.2, 5.2);
  const streetW = clamp(config.streetWidth, 1.4, mainW * 0.92);
  const alleyW = clamp(config.alleyWidth, 0.95, streetW * 0.9);

  const cityCenter = polyCentroid(wallInnerPoly);
  const bounds = polyBounds(wallInnerPoly);
  const citadelKeepOut = citadel ? offsetPoly(citadel.outerPoly, -1.35) : [];

  const roads: Road[] = [];
  const roadNodes: RoadNode[] = [];
  let roadSeq = 0;
  let nodeSeq = 0;

  const addNode = (pos: Vec2, kind: RoadNode['kind'], radius: number): RoadNode => {
    const n: RoadNode = { id: `rn_${nodeSeq++}`, pos, kind, radius };
    roadNodes.push(n);
    return n;
  };

  const pushPolylineRoad = (
    tier: Road['tier'],
    width: number,
    rawCtrl: Vec2[],
    smooth = true,
    allowRiverCross = true
  ): Road | null => {
    const sampled = smooth
      ? resamplePolyline(sampleCatmullRom(rawCtrl, 10), 1.4)
      : resamplePolyline(rawCtrl, 1.4);
    if (sampled.length < 2 || polylineLength(sampled) < 2.2) return null;

    if (river) {
      const overlap = riverOverlapRatio(sampled, river);
      // Ни одна дорога (кроме принудительной магистрали с чистым бродом) не имеет права ехать вдоль воды
      if (overlap > (tier === 'main' ? 0.34 : 0.22)) return null;
      if (!allowRiverCross && overlap > 0.02) return null;
      if (tier !== 'main' && hasObliqueRiverCrossing(sampled, river)) return null;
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

  for (const pl of plazas) {
    addNode(pl.center, 'plaza', pl.radius);
  }

  // --- 1. Входы от ворот города ---
  interface GateEntry {
    outer: Vec2;
    gate: Vec2;
    inner: Vec2;
  }
  const entries: GateEntry[] = [];

  if (gates.length > 0) {
    for (const g of gates) {
      const inward = scale(g.normal, -1);
      entries.push({
        outer: extendToMapBorder(g.pos, g.normal, W, H),
        gate: g.pos,
        inner: add(g.pos, scale(inward, config.wallThickness * 0.5 + 3.0)),
      });
    }
  } else {
    const gCount = clamp(Math.round(config.gateCount), 2, 4);
    for (let i = 0; i < gCount; i++) {
      const a = (i / gCount) * Math.PI * 2;
      const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
      const hit = rayHitPoly(cityCenter, dir, wallInnerPoly, Math.max(W, H));
      if (!hit) continue;
      entries.push({
        outer: extendToMapBorder(hit, dir, W, H),
        gate: hit,
        inner: add(hit, scale(dir, -3.5)),
      });
    }
  }

  const hubPt: Vec2 = plazas[0] ? plazas[0].center : cityCenter;
  const effCurv =
    config.layout === 'grid'
      ? config.roadCurviness * 0.2
      : config.layout === 'chaotic'
        ? clamp(config.roadCurviness * 1.25 + 0.15, 0.2, 1.0)
        : config.roadCurviness;

  // --- 2. Главные магистрали от ворот к площадям / центру ---
  for (const ent of entries) {
    let targetPlaza: Plaza | null = null;
    let bestD = Infinity;
    for (const pl of plazas) {
      const d = dist(ent.inner, pl.center);
      if (d < bestD) {
        bestD = d;
        targetPlaza = pl;
      }
    }
    const target = targetPlaza ? targetPlaza.center : hubPt;
    const avoid = plazas.filter((p) => p !== targetPlaza);
    const innerCtrl = buildSmoothCurve(ent.inner, target, effCurv, avoid, citadelKeepOut, rng);
    pushPolylineRoad('main', mainW, [ent.outer, ent.gate, ...innerCtrl], true, true);
  }

  if (plazas.length >= 2) {
    const sorted = plazas.slice().sort((a, b) => a.center.x - b.center.x);
    for (let i = 0; i < sorted.length - 1; i++) {
      const avoid = plazas.filter((p) => p !== sorted[i] && p !== sorted[i + 1]);
      const ctrl = buildSmoothCurve(
        sorted[i].center,
        sorted[i + 1].center,
        effCurv * 0.85,
        avoid,
        citadelKeepOut,
        rng
      );
      pushPolylineRoad('main', mainW * 0.94, ctrl, true, true);
    }
  }

  // Подъезд к воротам цитадели (подключается к ближайшей дороге/площади)
  if (citadel) {
    const gPos = citadel.gate.pos;
    const approach = add(gPos, scale(citadel.gate.normal, 3.0));
    let targetPt = hubPt;
    let bestD = dist(approach, hubPt);
    for (const r of roads) {
      const hit = nearestOnPolyline(approach, r.points);
      if (hit.dist < bestD) {
        bestD = hit.dist;
        targetPt = hit.point;
      }
    }
    pushPolylineRoad('main', Math.max(streetW, mainW * 0.82), [gPos, approach, targetPt], true, true);
  }

  // --- 3. Кольцевая дорога (с умным обходом цитадели — без обрубков!) ---
  const wallBandDepth = clamp(config.minHouseSize * 1.45, 7.0, 10.2);
  const outerRingPoly = simplifyPoly(offsetPoly(wallInnerPoly, wallBandDepth), 0.35);

  const addRingAlongPoly = (ringPoly: Polygon, width: number, tier: Road['tier']) => {
    if (ringPoly.length < 3 || polyArea(ringPoly) < 95) return;

    // Если кольцо задевает цитадель — плавно отгибаем точки кольца вокруг периметра цитадели,
    // а не обрываем улицу тупиком в стену замка!
    const rawLoop = resamplePolyline([...ringPoly, ringPoly[0]], 2.2);
    if (rawLoop.length < 4) return;

    const adjusted: Vec2[] = [];
    const citSafe = citadel ? offsetPoly(citadel.outerPoly, -2.2) : [];
    for (const p of rawLoop) {
      let pt = p;
      if (citSafe.length >= 3 && pointInPoly(pt, citSafe)) {
        // Выталкиваем точку к ближайшему ребру защитного контура цитадели (внутри стен города)
        const hit = nearestOnPolyline(pt, [...citSafe, citSafe[0]]);
        if (pointInPoly(hit.point, wallInnerPoly)) {
          pt = hit.point;
        }
      }
      adjusted.push(pt);
    }

    // Если кольцо слишком долго идёт вдоль реки — разбиваем только в воде (оставляем чистые переправы)
    let seg: Vec2[] = [];
    const flush = () => {
      if (seg.length >= 3 && polylineLength(seg) >= 6) {
        pushPolylineRoad(tier, width, seg, false, true);
      }
      seg = [];
    };

    for (let i = 0; i < adjusted.length; i++) {
      const p = adjusted[i];
      // Пропускаем точки, если вся окрестность глубоко в воде (вдоль берега)
      const prev = adjusted[Math.max(0, i - 1)];
      const next = adjusted[Math.min(adjusted.length - 1, i + 1)];
      const allWater =
        isInRiverWater(p, river) &&
        isInRiverWater(prev, river) &&
        isInRiverWater(next, river);
      if (allWater) {
        flush();
      } else {
        seg.push(p);
      }
    }
    flush();
  };

  if (config.hasRingRoad) {
    addRingAlongPoly(outerRingPoly, streetW * 1.05, 'street');
  }

  // --- 4. Специфика выбранной схемы планировки ---
  if (config.layout === 'radial') {
    const innerRingPoly = simplifyPoly(
      offsetPoly(wallInnerPoly, Math.min(bounds.w, bounds.h) * 0.27),
      0.35
    );
    if (innerRingPoly.length >= 3 && polyArea(innerRingPoly) > 240) {
      addRingAlongPoly(innerRingPoly, streetW, 'street');
    }
  } else if (config.layout === 'linear') {
    const isWide = bounds.w >= bounds.h * 1.05;
    const clipZone =
      config.hasRingRoad && outerRingPoly.length >= 3 ? outerRingPoly : wallInnerPoly;
    for (const frac of [-0.25, 0.25]) {
      const a: Vec2 = isWide
        ? { x: bounds.minX - 2, y: cityCenter.y + bounds.h * frac }
        : { x: cityCenter.x + bounds.w * frac, y: bounds.minY - 2 };
      const b: Vec2 = isWide
        ? { x: bounds.maxX + 2, y: cityCenter.y + bounds.h * frac }
        : { x: cityCenter.x + bounds.w * frac, y: bounds.maxY + 2 };

      const chord = sliceLineThroughPoly(clipZone, lerp(a, b, 0.5), norm(sub(b, a)));
      if (chord && dist(chord[0], chord[1]) > 14) {
        const ctrl = buildSmoothCurve(
          chord[0],
          chord[1],
          effCurv * 0.4,
          plazas,
          citadelKeepOut,
          rng
        );
        pushPolylineRoad('street', streetW, ctrl, true, false);
      }
    }
  } else if (config.layout === 'grid') {
    const clipZone =
      config.hasRingRoad && outerRingPoly.length >= 3 ? outerRingPoly : wallInnerPoly;
    const cb = polyBounds(clipZone);
    const step = clamp(22 - config.streetDensity * 9, 12, 22);

    for (let x = cb.minX + step * 0.8; x < cb.maxX - step * 0.5; x += step) {
      const chord = sliceLineThroughPoly(clipZone, { x, y: cityCenter.y }, { x: 0, y: 1 });
      if (chord && dist(chord[0], chord[1]) > 11) {
        const d = norm(sub(chord[1], chord[0]));
        const pA = add(chord[0], scale(d, -0.5));
        const pB = add(chord[1], scale(d, 0.5));
        const ctrl = buildSmoothCurve(pA, pB, effCurv * 0.2, plazas, citadelKeepOut, rng);
        pushPolylineRoad('street', streetW, ctrl, true, false);
      }
    }
    for (let y = cb.minY + step * 0.8; y < cb.maxY - step * 0.5; y += step) {
      const chord = sliceLineThroughPoly(clipZone, { x: cityCenter.x, y }, { x: 1, y: 0 });
      if (chord && dist(chord[0], chord[1]) > 11) {
        const d = norm(sub(chord[1], chord[0]));
        const pA = add(chord[0], scale(d, -0.5));
        const pB = add(chord[1], scale(d, 0.5));
        const ctrl = buildSmoothCurve(pA, pB, effCurv * 0.2, plazas, citadelKeepOut, rng);
        pushPolylineRoad('street', streetW, ctrl, true, false);
      }
    }
  }

  // --- 5. Рекурсивная Т-нарезка кварталов (отдельно на каждом берегу реки — без спама мостов!) ---
  const getObstacles = (): Polygon[] => {
    const obs: Polygon[] = [
      ...roads.map((r) => r.polygon),
      ...plazas.map((p) => p.polygon),
    ];
    if (river) {
      for (const bp of river.bankPolys) obs.push(bp);
    }
    if (citadel) obs.push(citadel.outerPoly);
    return obs;
  };

  const targetWardArea =
    config.layout === 'grid'
      ? clamp(540 - config.alleyDensity * 240, 260, 540)
      : config.layout === 'chaotic'
        ? clamp(360 - config.streetDensity * 185, 145, 360)
        : clamp(460 - config.streetDensity * 230, 185, 460);

  const minCutSpan =
    config.layout === 'grid'
      ? 20
      : config.layout === 'chaotic'
        ? clamp(16 - config.streetDensity * 4, 11.5, 16.5)
        : clamp(19 - config.streetDensity * 4.5, 13.5, 19.5);
  const maxDepth = config.layout === 'grid' ? 1 : config.layout === 'chaotic' ? 5 : 4;

  const subdivideWard = (wardPoly: Polygon, depth: number): void => {
    if (depth >= maxDepth) return;
    const area = polyArea(wardPoly);
    if (area < targetWardArea) return;

    const { center, axis, spanMajor, spanMinor } = computePrincipalAxis(wardPoly);
    if (spanMajor < minCutSpan || spanMinor < 7.8) return;

    const nearWall =
      config.hasRingRoad &&
      outerRingPoly.length >= 3 &&
      !pointInPoly(center, outerRingPoly) &&
      spanMinor < 13.5;
    if (nearWall && spanMajor < 28) return;

    let cutDir = perp(axis);
    if (config.layout === 'linear') {
      const isWide = bounds.w >= bounds.h * 1.05;
      cutDir = isWide ? { x: 0, y: 1 } : { x: 1, y: 0 };
      if (spanMinor > spanMajor * 0.85) cutDir = perp(axis);
    }

    const angleVar =
      config.layout === 'grid'
        ? 0.04
        : config.layout === 'chaotic'
          ? 0.34 + config.roadCurviness * 0.24
          : 0.08 + config.roadCurviness * 0.14;
    cutDir = rotate(cutDir, rng.range(-angleVar, angleVar));

    const shiftRange = config.layout === 'chaotic' ? 0.22 : 0.14;
    const origin = add(center, scale(axis, rng.range(-shiftRange, shiftRange) * spanMajor));

    const chord = sliceLineThroughPoly(wardPoly, origin, cutDir);
    if (!chord) return;
    if (dist(chord[0], chord[1]) < 6.5) return;

    const dir = norm(sub(chord[1], chord[0]));
    const touchesStreet = (pt: Vec2, stepDir: Vec2): boolean => {
      const probe = add(pt, scale(stepDir, 1.35));
      return (
        roads.some((r) => pointInPoly(probe, r.polygon)) ||
        plazas.some((pl) => pointInPoly(probe, pl.polygon))
      );
    };

    // Оба конца улицы обязаны приходить в существующую дорогу/площадь (0 тупиков!)
    if (!touchesStreet(chord[0], scale(dir, -1)) || !touchesStreet(chord[1], dir)) return;

    const isAlley = depth >= 2 || area < targetWardArea * 1.45 || config.layout === 'grid';
    if (isAlley && config.alleyDensity < 0.08 && depth >= 2) return;

    const w = isAlley ? alleyW : streetW;
    const pA = add(chord[0], scale(dir, -0.7));
    const pB = add(chord[1], scale(dir, 0.7));
    const ctrl = buildSmoothCurve(
      pA,
      pB,
      (isAlley ? 0.4 : 0.72) * effCurv,
      plazas,
      citadelKeepOut,
      rng
    );

    // Внутренние квартальные улицы не пересекают реку — для этого есть магистрали и редкие мосты
    const cutRoad = pushPolylineRoad(isAlley ? 'alley' : 'street', w, ctrl, true, false);
    if (!cutRoad) return;

    const subWards = diffPolys([wardPoly], [cutRoad.polygon]);
    for (const sw of subWards) {
      subdivideWard(sw, depth + 1);
    }
  };

  const initialWards = diffPolys([wallInnerPoly], getObstacles());
  for (const w of initialWards) {
    subdivideWard(w, 0);
  }

  // --- 6. Автоматические мосты через все рукава реки (с лимитом и минимальным шагом!) ---
  const riverBridges: Bridge[] = [];
  if (river && config.maxBridges > 0) {
    interface BridgeCandidate {
      center: Vec2;
      angle: number;
      length: number;
      width: number;
      style: 'stone' | 'wood';
      priority: number;
    }

    const candidates: BridgeCandidate[] = [];
    const tierPrio: Record<Road['tier'], number> = { main: 100, street: 50, alley: 10 };

    for (const r of roads) {
      for (let i = 0; i < r.points.length - 1; i++) {
        const a = r.points[i];
        const b = r.points[i + 1];
        const roadDir = norm(sub(b, a));

        for (const br of river.branches) {
          for (let k = 0; k < br.centerline.length - 1; k++) {
            const hit = segmentIntersection(a, b, br.centerline[k], br.centerline[k + 1]);
            if (!hit) continue;

            const riverDir = norm(sub(br.centerline[k + 1], br.centerline[k]));
            const sinA = Math.abs(roadDir.x * riverDir.y - roadDir.y * riverDir.x);
            if (sinA < 0.45) continue; // не ставим дико косые мосты

            const localW = br.widths[k] ?? config.riverWidth;
            const bLen = (localW + 2.4) / Math.max(0.58, sinA);
            const bWid = Math.max(1.8, r.width * 0.96);

            candidates.push({
              center: hit,
              angle: angleOf(roadDir),
              length: bLen,
              width: bWid,
              style: r.tier === 'alley' ? 'wood' : 'stone',
              priority: tierPrio[r.tier] + sinA * 15,
            });
          }
        }
      }
    }

    candidates.sort((a, b) => b.priority - a.priority);
    const minBridgeSpacing = 11.5;

    for (const c of candidates) {
      if (riverBridges.length >= config.maxBridges) break;
      if (riverBridges.some((ex) => dist(ex.center, c.center) < minBridgeSpacing)) continue;

      riverBridges.push({
        center: c.center,
        angle: c.angle,
        length: c.length,
        width: c.width,
        style: c.style,
        polygon: makeBridgePoly(c.center, c.angle, c.length, c.width),
      });
    }
  }

  const junctionDisks = roadNodes
    .filter((n) => n.kind !== 'plaza')
    .map((n) => circlePoly(n.pos, n.radius, 10));

  const pavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...roads.map((r) => r.polygon),
  ]);

  return {
    roadNodes,
    roads,
    pavedSurface,
    junctionDisks,
    riverBridges,
  };
}
