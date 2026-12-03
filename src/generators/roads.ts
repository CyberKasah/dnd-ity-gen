import polygonClipping from 'polygon-clipping';
import { RNG } from '../core/rng';
import {
  circlePoly,
  cleanPoly,
  diffPolys,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  rectPoly,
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
  Segment,
  Vec2,
} from '../types';
import { sampleElevation } from './terrain_height';

export interface RoadsResult {
  roadNodes: RoadNode[];
  roads: Road[];
  pavedSurface: PolygonWithHoles[];
  junctionDisks: Polygon[];
  riverBridges: Bridge[];
  portBridges: Bridge[];
}

interface VirtualEntry {
  outer: Vec2;
  gate: Vec2;
  inner: Vec2;
  normal: Vec2;
}

interface LandZone {
  id: number;
  poly: Polygon;
  insetPoly: Polygon;
  area: number;
  isIsland: boolean;
  center: Vec2;
}

interface PlannedCrossing {
  id: string;
  zoneA: number;
  zoneB: number;
  center: Vec2;
  bankA: Vec2; // точка на набережной берега A
  bankB: Vec2; // точка на набережной берега B
  shoreA: Vec2; // кромка воды со стороны A
  shoreB: Vec2; // кромка воды со стороны B
  spanLen: number;
  used: boolean;
}

type PCRing = [number, number][];
type PCPoly = PCRing[];

const snapPC = (v: number): number => Math.round(v * 1000) / 1000;

function toPC(poly: Polygon): PCPoly {
  if (poly.length < 3) return [];
  const ring: PCRing = poly.map((p) => [snapPC(p.x), snapPC(p.y)]);
  ring.push([ring[0][0], ring[0][1]]);
  return [ring];
}

function pcToPolys(mp: polygonClipping.MultiPolygon): Polygon[] {
  const out: Polygon[] = [];
  for (const poly of mp) {
    if (!poly[0] || poly[0].length < 4) continue;
    const outer = ensurePositiveWinding(
      cleanPoly(
        poly[0].slice(0, -1).map(([x, y]) => ({ x, y })),
        0.12
      )
    );
    if (outer.length >= 3 && polyArea(outer) > 12) out.push(outer);
  }
  return out;
}

function extendToMapBorder(pos: Vec2, outward: Vec2, W: number, H: number): Vec2 {
  const dir = norm(outward);
  let bestT = Infinity;
  if (dir.x < -1e-5) bestT = Math.min(bestT, (-2 - pos.x) / dir.x);
  if (dir.x > 1e-5) bestT = Math.min(bestT, (W + 2 - pos.x) / dir.x);
  if (dir.y < -1e-5) bestT = Math.min(bestT, (-2 - pos.y) / dir.y);
  if (dir.y > 1e-5) bestT = Math.min(bestT, (H + 2 - pos.y) / dir.y);
  if (!Number.isFinite(bestT) || bestT <= 0) return add(pos, scale(dir, 30));
  return add(pos, scale(dir, bestT));
}

function rayHitPoly(origin: Vec2, dir: Vec2, poly: Polygon, maxDist = 360): Vec2 | null {
  const far = add(origin, scale(norm(dir), maxDist));
  let best: Vec2 | null = null;
  let bestD = Infinity;
  for (const [a, b] of polyEdges(poly)) {
    const hit = segmentIntersection(origin, far, a, b);
    if (!hit) continue;
    const d = dist(origin, hit);
    if (d > 0.4 && d < bestD) {
      bestD = d;
      best = hit;
    }
  }
  return best;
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

/** Точная билинейная выборка скалярного поля глубины реки (>0 вода, <=0 суша) */
function sampleRiverDepth(pt: Vec2, river: RiverData | null): number {
  const df = river?.depthField;
  if (!df) return -99;
  const gx = clamp(pt.x / df.cellSize, 0, df.cols - 1.001);
  const gy = clamp(pt.y / df.cellSize, 0, df.rows - 1.001);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const tx = gx - x0;
  const ty = gy - y0;
  const v00 = df.depth[y0 * df.cols + x0];
  const v10 = df.depth[y0 * df.cols + x0 + 1];
  const v01 = df.depth[(y0 + 1) * df.cols + x0];
  const v11 = df.depth[(y0 + 1) * df.cols + x0 + 1];
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}

function isInWater(pt: Vec2, river: RiverData | null, sea: SeaData | null): boolean {
  if (sea && pointInPoly(pt, sea.waterPoly)) return true;
  if (!river) return false;
  if (river.depthField) {
    return sampleRiverDepth(pt, river) > 0.05;
  }
  if (river.islandPolys.some((isl) => pointInPoly(pt, isl))) return false;
  return river.waterPolys.some((wp) => pointInPoly(pt, wp));
}

function isInRiverOrBank(pt: Vec2, river: RiverData | null, bankPad = 1.15): boolean {
  if (!river) return false;
  if (river.depthField) {
    return sampleRiverDepth(pt, river) > -bankPad;
  }
  if (river.islandPolys.some((isl) => pointInPoly(pt, isl))) return false;
  return (
    river.waterPolys.some((wp) => pointInPoly(pt, wp)) ||
    river.bankPolys.some((bp) => pointInPoly(pt, bp))
  );
}

function isNearWaterfall(pt: Vec2, river: RiverData | null, pad = 4.2): boolean {
  if (!river?.waterfalls || river.waterfalls.length === 0) return false;
  for (const wf of river.waterfalls) {
    if (dist(pt, wf.pos) < wf.width * 0.65 + pad) return true;
    if (dist(pt, wf.poolCenter) < wf.poolRadius * 0.62 + 1.5) return true;
  }
  return false;
}

function segmentCrossesWater(
  a: Vec2,
  b: Vec2,
  river: RiverData | null,
  sea: SeaData | null
): boolean {
  if (!river && !sea) return false;
  const steps = Math.max(5, Math.ceil(dist(a, b) / 0.75));
  for (let i = 0; i <= steps; i++) {
    if (isInWater(lerp(a, b, i / steps), river, sea)) return true;
  }
  return false;
}

function segmentCrossesAnyPoly(a: Vec2, b: Vec2, polys: Polygon[]): boolean {
  if (polys.length === 0) return false;
  const steps = Math.max(4, Math.ceil(dist(a, b) / 1.3));
  for (let i = 1; i < steps; i++) {
    const pt = lerp(a, b, i / steps);
    for (const poly of polys) {
      if (poly.length >= 3 && pointInPoly(pt, poly)) return true;
    }
  }
  return false;
}

function distToPolyEdges(pt: Vec2, poly: Polygon): number {
  let best = Infinity;
  for (const [a, b] of polyEdges(poly)) {
    const d = pointToSegmentDist(pt, a, b);
    if (d < best) best = d;
  }
  return best;
}

function clipPolygonByHalfPlane(poly: Polygon, origin: Vec2, inwardNormal: Vec2): Polygon {
  if (poly.length < 3) return [];
  const out: Vec2[] = [];
  const evalSide = (p: Vec2) => dot(sub(p, origin), inwardNormal);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = evalSide(a);
    const db = evalSide(b);
    if (da >= -1e-6) {
      out.push(a);
      if (db < -1e-6) {
        const t = da / (da - db);
        out.push(lerp(a, b, clamp(t, 0, 1)));
      }
    } else if (db >= -1e-6) {
      const t = da / (da - db);
      out.push(lerp(a, b, clamp(t, 0, 1)));
    }
  }
  return out;
}

interface MinOBB {
  angle: number;
  dirU: Vec2;
  dirV: Vec2;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  uSpan: number;
  vSpan: number;
}

function computeMinOBB(poly: Polygon): MinOBB {
  let bestArea = Infinity;
  let best: MinOBB = {
    angle: 0,
    dirU: { x: 1, y: 0 },
    dirV: { x: 0, y: 1 },
    uMin: 0,
    uMax: 1,
    vMin: 0,
    vMax: 1,
    uSpan: 1,
    vSpan: 1,
  };
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (dist(a, b) < 0.3) continue;
    const dirU = norm(sub(b, a));
    const dirV = perp(dirU);
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const p of poly) {
      const u = dot(p, dirU);
      const v = dot(p, dirV);
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    const uSpan = uMax - uMin;
    const vSpan = vMax - vMin;
    const area = uSpan * vSpan;
    if (area < bestArea) {
      bestArea = area;
      best = { angle: angleOf(dirU), dirU, dirV, uMin, uMax, vMin, vMax, uSpan, vSpan };
    }
  }
  return best;
}

function sliceLineThroughPoly(poly: Polygon, origin: Vec2, dir: Vec2): Segment | null {
  const nDir = norm(dir);
  const pA = add(origin, scale(nDir, -420));
  const pB = add(origin, scale(nDir, 420));
  const hits: { pt: Vec2; t: number }[] = [];

  for (const [e1, e2] of polyEdges(poly)) {
    const h = segmentIntersection(pA, pB, e1, e2);
    if (!h) continue;
    const t = dot(sub(h, origin), nDir);
    if (!hits.some((x) => Math.abs(x.t - t) < 0.3)) {
      hits.push({ pt: h, t });
    }
  }
  if (hits.length < 2) return null;
  hits.sort((a, b) => a.t - b.t);

  for (let i = 0; i < hits.length - 1; i++) {
    const m = mid(hits[i].pt, hits[i + 1].pt);
    if (pointInPoly(m, poly) && hits[i].t <= 1.2 && hits[i + 1].t >= -1.2) {
      return [hits[i].pt, hits[i + 1].pt];
    }
  }
  return [hits[0].pt, hits[hits.length - 1].pt];
}

/**
 * ШАГ 1 ТОПОЛОГИИ БЕРЕГОВ (v23):
 * Разбивает сухую территорию города (`streetDomain`) настоящим булевым вычитанием реки
 * на реальные несвязные зоны суши (`LandZone`: левый берег, правый берег, острова, полуострова дельты!).
 * Для КАЖДОЙ зоны строится её точный внутренний контур набережной+периметра `insetPoly`!
 */
