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
  mid,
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

function isInWater(pt: Vec2, river: RiverData | null): boolean {
  if (!river) return false;
  return river.waterPolys.some((wp) => pointInPoly(pt, wp));
}

function segmentCrossesWater(a: Vec2, b: Vec2, river: RiverData | null): boolean {
  if (!river) return false;
  const len = dist(a, b);
  const steps = Math.max(3, Math.ceil(len / 1.0));
  for (let i = 0; i <= steps; i++) {
    if (isInWater(lerp(a, b, i / steps), river)) return true;
  }
  return false;
}

function segmentCrossesPoly(a: Vec2, b: Vec2, poly: Polygon): boolean {
  if (poly.length < 3) return false;
  const steps = Math.max(3, Math.ceil(dist(a, b) / 1.5));
  for (let i = 1; i < steps; i++) {
    if (pointInPoly(lerp(a, b, i / steps), poly)) return true;
  }
  return false;
}

function pushAroundObstacles(
  pt: Vec2,
  avoidPlazas: Plaza[],
  citadelKeepOut: Polygon,
  fallbackNormal: Vec2
): Vec2 {
  let out = pt;
  for (const pl of avoidPlazas) {
    const dp = dist(out, pl.center);
    const minC = pl.radius + 2.4;
    if (dp < minC) {
      const push = dp > 0.01 ? norm(sub(out, pl.center)) : fallbackNormal;
      out = add(pl.center, scale(push, minC));
    }
  }
  if (citadelKeepOut.length >= 3 && pointInPoly(out, citadelKeepOut)) {
    const cc = polyCentroid(citadelKeepOut);
    const bnd = polyBounds(citadelKeepOut);
    const rad = Math.hypot(bnd.w, bnd.h) * 0.54 + 1.8;
    out = add(cc, scale(norm(sub(out, cc)), rad));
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
  if (d < 4.5 || curviness < 0.03) return [a, b];

  const dir = norm(sub(b, a));
  const n = perp(dir);
  const segs = d > 36 ? 2 : 1;
  const maxOff = Math.min(d * 0.11, 5.2) * curviness;
  const sign = rng.chance(0.5) ? 1 : -1;

  const ctrl: Vec2[] = [a];
  for (let i = 1; i <= segs; i++) {
    const t = i / (segs + 1);
    const wave = segs === 2 ? (i === 1 ? 1 : -0.65) * sign : sign;
    let pt = add(lerp(a, b, t), scale(n, wave * maxOff * rng.range(0.4, 0.92)));
    pt = pushAroundObstacles(pt, avoidPlazas, citadelKeepOut, n);
    ctrl.push(pt);
  }
  ctrl.push(b);
  return ctrl;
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

/**
 * Прослеживает каждую дорогу с шагом 0.45 клетки и ставит ТОЧНЫЕ мосты
 * строго от реальной точки входа в воду до реальной точки выхода из воды!
 * Это полностью исключает висящие/оборванные в воде мосты.
 */
function buildExactBridgesFromRoads(
  roads: Road[],
  river: RiverData | null
): Bridge[] {
  if (!river) return [];
  const bridges: Bridge[] = [];

  // Сначала главные дороги, затем улицы и переулки
  const sorted = [
    ...roads.filter((r) => r.tier === 'main'),
    ...roads.filter((r) => r.tier === 'street'),
    ...roads.filter((r) => r.tier === 'alley'),
  ];

  for (const r of sorted) {
    const dense = resamplePolyline(r.points, 0.45);
    if (dense.length < 3) continue;

    let inSpan = false;
    let startIdx = 0;

    for (let i = 0; i < dense.length; i++) {
      const wet = isInWater(dense[i], river);
      if (wet && !inSpan) {
        inSpan = true;
        startIdx = Math.max(0, i - 1);
      } else if (!wet && inSpan) {
        inSpan = false;
        const endIdx = i;
        const pStart = dense[startIdx];
        const pEnd = dense[endIdx];
        const spanLen = dist(pStart, pEnd);

        // Валидный переход с одного сухого берега на другой
        if (spanLen >= 1.4 && spanLen <= 26) {
          const c = mid(pStart, pEnd);
          if (!bridges.some((ex) => dist(ex.center, c) < 4.5)) {
            const ang = angleOf(sub(pEnd, pStart));
            const totalLen = spanLen + 1.8; // устои по 0.9 клетки на оба берега
            const wid = Math.max(1.8, r.width * 0.98);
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
  const innerSafe = offsetPoly(wallInnerPoly, 5.0);
  const safeCity = innerSafe.length >= 3 ? innerSafe : wallInnerPoly;
  const citadelKeepOut = citadel ? offsetPoly(citadel.outerPoly, -1.5) : [];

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
    allowWater = false
  ): Road | null => {
    const sampled = smooth
      ? resamplePolyline(sampleCatmullRom(rawCtrl, 10), 1.35)
      : resamplePolyline(rawCtrl, 1.35);
    if (sampled.length < 2 || polylineLength(sampled) < 2.0) return null;

    if (river && !allowWater) {
      for (const p of sampled) {
        if (isInWater(p, river)) return null;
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

  for (const pl of plazas) {
    addNode(pl.center, 'plaza', pl.radius);
  }

  // --- 1. ПЕРПЕНДИКУЛЯРНЫЕ ПЕРЕПРАВЫ (МОСТЫ) ЧЕРЕЗ РЕКУ ---
  // Сначала проектируем 1–3 чистые переправы поперёк реки; все магистрали будут сходиться к ним!
  interface Crossing {
    bankA: Vec2;
    bankB: Vec2;
    midPt: Vec2;
  }
  const crossings: Crossing[] = [];

  if (river && config.riverMode !== 'edge' && config.maxBridges > 0) {
    const mainBr = river.branches[0];
    const desiredCrossings = clamp(
      config.riverMode === 'island' ? Math.min(2, Math.ceil(config.maxBridges / 2)) : Math.min(3, config.maxBridges),
      1,
      3
    );

    // Ищем точки на главном русле строго внутри города (с отступом от стен и цитадели)
    const insideIndices: number[] = [];
    for (let i = 3; i < mainBr.centerline.length - 3; i++) {
      const p = mainBr.centerline[i];
      if (!pointInPoly(p, safeCity)) continue;
      if (citadelKeepOut.length >= 3 && dist(p, polyCentroid(citadelKeepOut)) < 12) continue;
      insideIndices.push(i);
    }

    if (insideIndices.length > 0) {
      for (let cIdx = 0; cIdx < desiredCrossings; cIdx++) {
        const frac = (cIdx + 1) / (desiredCrossings + 1);
        const targetPosIdx = insideIndices[Math.floor(frac * (insideIndices.length - 1))];
        const centerPt = mainBr.centerline[targetPosIdx];
        const prev = mainBr.centerline[Math.max(0, targetPosIdx - 2)];
        const next = mainBr.centerline[Math.min(mainBr.centerline.length - 1, targetPosIdx + 2)];
        const rivDir = norm(sub(next, prev));
        const crossDir = perp(rivDir); // СТРОГО 90° к течению реки!

        // Шагаем в обе стороны от центра, пока не выйдем на твёрдый берег (через остров/оба рукава!)
        const findDryBank = (dir: Vec2): Vec2 | null => {
          let seenWater = false;
          let dryStreak = 0;
          let lastDry: Vec2 | null = null;
          for (let d = 0.5; d <= 36; d += 0.6) {
            const pt = add(centerPt, scale(dir, d));
            if (!pointInPoly(pt, wallInnerPoly)) break;
            const wet = isInWater(pt, river);
            if (wet) {
              seenWater = true;
              dryStreak = 0;
            } else {
              dryStreak++;
              lastDry = pt;
              // В режиме island перешагиваем остров, если второй рукав ещё впереди
              if (seenWater && dryStreak >= 4) {
                const probeAhead = add(pt, scale(dir, 5.5));
                if (config.riverMode === 'island' && isInWater(probeAhead, river)) {
                  continue;
                }
                // Дополнительно отступаем 1.4 клетки вглубь берега
                const bankPt = add(pt, scale(dir, 1.4));
                return pointInPoly(bankPt, wallInnerPoly) ? bankPt : lastDry;
              }
            }
          }
          return lastDry;
        };

        const bankA = findDryBank(crossDir);
        const bankB = findDryBank(scale(crossDir, -1));
        if (!bankA || !bankB) continue;
        if (dist(bankA, bankB) < 4 || dist(bankA, bankB) > 46) continue;
        if (citadelKeepOut.length >= 3 && segmentCrossesPoly(bankA, bankB, citadel!.innerPoly)) continue;
        if (crossings.some((ex) => dist(ex.midPt, mid(bankA, bankB)) < 15)) continue;

        crossings.push({ bankA, bankB, midPt: mid(bankA, bankB) });
        pushPolylineRoad('main', mainW, [bankA, bankB], false, true);
      }
    }
  }

  // --- 2. НАБЕРЕЖНЫЕ УЛИЦЫ ВДОЛЬ БЕРЕГОВ РЕКИ (внутри стен) ---
  const embankmentNodes: Vec2[] = [];
  if (river && config.riverMode !== 'edge') {
    for (const br of river.branches) {
      for (const side of [-1, 1]) {
        let chain: Vec2[] = [];
        const flushChain = () => {
          if (chain.length >= 4 && polylineLength(chain) >= 10) {
            const r = pushPolylineRoad('street', streetW, chain, false, false);
            if (r) {
              embankmentNodes.push(r.points[0], r.points[Math.floor(r.points.length / 2)], r.points[r.points.length - 1]);
            }
          }
          chain = [];
        };

        for (let i = 0; i < br.centerline.length; i++) {
          const p = br.centerline[i];
          const prev = br.centerline[Math.max(0, i - 1)];
          const next = br.centerline[Math.min(br.centerline.length - 1, i + 1)];
          const n = perp(norm(sub(next, prev)));
          const localW = br.widths[i] ?? config.riverWidth;
          // Идём аккуратно за кромкой каменной набережной
          const pt = add(p, scale(n, side * (localW * 0.5 + 2.3)));

          const ok =
            pointInPoly(pt, safeCity) &&
            !isInWater(pt, river) &&
            !river.waterPolys.some((wp) => pointInPoly(add(pt, scale(n, -side * 0.9)), wp)) &&
            !(citadelKeepOut.length >= 3 && pointInPoly(pt, citadelKeepOut)) &&
            !(river.islandPolys.some((isl) => pointInPoly(pt, isl)));

          if (ok) {
            chain.push(pt);
          } else {
            flushChain();
          }
        }
        flushChain();
      }
    }
  }

  // --- 3. КОЛЬЦЕВАЯ ДОРОГА ВДОЛЬ СТЕНЫ (делится на береговые дуги, не едет в воду!) ---
  const wallBandDepth = clamp(config.minHouseSize * 1.45, 7.0, 9.8);
  const outerRingPoly = simplifyPoly(offsetPoly(wallInnerPoly, wallBandDepth), 0.35);

  const addRingAlongPoly = (ringPoly: Polygon, width: number, tier: Road['tier']) => {
    if (ringPoly.length < 3 || polyArea(ringPoly) < 95) return;
    const rawLoop = resamplePolyline([...ringPoly, ringPoly[0]], 2.0);
    if (rawLoop.length < 4) return;

    const citSafe = citadel ? offsetPoly(citadel.outerPoly, -2.2) : [];
    const adjusted: Vec2[] = rawLoop.map((p) => {
      if (citSafe.length >= 3 && pointInPoly(p, citSafe)) {
        const hit = nearestOnPolyline(p, [...citSafe, citSafe[0]]);
        if (pointInPoly(hit.point, wallInnerPoly)) return hit.point;
      }
      return p;
    });

    // Разрываем кольцо на чистых сухих участках (не плодим лишние кривые мосты у самой стены!)
    let seg: Vec2[] = [];
    const flush = () => {
      if (seg.length >= 3 && polylineLength(seg) >= 7) {
        // Пристыковываем концы сегмента к ближайшей набережной/дороге, чтобы не было тупика!
        const startPt = seg[0];
        const endPt = seg[seg.length - 1];
        const snapEnd = (pt: Vec2): Vec2 => {
          let best = pt;
          let bestD = 9.0;
          for (const r of roads) {
            const hit = nearestOnPolyline(pt, r.points);
            if (hit.dist < bestD && !segmentCrossesWater(pt, hit.point, river)) {
              bestD = hit.dist;
              best = hit.point;
            }
          }
          return best;
        };
        const fullSeg = [snapEnd(startPt), ...seg, snapEnd(endPt)];
        pushPolylineRoad(tier, width, fullSeg, false, false);
      }
      seg = [];
    };

    for (const p of adjusted) {
      const wet =
        isInWater(p, river) ||
        (river ? river.bankPolys.some((bp) => pointInPoly(p, bp)) : false);
      if (wet) {
        flush();
      } else {
        seg.push(p);
      }
    }
    flush();
  };

  if (config.hasRingRoad) {
    addRingAlongPoly(outerRingPoly, streetW * 1.04, 'street');
  }

  // --- 4. ГЛАВНЫЕ МАГИСТРАЛИ ОТ ВОРОТ (строго к целям на СВОЁМ берегу, без резки реки!) ---
  const effCurv =
    config.layout === 'grid'
      ? config.roadCurviness * 0.2
      : config.layout === 'chaotic'
        ? clamp(config.roadCurviness * 1.2 + 0.15, 0.2, 1.0)
        : config.roadCurviness;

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

  // Собираем сухопутные цели (площади + береговые концы мостов + набережные)
  const landHubs: Vec2[] = [
    ...plazas.map((p) => p.center),
    ...crossings.flatMap((c) => [c.bankA, c.bankB]),
    ...embankmentNodes,
  ];
  if (landHubs.length === 0) landHubs.push(cityCenter);

  const findBestSameBankTarget = (origin: Vec2, preferPlazas = true): Vec2 => {
    // 1) Предпочитаем площадь на том же берегу (путь не пересекает воду)
    if (preferPlazas) {
      let bestPl: Vec2 | null = null;
      let bestD = Infinity;
      for (const pl of plazas) {
        if (segmentCrossesWater(origin, pl.center, river)) continue;
        const d = dist(origin, pl.center);
        if (d < bestD) {
          bestD = d;
          bestPl = pl.center;
        }
      }
      if (bestPl) return bestPl;
    }
    // 2) Береговой выход ближайшего перпендикулярного моста на этом же берегу
    let bestHub: Vec2 | null = null;
    let bestHD = Infinity;
    for (const h of landHubs) {
      if (dist(origin, h) < 2) continue;
      if (segmentCrossesWater(origin, h, river)) continue;
      const d = dist(origin, h);
      if (d < bestHD) {
        bestHD = d;
        bestHub = h;
      }
    }
    if (bestHub) return bestHub;
    // 3) Фолбэк (если река отделяет крайний угол) — ближайший мост/площадь
    return landHubs.slice().sort((a, b) => dist(origin, a) - dist(origin, b))[0];
  };

  for (const ent of entries) {
    const target = findBestSameBankTarget(ent.inner, true);
    const avoid = plazas.filter((p) => dist(p.center, target) > 1);
    const innerCtrl = buildSmoothCurve(ent.inner, target, effCurv, avoid, citadelKeepOut, rng);
    const allowW =
      config.riverMode === 'edge' || segmentCrossesWater(ent.outer, target, river);
    pushPolylineRoad('main', mainW, [ent.outer, ent.gate, ...innerCtrl], true, allowW);
  }

  // Связываем каждую площадь с ближайшим мостом на её берегу (чтобы город был единым целым!)
  for (const pl of plazas) {
    let bestBank: Vec2 | null = null;
    let bestD = Infinity;
    for (const c of crossings) {
      for (const bPt of [c.bankA, c.bankB]) {
        if (segmentCrossesWater(pl.center, bPt, river)) continue;
        const d = dist(pl.center, bPt);
        if (d < bestD) {
          bestD = d;
          bestBank = bPt;
        }
      }
    }
    if (bestBank && bestD > pl.radius + 1.5) {
      const avoid = plazas.filter((p) => p !== pl);
      const ctrl = buildSmoothCurve(pl.center, bestBank, effCurv * 0.75, avoid, citadelKeepOut, rng);
      pushPolylineRoad('main', mainW * 0.94, ctrl, true, false);
    }
  }

  // Если две площади на одном берегу — соединяем их магистралью
  if (plazas.length >= 2) {
    for (let i = 0; i < plazas.length - 1; i++) {
      const pA = plazas[i].center;
      const pB = plazas[i + 1].center;
      if (segmentCrossesWater(pA, pB, river)) continue;
      const avoid = plazas.filter((_, idx) => idx !== i && idx !== i + 1);
      const ctrl = buildSmoothCurve(pA, pB, effCurv * 0.8, avoid, citadelKeepOut, rng);
      pushPolylineRoad('main', mainW * 0.92, ctrl, true, false);
    }
  }

  // Подъезд к воротам цитадели
  if (citadel) {
    const gPos = citadel.gate.pos;
    const approach = add(gPos, scale(citadel.gate.normal, 2.8));
    let targetPt = findBestSameBankTarget(approach, true);
    let bestD = dist(approach, targetPt);
    for (const r of roads) {
      const hit = nearestOnPolyline(approach, r.points);
      if (hit.dist < bestD && !segmentCrossesWater(approach, hit.point, river)) {
        bestD = hit.dist;
        targetPt = hit.point;
      }
    }
    pushPolylineRoad('main', Math.max(streetW, mainW * 0.82), [gPos, approach, targetPt], true, false);
  }

  // --- 5. СПЕЦИФИКА СХЕМЫ ПЛАНИРОВКИ (на сухих берегах без заезда в реку) ---
  if (config.layout === 'radial') {
    const innerRingPoly = simplifyPoly(
      offsetPoly(wallInnerPoly, Math.min(bounds.w, bounds.h) * 0.28),
      0.35
    );
    if (innerRingPoly.length >= 3 && polyArea(innerRingPoly) > 250) {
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
      if (chord && dist(chord[0], chord[1]) > 14 && !segmentCrossesWater(chord[0], chord[1], river)) {
        const ctrl = buildSmoothCurve(chord[0], chord[1], effCurv * 0.35, plazas, citadelKeepOut, rng);
        pushPolylineRoad('street', streetW, ctrl, true, false);
      }
    }
  } else if (config.layout === 'grid') {
    const clipZone =
      config.hasRingRoad && outerRingPoly.length >= 3 ? outerRingPoly : wallInnerPoly;
    const landZones = river ? diffPolys([clipZone], river.bankPolys) : [clipZone];
    const step = clamp(21 - config.streetDensity * 8, 12.5, 21);

    for (const lz of landZones) {
      if (polyArea(lz) < 120) continue;
      const cb = polyBounds(lz);
      for (let x = cb.minX + step * 0.7; x < cb.maxX - step * 0.4; x += step) {
        const chord = sliceLineThroughPoly(lz, { x, y: (cb.minY + cb.maxY) * 0.5 }, { x: 0, y: 1 });
        if (chord && dist(chord[0], chord[1]) > 10) {
          const d = norm(sub(chord[1], chord[0]));
          const pA = add(chord[0], scale(d, -0.6));
          const pB = add(chord[1], scale(d, 0.6));
          pushPolylineRoad('street', streetW, [pA, pB], false, false);
        }
      }
      for (let y = cb.minY + step * 0.7; y < cb.maxY - step * 0.4; y += step) {
        const chord = sliceLineThroughPoly(lz, { x: (cb.minX + cb.maxX) * 0.5, y }, { x: 1, y: 0 });
        if (chord && dist(chord[0], chord[1]) > 10) {
          const d = norm(sub(chord[1], chord[0]));
          const pA = add(chord[0], scale(d, -0.6));
          const pB = add(chord[1], scale(d, 0.6));
          pushPolylineRoad('street', streetW, [pA, pB], false, false);
        }
      }
    }
  }

  // --- 6. РЕКУРСИВНОЕ Т-ДЕЛЕНИЕ КРУПНЫХ КВАРТАЛОВ (строго от улицы до улицы!) ---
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
        ? clamp(350 - config.streetDensity * 180, 145, 350)
        : clamp(460 - config.streetDensity * 220, 190, 460);

  const minCutSpan =
    config.layout === 'grid'
      ? 20
      : config.layout === 'chaotic'
        ? clamp(16 - config.streetDensity * 4, 12.0, 16.5)
        : clamp(19 - config.streetDensity * 4.5, 14.0, 19.5);
  const maxDepth = config.layout === 'grid' ? 1 : config.layout === 'chaotic' ? 4 : 3;

  const subdivideWard = (wardPoly: Polygon, depth: number): void => {
    if (depth >= maxDepth) return;
    const area = polyArea(wardPoly);
    if (area < targetWardArea) return;

    const { center, axis, spanMajor, spanMinor } = computePrincipalAxis(wardPoly);
    if (spanMajor < minCutSpan || spanMinor < 8.5) return;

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
          ? 0.3 + config.roadCurviness * 0.22
          : 0.08 + config.roadCurviness * 0.12;
    cutDir = rotate(cutDir, rng.range(-angleVar, angleVar));

    const shiftRange = config.layout === 'chaotic' ? 0.2 : 0.12;
    const origin = add(center, scale(axis, rng.range(-shiftRange, shiftRange) * spanMajor));

    const chord = sliceLineThroughPoly(wardPoly, origin, cutDir);
    if (!chord || dist(chord[0], chord[1]) < 7.0) return;

    const dir = norm(sub(chord[1], chord[0]));
    const touchesStreet = (pt: Vec2, stepDir: Vec2): boolean => {
      const probe = add(pt, scale(stepDir, 1.4));
      return (
        roads.some((r) => pointInPoly(probe, r.polygon)) ||
        plazas.some((pl) => pointInPoly(probe, pl.polygon))
      );
    };

    if (!touchesStreet(chord[0], scale(dir, -1)) || !touchesStreet(chord[1], dir)) return;

    const isAlley = depth >= 2 || area < targetWardArea * 1.45 || config.layout === 'grid';
    if (isAlley && config.alleyDensity < 0.08 && depth >= 2) return;

    const w = isAlley ? alleyW : streetW;
    const pA = add(chord[0], scale(dir, -0.7));
    const pB = add(chord[1], scale(dir, 0.7));
    const ctrl = buildSmoothCurve(
      pA,
      pB,
      (isAlley ? 0.35 : 0.6) * effCurv,
      plazas,
      citadelKeepOut,
      rng
    );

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

  // --- 7. ТОЧНЫЕ МОСТЫ ОТ БЕРЕГА ДО БЕРЕГА ---
  const riverBridges = buildExactBridgesFromRoads(roads, river);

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
