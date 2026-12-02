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
  smoothPolyChaikin,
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

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rayHitPoly(origin: Vec2, dir: Vec2, poly: Polygon, maxDist = 360): Vec2 | null {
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

function routeAroundCitadels(a: Vec2, b: Vec2, citadels: CitadelData[]): Vec2[] {
  if (citadels.length === 0) return [a, b];
  const keepOuts = citadels.map((c) => offsetPoly(c.outerPoly, -2.0)).filter((p) => p.length >= 3);
  if (!segmentCrossesAnyPoly(a, b, keepOuts)) return [a, b];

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

/**
 * Ортогональный маршрут от ворот к сетке/линейной оси (L-поворот под 90°):
 * полностью устраняет уродливые диагональные магистрали, режущие регулярную сетку!
 */
function buildOrthogonalGateRoute(
  start: Vec2,
  target: Vec2,
  axisDir: Vec2,
  crossDir: Vec2,
  citKeepOuts: Polygon[]
): Vec2[] {
  const rel = sub(target, start);
  const u = dot(rel, axisDir);
  const v = dot(rel, crossDir);
  if (Math.abs(u) < 2.2 || Math.abs(v) < 2.2) return [start, target];

  const elbowA = add(start, scale(axisDir, u));
  const elbowB = add(start, scale(crossDir, v));

  const aBlocked =
    segmentCrossesAnyPoly(start, elbowA, citKeepOuts) ||
    segmentCrossesAnyPoly(elbowA, target, citKeepOuts);
  const bBlocked =
    segmentCrossesAnyPoly(start, elbowB, citKeepOuts) ||
    segmentCrossesAnyPoly(elbowB, target, citKeepOuts);

  if (!aBlocked && bBlocked) return [start, elbowA, target];
  if (!bBlocked && aBlocked) return [start, elbowB, target];

  // Предпочитаем сначала идти по направлению входа (длиннее прямая от ворот)
  return Math.abs(u) >= Math.abs(v) ? [start, elbowA, target] : [start, elbowB, target];
}

function sliceLineThroughPoly(
  poly: Polygon,
  origin: Vec2,
  dir: Vec2
): [Vec2, Vec2] | null {
  const farA = add(origin, scale(dir, -360));
  const farB = add(origin, scale(dir, 360));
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
 * УЛИЧНЫЙ ДВИЖОК v6 — КАЖДЫЙ АЛГОРИТМ ПО-НАСТОЯЩЕМУ ИСТОРИЧЕН И ЧИСТ:
 * - `radial`: мягкие контурно-адаптированные исторические кольца (2 широких пояса роста города,
 *   повторяющие силуэт города с лёгким органическим шумом, а не тесная «мишень для дартса»!),
 *   главные лучи от ворот + редкие секторные улочки внутри колец.
 * - `grid` и `linear`: главные въезды от ворот идут СТРОГО ОРТОГОНАЛЬНО (L-поворотами под 90°) —
 *   больше никаких диагональных линий, перерезающих прямоугольные кварталы!
 * - `desire_paths`: никаких прямых «спиц от центра»! Все главные и второстепенные пути
 *   прокладываются A*-агентами по плотной органичной сетке с учётом уклонов холмов (`heightMap`).
 * - `voronoi`: главные дороги идут по рёбрам ячеек Вороного (Dijkstra), без перерезания кварталов.
 * - `organic` / `chaotic`: живые изогнутые оси + Т-ветвления (или лабиринт в хаотичной) на весь город.
 * - Порт (`sea !== null`): широкая портовая улица вдоль набережной + выходы к пирсам, верфи и складам!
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

  const mainW = clamp(config.mainRoadWidth, 1.8, 4.4);
  const streetW = clamp(config.streetWidth, 1.25, mainW * 0.88);
  const alleyW = clamp(config.alleyWidth, 0.85, streetW * 0.86);

  const cityCenter = polyCentroid(wallInnerPoly);
  const bounds = polyBounds(wallInnerPoly);
  const hubPt = plazas[0]?.center ?? cityCenter;
  const citKeepOuts = citadels
    .map((c) => offsetPoly(c.outerPoly, -1.4))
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

  const pushClippedPolyline = (
    tier: Road['tier'],
    width: number,
    pts: Vec2[],
    allowRiver = false,
    clipBoundary: Polygon = wallInnerPoly
  ): void => {
    const dense = resamplePolyline(pts, 1.4);
    let seg: Vec2[] = [];
    const flush = () => {
      if (seg.length >= 2 && polylineLength(seg) >= 5.2) {
        pushRoad(tier, width, seg, false, allowRiver);
      }
      seg = [];
    };

    for (const p of dense) {
      const blocked =
        !pointInPoly(p, clipBoundary) ||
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

  // Если город без стен — создаём 4 виртуальных въездных тракта с краёв карты!
  interface VirtualEntry {
    outer: Vec2;
    gate: Vec2;
    inner: Vec2;
    normal: Vec2;
  }
  const entries: VirtualEntry[] = [];
  if (gates.length > 0) {
    for (const g of gates) {
      const inward = scale(g.normal, -1);
      entries.push({
        outer: extendToMapBorder(g.pos, g.normal, W, H),
        gate: g.pos,
        inner: add(g.pos, scale(inward, config.wallThickness * 0.5 + 3.0)),
        normal: g.normal,
      });
    }
  } else {
    const dirs: Vec2[] = [
      { x: -1, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: -1 },
      { x: 0, y: 1 },
    ];
    for (const d of dirs) {
      if (sea) {
        const seaD =
          sea.side === 'south'
            ? { x: 0, y: 1 }
            : sea.side === 'north'
              ? { x: 0, y: -1 }
              : sea.side === 'east'
                ? { x: 1, y: 0 }
                : { x: -1, y: 0 };
        if (dot(d, seaD) > 0.7) continue;
      }
      const hit = rayHitPoly(hubPt, d, wallInnerPoly, Math.max(W, H));
      if (!hit) continue;
      const inward = scale(d, -1);
      entries.push({
        outer: extendToMapBorder(hit, d, W, H),
        gate: hit,
        inner: add(hit, scale(inward, 3.0)),
        normal: d,
      });
    }
  }

  // --- ДОРОГИ БОЛЬШОГО ПОРТОВОГО РАЙОНА (сначала строим непрерывный Портовый проспект вдоль доков!) ---
  let dockAveRoad: Road | null = null;
  if (sea && sea.coastLine.length >= 6) {
    const seaOut: Vec2 =
      sea.side === 'south'
        ? { x: 0, y: 1 }
        : sea.side === 'north'
          ? { x: 0, y: -1 }
          : sea.side === 'east'
            ? { x: 1, y: 0 }
            : { x: -1, y: 0 };
    const seaIn = scale(seaOut, -1);

    // Непрерывный Портовый проспект по тылу широкой каменной набережной (~9.0 кл. от воды),
    // С ПРАВОМ ПЕРЕСЕЧЕНИЯ УСТЬЯ РЕКИ (allowRiver = true -> автоматический каменный мост через устье!)
    const qStart = Math.floor(sea.coastLine.length * 0.12);
    const qEnd = Math.ceil(sea.coastLine.length * 0.88);
    const dockAvePts = sea.coastLine
      .slice(qStart, qEnd + 1)
      .map((p) => add(p, scale(seaIn, 9.0)))
      .filter((p) => p.x > 2 && p.x < W - 2 && p.y > 2 && p.y < H - 2 && !pointInPoly(p, sea.waterPoly));

    if (dockAvePts.length >= 4) {
      dockAveRoad = pushRoad('main', mainW * 0.95, dockAvePts, true, true);
    }

    // Каждый пирс соединён чётким мощёным съездом прямо от Портового проспекта до основания пирса!
    for (const pier of sea.piers) {
      const targetOnAve = dockAveRoad
        ? nearestOnPolyline(pier.start, dockAveRoad.points).point
        : add(pier.start, scale(seaIn, 6.8));
      const pierRoot = add(pier.start, scale(seaIn, 0.3));
      if (!pointInPoly(targetOnAve, sea.waterPoly)) {
        pushRoad('street', Math.max(streetW * 1.15, pier.width * 0.82), [targetOnAve, pierRoot], false, false);
      }
    }
  }

  // Внешние выездные тракты и подключение портовых ворот ПРЯМО к Портовому проспекту!
  let connectedPortGate = false;
  for (const ent of entries) {
    const isSeaExit =
      sea !== null &&
      ((sea.side === 'south' && ent.normal.y > 0.55) ||
        (sea.side === 'north' && ent.normal.y < -0.55) ||
        (sea.side === 'east' && ent.normal.x > 0.55) ||
        (sea.side === 'west' && ent.normal.x < -0.55));

    if (isSeaExit && sea) {
      const aveJoin = dockAveRoad
        ? nearestOnPolyline(ent.gate, dockAveRoad.points).point
        : add(nearestOnPolyline(ent.gate, sea.coastLine).point, scale(ent.normal, -9.0));
      pushRoad('main', mainW, [ent.inner, ent.gate, aveJoin], false, true);
      connectedPortGate = true;
    } else {
      pushRoad('main', mainW, [ent.outer, ent.gate, ent.inner], false, true);
    }
  }

  // Если город без стен (или ворота не смотрели в порт) — всё равно ведём главный проспект к Портовому проспекту!
  if (sea && dockAveRoad && !connectedPortGate) {
    const aveMid = dockAveRoad.points[Math.floor(dockAveRoad.points.length * 0.5)];
    pushRoad('main', mainW, [hubPt, aveMid], false, true);
  }

  // --- ОПЦИОНАЛЬНАЯ КОЛЬЦЕВАЯ ДОРОГА ВДОЛЬ ВНЕШНЕЙ СТЕНЫ ---
  const wallBandDepth = clamp(config.minHouseSize * 1.45, 7.6, 10.6);
  const outerRingPoly = simplifyPoly(offsetPoly(wallInnerPoly, wallBandDepth), 0.35);
  if (config.hasRingRoad && outerRingPoly.length >= 3 && polyArea(outerRingPoly) > 150) {
    const loop = resamplePolyline([...outerRingPoly, outerRingPoly[0]], 1.8);
    pushClippedPolyline('street', streetW * 1.04, loop, false);
  }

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

  // =========================================================================
  // ОСНОВНАЯ ГЕНЕРАЦИЯ СЕТИ ПО КАЖДОМУ ИЗ 7 АЛГОРИТМОВ
  // =========================================================================

  if (config.layout === 'mfcg_wards') {
    // === 0. СРЕДНЕВЕКОВЫЕ КВАРТАЛЫ (WATABOU MFCG + ЧИСТЫЕ УЛОЧКИ И ПЕРЕУЛКИ):
    // 1) Строим единую Lloyd-релаксированную сетку кварталов-вардов по всему городу (включая оба берега!).
    // 2) Главные тракты от ворот к Главной площади и между воротами идут СТРОГО ПО РЁБРАМ кварталов (Dijkstra)
    //    и плавно сглаживаются — 0 косых резов и 0 пустых треугольных огрызков!
    // 3) Оставшиеся рёбра кварталов формируют гармоничную сетку улиц, а крупные кварталы получают
    //    1 чистый внутренний переулок вдоль длинной оси, сохраняя плотность и читаемость.
    const wardSpacing = clamp(24 - config.streetDensity * 8.0 + landmarkBonus * 0.8, 15.5, 27.5);
    const bDom = polyBounds(streetDomain);
    const wardSeeds: Vec2[] = [];

    // Фиксируем семена вокруг площадей, чтобы площади естественно вписывались в узлы сетки
    for (const pl of plazas) {
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + rng.range(-0.12, 0.12);
        const pt = add(pl.center, { x: Math.cos(a) * (pl.radius + wardSpacing * 0.48), y: Math.sin(a) * (pl.radius + wardSpacing * 0.48) });
        if (
          pointInPoly(pt, streetDomain) &&
          !isInWater(pt, river, sea) &&
          !citKeepOuts.some((ko) => pointInPoly(pt, ko)) &&
          !wardSeeds.some((s) => dist(s, pt) < wardSpacing * 0.72)
        ) {
          wardSeeds.push(pt);
        }
      }
    }

    // Органический Poisson-диск по всему сухому городу (через оба берега, но не в воде/замке)
    for (let att = 0; att < 540; att++) {
      const pt: Vec2 = { x: rng.range(bDom.minX, bDom.maxX), y: rng.range(bDom.minY, bDom.maxY) };
      if (!pointInPoly(pt, streetDomain)) continue;
      if (isInWater(pt, river, sea)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
      if (wardSeeds.some((s) => dist(s, pt) < wardSpacing * 0.82)) continue;
      wardSeeds.push(pt);
    }

    if (wardSeeds.length >= 4) {
      const computeCells = (pts: Vec2[]) =>
        pts.map((s, i) => {
          let cell = streetDomain.slice();
          for (let j = 0; j < pts.length; j++) {
            if (i === j) continue;
            cell = clipPolygonByHalfPlane(cell, mid(s, pts[j]), norm(sub(s, pts[j])));
            if (cell.length < 3) break;
          }
          return cleanPoly(cell, 0.12);
        });

      // 3 итерации релаксации Ллойда -> мягкие, соразмерные, гармоничные кварталы!
      let curSeeds = wardSeeds;
      for (let it = 0; it < 3; it++) {
        const cs = computeCells(curSeeds);
        curSeeds = curSeeds.map((s, idx) => {
          if (cs[idx].length < 3) return s;
          const nextPt = lerp(s, polyCentroid(cs[idx]), 0.68);
          if (
            pointInPoly(nextPt, streetDomain) &&
            !isInWater(nextPt, river, sea) &&
            !citKeepOuts.some((ko) => pointInPoly(nextPt, ko))
          ) {
            return nextPt;
          }
          return s;
        });
      }
      const cells = computeCells(curSeeds);

      // Собираем единый планарный граф вершин и рёбер кварталов
      const gVerts: Vec2[] = [];
      const findOrAddV = (p: Vec2): number => {
        for (let i = 0; i < gVerts.length; i++) {
          if (dist(gVerts[i], p) < 0.95) return i;
        }
        gVerts.push(p);
        return gVerts.length - 1;
      };

      interface WardEdge {
        u: number;
        v: number;
        len: number;
        crossesRiver: boolean;
        hitsCit: boolean;
        isMain: boolean;
        keep: boolean;
      }
      const wEdges: WardEdge[] = [];
      const adj: number[][] = [];
      const seen = new Set<string>();
      const domEdges = polyEdges(streetDomain);

      for (const cell of cells) {
        if (cell.length < 3) continue;
        for (const [a, bPt] of polyEdges(cell)) {
          if (dist(a, bPt) < 2.4) continue;
          const m = mid(a, bPt);
          // Пропускаем внешнюю границу вдоль самой городской стены
          if (domEdges.some(([d1, d2]) => pointToSegmentDist(m, d1, d2) < 0.95)) continue;

          const u = findOrAddV(a);
          const v = findOrAddV(bPt);
          if (u === v) continue;
          const key = u < v ? `${u}|${v}` : `${v}|${u}`;
          if (seen.has(key)) continue;
          seen.add(key);

          while (adj.length < gVerts.length) adj.push([]);
          const hitsCit = segmentCrossesAnyPoly(gVerts[u], gVerts[v], citKeepOuts);
          const crossesRiver = segmentCrossesWater(gVerts[u], gVerts[v], river, null);
          const hitsSea = sea !== null && (pointInPoly(m, sea.waterPoly) || pointInPoly(gVerts[u], sea.waterPoly) || pointInPoly(gVerts[v], sea.waterPoly));
          if (hitsSea || hitsCit) continue;

          const idx = wEdges.length;
          wEdges.push({
            u,
            v,
            len: dist(gVerts[u], gVerts[v]),
            crossesRiver,
            hitsCit,
            isMain: false,
            keep: !crossesRiver, // Через реку пускаем ТОЛЬКО нужные маршрутные мосты!
          });
          adj[u].push(idx);
          adj[v].push(idx);
        }
      }

      const nearestVertex = (pt: Vec2): number => {
        let best = -1;
        let bd = Infinity;
        for (let i = 0; i < gVerts.length; i++) {
          if ((adj[i]?.length ?? 0) === 0) continue;
          const d = dist(gVerts[i], pt);
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
        return best;
      };

      // Прокладываем главные тракты (Dijkstra) между каждыми воротами и Главной площадью,
      // плюс к вторичным площадям и между противоположными воротами (как в Watabou MFCG!)
      const routeMainOnGraph = (s: number, g: number): number[] => {
        if (s < 0 || g < 0 || s === g) return [];
        const Nv = gVerts.length;
        const dArr = new Float32Array(Nv).fill(1e9);
        const pE = new Int32Array(Nv).fill(-1);
        const vis = new Uint8Array(Nv);
        dArr[s] = 0;
        for (let it = 0; it < Nv; it++) {
          let u = -1;
          let best = 1e9;
          for (let k = 0; k < Nv; k++) {
            if (!vis[k] && dArr[k] < best) {
              best = dArr[k];
              u = k;
            }
          }
          if (u === -1 || u === g) break;
          vis[u] = 1;
          for (const eIdx of adj[u] ?? []) {
            const e = wEdges[eIdx];
            const v = e.u === u ? e.v : e.u;
            if (vis[v]) continue;
            // Существующие главные тракты притягивают потоки (как реальные магистрали!), а лишние мосты штрафуются
            const riverPen = e.crossesRiver ? (e.isMain ? 4.0 : 28.0) : 0;
            const reuseMult = e.isMain ? 0.52 : 1.0;
            const cost = e.len * reuseMult + riverPen;
            if (dArr[u] + cost < dArr[v]) {
              dArr[v] = dArr[u] + cost;
              pE[v] = eIdx;
            }
          }
        }
        if (pE[g] === -1) return [];
        const pathEdges: number[] = [];
        let cur = g;
        let guard = 0;
        while (cur !== s && guard++ < Nv) {
          const eIdx = pE[cur];
          if (eIdx < 0) break;
          pathEdges.push(eIdx);
          cur = wEdges[eIdx].u === cur ? wEdges[eIdx].v : wEdges[eIdx].u;
        }
        return pathEdges;
      };

      const hubV = nearestVertex(hubPt);
      const gateVs = entries.map((e) => ({ ent: e, v: nearestVertex(e.inner) }));
      const plazaVs = plazas.map((p) => ({ pl: p, v: nearestVertex(p.center) }));

      for (const gv of gateVs) {
        const pEdges = routeMainOnGraph(gv.v, hubV);
        for (const eIdx of pEdges) {
          wEdges[eIdx].isMain = true;
          wEdges[eIdx].keep = true;
        }
        // Плавно стыкуем ворота к вершине графа
        if (gv.v >= 0 && dist(gv.ent.inner, gVerts[gv.v]) > 0.6) {
          pushRoad('main', mainW, [gv.ent.inner, gVerts[gv.v]], false, true);
        }
      }

      // Соединяем вторичные площади с главной и со вторыми ближайшими воротами (0 тупиковых площадей!)
      for (let i = 0; i < plazaVs.length; i++) {
        const pv = plazaVs[i];
        if (pv.v >= 0 && dist(pv.pl.center, gVerts[pv.v]) > 0.6) {
          pushRoad('main', mainW * 0.94, [pv.pl.center, gVerts[pv.v]], false, true);
        }
        if (i > 0) {
          for (const eIdx of routeMainOnGraph(pv.v, hubV)) {
            wEdges[eIdx].isMain = true;
            wEdges[eIdx].keep = true;
          }
          // И тянем сквозную ветку от вторичной площади к ближайшим воротам
          const nearG = gateVs
            .slice()
            .sort((a, b) => dist(a.ent.gate, pv.pl.center) - dist(b.ent.gate, pv.pl.center))[0];
          if (nearG) {
            for (const eIdx of routeMainOnGraph(pv.v, nearG.v)) {
              wEdges[eIdx].isMain = true;
              wEdges[eIdx].keep = true;
            }
          }
        }
      }

      // Обрезаем случайные тупиковые обрывки графа (степень вершины < 2)
      let pruned = true;
      while (pruned) {
        pruned = false;
        const deg = new Int32Array(gVerts.length);
        for (const e of wEdges) {
          if (!e.keep) continue;
          deg[e.u]++;
          deg[e.v]++;
        }
        for (const e of wEdges) {
          if (!e.keep || e.isMain) continue;
          if (deg[e.u] < 2 || deg[e.v] < 2) {
            e.keep = false;
            pruned = true;
          }
        }
      }

      // Выдаём чистые главные дороги и второстепенные улицы (со слабым сглаживанием)
      for (const e of wEdges) {
        if (!e.keep) continue;
        const pA = gVerts[e.u];
        const pB = gVerts[e.v];
        const tier: Road['tier'] = e.isMain ? 'main' : 'street';
        const w = e.isMain ? mainW : streetW;
        pushRoad(tier, w, [pA, pB], false, e.crossesRiver);
      }

      // Внутри крупных кварталов добавляем по 1 аккуратному переулку (`alley`), чтобы сохранить уютную сетку переулков!
      if (config.alleyDensity > 0.12) {
        const obsNow: Polygon[] = [
          ...roads.map((r) => r.polygon),
          ...plazas.map((p) => p.polygon),
          ...citKeepOuts,
          ...(river ? river.bankPolys : []),
          ...(sea ? [sea.waterPoly] : []),
        ];
        const dryWards = diffPolys([streetDomain], obsNow);
        const alleyThreshold = clamp(560 - config.alleyDensity * 220 + landmarkBonus * 22, 300, 620);

        for (const ward of dryWards) {
          if (polyArea(ward) < alleyThreshold) continue;
          const { center, axis, spanMajor, spanMinor } = computePrincipalAxis(ward);
          if (spanMajor < 21 || spanMinor < 14) continue;
          const cutDir = rotate(perp(axis), rng.range(-0.08, 0.08));
          const chord = sliceLineThroughPoly(ward, center, cutDir);
          if (!chord || dist(chord[0], chord[1]) < 9.5) continue;

          const dir = norm(sub(chord[1], chord[0]));
          const pA = add(chord[0], scale(dir, -0.7));
          const pB = add(chord[1], scale(dir, 0.7));
          const pieces = diffPolys([ward], [polylineToRibbon([pA, pB], alleyW * 0.5)]);
          if (pieces.length < 2 || pieces.some((sw) => polyArea(sw) < 135)) continue;
          pushRoad('alley', alleyW, [pA, pB], false, false);
        }
      }
    }
  } else if (config.layout === 'grid') {
    // === 1. РЕГУЛЯРНАЯ СЕТКА: НИКАКИХ ДИАГОНАЛЕЙ! Ворота стыкуются ортогонально (90°) ===
    const step = clamp(23 - config.streetDensity * 7.5 + landmarkBonus, 15.0, 27.0);
    const landZones = getDryDomains(streetDomain);

    // Сквозные главные ортогональные оси через Главную площадь (через реку с мостами!)
    const mainH = sliceLineThroughPoly(wallInnerPoly, hubPt, { x: 1, y: 0 });
    const mainV = sliceLineThroughPoly(wallInnerPoly, hubPt, { x: 0, y: 1 });
    if (mainH) pushClippedPolyline('main', mainW, [mainH[0], mainH[1]], true);
    if (mainV) pushClippedPolyline('main', mainW, [mainV[0], mainV[1]], true);

    // Ортогональные L-подключения от каждых ворот и вторичных площадей к сетке!
    for (const ent of entries) {
      const route = buildOrthogonalGateRoute(
        ent.inner,
        hubPt,
        { x: 1, y: 0 },
        { x: 0, y: 1 },
        citKeepOuts
      );
      pushRoad('main', mainW, route, false, true);
    }
    for (let i = 1; i < plazas.length; i++) {
      const route = buildOrthogonalGateRoute(
        plazas[i].center,
        hubPt,
        { x: 1, y: 0 },
        { x: 0, y: 1 },
        citKeepOuts
      );
      pushRoad('main', mainW * 0.9, route, false, true);
    }

    for (const lz of landZones) {
      if (polyArea(lz) < 140) continue;
      const cb = polyBounds(lz);

      const xStart = hubPt.x - Math.ceil((hubPt.x - cb.minX) / step) * step;
      for (let x = xStart; x <= cb.maxX; x += step) {
        if (x < cb.minX + 3.5 || x > cb.maxX - 3.5) continue;
        if (Math.abs(x - hubPt.x) < step * 0.35) continue;
        const chord = sliceLineThroughPoly(lz, { x, y: (cb.minY + cb.maxY) * 0.5 }, { x: 0, y: 1 });
        if (!chord || dist(chord[0], chord[1]) < 9) continue;
        pushRoad('street', streetW, [chord[0], chord[1]], false, false);
      }

      const yStart = hubPt.y - Math.ceil((hubPt.y - cb.minY) / step) * step;
      for (let y = yStart; y <= cb.maxY; y += step) {
        if (y < cb.minY + 3.5 || y > cb.maxY - 3.5) continue;
        if (Math.abs(y - hubPt.y) < step * 0.35) continue;
        const chord = sliceLineThroughPoly(lz, { x: (cb.minX + cb.maxX) * 0.5, y }, { x: 1, y: 0 });
        if (!chord || dist(chord[0], chord[1]) < 9) continue;
        pushRoad('street', streetW, [chord[0], chord[1]], false, false);
      }
    }
  } else if (config.layout === 'linear') {
    // === 2. ЛИНЕЙНАЯ: главная продольная ось (Ворота ↔ Ворота) + ортогональные переулки и параллели ===
    let mainAxisDir: Vec2 = bounds.w >= bounds.h ? { x: 1, y: 0 } : { x: 0, y: 1 };
    if (entries.length >= 2) {
      let maxD = 0;
      for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
          const d = dist(entries[i].gate, entries[j].gate);
          if (d > maxD) {
            maxD = d;
            mainAxisDir = norm(sub(entries[j].gate, entries[i].gate));
          }
        }
      }
    }
    const crossDir = perp(mainAxisDir);

    const mainChord = sliceLineThroughPoly(wallInnerPoly, hubPt, mainAxisDir);
    if (mainChord) pushClippedPolyline('main', mainW, [mainChord[0], mainChord[1]], true);

    // Все ворота и вторичные площади пристыковываются строго ортогонально к главной оси (0 косых резов!)
    for (const ent of entries) {
      const route = buildOrthogonalGateRoute(ent.inner, hubPt, mainAxisDir, crossDir, citKeepOuts);
      pushRoad('main', mainW, route, false, true);
    }
    for (let i = 1; i < plazas.length; i++) {
      const route = buildOrthogonalGateRoute(
        plazas[i].center,
        hubPt,
        mainAxisDir,
        crossDir,
        citKeepOuts
      );
      pushRoad('main', mainW * 0.9, route, false, true);
    }

    const perpStep = clamp(21 - config.streetDensity * 7.5 + landmarkBonus * 0.7, 14.0, 24.0);
    const halfSpanAlong = Math.max(bounds.w, bounds.h) * 0.56;
    for (let u = -halfSpanAlong; u <= halfSpanAlong; u += perpStep) {
      if (Math.abs(u) < 4.5) continue;
      const orig = add(hubPt, scale(mainAxisDir, u));
      const chord = sliceLineThroughPoly(streetDomain, orig, crossDir);
      if (chord && dist(chord[0], chord[1]) > 10) {
        pushClippedPolyline('street', streetW, [chord[0], chord[1]], false);
      }
    }

    const parStep = clamp(23 - config.streetDensity * 7.0 + landmarkBonus * 0.7, 15.5, 26.5);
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
  } else if (config.layout === 'radial') {
    // === 3. РЕАЛИСТИЧНАЯ РАДИАЛЬНО-КОЛЬЦЕВАЯ (НЕ «мишень для дартса»!):
    //     2 широких органических кольца, повторяющих контур роста города (38% и 74% до стен!),
    //     основные радиальные тракты от ворот + мягкие секторные улочки внутри просторных колец! ===
    for (const ent of entries) {
      const route = buildStyledAxis(ent.inner, hubPt, config.roadCurviness * 0.25, citadels, rng);
      pushRoad('main', mainW, route, true, true);
    }
    for (let i = 1; i < plazas.length; i++) {
      const route = buildStyledAxis(plazas[i].center, hubPt, config.roadCurviness * 0.3, citadels, rng);
      pushRoad('main', mainW * 0.92, route, true, true);
    }

    // Строим 2 широких исторических кольца, адаптированных к реальному контуру города (с лёгким живым смещением!)
    const ringFracs = config.streetDensity > 0.68 ? [0.34, 0.62, 0.84] : [0.40, 0.75];
    const ringPolys: Polygon[] = [];
    const ringSteps = 28;
    const phaseA = rng.range(0, Math.PI * 2);

    for (let rIdx = 0; rIdx < ringFracs.length; rIdx++) {
      const f = ringFracs[rIdx];
      const pts: Vec2[] = [];
      for (let i = 0; i < ringSteps; i++) {
        const a = (i / ringSteps) * Math.PI * 2;
        const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
        const wallHit = rayHitPoly(hubPt, dir, wallInnerPoly, Math.max(W, H));
        if (!wallHit) continue;
        const maxR = dist(hubPt, wallHit);
        // Мягкая органическая асимметрия (как этапы исторического роста стен, а не циркуль!)
        const wobble = 1.0 + 0.055 * Math.sin(a * 3 + phaseA + rIdx) + rng.range(-0.025, 0.025);
        const r = clamp(maxR * f * wobble, (plazas[0]?.radius ?? 6) + 12.5, maxR - 6.5);
        pts.push(add(hubPt, scale(dir, r)));
      }
      if (pts.length >= 6) {
        const smoothRing = smoothPolyChaikin(ensurePositiveWinding(pts), 2, 0.22);
        ringPolys.push(smoothRing);
        pushClippedPolyline(
          rIdx === 0 ? 'main' : 'street',
          rIdx === 0 ? streetW * 1.15 : streetW,
          [...smoothRing, smoothRing[0]],
          false
        );
      }
    }

    // Дополнительные радиальные лучи ТОЛЬКО в широких пустых секторах (чтобы не дробить центр на узкие дольки!)
    const desiredSpokes = clamp(Math.round(5 + config.streetDensity * 4), 5, 9);
    const gateAngles = entries.map((e) => angleOf(sub(e.gate, hubPt)));

    for (let i = 0; i < desiredSpokes; i++) {
      const a = (i / desiredSpokes) * Math.PI * 2 + rng.range(-0.1, 0.1);
      // Проверяем, что рядом нет луча от ворот
      const tooCloseGate = gateAngles.some((ga) => {
        const diff = Math.abs(Math.atan2(Math.sin(a - ga), Math.cos(a - ga)));
        return diff < 0.42;
      });
      if (tooCloseGate) continue;

      const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
      const wallHit = rayHitPoly(hubPt, dir, wallInnerPoly, Math.max(W, H));
      if (!wallHit) continue;

      // Половина вторичных лучей стартует ОТ ПЕРВОГО КОЛЬЦА (а не из центра!),
      // чтобы центральное кольцо оставалось просторным и богатым, как в реальной Европе!
      const startFromRing = i % 2 === 1 && ringPolys.length > 0;
      const startPt = startFromRing
        ? rayHitPoly(hubPt, dir, ringPolys[0], Math.max(W, H)) ?? hubPt
        : hubPt;
      const endPt = add(wallHit, scale(dir, -1.8));
      if (dist(startPt, endPt) < 12) continue;

      pushClippedPolyline('street', streetW, [startPt, endPt], true);
    }
  } else if (config.layout === 'desire_paths') {
    // === 4. ПРОТОПТАННЫЕ ТРОПЫ (A* + РЕЛЬЕФ) — БЕЗ ПРЯМЫХ «СПИЦ ИЗ ЦЕНТРА»! ===
    // Сначала строим естественную планарную сетку по всей территории города,
    // и ВСЕ дороги (включая главные от ворот к площади!) прокладываются АГЕНТАМИ A* по холмам!
    const spacing = clamp(21 - config.streetDensity * 6.5 + landmarkBonus * 0.4, 13.5, 23.0);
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

    const hubIdx = addGNode(hubPt, true, 4.0);
    const gateNodeIdxs = entries.map((e) => addGNode(e.inner, true, 4.0));
    const plazaNodeIdxs = plazas.map((pl) => addGNode(pl.center, true, 4.0));
    for (const c of citadels) {
      addGNode(add(c.gate.pos, scale(c.gate.normal, 3.2)), true, 4.0);
    }

    // Органичный Poisson-диск по всему городу (обходит замки, но пересекает реку в местах переправ)
    for (let att = 0; att < 560; att++) {
      const pt: Vec2 = { x: rng.range(b.minX, b.maxX), y: rng.range(b.minY, b.maxY) };
      if (!pointInPoly(pt, streetDomain)) continue;
      if (isInWater(pt, river, sea)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
      addGNode(pt, false, spacing * 0.82);
    }

    const N = nodes.length;
    interface ERec {
      u: number;
      v: number;
      len: number;
      slope: number;
      waterPenalty: number;
      traffic: number;
    }
    const edges: ERec[] = [];
    const adj: number[][] = Array.from({ length: N }, () => []);
    const pairs: { u: number; v: number; d: number }[] = [];
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const d = dist(nodes[i], nodes[j]);
        if (d <= spacing * 2.15) pairs.push({ u: i, v: j, d });
      }
    }
    pairs.sort((a, bP) => a.d - bP.d);

    for (const cp of pairs) {
      if (adj[cp.u].length >= 4 && adj[cp.v].length >= 4) continue;
      const pA = nodes[cp.u];
      const pB = nodes[cp.v];
      if (sea && (pointInPoly(mid(pA, pB), sea.waterPoly) || pointInPoly(pA, sea.waterPoly))) {
        continue;
      }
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

      const crossesRiv = segmentCrossesWater(pA, pB, river, null);
      const dE = Math.abs(sampleElevation(heightMap, pB) - sampleElevation(heightMap, pA));
      const idx = edges.length;
      edges.push({
        u: cp.u,
        v: cp.v,
        len: cp.d,
        slope: dE * (22 * Math.max(0.25, config.hillStrength)),
        waterPenalty: crossesRiv ? 18.0 : 0,
        traffic: 0,
      });
      adj[cp.u].push(idx);
      adj[cp.v].push(idx);
    }

    const runAgent = (s: number, g: number, wgt: number) => {
      if (s === g) return;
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
          const wear = 1.0 / (1.0 + e.traffic * 0.55);
          const cost = (e.len + e.slope + e.waterPenalty) * (0.28 + 0.72 * wear);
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

    // Главный поток: ворота <-> главная площадь, ворота <-> ворота, площади <-> ворота
    for (const gIdx of gateNodeIdxs) {
      runAgent(gIdx, hubIdx, 3.5);
    }
    for (let i = 0; i < gateNodeIdxs.length; i++) {
      for (let j = i + 1; j < gateNodeIdxs.length; j++) {
        runAgent(gateNodeIdxs[i], gateNodeIdxs[j], 2.5);
      }
    }
    for (const pIdx of plazaNodeIdxs) {
      runAgent(pIdx, hubIdx, 2.5);
    }
    // Вторичные жилые маршруты между случайными узлами по всему городу -> органичные улочки без спиц!
    const localTrips = Math.round(28 + config.streetDensity * 38);
    for (let k = 0; k < localTrips; k++) {
      const a = rng.int(0, N - 1);
      const bI = k % 3 === 0 ? rng.pick(majorIdx) ?? rng.int(0, N - 1) : rng.int(0, N - 1);
      runAgent(a, bI, 1.0);
    }

    // Обрезаем пустые тупиковые огрызки (степень вершины < 2 и не ключевой узел)
    const activeEdges = edges.map((e) => e.traffic >= 0.9);
    let dpPruned = true;
    while (dpPruned) {
      dpPruned = false;
      const deg = new Int32Array(N);
      for (let i = 0; i < edges.length; i++) {
        if (!activeEdges[i]) continue;
        deg[edges[i].u]++;
        deg[edges[i].v]++;
      }
      for (let i = 0; i < edges.length; i++) {
        if (!activeEdges[i]) continue;
        const uLeaf = deg[edges[i].u] < 2 && !majorIdx.includes(edges[i].u);
        const vLeaf = deg[edges[i].v] < 2 && !majorIdx.includes(edges[i].v);
        if (uLeaf || vLeaf) {
          activeEdges[i] = false;
          dpPruned = true;
        }
      }
    }

    for (let i = 0; i < edges.length; i++) {
      if (!activeEdges[i]) continue;
      const e = edges[i];
      const tier: Road['tier'] = e.traffic >= 6.0 ? 'main' : e.traffic >= 2.0 ? 'street' : 'alley';
      const w = tier === 'main' ? mainW : tier === 'street' ? streetW : alleyW;
      const pA = nodes[e.u];
      const pB = nodes[e.v];
      const pts =
        config.roadCurviness > 0.08 && e.len > 8
          ? [
              pA,
              add(
                mid(pA, pB),
                scale(perp(norm(sub(pB, pA))), rng.range(-1.1, 1.1) * config.roadCurviness)
              ),
              pB,
            ]
          : [pA, pB];
      pushRoad(tier, w, pts, pts.length > 2, true);
    }
  } else if (config.layout === 'voronoi') {
    // === 5. ВОРОНОЙ: главные тракты идут ПО РЁБРАМ Вороного (без косых перерезаний кварталов!) ===
    const spacing = clamp(25 - config.streetDensity * 8.5 + landmarkBonus, 16.0, 29.0);
    const landZones = getDryDomains(streetDomain);

    for (const dom of landZones) {
      if (polyArea(dom) < 150) continue;
      const b = polyBounds(dom);
      const seeds: Vec2[] = [];
      for (let att = 0; att < 440; att++) {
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

      const verts: Vec2[] = [];
      const findV = (p: Vec2): number => {
        for (let i = 0; i < verts.length; i++) {
          if (dist(verts[i], p) < 0.85) return i;
        }
        verts.push(p);
        return verts.length - 1;
      };

      const vEdges: { u: number; v: number; isMain: boolean }[] = [];
      const adj: number[][] = [];
      const seen = new Set<string>();

      for (const cell of cells) {
        if (cell.length < 3) continue;
        for (const [a, bPt] of polyEdges(cell)) {
          if (dist(a, bPt) < 2.2) continue;
          const m = mid(a, bPt);
          if (polyEdges(dom).some(([d1, d2]) => pointToSegmentDist(m, d1, d2) < 0.85)) continue;

          const u = findV(a);
          const v = findV(bPt);
          if (u === v) continue;
          const key = u < v ? `${u}|${v}` : `${v}|${u}`;
          if (seen.has(key)) continue;
          seen.add(key);
          while (adj.length < verts.length) adj.push([]);
          const idx = vEdges.length;
          vEdges.push({ u, v, isMain: false });
          adj[u].push(idx);
          adj[v].push(idx);
        }
      }

      // Помечаем кратчайшие пути по рёбрам Вороного между воротами и площадями как главные дороги
      const nearestV = (pt: Vec2): number => {
        let best = -1;
        let bd = Infinity;
        for (let i = 0; i < verts.length; i++) {
          const d = dist(verts[i], pt);
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
        return best;
      };

      const expDom = offsetPoly(dom, -4.5);
      const targets = [
        ...entries.map((e) => e.inner),
        ...plazas.map((p) => p.center),
      ]
        .filter((p) => pointInPoly(p, expDom.length >= 3 ? expDom : dom))
        .map(nearestV)
        .filter((i) => i >= 0);

      for (let i = 0; i < targets.length; i++) {
        for (let j = i + 1; j < targets.length; j++) {
          const s = targets[i];
          const g = targets[j];
          const Nv = verts.length;
          const dArr = new Float32Array(Nv).fill(1e9);
          const pE = new Int32Array(Nv).fill(-1);
          const vis = new Uint8Array(Nv);
          dArr[s] = 0;
          for (let it = 0; it < Nv; it++) {
            let u = -1;
            let best = 1e9;
            for (let k = 0; k < Nv; k++) {
              if (!vis[k] && dArr[k] < best) {
                best = dArr[k];
                u = k;
              }
            }
            if (u === -1 || u === g) break;
            vis[u] = 1;
            for (const eIdx of adj[u] ?? []) {
              const e = vEdges[eIdx];
              const v = e.u === u ? e.v : e.u;
              const w = dist(verts[u], verts[v]) * (e.isMain ? 0.52 : 1.0);
              if (dArr[u] + w < dArr[v]) {
                dArr[v] = dArr[u] + w;
                pE[v] = eIdx;
              }
            }
          }
          let cur = g;
          let guard = 0;
          while (cur !== s && guard++ < Nv) {
            const eIdx = pE[cur];
            if (eIdx < 0) break;
            vEdges[eIdx].isMain = true;
            cur = vEdges[eIdx].u === cur ? vEdges[eIdx].v : vEdges[eIdx].u;
          }
        }
      }

      for (const e of vEdges) {
        pushRoad(e.isMain ? 'main' : 'street', e.isMain ? mainW : streetW, [verts[e.u], verts[e.v]], false, false);
      }
    }

    // Пристыковываем ворота и площади к ближайшей дороге Вороного (и перекидываем мост между берегами)
    for (const pt of [...entries.map((e) => e.inner), ...plazas.map((p) => p.center)]) {
      let best: Vec2 | null = null;
      let bd = 24;
      for (const r of roads) {
        if (dist(pt, r.points[0]) < 1.5 || dist(pt, r.points[r.points.length - 1]) < 1.5) continue;
        const hit = nearestOnPolyline(pt, r.points);
        if (hit.dist > 0.7 && hit.dist < bd && !segmentCrossesAnyPoly(pt, hit.point, citKeepOuts)) {
          bd = hit.dist;
          best = hit.point;
        }
      }
      if (best) pushRoad('main', mainW * 0.92, [pt, best], false, true);
    }
    for (let i = 1; i < plazas.length; i++) {
      const route = buildStyledAxis(plazas[i].center, hubPt, 0.15, citadels, rng);
      pushRoad('main', mainW * 0.92, route, true, true);
    }
  } else {
    // === 6 & 7. ОРГАНИЧЕСКАЯ (Т-перекрёстки) И ХАОТИЧНАЯ (лабиринт с кривыми улочками и тупиками) ===
    const isChaotic = config.layout === 'chaotic';
    const axisCurv = isChaotic
      ? clamp(config.roadCurviness * 1.15 + 0.18, 0.25, 1.0)
      : config.roadCurviness * 0.65;

    for (const ent of entries) {
      const route = buildStyledAxis(ent.inner, hubPt, axisCurv, citadels, rng);
      pushRoad('main', mainW, route, true, true);
    }
    for (let i = 1; i < plazas.length; i++) {
      const route = buildStyledAxis(plazas[i].center, hubPt, axisCurv * 0.7, citadels, rng);
      pushRoad('main', mainW * 0.92, route, true, true);
    }

    const seedRoads = roads.filter((r) => r.tier === 'main').slice();
    const branchStep = clamp(
      (isChaotic ? 14 : 18) - config.streetDensity * 5.5 + landmarkBonus * 0.5,
      11.5,
      22
    );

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
      const maxSteps = Math.ceil((isChaotic ? 36 : 54) / stepD);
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

      const subStep = isChaotic ? 12.5 : 17.5;
      if (segLen > subStep * 1.4 && depth < (isChaotic ? 2 : 1)) {
        const subCount = Math.min(3, Math.floor(segLen / subStep));
        for (let k = 1; k <= subCount; k++) {
          const frac = k / (subCount + 1);
          const sp = lerp(origin, endPt, frac);
          const side = (k + depth) % 2 === 0 ? 1 : -1;
          const jitterAng = isChaotic ? rng.range(-0.42, 0.42) : rng.range(-0.1, 0.1);
          const bDir = rotate(scale(perp(dir), side), jitterAng);
          castBranch(
            sp,
            bDir,
            depth >= 1 ? alleyW : streetW * 0.92,
            depth >= 1 ? 'alley' : 'street',
            depth + 1
          );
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
          if (!isChaotic && (i % 2 === 0 ? side === 1 : side === -1) && rng.chance(0.55)) {
            continue;
          }
          const jitterAng = isChaotic ? rng.range(-0.45, 0.45) : rng.range(-0.1, 0.1);
          const bDir = rotate(scale(perp(tang), side), jitterAng);
          castBranch(pt, bDir, streetW, 'street', 0);
        }
      }
    }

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

  // --- ПОДКЛЮЧЕНИЕ ВОРОТ КАЖДОГО ЗАМКА И МОСТОВ ЧЕРЕЗ КРУПНЫЕ ОСТРОВА ---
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

  // --- ГАРАНТИЯ: НИ ОДНА ПЛОЩАДЬ НЕ МОЖЕТ БЫТЬ ТУПИКОМ (минимум 2 разнонаправленных выезда!) ---
  for (const pl of plazas) {
    const exitAngles: number[] = [];
    const probeR = pl.radius + 3.2;

    for (const r of roads) {
      const hit = nearestOnPolyline(pl.center, r.points);
      if (hit.dist > pl.radius + 2.5) continue;
      // Собираем направления выходов дороги за периметр площади
      for (const pt of r.points) {
        const d = dist(pt, pl.center);
        if (d >= pl.radius * 0.85 && d <= probeR + 2.5) {
          const ang = angleOf(sub(pt, pl.center));
          if (
            !exitAngles.some(
              (ea) => Math.abs(Math.atan2(Math.sin(ang - ea), Math.cos(ang - ea))) < 0.75
            )
          ) {
            exitAngles.push(ang);
          }
        }
      }
    }

    // Если у площади < 2 полноценных сквозных выходов — прокладываем чистый сквозной выход
    // в противоположную сторону до ближайшей другой дороги (или ворот)!
    if (exitAngles.length < 2) {
      const awayAng = exitAngles.length === 1 ? exitAngles[0] + Math.PI : 0;
      const awayDir: Vec2 = { x: Math.cos(awayAng), y: Math.sin(awayAng) };

      let bestTarget: Vec2 | null = null;
      let bestScore = Infinity;

      for (const r of roads) {
        if (nearestOnPolyline(pl.center, r.points).dist < pl.radius + 2.0) continue;
        for (let i = 0; i < r.points.length; i += 2) {
          const cand = r.points[i];
          if (!pointInPoly(cand, wallInnerPoly)) continue;
          const d = dist(pl.center, cand);
          if (d < pl.radius + 6.0 || d > 52) continue;
          const dirTo = norm(sub(cand, pl.center));
          const align = dot(dirTo, awayDir);
          if (align < -0.1) continue;
          if (segmentCrossesAnyPoly(pl.center, cand, citKeepOuts)) continue;
          const crossWater = segmentCrossesWater(pl.center, cand, river, sea);
          const score = d - align * 12 + (crossWater ? 26 : 0);
          if (score < bestScore) {
            bestScore = score;
            bestTarget = cand;
          }
        }
      }

      if (bestTarget) {
        pushRoad('street', streetW * 1.06, [pl.center, bestTarget], false, true);
      } else {
        // Запасной вариант: до ближайших ворот в противоположном секторе
        const farEntry = entries
          .slice()
          .sort((a, b) => dot(norm(sub(b.inner, pl.center)), awayDir) - dot(norm(sub(a.inner, pl.center)), awayDir))[0];
        if (farEntry && !segmentCrossesAnyPoly(pl.center, farEntry.inner, citKeepOuts)) {
          pushRoad('street', streetW * 1.06, [pl.center, farEntry.inner], false, true);
        }
      }
    }
  }

  // --- СТРОГАЯ ЛОГИКА МОСТОВ:
  // Шаг 1: Сначала строим РОВНО по 1 мосту на каждое фактическое пересечение дороги с рекой!
  let riverBridges = buildExactBridgesFromRoads(roads, river, sea);

  // Шаг 2: ТОЛЬКО если ползунок `maxBridges` допускает дополнительные переправы —
  // добавляем связующие мосты через крупные необслуживаемые острова!
  if (river && config.riverMode !== 'edge' && riverBridges.length < config.maxBridges) {
    for (const isl of river.islandPolys) {
      if (riverBridges.length >= config.maxBridges) break;
      if (polyArea(isl) < 42) continue;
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
        riverBridges = buildExactBridgesFromRoads(roads, river, sea);
      }
    }
  }

  const junctionDisks = roadNodes
    .filter((n) => n.kind !== 'plaza')
    .map((n) => circlePoly(n.pos, n.radius, 10));

  const pavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...roads.map((r) => r.polygon),
  ]);

  void innerWall;
  void lerpNum;

  return {
    roadNodes,
    roads,
    pavedSurface,
    junctionDisks,
    riverBridges,
  };
}