function extractDryCityZones(
  streetDomain: Polygon,
  river: RiverData | null,
  sea: SeaData | null
): LandZone[] {
  const domPC = toPC(streetDomain);
  if (domPC.length === 0) return [];

  const waterCutPC: PCPoly[] = [];
  if (sea && sea.beachPoly.length >= 3) {
    const sp = toPC(sea.beachPoly);
    if (sp.length > 0) waterCutPC.push(sp);
  }

  let riverNetMP: polygonClipping.MultiPolygon = [];
  if (river && river.waterPolys.length > 0) {
    const wPCs = river.waterPolys.map(toPC).filter((p) => p.length > 0);
    if (wPCs.length > 0) {
      riverNetMP = wPCs.length === 1 ? [wPCs[0]] : polygonClipping.union(wPCs[0], ...wPCs.slice(1));
      const islPCs = river.islandPolys
        .filter((p) => p.length >= 3 && polyArea(p) > 28)
        .map(toPC)
        .filter((p) => p.length > 0);
      if (islPCs.length > 0) {
        riverNetMP = polygonClipping.difference(riverNetMP, ...islPCs);
      }
    }
  }

  let dryMP: polygonClipping.MultiPolygon = [domPC];
  try {
    if (riverNetMP.length > 0) {
      dryMP = polygonClipping.difference(dryMP, riverNetMP);
    }
    if (waterCutPC.length > 0 && dryMP.length > 0) {
      dryMP = polygonClipping.difference(dryMP, ...waterCutPC);
    }
  } catch {
    dryMP = [domPC];
  }

  const rawPolys = pcToPolys(dryMP).sort((a, b) => polyArea(b) - polyArea(a));
  const zones: LandZone[] = [];

  for (const poly of rawPolys) {
    const area = polyArea(poly);
    if (area < 55) continue; // крошечные береговые обрывки не считаем отдельными районами
    const cen = polyCentroid(poly);
    const isIsland =
      river !== null &&
      river.islandPolys.some((isl) => polyArea(isl) > 28 && pointInPoly(cen, isl));

    // Внутренний контур набережной + периметра зоны (строго на суше, ~2.1 кл. от воды/границы!)
    const insetRaw = offsetPoly(poly, isIsland ? 1.85 : 2.1);
    const insetPoly =
      insetRaw.length >= 4 && polyArea(insetRaw) > 22
        ? smoothPolyChaikin(simplifyPoly(insetRaw, 0.35), 1, 0.2)
        : [];

    zones.push({
      id: zones.length,
      poly,
      insetPoly,
      area,
      isIsland,
      center: cen,
    });
  }

  return zones;
}

/**
 * ШАГ 2 ГРАФОВОЙ ТОПОЛОГИИ МОСТОВ (v23):
 * Точно реализует правило связности берегов и островов:
 * - 2 берега -> 1 чистый мост (все улицы уходят в набережную, а набережная — в этот 1 мост!);
 * - 3 зоны (2 берега + остров) -> по 1 мосту от острова к каждому берегу + 1 мост между двумя берегами
 *   (где они смотрят друг на друга напрямую через воду!);
 * - N зон (дельта / архипелаг) -> по 1 чистому перпендикулярному мосту на КАЖДУЮ смежную пару зон!
 * - Плюс `config.extraRiverBridges` дополнительных мостов по желанию пользователя (в пределах `maxBridges`),
 *   с полным обходом водопадов и стен!
 * - Портовые мосты здесь НЕ создаются и НЕ считаются — они строятся отдельно!
 */
function planComponentBridges(
  config: CityConfig,
  zones: LandZone[],
  river: RiverData | null,
  sea: SeaData | null,
  wallInnerPoly: Polygon,
  hubPt: Vec2,
  citKeepOuts: Polygon[]
): PlannedCrossing[] {
  if (!river || config.riverMode === 'edge' || zones.length < 2) return [];
  if (config.maxBridges <= 0) return [];

  const chosen: PlannedCrossing[] = [];
  let seq = 0;

  // Извлекаем точки на контуре набережной зоны, которые реально смотрят на реку (в пределах 4.8 кл. от воды!)
  const getRiverFacingNodes = (z: LandZone): Vec2[] => {
    const loop = z.insetPoly.length >= 4 ? z.insetPoly : z.poly;
    const dense = resamplePolyline([...loop, loop[0]], 2.2);
    const out: Vec2[] = [];
    for (const p of dense) {
      if (isInWater(p, river, sea)) continue;
      if (sea && pointInPoly(p, sea.harborZonePoly)) continue;
      if (distToPolyEdges(p, wallInnerPoly) < 5.5) continue;
      if (isNearWaterfall(p, river, 4.5)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(p, ko))) continue;

      const dRiv = river.depthField
        ? -sampleRiverDepth(p, river)
        : Math.min(...river.waterPolys.map((wp) => distToPolyEdges(p, wp)));
      if (dRiv <= 5.2) {
        out.push(p);
      }
    }
    return out;
  };

  const zoneShorePts = zones.map(getRiverFacingNodes);

  /**
   * Ищет ЛУЧШИЙ чистый перпендикулярный мост между конкретной парой зон `(idxA, idxB)`,
   * гарантируя, что пролёт пересекает ТОЛЬКО ОДИН сплошной участок воды (не перепрыгивает 3-ю зону!)
   * и не задевает водопады/стены/существующие мосты!
   */
  const findBestBridgeForPair = (
    idxA: number,
    idxB: number,
    minDistFromExisting: number
  ): PlannedCrossing | null => {
    const ptsA = zoneShorePts[idxA];
    const ptsB = zoneShorePts[idxB];
    if (ptsA.length === 0 || ptsB.length === 0) return null;

    let best: PlannedCrossing | null = null;
    let bestScore = -Infinity;

    for (const pA of ptsA) {
      for (const pB of ptsB) {
        const totalD = dist(pA, pB);
        if (totalD < 4.5 || totalD > 36.0) continue;

        const m = mid(pA, pB);
        if (!isInWater(m, river, null)) continue;
        if (sea && pointInPoly(m, sea.waterPoly)) continue;
        if (distToPolyEdges(m, wallInnerPoly) < 6.0) continue;
        if (isNearWaterfall(m, river, 4.5)) continue;
        if (chosen.some((ex) => dist(ex.center, m) < minDistFromExisting)) continue;

        // Проверяем профиль вдоль отрезка [pA, pB]: должен быть РОВНО 1 непрерывный водный пролёт!
        const steps = Math.max(10, Math.ceil(totalD / 0.7));
        let transitions = 0;
        let prevWet = false;
        let firstWetPt: Vec2 | null = null;
        let lastWetPt: Vec2 | null = null;
        let hitsForbidden = false;

        for (let s = 0; s <= steps; s++) {
          const probe = lerp(pA, pB, s / steps);
          if (sea && pointInPoly(probe, sea.waterPoly)) {
            hitsForbidden = true;
            break;
          }
          if (isNearWaterfall(probe, river, 3.8)) {
            hitsForbidden = true;
            break;
          }
          if (citKeepOuts.some((ko) => pointInPoly(probe, ko))) {
            hitsForbidden = true;
            break;
          }
          const wet = isInWater(probe, river, null);
          if (wet !== prevWet) {
            transitions++;
            if (wet && !firstWetPt) firstWetPt = probe;
            prevWet = wet;
          }
          if (wet) lastWetPt = probe;
        }

        // Ровно 1 вход в воду и 1 выход на другой берег => transitions === 2!
        if (hitsForbidden || transitions !== 2 || !firstWetPt || !lastWetPt) continue;

        const waterSpan = dist(firstWetPt, lastWetPt);
        if (waterSpan < 1.8 || waterSpan > 28.0) continue;

        // Предпочитаем кратчайший перпендикулярный пролёт + близость к центру города + хороший отступ от стен!
        const dHub = dist(m, hubPt);
        const wallClear = Math.min(distToPolyEdges(m, wallInnerPoly), 26);
        const minExD =
          chosen.length > 0 ? Math.min(...chosen.map((ex) => dist(ex.center, m))) : 40;
        const spreadBonus = minDistFromExisting > 18 ? Math.min(minExD, 45) * 0.45 : 0;

        const score = -waterSpan * 2.6 - totalD * 0.65 - dHub * 0.24 + wallClear * 0.35 + spreadBonus;
        if (score > bestScore) {
          bestScore = score;
          best = {
            id: `cb_${seq++}`,
            zoneA: idxA,
            zoneB: idxB,
            center: mid(firstWetPt, lastWetPt),
            bankA: pA,
            bankB: pB,
            shoreA: firstWetPt,
            shoreB: lastWetPt,
            spanLen: waterSpan,
            used: false,
          };
        }
      }
    }

    return best;
  };

  // --- ПРОХОД 1: ПО 1 МОСТУ НА КАЖДУЮ СМЕЖНУЮ ПАРУ БЕРЕГОВ И ОСТРОВОВ! ---
  // Сначала подключаем пары с островами и главную пару берегов (приоритет крупным зонам)
  const pairOrder: [number, number][] = [];
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      pairOrder.push([i, j]);
    }
  }
  // Сортируем: сначала главные пары (самые крупные зоны и острова), чтобы 2 берега + остров всегда получили полную связность!
  pairOrder.sort((a, b) => {
    const scoreA = zones[a[0]].area + zones[a[1]].area + (zones[a[0]].isIsland || zones[a[1]].isIsland ? 800 : 0);
    const scoreB = zones[b[0]].area + zones[b[1]].area + (zones[b[0]].isIsland || zones[b[1]].isIsland ? 800 : 0);
    return scoreB - scoreA;
  });

  // Вычисляем, сколько минимум мостов нужно, чтобы ВСЕ смежные зоны (берега и острова) были соединены
  // Если maxBridges меньше числа пар — сначала гарантируем остовное дерево связности, затем замыкаем смежные пары!
  const ufParent = zones.map((_, i) => i);
  const ufFind = (x: number): number => (ufParent[x] === x ? x : (ufParent[x] = ufFind(ufParent[x])));
  const ufUnion = (a: number, b: number): boolean => {
    const ra = ufFind(a);
    const rb = ufFind(b);
    if (ra === rb) return false;
    ufParent[ra] = rb;
    return true;
  };

  // 1A. Сначала гарантируем полную связность всех берегов и островов (остовное дерево)
  const remainingPairs: [number, number][] = [];
  for (const [i, j] of pairOrder) {
    if (chosen.length >= config.maxBridges) break;
    if (ufFind(i) === ufFind(j)) {
      remainingPairs.push([i, j]);
      continue;
    }
    const br = findBestBridgeForPair(i, j, 10.0);
    if (br) {
      chosen.push(br);
      ufUnion(i, j);
    }
  }

  // 1B. Затем замыкаем оставшиеся смежные пары (например, при 2 берегах + 1 острове:
  //     берег L <-> остров, остров <-> берег R И прямой мост берег L <-> берег R!)
  for (const [i, j] of remainingPairs) {
    if (chosen.length >= config.maxBridges) break;
    const br = findBestBridgeForPair(i, j, 14.0);
    if (br) {
      chosen.push(br);
    }
  }

  // --- ПРОХОД 2: ДОПОЛНИТЕЛЬНЫЕ МОСТЫ ПО ПОЛЗУНКУ `extraRiverBridges` (в пределах `maxBridges`) ---
  const extrasWanted = clamp(Math.round(config.extraRiverBridges ?? 0), 0, 6);
  let extrasAdded = 0;
  for (let pass = 0; pass < extrasWanted && chosen.length < config.maxBridges; pass++) {
    // Предпочитаем добавлять доп. мосты между двумя самыми крупными берегами (0, 1)
    let addedOne = false;
    for (const [i, j] of pairOrder) {
      const br = findBestBridgeForPair(i, j, 22.0);
      if (br) {
        chosen.push(br);
        extrasAdded++;
        addedOne = true;
        break;
      }
    }
    if (!addedOne) break;
  }

  void extrasAdded;
  return chosen;
}

