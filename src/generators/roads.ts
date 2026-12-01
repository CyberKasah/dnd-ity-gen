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
  if (river.islandPolys.some((isl) => pointInPoly(pt, isl))) return false;
  return river.waterPolys.some((wp) => pointInPoly(pt, wp));
}

function segmentCrossesWater(a: Vec2, b: Vec2, river: RiverData | null): boolean {
  if (!river) return false;
  const steps = Math.max(4, Math.ceil(dist(a, b) / 0.9));
  for (let i = 0; i <= steps; i++) {
    if (isInWater(lerp(a, b, i / steps), river)) return true;
  }
  return false;
}

function segmentCrossesPoly(a: Vec2, b: Vec2, poly: Polygon): boolean {
  if (poly.length < 3) return false;
  const steps = Math.max(4, Math.ceil(dist(a, b) / 1.4));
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

/** Строгая плавная кривая (в строгих планировках почти прямая, без лишнего виляния) */
function buildStrictCurve(
  a: Vec2,
  b: Vec2,
  curviness: number,
  avoidPlazas: Plaza[],
  citadelKeepOut: Polygon,
  rng: RNG
): Vec2[] {
  const d = dist(a, b);
  if (d < 6 || curviness < 0.04) return [a, b];

  const dir = norm(sub(b, a));
  const n = perp(dir);
  const maxOff = Math.min(d * 0.075, 3.6) * curviness;
  const sign = rng.chance(0.5) ? 1 : -1;

  let midPt = add(lerp(a, b, 0.5), scale(n, sign * maxOff * rng.range(0.35, 0.85)));
  midPt = pushAroundObstacles(midPt, avoidPlazas, citadelKeepOut, n);
  return [a, midPt, b];
}

/** Строгий Г-образный (ортогональный) маршрут для сетчатой/линейной планировки */
function buildOrthoRoute(
  a: Vec2,
  b: Vec2,
  river: RiverData | null,
  citadelKeepOut: Polygon
): Vec2[] {
  const corner1: Vec2 = { x: b.x, y: a.y };
  const corner2: Vec2 = { x: a.x, y: b.y };

  const ok1 =
    !segmentCrossesWater(a, corner1, river) &&
    !segmentCrossesWater(corner1, b, river) &&
    !(citadelKeepOut.length >= 3 && (segmentCrossesPoly(a, corner1, citadelKeepOut) || segmentCrossesPoly(corner1, b, citadelKeepOut)));
  const ok2 =
    !segmentCrossesWater(a, corner2, river) &&
    !segmentCrossesWater(corner2, b, river) &&
    !(citadelKeepOut.length >= 3 && (segmentCrossesPoly(a, corner2, citadelKeepOut) || segmentCrossesPoly(corner2, b, citadelKeepOut)));

  if (ok1 && !ok2) return [a, corner1, b];
  if (ok2 && !ok1) return [a, corner2, b];
  if (ok1 && ok2) {
    return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? [a, corner1, b] : [a, corner2, b];
  }
  return [a, b];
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
 * Прослеживает каждую дорогу и ставит ТОЧНЫЕ мосты от реальной точки входа в воду до точки выхода.
 */
function buildExactBridgesFromRoads(
  roads: Road[],
  river: RiverData | null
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
      const wet = isInWater(dense[i], river);
      if (wet && !inSpan) {
        inSpan = true;
        startIdx = Math.max(0, i - 1);
      } else if (!wet && inSpan) {
        inSpan = false;
        const pStart = dense[startIdx];
        const pEnd = dense[i];
        const spanLen = dist(pStart, pEnd);

        if (spanLen >= 1.2 && spanLen <= 28) {
          const c = mid(pStart, pEnd);
          if (!bridges.some((ex) => dist(ex.center, c) < 4.0)) {
            const ang = angleOf(sub(pEnd, pStart));
            const totalLen = spanLen + 1.9;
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
  const innerSafe = offsetPoly(wallInnerPoly, 5.2);
  const safeCity = innerSafe.length >= 3 ? innerSafe : wallInnerPoly;
  const citadelKeepOut = citadel ? offsetPoly(citadel.outerPoly, -1.6) : [];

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

  // --- 1. ПЕРПЕНДИКУЛЯРНЫЕ ПЕРЕПРАВЫ (в том числе СКВОЗНЫЕ через остров!) ---
  interface Crossing {
    bankA: Vec2;
    bankB: Vec2;
    midPt: Vec2;
  }
  const crossings: Crossing[] = [];

  if (river && config.riverMode !== 'edge' && config.maxBridges > 0) {
    if (config.riverMode === 'island' && river.islandPolys.length > 0) {
      // Гарантированный сквозной переход через центр острова: левый берег -> мост -> остров -> мост -> правый берег!
      const isl = river.islandPolys[0];
      const { center: islCenter, axis: islAxis } = computePrincipalAxis(isl);
      const crossDir = perp(islAxis); // СТРОГО поперёк острова и обоих рукавов!

      const desiredSpanCount = config.maxBridges >= 4 && polyArea(isl) > 220 ? 2 : 1;
      const offsets = desiredSpanCount === 2 ? [-6.5, 6.5] : [0];

      const islandAxisPts: Vec2[] = [];

      for (const off of offsets) {
        const origin = add(islCenter, scale(islAxis, off));

        // Идём из середины острова наружу в обе стороны: остров -> рукав воды -> твёрдый берег!
        const findOuterBank = (dir: Vec2): Vec2 | null => {
          let leftIsland = false;
          let crossedWater = false;
          for (let d = 0.5; d <= 42; d += 0.5) {
            const pt = add(origin, scale(dir, d));
            if (!pointInPoly(pt, wallInnerPoly)) break;
            const onIsl = pointInPoly(pt, isl);
            const wet = isInWater(pt, river);
            if (!onIsl) leftIsland = true;
            if (leftIsland && wet) crossedWater = true;
            if (crossedWater && !wet && !onIsl) {
              const bankPt = add(pt, scale(dir, 2.2));
              return pointInPoly(bankPt, wallInnerPoly) ? bankPt : pt;
            }
          }
          return null;
        };

        const bankA = findOuterBank(crossDir);
        const bankB = findOuterBank(scale(crossDir, -1));
        if (!bankA || !bankB) continue;
        if (citadelKeepOut.length >= 3 && segmentCrossesPoly(bankA, bankB, citadel!.innerPoly)) continue;

        crossings.push({ bankA, bankB, midPt: origin });
        pushPolylineRoad('main', mainW, [bankA, origin, bankB], false, true);
        islandAxisPts.push(origin);
      }

      // Если на острове 2 моста — соединяем их продольной улицей по острову
      if (islandAxisPts.length === 2) {
        pushPolylineRoad('street', streetW, [islandAxisPts[0], islandAxisPts[1]], false, false);
      }
    } else {
      // Обычная река / слияние: 1–2 перпендикулярных моста строго поперёк главного русла
      const mainBr = river.branches[0];
      const desiredCrossings = clamp(Math.min(2, config.maxBridges), 1, 2);

      const insideIndices: number[] = [];
      for (let i = 4; i < mainBr.centerline.length - 4; i++) {
        const p = mainBr.centerline[i];
        if (!pointInPoly(p, safeCity)) continue;
        if (citadelKeepOut.length >= 3 && dist(p, polyCentroid(citadelKeepOut)) < 12) continue;
        insideIndices.push(i);
      }

      if (insideIndices.length > 0) {
        for (let cIdx = 0; cIdx < desiredCrossings; cIdx++) {
          const frac = (cIdx + 1) / (desiredCrossings + 1);
          const idx = insideIndices[Math.floor(frac * (insideIndices.length - 1))];
          const centerPt = mainBr.centerline[idx];
          const prev = mainBr.centerline[Math.max(0, idx - 2)];
          const next = mainBr.centerline[Math.min(mainBr.centerline.length - 1, idx + 2)];
          const crossDir = perp(norm(sub(next, prev)));

          const findDryBank = (dir: Vec2): Vec2 | null => {
            let seenWater = false;
            for (let d = 0.5; d <= 26; d += 0.5) {
              const pt = add(centerPt, scale(dir, d));
              if (!pointInPoly(pt, wallInnerPoly)) break;
              const wet = isInWater(pt, river);
              if (wet) seenWater = true;
              else if (seenWater) {
                const bankPt = add(pt, scale(dir, 2.2));
                return pointInPoly(bankPt, wallInnerPoly) ? bankPt : pt;
              }
            }
            return null;
          };

          const bankA = findDryBank(crossDir);
          const bankB = findDryBank(scale(crossDir, -1));
          if (!bankA || !bankB) continue;
          if (citadelKeepOut.length >= 3 && segmentCrossesPoly(bankA, bankB, citadel!.innerPoly)) continue;
          if (crossings.some((ex) => dist(ex.midPt, mid(bankA, bankB)) < 16)) continue;

          crossings.push({ bankA, bankB, midPt: mid(bankA, bankB) });
          pushPolylineRoad('main', mainW, [bankA, bankB], false, true);
        }
      }
    }
  }

  // --- 2. КОЛЬЦЕВАЯ ДОРОГА ВДОЛЬ СТЕНЫ (строгий каркас по форме города) ---
  const wallBandDepth = clamp(config.minHouseSize * 1.42, 6.8, 9.6);
  const outerRingPoly = simplifyPoly(offsetPoly(wallInnerPoly, wallBandDepth), 0.35);

  const ringSegments: Vec2[][] = [];

  const buildDryRingSegments = (ringPoly: Polygon): Vec2[][] => {
    if (ringPoly.length < 3 || polyArea(ringPoly) < 95) return [];
    const rawLoop = resamplePolyline([...ringPoly, ringPoly[0]], 1.8);
    if (rawLoop.length < 4) return [];

    const citSafe = citadel ? offsetPoly(citadel.outerPoly, -2.2) : [];
    const adjusted: Vec2[] = rawLoop.map((p) => {
      if (citSafe.length >= 3 && pointInPoly(p, citSafe)) {
        const hit = nearestOnPolyline(p, [...citSafe, citSafe[0]]);
        if (pointInPoly(hit.point, wallInnerPoly)) return hit.point;
      }
      return p;
    });

    const segs: Vec2[][] = [];
    let cur: Vec2[] = [];
    const flush = () => {
      if (cur.length >= 4 && polylineLength(cur) >= 9) {
        segs.push(cur);
      }
      cur = [];
    };

    for (const p of adjusted) {
      const wet =
        isInWater(p, river) ||
        (river ? river.bankPolys.some((bp) => pointInPoly(p, bp)) : false);
      if (wet) flush();
      else cur.push(p);
    }
    flush();
    return segs;
  };

  if (config.hasRingRoad) {
    const segs = buildDryRingSegments(outerRingPoly);
    for (const s of segs) {
      ringSegments.push(s);
      pushPolylineRoad('street', streetW * 1.04, s, false, false);
    }
  }

  // --- 3. НАБЕРЕЖНЫЕ УЛИЦЫ (строго стыкуются с кольцевой дорогой, 0 висячих обрубков!) ---
  const embankmentNodes: Vec2[] = [];
  if (river && config.riverMode !== 'edge') {
    for (const br of river.branches) {
      for (const side of [-1, 1]) {
        let chain: Vec2[] = [];
        const flushChain = () => {
          if (chain.length >= 4 && polylineLength(chain) >= 12) {
            // Притягиваем оба конца набережной к кольцевой дороге или ближайшему мосту, чтобы не было тупиков!
            const snapToNetwork = (pt: Vec2): Vec2 | null => {
              let best: Vec2 | null = null;
              let bestD = 12.0;
              for (const r of roads) {
                const hit = nearestOnPolyline(pt, r.points);
                if (hit.dist < bestD && !segmentCrossesWater(pt, hit.point, river)) {
                  if (citadelKeepOut.length >= 3 && segmentCrossesPoly(pt, hit.point, citadelKeepOut)) {
                    continue;
                  }
                  bestD = hit.dist;
                  best = hit.point;
                }
              }
              return best;
            };

            const s0 = snapToNetwork(chain[0]);
            const s1 = snapToNetwork(chain[chain.length - 1]);
            // Прокладываем набережную, только если оба её конца аккуратно приходят в сеть дорог
            if (s0 && s1) {
              const full = [s0, ...chain, s1];
              const r = pushPolylineRoad('street', streetW, full, false, false);
              if (r) {
                embankmentNodes.push(r.points[Math.floor(r.points.length / 2)]);
              }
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
          const pt = add(p, scale(n, side * (localW * 0.5 + 2.4)));

          const ok =
            pointInPoly(pt, outerRingPoly.length >= 3 ? outerRingPoly : safeCity) &&
            !isInWater(pt, river) &&
            !river.waterPolys.some((wp) => pointInPoly(add(pt, scale(n, -side * 0.9)), wp)) &&
            !(citadelKeepOut.length >= 3 && pointInPoly(pt, citadelKeepOut)) &&
            !river.islandPolys.some((isl) => pointInPoly(pt, isl));

          if (ok) chain.push(pt);
          else flushChain();
        }
        flushChain();
      }
    }
  }

  // Притягиваем концы кольцевой дороги к набережным (чтобы на стыке у берега был замкнутый угол!)
  for (const s of ringSegments) {
    for (const endPt of [s[0], s[s.length - 1]]) {
      let best: Vec2 | null = null;
      let bestD = 9.5;
      for (const r of roads) {
        if (r.points.includes(endPt)) continue;
        const hit = nearestOnPolyline(endPt, r.points);
        if (hit.dist > 0.6 && hit.dist < bestD && !segmentCrossesWater(endPt, hit.point, river)) {
          bestD = hit.dist;
          best = hit.point;
        }
      }
      if (best) {
        pushPolylineRoad('street', streetW, [endPt, best], false, false);
      }
    }
  }

  // --- 4. СТРОГИЕ ГЛАВНЫЕ МАГИСТРАЛИ ОТ ВОРОТ ---
  const isStrictOrtho = config.layout === 'grid' || config.layout === 'linear';
  const effCurv = isStrictOrtho
    ? 0.05
    : config.layout === 'chaotic'
      ? clamp(config.roadCurviness * 0.95 + 0.1, 0.15, 0.85)
      : config.roadCurviness * 0.55;

  interface GateEntry {
    outer: Vec2;
    gate: Vec2;
    inner: Vec2;
    inward: Vec2;
  }
  const entries: GateEntry[] = [];

  if (gates.length > 0) {
    for (const g of gates) {
      const inward = scale(g.normal, -1);
      entries.push({
        outer: extendToMapBorder(g.pos, g.normal, W, H),
        gate: g.pos,
        inner: add(g.pos, scale(inward, config.wallThickness * 0.5 + 3.2)),
        inward,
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
        inward: scale(dir, -1),
      });
    }
  }

  const landHubs: Vec2[] = [
    ...plazas.map((p) => p.center),
    ...crossings.flatMap((c) => [c.bankA, c.bankB]),
    ...embankmentNodes,
  ];
  if (landHubs.length === 0) landHubs.push(cityCenter);

  const findBestSameBankTarget = (origin: Vec2): Vec2 => {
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

    let bestHub: Vec2 | null = null;
    let bestHD = Infinity;
    for (const h of landHubs) {
      if (dist(origin, h) < 2 || segmentCrossesWater(origin, h, river)) continue;
      const d = dist(origin, h);
      if (d < bestHD) {
        bestHD = d;
        bestHub = h;
      }
    }
    return bestHub ?? landHubs.slice().sort((a, b) => dist(origin, a) - dist(origin, b))[0];
  };

  for (const ent of entries) {
    // Сначала прямой строгий перпендикулярный ввод от ворот до кольцевой улицы (без кривых петель вокруг башни!)
    let ringAnchor = ent.inner;
    if (outerRingPoly.length >= 3) {
      const hit = rayHitPoly(ent.gate, ent.inward, outerRingPoly, 18);
      if (hit && !segmentCrossesWater(ent.gate, hit, river)) {
        ringAnchor = hit;
      }
    }

    // Если прямо перед воротами цитадель — подключаемся строго к кольцевой дороге, не рисуя S-петлю
    const blockedByCitadel =
      citadelKeepOut.length >= 3 &&
      (pointInPoly(ringAnchor, citadelKeepOut) ||
        segmentCrossesPoly(ent.inner, ringAnchor, citadelKeepOut));

    if (blockedByCitadel) {
      pushPolylineRoad('main', mainW, [ent.outer, ent.gate, ent.inner], false, true);
      // Подсоединяем ent.inner к ближайшей точке кольцевой дороги
      let snapPt = ent.inner;
      let bestD = Infinity;
      for (const s of ringSegments) {
        const hit = nearestOnPolyline(ent.inner, s);
        if (hit.dist < bestD && !segmentCrossesPoly(ent.inner, hit.point, citadel!.innerPoly)) {
          bestD = hit.dist;
          snapPt = hit.point;
        }
      }
      if (dist(ent.inner, snapPt) > 0.5) {
        pushPolylineRoad('main', mainW, [ent.inner, snapPt], false, false);
      }
      continue;
    }

    const target = findBestSameBankTarget(ringAnchor);
    const avoid = plazas.filter((p) => dist(p.center, target) > 1);
    const allowW =
      config.riverMode === 'edge' || segmentCrossesWater(ent.outer, target, river);

    if (isStrictOrtho && !segmentCrossesWater(ringAnchor, target, river)) {
      const orthoPts = buildOrthoRoute(ringAnchor, target, river, citadelKeepOut);
      pushPolylineRoad('main', mainW, [ent.outer, ent.gate, ...orthoPts], false, allowW);
    } else {
      const innerCtrl = buildStrictCurve(ringAnchor, target, effCurv, avoid, citadelKeepOut, rng);
      pushPolylineRoad('main', mainW, [ent.outer, ent.gate, ...innerCtrl], true, allowW);
    }
  }

  // Связываем каждую площадь с ближайшим мостом на её берегу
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
      if (isStrictOrtho) {
        const orthoPts = buildOrthoRoute(pl.center, bestBank, river, citadelKeepOut);
        pushPolylineRoad('main', mainW * 0.94, orthoPts, false, false);
      } else {
        const avoid = plazas.filter((p) => p !== pl);
        const ctrl = buildStrictCurve(pl.center, bestBank, effCurv * 0.65, avoid, citadelKeepOut, rng);
        pushPolylineRoad('main', mainW * 0.94, ctrl, true, false);
      }
    }
  }

  // Подъезд к воротам цитадели (строгий прямой)
  if (citadel) {
    const gPos = citadel.gate.pos;
    const approach = add(gPos, scale(citadel.gate.normal, 2.8));
    let targetPt = findBestSameBankTarget(approach);
    let bestD = dist(approach, targetPt);
    for (const r of roads) {
      const hit = nearestOnPolyline(approach, r.points);
      if (hit.dist < bestD && !segmentCrossesWater(approach, hit.point, river)) {
        bestD = hit.dist;
        targetPt = hit.point;
      }
    }
    pushPolylineRoad('main', Math.max(streetW, mainW * 0.85), [gPos, approach, targetPt], false, false);
  }

  // --- 5. СТРОГАЯ СПЕЦИФИКА СХЕМЫ ПЛАНИРОВКИ ---
  if (config.layout === 'radial') {
    const innerRingPoly = simplifyPoly(
      offsetPoly(wallInnerPoly, Math.min(bounds.w, bounds.h) * 0.28),
      0.35
    );
    if (innerRingPoly.length >= 3 && polyArea(innerRingPoly) > 260) {
      for (const s of buildDryRingSegments(innerRingPoly)) {
        pushPolylineRoad('street', streetW, s, false, false);
      }
    }
  } else if (config.layout === 'linear') {
    const isWide = bounds.w >= bounds.h * 1.05;
    const clipZone =
      config.hasRingRoad && outerRingPoly.length >= 3 ? outerRingPoly : wallInnerPoly;
    const landZones = river ? diffPolys([clipZone], river.bankPolys) : [clipZone];

    for (const lz of landZones) {
      if (polyArea(lz) < 150) continue;
      const lb = polyBounds(lz);
      const laneStep = clamp(18 - config.streetDensity * 6, 12, 18);
      if (isWide) {
        for (let y = lb.minY + laneStep * 0.8; y < lb.maxY - laneStep * 0.5; y += laneStep) {
          const chord = sliceLineThroughPoly(lz, { x: (lb.minX + lb.maxX) * 0.5, y }, { x: 1, y: 0 });
          if (chord && dist(chord[0], chord[1]) > 12) {
            const d = norm(sub(chord[1], chord[0]));
            pushPolylineRoad('street', streetW, [add(chord[0], scale(d, -0.7)), add(chord[1], scale(d, 0.7))], false, false);
          }
        }
      } else {
        for (let x = lb.minX + laneStep * 0.8; x < lb.maxX - laneStep * 0.5; x += laneStep) {
          const chord = sliceLineThroughPoly(lz, { x, y: (lb.minY + lb.maxY) * 0.5 }, { x: 0, y: 1 });
          if (chord && dist(chord[0], chord[1]) > 12) {
            const d = norm(sub(chord[1], chord[0]));
            pushPolylineRoad('street', streetW, [add(chord[0], scale(d, -0.7)), add(chord[1], scale(d, 0.7))], false, false);
          }
        }
      }
    }
  } else if (config.layout === 'grid') {
    const clipZone =
      config.hasRingRoad && outerRingPoly.length >= 3 ? outerRingPoly : wallInnerPoly;
    const landZones = river ? diffPolys([clipZone], river.bankPolys) : [clipZone];
    const step = clamp(21 - config.streetDensity * 7.5, 13, 21);

    for (const lz of landZones) {
      if (polyArea(lz) < 140) continue;
      const cb = polyBounds(lz);
      for (let x = cb.minX + step * 0.75; x < cb.maxX - step * 0.45; x += step) {
        const chord = sliceLineThroughPoly(lz, { x, y: (cb.minY + cb.maxY) * 0.5 }, { x: 0, y: 1 });
        if (chord && dist(chord[0], chord[1]) > 11) {
          const d = norm(sub(chord[1], chord[0]));
          pushPolylineRoad(
            'street',
            streetW,
            [add(chord[0], scale(d, -0.7)), add(chord[1], scale(d, 0.7))],
            false,
            false
          );
        }
      }
      for (let y = cb.minY + step * 0.75; y < cb.maxY - step * 0.45; y += step) {
        const chord = sliceLineThroughPoly(lz, { x: (cb.minX + cb.maxX) * 0.5, y }, { x: 1, y: 0 });
        if (chord && dist(chord[0], chord[1]) > 11) {
          const d = norm(sub(chord[1], chord[0]));
          pushPolylineRoad(
            'street',
            streetW,
            [add(chord[0], scale(d, -0.7)), add(chord[1], scale(d, 0.7))],
            false,
            false
          );
        }
      }
    }
  }

  // --- 6. СТРОГОЕ РЕКУРСИВНОЕ Т-ДЕЛЕНИЕ (без мелких пустых треугольников!) ---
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
      ? clamp(560 - config.alleyDensity * 220, 300, 560)
      : config.layout === 'chaotic'
        ? clamp(370 - config.streetDensity * 165, 175, 370)
        : clamp(460 - config.streetDensity * 200, 220, 460);

  const minCutSpan =
    config.layout === 'grid'
      ? 22
      : config.layout === 'chaotic'
        ? clamp(17 - config.streetDensity * 3.5, 13.5, 17.5)
        : clamp(20 - config.streetDensity * 4.0, 15.5, 20.5);
  const maxDepth = config.layout === 'grid' ? 1 : config.layout === 'chaotic' ? 4 : 3;

  const subdivideWard = (wardPoly: Polygon, depth: number): void => {
    if (depth >= maxDepth) return;
    const area = polyArea(wardPoly);
    if (area < targetWardArea) return;

    const { center, axis, spanMajor, spanMinor } = computePrincipalAxis(wardPoly);
    if (spanMajor < minCutSpan || spanMinor < 10.5) return;

    const nearWall =
      config.hasRingRoad &&
      outerRingPoly.length >= 3 &&
      !pointInPoly(center, outerRingPoly) &&
      spanMinor < 14.0;
    if (nearWall && spanMajor < 30) return;

    // Строго перпендикулярно длинной оси (или строго ортогонально в grid/linear)
    let cutDir = perp(axis);
    if (config.layout === 'linear' || config.layout === 'grid') {
      const isWide = Math.abs(axis.x) >= Math.abs(axis.y);
      cutDir = isWide ? { x: 0, y: 1 } : { x: 1, y: 0 };
    } else if (config.layout === 'organic' || config.layout === 'radial') {
      // Очень сдержанный разброс ±6° -> чистые строгие кварталы без треугольников
      cutDir = rotate(cutDir, rng.range(-0.1, 0.1));
    } else {
      cutDir = rotate(cutDir, rng.range(-0.26, 0.26));
    }

    const shiftRange = config.layout === 'chaotic' ? 0.16 : 0.08;
    const origin = add(center, scale(axis, rng.range(-shiftRange, shiftRange) * spanMajor));

    const chord = sliceLineThroughPoly(wardPoly, origin, cutDir);
    if (!chord || dist(chord[0], chord[1]) < 8.5) return;

    const dir = norm(sub(chord[1], chord[0]));
    const touchesStreet = (pt: Vec2, stepDir: Vec2): boolean => {
      const probe = add(pt, scale(stepDir, 1.5));
      return (
        roads.some((r) => pointInPoly(probe, r.polygon)) ||
        plazas.some((pl) => pointInPoly(probe, pl.polygon))
      );
    };

    if (!touchesStreet(chord[0], scale(dir, -1)) || !touchesStreet(chord[1], dir)) return;

    const isAlley = depth >= 2 || area < targetWardArea * 1.45 || config.layout === 'grid';
    if (isAlley && config.alleyDensity < 0.08 && depth >= 2) return;

    const w = isAlley ? alleyW : streetW;
    const pA = add(chord[0], scale(dir, -0.8));
    const pB = add(chord[1], scale(dir, 0.8));

    // Пробный полигон улицы: проверяем, что рез НЕ создаст мелкий пустой огрызок < 85 кл²!
    const testRibbon = polylineToRibbon([pA, pB], w * 0.5);
    const subWards = diffPolys([wardPoly], [testRibbon]);
    if (subWards.length < 2) return;
    if (subWards.some((sw) => polyArea(sw) < 82)) return;

    const ctrl =
      config.layout === 'chaotic'
        ? buildStrictCurve(pA, pB, effCurv * 0.7, plazas, citadelKeepOut, rng)
        : [pA, pB];

    const cutRoad = pushPolylineRoad(
      isAlley ? 'alley' : 'street',
      w,
      ctrl,
      config.layout === 'chaotic',
      false
    );
    if (!cutRoad) return;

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