/**
 * Генерирует ЧИСТЫЕ ГОРОДСКИЕ МОСТЫ строго 1-к-1 по дорогам города, пересекающим реку
 * (исключая портовую зону — портовые мосты строятся и настраиваются полностью отдельно!).
 */
function buildExactCityRiverBridges(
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
    ...roads.filter((r) => r.tier === 'dirt'),
  ];

  for (const r of sorted) {
    // Портовые улицы не создают городских речных мостов (у порта свои независимые `portBridges`!)
    if (r.id.startsWith('r_port_')) continue;

    const dense = resamplePolyline(r.points, 0.35);
    if (dense.length < 3) continue;

    let inSpan = false;
    let startIdx = 0;

    for (let i = 0; i < dense.length; i++) {
      const wet = isInWater(dense[i], river, null);
      if (wet && !inSpan) {
        inSpan = true;
        startIdx = Math.max(0, i - 1);
      } else if (!wet && inSpan) {
        inSpan = false;
        const pStart = dense[startIdx];
        const pEnd = dense[i];
        const rawSpanLen = dist(pStart, pEnd);
        if (rawSpanLen < 1.3 || rawSpanLen > 34) continue;

        const c = mid(pStart, pEnd);
        if (sea && pointInPoly(c, sea.harborZonePoly)) continue;
        if (bridges.some((ex) => dist(ex.center, c) < 4.5)) continue;

        const crossDir = norm(sub(pEnd, pStart));
        const ang = angleOf(crossDir);
        const totalLen = rawSpanLen + 2.8;
        const isWood = r.tier === 'alley' || r.tier === 'dirt';
        const wid = isWood ? Math.max(1.8, r.width + 0.45) : Math.max(2.35, r.width + 0.68);
        bridges.push({
          center: c,
          angle: ang,
          length: totalLen,
          width: wid,
          style: isWood ? 'wood' : 'stone',
          polygon: makeBridgePoly(c, ang, totalLen, wid),
        });
      }
    }
  }

  return bridges;
}

/**
 * ЕДИНЫЙ ПЛАНАРНЫЙ ДВИЖОК ДОРОЖНОЙ СЕТИ v23:
 * 1) Вычисляет реальные сухие берега и острова (`extractDryCityZones`) по точному SDF реки.
 * 2) Вокруг КАЖДОЙ сухой зоны (берега и острова) строит контурную набережную + периметровую дорогу —
 *    поэтому НИ ОДНА улица не обрывается перед водой, все сходятся в набережную!
 * 3) Строит граф мостов (`planComponentBridges`): ровно 1 мост на каждую смежную пару берегов/островов
 *    (2 берега -> 1 мост; 2 берега + остров -> 3 моста по набережным) + `extraRiverBridges`, без водопадов!
 * 4) Портовые улицы и портовые мосты (`portBridges`) строятся и настраиваются ПОЛНОСТЬЮ ОТДЕЛЬНО от городских!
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

  const mainW = clamp(config.mainRoadWidth, 2.0, 4.2);
  const streetW = clamp(config.streetWidth, 1.35, mainW * 0.84);
  const alleyW = clamp(config.alleyWidth, 0.95, streetW * 0.82);

  const cityCenter = polyCentroid(wallInnerPoly);
  const bounds = polyBounds(wallInnerPoly);
  const hubPt = plazas[0]?.center ?? cityCenter;
  const isUnwalled = !config.hasWalls || config.wallType === 'none';

  const citKeepOuts: Polygon[] = citadels
    .map((c) => offsetPoly(c.outerPoly, -1.8))
    .filter((p) => p.length >= 3);

  const roads: Road[] = [];
  const roadNodes: RoadNode[] = [];
  const portBridges: Bridge[] = [];
  let roadSeq = 0;
  let nodeSeq = 0;

  const addNode = (pos: Vec2, kind: RoadNode['kind'], radius: number): RoadNode => {
    for (const n of roadNodes) {
      if (dist(n.pos, pos) < 1.1) {
        n.radius = Math.max(n.radius, radius);
        return n;
      }
    }
    const n: RoadNode = { id: `rn_${nodeSeq++}`, pos, kind, radius };
    roadNodes.push(n);
    return n;
  };

  const isParallelDuplicate = (pts: Vec2[], minSep = 5.0): boolean => {
    if (pts.length < 2) return true;
    const len = polylineLength(pts);
    if (len < 3.0) return true;
    const sampleCount = Math.max(3, Math.min(8, Math.floor(len / 4.0)));
    let nearHits = 0;

    for (let k = 1; k < sampleCount; k++) {
      const idx = clamp(Math.floor((k / sampleCount) * (pts.length - 1)), 0, pts.length - 1);
      const p = pts[idx];
      const prev = pts[Math.max(0, idx - 1)];
      const next = pts[Math.min(pts.length - 1, idx + 1)];
      const dir = norm(sub(next, prev));

      let closeSameDir = false;
      for (const r of roads) {
        if (r.tier === 'dirt' || r.points.length < 2) continue;
        const hit = nearestOnPolyline(p, r.points);
        if (hit.dist < minSep && Math.abs(dot(dir, hit.tangent)) > 0.82) {
          closeSameDir = true;
          break;
        }
      }
      if (closeSameDir) nearHits++;
    }
    return nearHits >= Math.max(2, Math.ceil((sampleCount - 1) * 0.65));
  };

  const pushRoad = (
    tier: Road['tier'],
    width: number,
    rawCtrl: Vec2[],
    smooth = false,
    allowRiver = false,
    checkParallel = false,
    idPrefix = 'r'
  ): Road | null => {
    const sampled = smooth
      ? resamplePolyline(sampleCatmullRom(rawCtrl, 8), 1.4)
      : resamplePolyline(rawCtrl, 1.4);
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
    if (checkParallel && isParallelDuplicate(sampled, tier === 'alley' ? 4.2 : 5.2)) {
      return null;
    }

    const nA = addNode(sampled[0], 'junction', width * 0.5);
    const nB = addNode(sampled[sampled.length - 1], 'junction', width * 0.5);
    const road: Road = {
      id: `${idPrefix}_${tier}_${roadSeq++}`,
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

  // --- ЧИСТЫЙ ВНУТРЕННИЙ КОНТУР ГОРОДА (одинаково стройный и со стенами, и без стен!) ---
  const perimeterInset = isUnwalled
    ? config.hasRingRoad
      ? 1.8
      : 3.4
    : config.hasRingRoad
      ? 2.2
      : 6.4;
  const clipPolyDomain = offsetPoly(wallInnerPoly, Math.max(1.0, perimeterInset - 0.3));
  const streetDomain =
    clipPolyDomain.length >= 3 && polyArea(clipPolyDomain) > 250 ? clipPolyDomain : wallInnerPoly;

  // --- 0. ВЫДЕЛЯЕМ РЕАЛЬНЫЕ СУХИЕ БЕРЕГА И ОСТРОВА ГОРОДА (`landZones`) ---
  const landZones = extractDryCityZones(streetDomain, river, sea);

  const pushDryClipped = (
    tier: Road['tier'],
    width: number,
    rawPts: Vec2[],
    domain: Polygon = streetDomain,
    checkParallel = true
  ): void => {
    const dense = resamplePolyline(rawPts, 1.25);
    let seg: Vec2[] = [];
    const flush = () => {
      if (seg.length >= 2 && polylineLength(seg) >= 5.0) {
        const extendEnd = (pts: Vec2[], atStart: boolean): Vec2[] => {
          const endPt = atStart ? pts[0] : pts[pts.length - 1];
          const prevPt = atStart ? pts[1] : pts[pts.length - 2];
          const dir = norm(sub(endPt, prevPt));
          const far = add(endPt, scale(dir, 5.5));
          let bestHit: Vec2 | null = null;
          let bestD = 5.5;
          for (const r of roads) {
            if (r.tier === 'dirt' || r.points.length < 2) continue;
            for (let k = 0; k < r.points.length - 1; k++) {
              const h = segmentIntersection(endPt, far, r.points[k], r.points[k + 1]);
              if (h) {
                const d = dist(endPt, h);
                if (d > 0.15 && d < bestD && !segmentCrossesWater(endPt, h, river, sea)) {
                  bestD = d;
                  bestHit = h;
                }
              }
            }
          }
          return bestHit ? (atStart ? [bestHit, ...pts] : [...pts, bestHit]) : pts;
        };

        let finalSeg = extendEnd(seg, true);
        finalSeg = extendEnd(finalSeg, false);
        pushRoad(tier, width, finalSeg, false, false, checkParallel);
      }
      seg = [];
    };

    for (const p of dense) {
      const blocked =
        !pointInPoly(p, domain) ||
        isInWater(p, river, sea) ||
        isInRiverOrBank(p, river, 1.2) ||
        (sea !== null && pointInPoly(p, sea.beachPoly)) ||
        citKeepOuts.some((ko) => pointInPoly(p, ko));
      if (blocked) flush();
      else seg.push(p);
    }
    flush();
  };

  for (const pl of plazas) {
    addNode(pl.center, 'plaza', pl.radius);
  }

  // --- 1. ВЪЕЗДНЫЕ ВОРОТА (ИЛИ 4 ВИРТУАЛЬНЫХ ВЪЕЗДА В ОТКРЫТОМ ГОРОДЕ) ---
  const entries: VirtualEntry[] = [];
  if (gates.length > 0) {
    for (const g of gates) {
      const outer = extendToMapBorder(g.pos, g.normal, W, H);
      const inner = add(g.pos, scale(g.normal, -(config.wallThickness * 0.5 + 3.0)));
      entries.push({ outer, gate: g.pos, inner, normal: g.normal });
    }
  } else {
    const dirs: Vec2[] = [
      { x: 0, y: -1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -1, y: 0 },
    ];
    for (const d of dirs) {
      const hit = rayHitPoly(cityCenter, d, wallInnerPoly) ?? add(cityCenter, scale(d, 35));
      if (sea && pointInPoly(hit, sea.beachPoly)) continue;
      if (river && isInWater(hit, river, sea)) continue;
      const outer = extendToMapBorder(hit, d, W, H);
      if (sea && pointInPoly(outer, sea.waterPoly)) continue;
      const inner = add(hit, scale(d, -4.0));
      entries.push({ outer, gate: hit, inner, normal: d });
    }
  }

  // Загородные выездные тракты от ворот до края карты
  for (const ent of entries) {
    const midOut = add(
      lerp(ent.gate, ent.outer, 0.5),
      scale(perp(ent.normal), rng.range(-2.2, 2.2) * config.roadCurviness)
    );
    const outPath = resamplePolyline(sampleCatmullRom([ent.outer, midOut, ent.gate], 8), 1.6);
    pushRoad('main', mainW, [...outPath, ent.inner], false, true, false);
  }

  // --- 2. ТОЧНЫЕ КОНТУРНЫЕ НАБЕРЕЖНЫЕ И ПЕРИМЕТР КАЖДОЙ СУХОЙ ЗОНЫ (БЕРЕГА И ОСТРОВОВ!) ---
  // Каждый берег и остров получает свой замкнутый гладкий контур набережной+периметра,
  // на который идеально приходят все улицы и с которого уходят мосты!
  const ringW = !isUnwalled && config.hasRingRoad ? Math.max(streetW, mainW * 0.84) : streetW * 0.96;

  for (const z of landZones) {
    if (z.insetPoly.length < 4) continue;
    const closedLoop = [...z.insetPoly, z.insetPoly[0]];
    const dense = resamplePolyline(closedLoop, 1.5);
    let seg: Vec2[] = [];
    const flushZoneLoop = () => {
      if (seg.length >= 2 && polylineLength(seg) >= 4.5) {
        pushRoad('street', z.isIsland ? streetW * 0.92 : ringW, seg, false, false, false);
      }
      seg = [];
    };
    for (const p of dense) {
      const bad =
        isInWater(p, river, sea) ||
        citKeepOuts.some((ko) => pointInPoly(p, ko)) ||
        plazas.some((pl) => dist(p, pl.center) < pl.radius * 0.75);
      if (bad) flushZoneLoop();
      else seg.push(p);
    }
    flushZoneLoop();
  }

  // --- 3. ГРАФОВАЯ ТОПОЛОГИЯ МОСТОВ ПО БЕРЕГАМ И ОСТРОВАМ (`planComponentBridges`) ---
  const plannedCrossings = planComponentBridges(
    config,
    landZones,
    river,
    sea,
    wallInnerPoly,
    hubPt,
    citKeepOuts
  );

  // Прокладываем каждый запланированный мост прямо от набережной A к набережной B!
  for (const cr of plannedCrossings) {
    pushRoad('main', Math.max(streetW * 1.1, mainW * 0.92), [cr.bankA, cr.bankB], false, true, false);
  }

  // --- 4. ОТДЕЛЬНАЯ ПОРТОВАЯ НАБЕРЕЖНАЯ И НЕЗАВИСИМЫЕ ПОРТОВЫЕ МОСТЫ (`portBridges`)! ---
  if (sea && sea.coastLine.length >= 6 && sea.quayPoly.length >= 3) {
    const seaOut: Vec2 =
      sea.side === 'south'
        ? { x: 0, y: 1 }
        : sea.side === 'north'
          ? { x: 0, y: -1 }
          : sea.side === 'east'
            ? { x: 1, y: 0 }
            : { x: -1, y: 0 };
    const seaIn = scale(seaOut, -1);

    const qStart = Math.floor(sea.coastLine.length * 0.12);
    const qEnd = Math.ceil(sea.coastLine.length * 0.88);
    const aveLine = resamplePolyline(
      sea.coastLine
        .slice(qStart, qEnd + 1)
        .map((p) => add(p, scale(seaIn, 9.2)))
        .filter((p) => p.x > 2 && p.x < W - 2 && p.y > 2 && p.y < H - 2 && !pointInPoly(p, sea.waterPoly)),
      1.2
    );

    const portAveW = Math.max(streetW * 1.1, mainW * 0.88);
    const dryPortSegments: Vec2[][] = [];
    let curDry: Vec2[] = [];
    let inRiverMouth = false;
    let mouthStartPt: Vec2 | null = null;
    const riverMouthGaps: { a: Vec2; b: Vec2 }[] = [];

    for (let i = 0; i < aveLine.length; i++) {
      const p = aveLine[i];
      const wet = river !== null && isInWater(p, river, null);
      if (wet) {
        if (!inRiverMouth) {
          inRiverMouth = true;
          if (curDry.length > 0) mouthStartPt = curDry[curDry.length - 1];
          if (curDry.length >= 2 && polylineLength(curDry) >= 3.5) {
            dryPortSegments.push(curDry);
          }
          curDry = [];
        }
      } else {
        if (inRiverMouth) {
          inRiverMouth = false;
          if (mouthStartPt) {
            riverMouthGaps.push({ a: mouthStartPt, b: p });
            mouthStartPt = null;
          }
        }
        curDry.push(p);
      }
    }
    if (curDry.length >= 2 && polylineLength(curDry) >= 3.5) {
      dryPortSegments.push(curDry);
    }

    // Рисуем сухие участки Портового проспекта (с префиксом `r_port_`, чтобы не путались с городскими мостами!)
    for (const seg of dryPortSegments) {
      pushRoad('main', portAveW, seg, false, false, false, 'r_port');
    }

    // Подключаем КАЖДЫЙ сухой участок порта к ближайшим воротам / городской дороге
    for (const seg of dryPortSegments) {
      const midP = seg[Math.floor(seg.length * 0.5)];
      const nearEntry = entries
        .slice()
        .sort((a, b) => dist(a.gate, midP) - dist(b.gate, midP))[0];
      if (nearEntry && dist(nearEntry.gate, midP) < 55) {
        const joinPt = nearestOnPolyline(nearEntry.gate, seg).point;
        if (!segmentCrossesWater(nearEntry.gate, joinPt, river, sea)) {
          pushRoad('main', mainW * 0.9, [nearEntry.gate, joinPt], false, false, false, 'r_port');
        }
      }
    }

    // НЕЗАВИСИМЫЕ ПОРТОВЫЕ МОСТЫ между частями порта через устья реки!
    if (config.portBridgesEnabled) {
      const pStyle = config.portBridgeStyle === 'wood' ? 'wood' : 'stone';
      for (const gap of riverMouthGaps) {
        const span = dist(gap.a, gap.b);
        if (span < 1.5 || span > 36) continue;
        const c = mid(gap.a, gap.b);
        const ang = angleOf(sub(gap.b, gap.a));
        const len = span + 2.6;
        const wid = pStyle === 'wood' ? Math.max(2.1, portAveW + 0.4) : Math.max(2.6, portAveW + 0.72);
        portBridges.push({
          center: c,
          angle: ang,
          length: len,
          width: wid,
          style: pStyle,
          polygon: makeBridgePoly(c, ang, len, wid),
        });
      }
    }
  }

  // --- 5. ПРОКЛАДКА ГЛАВНЫХ ТРАКТОВ (ВОРОТА <-> ГЛАВНАЯ ПЛОЩАДЬ) СТРОГО ЧЕРЕЗ ЗАПЛАНИРОВАННЫЕ МОСТЫ! ---
  const navNodes: Vec2[] = [hubPt];
  const hubNavIdx = 0;

  const entryNavIdx: number[] = [];
  for (const ent of entries) {
    entryNavIdx.push(navNodes.length);
    navNodes.push(ent.inner);
  }

  const crossNavPairs: { cr: PlannedCrossing; idxA: number; idxB: number }[] = [];
  for (const cr of plannedCrossings) {
    const idxA = navNodes.length;
    navNodes.push(cr.bankA);
    const idxB = navNodes.length;
    navNodes.push(cr.bankB);
    crossNavPairs.push({ cr, idxA, idxB });
  }

  // Опорные точки по набережным всех сухих зон, чтобы тракты шли по набережной к мосту!
  for (const z of landZones) {
    const loop = z.insetPoly.length >= 4 ? z.insetPoly : z.poly;
    const sampled = resamplePolyline([...loop, loop[0]], 8.5);
    for (const p of sampled) {
      if (!isInWater(p, river, sea) && !navNodes.some((n) => dist(n, p) < 6.5)) {
        navNodes.push(p);
      }
    }
  }

  interface NavEdge {
    to: number;
    cost: number;
    crossingIdx: number;
  }
  const navAdj: NavEdge[][] = Array.from({ length: navNodes.length }, () => []);

  for (let i = 0; i < navNodes.length; i++) {
    for (let j = i + 1; j < navNodes.length; j++) {
      const d = dist(navNodes[i], navNodes[j]);
      if (d > 85) continue;
      if (segmentCrossesWater(navNodes[i], navNodes[j], river, sea)) continue;
      if (segmentCrossesAnyPoly(navNodes[i], navNodes[j], citKeepOuts)) continue;
      if (!pointInPoly(mid(navNodes[i], navNodes[j]), wallInnerPoly)) continue;
      navAdj[i].push({ to: j, cost: d, crossingIdx: -1 });
      navAdj[j].push({ to: i, cost: d, crossingIdx: -1 });
    }
  }

  for (let ci = 0; ci < crossNavPairs.length; ci++) {
    const { cr, idxA, idxB } = crossNavPairs[ci];
    navAdj[idxA].push({ to: idxB, cost: cr.spanLen * 1.1, crossingIdx: ci });
    navAdj[idxB].push({ to: idxA, cost: cr.spanLen * 1.1, crossingIdx: ci });
  }

  const findCleanMainRoute = (startIdx: number, goalIdx: number): Vec2[] => {
    const N = navNodes.length;
    const dArr = new Float32Array(N).fill(1e9);
    const prevN = new Int32Array(N).fill(-1);
    const vis = new Uint8Array(N);
    dArr[startIdx] = 0;

    for (let it = 0; it < N; it++) {
      let u = -1;
      let best = 1e9;
      for (let k = 0; k < N; k++) {
        if (!vis[k] && dArr[k] < best) {
          best = dArr[k];
          u = k;
        }
      }
      if (u === -1 || u === goalIdx) break;
      vis[u] = 1;
      for (const e of navAdj[u]) {
        if (vis[e.to]) continue;
        const nc = dArr[u] + e.cost;
        if (nc < dArr[e.to]) {
          dArr[e.to] = nc;
          prevN[e.to] = u;
        }
      }
    }

    if (prevN[goalIdx] === -1) return [];
    const pts: Vec2[] = [];
    let cur = goalIdx;
    let guard = 0;
    while (cur !== -1 && guard++ < N + 2) {
      pts.push(navNodes[cur]);
      cur = prevN[cur];
    }
    return pts.reverse();
  };

  const gentleCurv = clamp(config.roadCurviness * 0.32, 0.04, 0.25);
  const isOrthoMode = config.layout === 'grid' || config.layout === 'linear';

  const emitDryMainLeg = (a: Vec2, b: Vec2) => {
    if (dist(a, b) < 1.5) return;
    if (isOrthoMode) {
      const elbow1: Vec2 = { x: b.x, y: a.y };
      const elbow2: Vec2 = { x: a.x, y: b.y };
      const ok1 =
        pointInPoly(elbow1, wallInnerPoly) &&
        !isInWater(elbow1, river, sea) &&
        !segmentCrossesWater(a, elbow1, river, sea) &&
        !segmentCrossesWater(elbow1, b, river, sea);
      const ok2 =
        pointInPoly(elbow2, wallInnerPoly) &&
        !isInWater(elbow2, river, sea) &&
        !segmentCrossesWater(a, elbow2, river, sea) &&
        !segmentCrossesWater(elbow2, b, river, sea);
      if (ok1 || ok2) {
        const elbow =
          ok1 && ok2
            ? Math.abs(a.x - b.x) >= Math.abs(a.y - b.y)
              ? elbow1
              : elbow2
            : ok1
              ? elbow1
              : elbow2;
        if (dist(a, elbow) > 1.5 && dist(elbow, b) > 1.5) {
          pushRoad('main', mainW, [a, elbow], false, false, false);
          pushRoad('main', mainW, [elbow, b], false, false, false);
          return;
        }
      }
      pushRoad('main', mainW, [a, b], false, false, false);
      return;
    }

    const d = dist(a, b);
    if (d > 18 && gentleCurv > 0.05) {
      const n = perp(norm(sub(b, a)));
      const amp = Math.min(d * 0.07, 3.2) * gentleCurv * (rng.chance(0.5) ? 1 : -1);
      const midPt = add(lerp(a, b, 0.5), scale(n, amp));
      if (
        pointInPoly(midPt, wallInnerPoly) &&
        !segmentCrossesWater(a, midPt, river, sea) &&
        !segmentCrossesWater(midPt, b, river, sea) &&
        !segmentCrossesAnyPoly(a, midPt, citKeepOuts) &&
        !segmentCrossesAnyPoly(midPt, b, citKeepOuts)
      ) {
        pushRoad('main', mainW, [a, midPt, b], true, false, false);
        return;
      }
    }
    pushRoad('main', mainW, [a, b], false, false, false);
  };

  const useCustomMainRouting = config.layout === 'voronoi' || config.layout === 'desire_paths';
  const mainGateArteries: { ent: VirtualEntry; pts: Vec2[] }[] = [];

  if (!useCustomMainRouting) {
    for (let i = 0; i < entries.length; i++) {
      const routePts = findCleanMainRoute(entryNavIdx[i], hubNavIdx);
      if (routePts.length >= 2) {
        mainGateArteries.push({ ent: entries[i], pts: routePts });
        for (let k = 0; k < routePts.length - 1; k++) {
          const p1 = routePts[k];
          const p2 = routePts[k + 1];
          if (segmentCrossesWater(p1, p2, river, sea)) {
            // Мостовой участок уже добавлен через plannedCrossings (но если маршрут прошёл, укрепляем шириной mainW)
            pushRoad('main', mainW, [p1, p2], false, true, false);
          } else {
            emitDryMainLeg(p1, p2);
          }
        }
      }
    }
  }

  // --- 6. ВНУТРЕННЯЯ СЕТЬ УЛИЦ — ДЛЯ ВСЕХ 8 ПЛАНИРОВОК (ВСЕ УЛИЦЫ УХОДЯТ В НАБЕРЕЖНЫЕ И ПЕРИМЕТР!) ---
  if (config.layout === 'grid') {
    const stepX = clamp(21 - config.streetDensity * 8.5, 11.5, 22);
    const stepY = clamp(18 - config.streetDensity * 7.0, 10.5, 19);

    for (let dx = -Math.ceil(bounds.w / stepX); dx <= Math.ceil(bounds.w / stepX); dx++) {
      const x = hubPt.x + dx * stepX;
      if (x < bounds.minX + 3 || x > bounds.maxX - 3 || dx === 0) continue;
      pushDryClipped(
        Math.abs(dx) % 2 === 0 ? 'street' : 'alley',
        Math.abs(dx) % 2 === 0 ? streetW : alleyW * 1.15,
        [{ x, y: bounds.minY - 2 }, { x, y: bounds.maxY + 2 }],
        streetDomain,
        true
      );
    }
    for (let dy = -Math.ceil(bounds.h / stepY); dy <= Math.ceil(bounds.h / stepY); dy++) {
      const y = hubPt.y + dy * stepY;
      if (y < bounds.minY + 3 || y > bounds.maxY - 3 || dy === 0) continue;
      pushDryClipped(
        Math.abs(dy) % 2 === 0 ? 'street' : 'alley',
        Math.abs(dy) % 2 === 0 ? streetW : alleyW * 1.15,
        [{ x: bounds.minX - 2, y }, { x: bounds.maxX + 2, y }],
        streetDomain,
        true
      );
    }
  } else if (config.layout === 'linear') {
    const ribStep = clamp(17 - config.streetDensity * 6.5, 10.0, 18.0);
    const sideOffsets = [-28, -14, 14, 28];

    pushDryClipped('main', mainW, [{ x: bounds.minX - 2, y: hubPt.y }, { x: bounds.maxX + 2, y: hubPt.y }], streetDomain, false);
    for (const offY of sideOffsets) {
      const y = hubPt.y + offY;
      if (y < bounds.minY + 5 || y > bounds.maxY - 5) continue;
      pushDryClipped(
        Math.abs(offY) <= 15 ? 'street' : 'alley',
        Math.abs(offY) <= 15 ? streetW : alleyW * 1.15,
        [{ x: bounds.minX - 2, y }, { x: bounds.maxX + 2, y }],
        streetDomain,
        true
      );
    }
    for (let dx = -Math.ceil(bounds.w / ribStep); dx <= Math.ceil(bounds.w / ribStep); dx++) {
      const x = hubPt.x + dx * ribStep;
      if (x < bounds.minX + 4 || x > bounds.maxX - 4) continue;
      pushDryClipped('street', streetW * 0.96, [{ x, y: bounds.minY - 2 }, { x, y: bounds.maxY + 2 }], streetDomain, true);
    }
  } else if (config.layout === 'radial') {
    const cityRx = bounds.w * 0.5;
    const cityRy = bounds.h * 0.5;
    const minRad = Math.min(cityRx, cityRy);
    const ringCount = minRad > 52 ? 3 : 2;
    const fracs = ringCount === 3 ? [0.34, 0.62, 0.84] : [0.42, 0.74];

    for (let rIdx = 0; rIdx < fracs.length; rIdx++) {
      const f = fracs[rIdx];
      const segs = 44;
      const ringPts: Vec2[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
        const wallHit = rayHitPoly(hubPt, dir, streetDomain);
        const maxR = wallHit ? dist(hubPt, wallHit) : minRad * 0.9;
        const circR = minRad * f;
        const blend = clamp(f * 0.72, 0.25, 0.8);
        const localR = circR + (maxR * f - circR) * blend;
        ringPts.push(add(hubPt, scale(dir, localR)));
      }
      pushDryClipped(
        rIdx <= 1 ? 'street' : 'alley',
        rIdx === 0 ? streetW * 1.05 : rIdx === 1 ? streetW * 0.94 : alleyW * 1.15,
        ringPts,
        streetDomain,
        true
      );
    }

    const desiredSpokes = Math.round(7 + config.streetDensity * 5);
    const gateAngles = entries.map((e) => angleOf(sub(e.gate, hubPt)));
    for (let k = 0; k < desiredSpokes; k++) {
      const a = (k / desiredSpokes) * Math.PI * 2 + 0.15;
      if (gateAngles.some((ga) => Math.abs(Math.atan2(Math.sin(a - ga), Math.cos(a - ga))) < 0.34)) continue;
      const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
      pushDryClipped('street', streetW * 0.92, [hubPt, add(hubPt, scale(dir, Math.max(W, H)))], streetDomain, true);
    }
  } else if (config.layout === 'voronoi') {
    const spacing = clamp(24 - config.streetDensity * 8.5, 13.5, 25.0);
    const seeds: Vec2[] = [];
    for (let att = 0; att < 900; att++) {
      const pt: Vec2 = { x: rng.range(bounds.minX, bounds.maxX), y: rng.range(bounds.minY, bounds.maxY) };
      if (!pointInPoly(pt, streetDomain)) continue;
      if (isInWater(pt, river, sea) || isInRiverOrBank(pt, river)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
      if (seeds.some((s) => dist(s, pt) < spacing * 0.82)) continue;
      seeds.push(pt);
    }

    if (seeds.length >= 6) {
      const computeCells = (pts: Vec2[]) =>
        pts.map((s, i) => {
          let cell = streetDomain.slice();
          for (let j = 0; j < pts.length; j++) {
            if (i === j) continue;
            cell = clipPolygonByHalfPlane(cell, mid(s, pts[j]), norm(sub(s, pts[j])));
            if (cell.length < 3) break;
          }
          return cleanPoly(cell, 0.14);
        });

      let curSeeds = seeds;
      for (let it = 0; it < 4; it++) {
        const cs = computeCells(curSeeds);
        curSeeds = curSeeds.map((s, idx) => {
          if (cs[idx].length < 3) return s;
          const nxt = lerp(s, polyCentroid(cs[idx]), 0.72);
          return pointInPoly(nxt, streetDomain) && !isInWater(nxt, river, sea) ? nxt : s;
        });
      }
      const cells = computeCells(curSeeds);

      const vVerts: Vec2[] = [];
      const getV = (p: Vec2): number => {
        for (let i = 0; i < vVerts.length; i++) {
          if (dist(vVerts[i], p) < 1.2) return i;
        }
        vVerts.push(p);
        return vVerts.length - 1;
      };

      interface VEdge {
        u: number;
        v: number;
        len: number;
        isBridge: boolean;
        isMain: boolean;
      }
      const vEdges: VEdge[] = [];
      const vAdj: number[][] = [];
      const seen = new Set<string>();
      const domEdges = polyEdges(streetDomain);

      const addVEdge = (a: Vec2, b: Vec2, isBridge: boolean) => {
        const u = getV(a);
        const v = getV(b);
        if (u === v) return;
        const key = u < v ? `${u}|${v}` : `${v}|${u}`;
        if (seen.has(key)) return;
        seen.add(key);
        while (vAdj.length < vVerts.length) vAdj.push([]);
        const idx = vEdges.length;
        vEdges.push({ u, v, len: dist(vVerts[u], vVerts[v]), isBridge, isMain: false });
        vAdj[u].push(idx);
        vAdj[v].push(idx);
      };

      for (const cell of cells) {
        if (cell.length < 3) continue;
        for (const [a, b] of polyEdges(cell)) {
          if (dist(a, b) < 2.2) continue;
          const m = mid(a, b);
          if (domEdges.some(([d1, d2]) => pointToSegmentDist(m, d1, d2) < 0.85)) continue;
          if (segmentCrossesWater(a, b, river, sea)) continue;
          if (segmentCrossesAnyPoly(a, b, citKeepOuts)) continue;
          addVEdge(a, b, false);
        }
      }

      const nearestDryV = (pt: Vec2): number => {
        let best = -1;
        let bd = Infinity;
        for (let i = 0; i < vVerts.length; i++) {
          if ((vAdj[i]?.length ?? 0) === 0) continue;
          if (segmentCrossesWater(pt, vVerts[i], river, sea)) continue;
          const d = dist(vVerts[i], pt);
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
        return best;
      };

      for (const cr of plannedCrossings) {
        addVEdge(cr.bankA, cr.bankB, true);
        const nA = nearestDryV(cr.bankA);
        const nB = nearestDryV(cr.bankB);
        if (nA >= 0) addVEdge(cr.bankA, vVerts[nA], false);
        if (nB >= 0) addVEdge(cr.bankB, vVerts[nB], false);
      }

      const hubV = nearestDryV(hubPt);
      const dijkstraV = (s: number, g: number): number[] => {
        if (s < 0 || g < 0 || s === g) return [];
        const Nv = vVerts.length;
        const dA = new Float32Array(Nv).fill(1e9);
        const pE = new Int32Array(Nv).fill(-1);
        const vis = new Uint8Array(Nv);
        dA[s] = 0;
        for (let it = 0; it < Nv; it++) {
          let u = -1;
          let best = 1e9;
          for (let k = 0; k < Nv; k++) {
            if (!vis[k] && dA[k] < best) {
              best = dA[k];
              u = k;
            }
          }
          if (u === -1 || u === g) break;
          vis[u] = 1;
          for (const ei of vAdj[u] ?? []) {
            const e = vEdges[ei];
            const v = e.u === u ? e.v : e.u;
            if (vis[v]) continue;
            const c = e.len * (e.isMain ? 0.55 : 1.0);
            if (dA[u] + c < dA[v]) {
              dA[v] = dA[u] + c;
              pE[v] = ei;
            }
          }
        }
        if (pE[g] === -1) return [];
        const path: number[] = [];
        let cur = g;
        let guard = 0;
        while (cur !== s && guard++ < Nv) {
          const ei = pE[cur];
          if (ei < 0) break;
          path.push(ei);
          cur = vEdges[ei].u === cur ? vEdges[ei].v : vEdges[ei].u;
        }
        return path;
      };

      for (const ent of entries) {
        const gv = nearestDryV(ent.inner);
        if (gv >= 0) {
          pushRoad('main', mainW, [ent.inner, vVerts[gv]], false, false, false);
          for (const ei of dijkstraV(gv, hubV)) vEdges[ei].isMain = true;
        }
      }
      if (hubV >= 0 && dist(hubPt, vVerts[hubV]) > 0.8) {
        pushRoad('main', mainW, [hubPt, vVerts[hubV]], false, false, false);
      }
      for (const e of vEdges) {
        pushRoad(
          e.isMain ? 'main' : 'street',
          e.isMain ? mainW : streetW * 0.94,
          [vVerts[e.u], vVerts[e.v]],
          false,
          e.isBridge,
          false
        );
      }
    }
  } else if (config.layout === 'desire_paths') {
    const spacing = clamp(16.5 - config.streetDensity * 5.0, 10.5, 17.5);
    const meshNodes: Vec2[] = [hubPt];
    const entryMeshIdx: number[] = [];
    for (const ent of entries) {
      entryMeshIdx.push(meshNodes.length);
      meshNodes.push(ent.inner);
    }

    const crossMeshPairs: { idxA: number; idxB: number }[] = [];
    for (const cr of plannedCrossings) {
      const idxA = meshNodes.length;
      meshNodes.push(cr.bankA);
      const idxB = meshNodes.length;
      meshNodes.push(cr.bankB);
      crossMeshPairs.push({ idxA, idxB });
    }

    for (let att = 0; att < 1100; att++) {
      const pt: Vec2 = { x: rng.range(bounds.minX, bounds.maxX), y: rng.range(bounds.minY, bounds.maxY) };
      if (!pointInPoly(pt, streetDomain)) continue;
      if (isInWater(pt, river, sea) || isInRiverOrBank(pt, river)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
      if (meshNodes.some((n) => dist(n, pt) < spacing * 0.78)) continue;
      meshNodes.push(pt);
    }

    const N = meshNodes.length;
    const elevs = meshNodes.map((p) => sampleElevation(heightMap, p));
    interface MEdge {
      to: number;
      cost: number;
      isBridge: boolean;
    }
    const mAdj: MEdge[][] = Array.from({ length: N }, () => []);
    const slopeWeight = 26 + config.hillStrength * 95;

    for (let i = 0; i < N; i++) {
      const neighs: { j: number; d: number }[] = [];
      for (let j = 0; j < N; j++) {
        if (i === j) continue;
        const d = dist(meshNodes[i], meshNodes[j]);
        if (d > spacing * 2.15) continue;
        if (segmentCrossesWater(meshNodes[i], meshNodes[j], river, sea)) continue;
        if (segmentCrossesAnyPoly(meshNodes[i], meshNodes[j], citKeepOuts)) continue;
        neighs.push({ j, d });
      }
      neighs.sort((a, b) => a.d - b.d);
      for (const nb of neighs.slice(0, 5)) {
        const dz = Math.abs(elevs[i] - elevs[nb.j]);
        mAdj[i].push({ to: nb.j, cost: nb.d + dz * slopeWeight, isBridge: false });
      }
    }
    for (const cp of crossMeshPairs) {
      const d = dist(meshNodes[cp.idxA], meshNodes[cp.idxB]);
      mAdj[cp.idxA].push({ to: cp.idxB, cost: d, isBridge: true });
      mAdj[cp.idxB].push({ to: cp.idxA, cost: d, isBridge: true });
    }

    const usedEdgeCounts = new Map<string, number>();
    const routeAStar = (s: number, g: number, tier: Road['tier'], width: number) => {
      const gScore = new Float32Array(N).fill(1e9);
      const fScore = new Float32Array(N).fill(1e9);
      const prev = new Int32Array(N).fill(-1);
      const closed = new Uint8Array(N);
      gScore[s] = 0;
      fScore[s] = dist(meshNodes[s], meshNodes[g]);

      for (let it = 0; it < N; it++) {
        let u = -1;
        let bestF = 1e9;
        for (let k = 0; k < N; k++) {
          if (!closed[k] && fScore[k] < bestF) {
            bestF = fScore[k];
            u = k;
          }
        }
        if (u === -1 || u === g) break;
        closed[u] = 1;
        for (const e of mAdj[u]) {
          if (closed[e.to]) continue;
          const ek = u < e.to ? `${u}|${e.to}` : `${e.to}|${u}`;
          const reuse = usedEdgeCounts.has(ek) ? 0.24 : 1.0;
          const tent = gScore[u] + e.cost * reuse;
          if (tent < gScore[e.to]) {
            gScore[e.to] = tent;
            fScore[e.to] = tent + dist(meshNodes[e.to], meshNodes[g]);
            prev[e.to] = u;
          }
        }
      }
      if (prev[g] === -1) return;

      const chain: number[] = [];
      let cur = g;
      let guard = 0;
      while (cur !== -1 && guard++ < N + 2) {
        chain.push(cur);
        cur = prev[cur];
      }
      chain.reverse();

      let dryRun: Vec2[] = [meshNodes[chain[0]]];
      for (let k = 0; k < chain.length - 1; k++) {
        const u = chain[k];
        const v = chain[k + 1];
        const ek = u < v ? `${u}|${v}` : `${v}|${u}`;
        usedEdgeCounts.set(ek, (usedEdgeCounts.get(ek) ?? 0) + 1);
        if (segmentCrossesWater(meshNodes[u], meshNodes[v], river, sea)) {
          if (dryRun.length >= 2) pushRoad(tier, width, dryRun, dryRun.length >= 3, false, tier !== 'main');
          pushRoad(tier, width, [meshNodes[u], meshNodes[v]], false, true, false);
          dryRun = [meshNodes[v]];
        } else {
          dryRun.push(meshNodes[v]);
        }
      }
      if (dryRun.length >= 2) pushRoad(tier, width, dryRun, dryRun.length >= 3, false, tier !== 'main');
    };

    for (const ei of entryMeshIdx) routeAStar(ei, 0, 'main', mainW);
    for (let i = 0; i < entryMeshIdx.length; i++) {
      routeAStar(entryMeshIdx[i], entryMeshIdx[(i + 1) % entryMeshIdx.length], 'street', streetW);
    }
    const extraPairs = Math.round(14 + config.streetDensity * 16);
    for (let k = 0; k < extraPairs; k++) {
      const a = rng.int(1, N - 1);
      const b = rng.int(1, N - 1);
      if (a === b) continue;
      const d = dist(meshNodes[a], meshNodes[b]);
      if (d < 22 || d > 85) continue;
      routeAStar(a, b, k % 3 === 0 ? 'alley' : 'street', k % 3 === 0 ? alleyW * 1.1 : streetW * 0.92);
    }
  } else {
    // --- `mfcg_wards`, `organic`, `chaotic`: ЧИСТАЯ OBB-НАРЕЗКА КАЖДОЙ СУХОЙ ЗОНЫ (БЕРЕГА И ОСТРОВОВ!) ---
    const isChaotic = config.layout === 'chaotic';
    const isOrganic = config.layout === 'organic';

    const getObstacles = (): Polygon[] => [
      ...roads.filter((r) => r.tier !== 'dirt' && r.polygon.length >= 3).map((r) => r.polygon),
      ...plazas.map((p) => p.polygon),
      ...citKeepOuts,
      ...(river ? [...river.waterPolys, ...river.bankPolys] : []),
      ...(sea ? [sea.waterPoly, sea.beachPoly] : []),
    ];

    const targetStreetArea = clamp(
      (isChaotic ? 340 : isOrganic ? 420 : 460) - config.streetDensity * 195,
      185,
      460
    );
    const targetAlleyArea = clamp(280 - config.alleyDensity * 130, 110, 300);
    const maxDepth = config.alleyDensity > 0.16 ? 3 : 2;

    const subdivideMacroWard = (ward: Polygon, depth: number) => {
      if (depth >= maxDepth) return;
      const area = polyArea(ward);
      const isAlleyLevel = depth >= 1 && area < targetStreetArea;
      const areaGate = isAlleyLevel ? targetAlleyArea : targetStreetArea;
      if (area < areaGate) return;
      if (isAlleyLevel && config.alleyDensity <= 0.14 && !isChaotic) return;

      const obb = computeMinOBB(ward);
      const uLong = obb.uSpan >= obb.vSpan;
      const longSpan = uLong ? obb.uSpan : obb.vSpan;
      const shortSpan = uLong ? obb.vSpan : obb.uSpan;
      const longAxis = uLong ? obb.dirU : obb.dirV;
      const crossAxis = uLong ? obb.dirV : obb.dirU;

      if (longSpan < (isAlleyLevel ? 14.5 : 18.5) || shortSpan < (isAlleyLevel ? 9.0 : 11.5)) {
        return;
      }

      const uMid = (obb.uMin + obb.uMax) * 0.5;
      const vMid = (obb.vMin + obb.vMax) * 0.5;
      const baseOrigin = add(scale(obb.dirU, uMid), scale(obb.dirV, vMid));
      const shift = rng.range(-0.11, 0.11) * longSpan;
      const cutOrigin = add(baseOrigin, scale(longAxis, shift));

      const angleJitter = isChaotic ? 0.24 : isOrganic ? 0.08 : 0.035;
      const cutDir = rotate(crossAxis, rng.range(-angleJitter, angleJitter));
      const chord = sliceLineThroughPoly(ward, cutOrigin, cutDir);
      if (!chord || dist(chord[0], chord[1]) < 7.5) return;

      const dir = norm(sub(chord[1], chord[0]));
      const pA = add(chord[0], scale(dir, -1.5));
      const pB = add(chord[1], scale(dir, 1.5));
      if (segmentCrossesWater(pA, pB, river, sea)) return;

      const w = isAlleyLevel ? alleyW * 1.05 : streetW;
      const tier: Road['tier'] = isAlleyLevel ? 'alley' : 'street';

      let cutPts: Vec2[] = [pA, pB];
      if ((isOrganic || isChaotic) && dist(pA, pB) > 14) {
        const bend = rng.range(-1.3, 1.3) * (isChaotic ? 1.5 : 0.7);
        const midPt = add(mid(pA, pB), scale(perp(dir), bend));
        if (
          pointInPoly(midPt, ward) &&
          !segmentCrossesWater(pA, midPt, river, sea) &&
          !segmentCrossesWater(midPt, pB, river, sea)
        ) {
          cutPts = resamplePolyline(sampleCatmullRom([pA, midPt, pB], 6), 1.4);
        }
      }

      const ribbon = polylineToRibbon(cutPts, w * 0.5);
      const subWards = diffPolys([ward], [ribbon]);
      const minChildArea = isAlleyLevel ? 62 : 105;
      if (subWards.length < 2 || subWards.some((sw) => polyArea(sw) < minChildArea)) return;

      for (const sw of subWards) {
        const swObb = computeMinOBB(sw);
        if (Math.min(swObb.uSpan, swObb.vSpan) < 6.8) return;
      }

      const r = pushRoad(tier, w, cutPts, false, false, true);
      if (!r) return;

      for (const sw of subWards) {
        subdivideMacroWard(sw, depth + 1);
      }
    };

    // Нарезаем КАЖДУЮ сухую зону (берега + острова) внутри её собственной набережной!
    const obsNow = getObstacles();
    for (const z of landZones) {
      const zBase = z.insetPoly.length >= 4 ? z.insetPoly : z.poly;
      const initialWards = diffPolys([zBase], obsNow);
      for (const ward of initialWards) {
        subdivideMacroWard(ward, 0);
      }
    }

    if (isChaotic && config.alleyDensity > 0.2) {
      const obsAfter = getObstacles();
      for (const z of landZones) {
        const zBase = z.insetPoly.length >= 4 ? z.insetPoly : z.poly;
        for (const fw of diffPolys([zBase], obsAfter)) {
          if (polyArea(fw) < 115 || !rng.chance(0.42)) continue;
          const c = polyCentroid(fw);
          let bestStart: Vec2 | null = null;
          let bestD = 22;
          for (const r of roads) {
            if (r.tier === 'dirt') continue;
            const hit = nearestOnPolyline(c, r.points);
            if (hit.dist < bestD && !segmentCrossesWater(c, hit.point, river, sea)) {
              bestD = hit.dist;
              bestStart = hit.point;
            }
          }
          if (bestStart && bestD > 6.5) {
            pushRoad('alley', alleyW, [bestStart, lerp(bestStart, c, 0.78)], false, false, false);
          }
        }
      }
    }
  }

  // --- 7. ПОДКЛЮЧЕНИЕ ВОРОТ ЗАМКОВ + ПРИТЯГИВАНИЕ СВОБОДНЫХ КОНЦОВ К НАБЕРЕЖНЫМ/УЛИЦАМ ---
  for (const cit of citadels) {
    const gPos = cit.gate.pos;
    const approach = add(gPos, scale(cit.gate.normal, 3.0));
    let bestPt = hubPt;
    let bestD = dist(approach, hubPt);
    for (const r of roads) {
      if (r.tier === 'dirt' || r.id.startsWith('r_port_')) continue;
      const hit = nearestOnPolyline(approach, r.points);
      if (hit.dist < bestD && !segmentCrossesAnyPoly(approach, hit.point, citKeepOuts)) {
        bestD = hit.dist;
        bestPt = hit.point;
      }
    }
    pushRoad('main', Math.max(streetW, mainW * 0.88), [gPos, approach, bestPt], false, true, false);
  }

  for (let i = 0; i < roads.length; i++) {
    const r = roads[i];
    if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;

    const snapEndpoint = (atStart: boolean) => {
      const endPt = atStart ? r.points[0] : r.points[r.points.length - 1];
      const prevPt = atStart ? r.points[1] : r.points[r.points.length - 2];
      if (endPt.x <= 4 || endPt.x >= W - 4 || endPt.y <= 4 || endPt.y >= H - 4) return;
      if (entries.some((e) => dist(endPt, e.gate) < 5.0 || dist(endPt, e.inner) < 4.0)) return;
      if (plazas.some((pl) => dist(endPt, pl.center) < pl.radius + 1.8)) return;
      if (citadels.some((c) => dist(endPt, c.gate.pos) < 5.0)) return;

      const outDir = norm(sub(endPt, prevPt));
      let bestTarget: Vec2 | null = null;
      let bestD = 6.5;

      for (let j = 0; j < roads.length; j++) {
        if (i === j) continue;
        const other = roads[j];
        if (other.tier === 'dirt' || other.id.startsWith('r_port_') || other.points.length < 2) continue;
        const hit = nearestOnPolyline(endPt, other.points);
        if (hit.dist < 0.35) return;
        if (hit.dist < bestD) {
          const toHit = norm(sub(hit.point, endPt));
          if (dot(outDir, toHit) < -0.25) continue;
          if (segmentCrossesWater(endPt, hit.point, river, sea)) continue;
          if (segmentCrossesAnyPoly(endPt, hit.point, citKeepOuts)) continue;
          bestD = hit.dist;
          bestTarget = hit.point;
        }
      }

      if (bestTarget) {
        r.points = atStart ? [bestTarget, ...r.points] : [...r.points, bestTarget];
        r.polygon = polylineToRibbon(r.points, r.width * 0.5);
      }
    };

    snapEndpoint(true);
    snapEndpoint(false);
  }

  // --- 8. ТОПОЛОГИЧЕСКАЯ ЧИСТКА ТУПИКОВЫХ ХВОСТОВ (0 ОБРУБКОВ У СТЕН И РЕКИ!) ---
  const isProtectedEnd = (pt: Vec2): boolean => {
    if (pt.x <= 3.5 || pt.x >= W - 3.5 || pt.y <= 3.5 || pt.y >= H - 3.5) return true;
    if (entries.some((e) => dist(pt, e.gate) < 5.5 || dist(pt, e.inner) < 4.5)) return true;
    if (citadels.some((c) => dist(pt, c.gate.pos) < 5.5)) return true;
    if (plazas.some((pl) => dist(pt, pl.center) < pl.radius + 2.4)) return true;
    if (plannedCrossings.some((cr) => dist(pt, cr.bankA) < 3.5 || dist(pt, cr.bankB) < 3.5)) return true;
    return false;
  };

  const cumLengths = (pts: Vec2[]): number[] => {
    const cl: number[] = [0];
    for (let i = 1; i < pts.length; i++) cl.push(cl[i - 1] + dist(pts[i - 1], pts[i]));
    return cl;
  };

  const sliceByDist = (pts: Vec2[], cl: number[], d0: number, d1: number): Vec2[] => {
    const total = cl[cl.length - 1];
    const lo = clamp(d0, 0, total);
    const hi = clamp(d1, 0, total);
    if (hi - lo < 1.5) return [];
    const sampleAt = (d: number): Vec2 => {
      for (let i = 1; i < cl.length; i++) {
        if (cl[i] >= d) {
          const seg = cl[i] - cl[i - 1];
          const t = seg > 1e-6 ? (d - cl[i - 1]) / seg : 0;
          return lerp(pts[i - 1], pts[i], t);
        }
      }
      return pts[pts.length - 1];
    };
    const out: Vec2[] = [sampleAt(lo)];
    for (let i = 1; i < pts.length - 1; i++) {
      if (cl[i] > lo + 0.25 && cl[i] < hi - 0.25) out.push(pts[i]);
    }
    out.push(sampleAt(hi));
    return resamplePolyline(out, 1.35);
  };

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    const toRemove = new Set<number>();

    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      if (config.layout === 'chaotic' && r.tier === 'alley') continue;

      const startProt = isProtectedEnd(r.points[0]);
      const endProt = isProtectedEnd(r.points[r.points.length - 1]);
      if (r.tier === 'main' && startProt && endProt) continue;

      const cl = cumLengths(r.points);
      const totalLen = cl[cl.length - 1];
      if (totalLen < 2.0) {
        toRemove.add(i);
        continue;
      }

      const touchDists: number[] = [];
      if (startProt) touchDists.push(0);
      if (endProt) touchDists.push(totalLen);

      for (const pl of plazas) {
        for (let k = 0; k < r.points.length; k++) {
          if (dist(r.points[k], pl.center) <= pl.radius + 1.8) touchDists.push(cl[k]);
        }
      }

      for (let j = 0; j < roads.length; j++) {
        if (i === j || toRemove.has(j)) continue;
        const other = roads[j];
        if (other.tier === 'dirt' || other.points.length < 2) continue;
        const snapTol = (r.width + other.width) * 0.52 + 0.85;

        for (let a = 0; a < r.points.length - 1; a++) {
          const p1 = r.points[a];
          const p2 = r.points[a + 1];
          if (nearestOnPolyline(p1, other.points).dist <= snapTol) touchDists.push(cl[a]);
          if (a === r.points.length - 2 && nearestOnPolyline(p2, other.points).dist <= snapTol) {
            touchDists.push(cl[a + 1]);
          }
          for (let b = 0; b < other.points.length - 1; b++) {
            const hit = segmentIntersection(p1, p2, other.points[b], other.points[b + 1]);
            if (hit) touchDists.push(cl[a] + dist(p1, hit));
          }
        }
      }

      if (touchDists.length < 2) {
        if (r.tier !== 'main') {
          toRemove.add(i);
          changed = true;
        }
        continue;
      }

      const minD = Math.min(...touchDists);
      const maxD = Math.max(...touchDists);
      if (maxD - minD < 2.8) {
        if (r.tier !== 'main') {
          toRemove.add(i);
          changed = true;
        }
        continue;
      }

      const trimStart = !startProt && minD > 1.5;
      const trimEnd = !endProt && totalLen - maxD > 1.5;
      if (trimStart || trimEnd) {
        const newPts = sliceByDist(r.points, cl, trimStart ? minD : 0, trimEnd ? maxD : totalLen);
        if (newPts.length >= 2 && polylineLength(newPts) >= 2.8) {
          r.points = newPts;
          r.polygon = polylineToRibbon(newPts, r.width * 0.5);
          changed = true;
        } else if (r.tier !== 'main') {
          toRemove.add(i);
          changed = true;
        }
      }
    }

    if (toRemove.size > 0) {
      const kept = roads.filter((_, idx) => !toRemove.has(idx));
      roads.length = 0;
      roads.push(...kept);
    }
    if (!changed) break;
  }

  // --- 9. ОТКРЫТЫЙ ГОРОД БЕЗ СТЕН: ПЛАВНЫЕ ПРОСЁЛОЧНЫЕ ВЫЕЗДЫ В ПОЛЯ ДО КРАЯ КАРТЫ ---
  if (isUnwalled) {
    const outerJunctions: { pt: Vec2; ang: number; distC: number }[] = [];
    for (const r of roads) {
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      for (const endPt of [r.points[0], r.points[r.points.length - 1]]) {
        if (endPt.x < 10 || endPt.x > W - 10 || endPt.y < 10 || endPt.y > H - 10) continue;
        const dc = dist(endPt, cityCenter);
        if (dc < Math.min(bounds.w, bounds.h) * 0.3) continue;
        if (isInWater(endPt, river, sea)) continue;
        if (entries.some((e) => dist(e.gate, endPt) < 16 || dist(e.inner, endPt) < 14)) continue;
        outerJunctions.push({ pt: endPt, ang: angleOf(sub(endPt, cityCenter)), distC: dc });
      }
    }

    outerJunctions.sort((a, b) => b.distC - a.distC);
    const chosenStarts: { pt: Vec2; ang: number }[] = [];
    for (const cand of outerJunctions) {
      if (chosenStarts.length >= 4) break;
      if (
        chosenStarts.some(
          (ex) =>
            dist(ex.pt, cand.pt) < 26 ||
            Math.abs(Math.atan2(Math.sin(ex.ang - cand.ang), Math.cos(ex.ang - cand.ang))) < 0.85
        )
      ) {
        continue;
      }
      const outDir: Vec2 = { x: Math.cos(cand.ang), y: Math.sin(cand.ang) };
      const borderPt = extendToMapBorder(cand.pt, outDir, W, H);
      if (sea && pointInPoly(borderPt, sea.waterPoly)) continue;
      const midPt = add(lerp(cand.pt, borderPt, 0.5), scale(perp(outDir), rng.range(-4.5, 4.5)));
      const lanePts = resamplePolyline(sampleCatmullRom([cand.pt, midPt, borderPt], 10), 1.5);
      if (sea && lanePts.some((p) => pointInPoly(p, sea.waterPoly))) continue;
      if (river && lanePts.some((p) => isInWater(p, river, sea))) continue;

      const added = pushRoad('dirt', clamp(alleyW * 1.45, 1.45, 2.0), lanePts, false, false, false);
      if (added) chosenStarts.push(cand);
    }
  }

  // --- 10. ФИНАЛЬНАЯ ПЕРЕСБОРКА УЗЛОВ И РАЗДЕЛЬНЫХ МОСТОВ (`riverBridges` vs `portBridges`) ---
  roadNodes.length = 0;
  for (const pl of plazas) {
    roadNodes.push({ id: `rn_pl_${pl.id}`, pos: pl.center, kind: 'plaza', radius: pl.radius });
  }
  for (const r of roads) {
    if (r.tier === 'dirt' || r.points.length < 2) continue;
    addNode(r.points[0], 'junction', r.width * 0.5);
    addNode(r.points[r.points.length - 1], 'junction', r.width * 0.5);
  }

  const riverBridges = buildExactCityRiverBridges(roads, river, sea);
  const junctionDisks = roadNodes
    .filter((n) => n.kind !== 'plaza')
    .map((n) => circlePoly(n.pos, n.radius, 10));
  const pavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...roads.filter((r) => r.tier !== 'dirt').map((r) => r.polygon),
  ]);

  void innerWall;
  void rectPoly;
  void intersectPolys;
  void mainGateArteries;

  return {
    roadNodes,
    roads,
    pavedSurface,
    junctionDisks,
    riverBridges,
    portBridges,
  };
}

/**
 * Пост-обработка дорожной сети ПОСЛЕ размещения цитаделей (сохраняет `portBridges` нетронутыми!).
 */
export function finalizeRoadsAfterCitadels(
  roadRes: RoadsResult,
  citadels: CitadelData[],
  wallInnerPoly: Polygon,
  plazas: Plaza[],
  river: RiverData | null,
  sea: SeaData | null,
  config: CityConfig
): RoadsResult {
  if (citadels.length === 0) return roadRes;

  const mainW = clamp(config.mainRoadWidth, 2.0, 4.2);
  const streetW = clamp(config.streetWidth, 1.35, mainW * 0.84);
  const citKeepOuts = citadels
    .map((c) => offsetPoly(c.outerPoly, -1.65))
    .filter((p) => p.length >= 3);

  const isInsideAnyCitadel = (pt: Vec2): boolean => {
    for (let i = 0; i < citadels.length; i++) {
      const cit = citadels[i];
      const ko = citKeepOuts[i] ?? cit.outerPoly;
      if (pointInPoly(pt, ko)) return true;
      if (cit.towers.some((t) => dist(pt, t.center) < t.radius + 1.0)) return true;
    }
    return false;
  };

  const clippedRoads: Road[] = [];
  let seq = 1000;

  for (const r of roadRes.roads) {
    const hits = r.points.some((p) => isInsideAnyCitadel(p));
    if (!hits) {
      clippedRoads.push(r);
      continue;
    }

    const dense = resamplePolyline(r.points, 1.1);
    let seg: Vec2[] = [];
    const flush = () => {
      if (seg.length >= 2 && polylineLength(seg) >= 4.5) {
        clippedRoads.push({
          ...r,
          id: `${r.id}_c${seq++}`,
          points: seg,
          polygon: polylineToRibbon(seg, r.width * 0.5),
        });
      }
      seg = [];
    };

    for (const p of dense) {
      if (isInsideAnyCitadel(p)) flush();
      else seg.push(p);
    }
    flush();
  }

  for (const cit of citadels) {
    const gPos = cit.gate.pos;
    const approach = add(gPos, scale(cit.gate.normal, 3.0));
    let bestPt: Vec2 | null = null;
    let bestD = Infinity;

    for (const r of clippedRoads) {
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      const hit = nearestOnPolyline(approach, r.points);
      const crossesOther = segmentCrossesAnyPoly(approach, hit.point, citKeepOuts);
      const crossesW = segmentCrossesWater(approach, hit.point, river, sea);
      const effD = hit.dist + (crossesW ? 35 : 0);
      if (!crossesOther && effD < bestD) {
        bestD = effD;
        bestPt = hit.point;
      }
    }

    if (bestPt && dist(approach, bestPt) < 65) {
      const pts = resamplePolyline([gPos, approach, bestPt], 1.3);
      const w = Math.max(streetW, mainW * 0.88);
      clippedRoads.push({
        id: `r_cit_gate_${seq++}`,
        tier: 'main',
        width: w,
        points: pts,
        polygon: polylineToRibbon(pts, w * 0.5),
        fromNodeId: `rn_cg_a_${seq}`,
        toNodeId: `rn_cg_b_${seq}`,
      });
    }
  }

  const roadNodes: RoadNode[] = [];
  let nSeq = 0;
  for (const pl of plazas) {
    roadNodes.push({ id: `rn_pl_${pl.id}`, pos: pl.center, kind: 'plaza', radius: pl.radius });
  }
  const addJ = (pos: Vec2, radius: number) => {
    for (const n of roadNodes) {
      if (dist(n.pos, pos) < 1.1) {
        n.radius = Math.max(n.radius, radius);
        return;
      }
    }
    roadNodes.push({ id: `rn_post_${nSeq++}`, pos, kind: 'junction', radius });
  };
  for (const r of clippedRoads) {
    if (r.tier === 'dirt' || r.points.length < 2) continue;
    addJ(r.points[0], r.width * 0.5);
    addJ(r.points[r.points.length - 1], r.width * 0.5);
  }

  const riverBridges = buildExactCityRiverBridges(clippedRoads, river, sea);
  const junctionDisks = roadNodes
    .filter((n) => n.kind !== 'plaza')
    .map((n) => circlePoly(n.pos, n.radius, 10));
  const pavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...clippedRoads.filter((r) => r.tier !== 'dirt').map((r) => r.polygon),
  ]);

  void wallInnerPoly;

  return {
    roadNodes,
    roads: clippedRoads,
    pavedSurface,
    junctionDisks,
    riverBridges,
    portBridges: roadRes.portBridges,
  };
}
