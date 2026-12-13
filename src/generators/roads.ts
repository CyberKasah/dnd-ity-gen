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
import { getStreetTopologyScript } from './urban_scripts';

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
    const cen = polyCentroid(poly);
    const isIsland =
      river !== null &&
      river.islandPolys.some((isl) => polyArea(isl) > 20 && pointInPoly(cen, isl));
    // Мелкие переходные островки (>= 26 кл.²) сохраняем для сквозных дорожек и мостов (v52)!
    if (area < (isIsland ? 26 : 55)) continue;

    // Внутренний контур набережной + периметра зоны (для мелкого островка берем более мягкий отступ 1.35)
    const insetRaw = offsetPoly(poly, isIsland ? (area < 130 ? 1.25 : 1.95) : 2.25);
    let insetPoly: Polygon =
      insetRaw.length >= 4 && polyArea(insetRaw) > 22
        ? smoothPolyChaikin(simplifyPoly(insetRaw, 0.24), 1, 0.18)
        : [];

    // Защита от заезда на реку: выталкиваем точки ближе `minDryClear` от воды обратно на сушу
    // (без сглаживания-укорачивания, чтобы набережная повторяла КАЖДЫЙ изгиб берега!)
    if (insetPoly.length >= 4 && river?.depthField) {
      const minDryClear = isIsland ? 1.85 : 2.25;
      insetPoly = insetPoly.map((pt) => {
        let p = pt;
        for (let iter = 0; iter < 6; iter++) {
          const dVal = sampleRiverDepth(p, river);
          if (dVal <= -minDryClear) break;
          const eps = 0.55;
          const gx = sampleRiverDepth({ x: p.x + eps, y: p.y }, river) - sampleRiverDepth({ x: p.x - eps, y: p.y }, river);
          const gy = sampleRiverDepth({ x: p.x, y: p.y + eps }, river) - sampleRiverDepth({ x: p.x, y: p.y - eps }, river);
          const gl = Math.hypot(gx, gy);
          if (gl < 1e-5) break;
          const push = clamp(dVal + minDryClear + 0.2, 0.25, 1.6);
          p = { x: p.x - (gx / gl) * push, y: p.y - (gy / gl) * push };
        }
        return p;
      });
    }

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
      if (distToPolyEdges(p, wallInnerPoly) < 2.0) continue;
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
        if (distToPolyEdges(m, wallInnerPoly) < 2.2) continue;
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

        // ЖЁСТКОЕ ПРАВИЛО ПЕРПЕНДИКУЛЯРНОСТИ МОСТА К РЕКЕ (v42):
        // Мост ОБЯЗАН пересекать русло под углом >= ~60° (|dot(bridgeDir, riverTang)| <= 0.48),
        // чтобы НИКОГДА не строились длинные косые мосты вдоль течения воды!
        const brDir = norm(sub(pB, pA));
        let minBrFlowDist = Infinity;
        let flowTang: Vec2 = { x: 1, y: 0 };
        for (const br of river.branches) {
          if (br.centerline.length < 2) continue;
          const h = nearestOnPolyline(m, br.centerline);
          if (h.dist < minBrFlowDist) {
            minBrFlowDist = h.dist;
            flowTang = h.tangent;
          }
        }
        const flowAlign = Math.abs(dot(brDir, flowTang));
        if (flowAlign > 0.48) continue;

        // Если одна из зон — остров, и на него уже ведёт мост с другой стороны, даём сильный бонус
        // за ПРЯМОЕ продолжение трассы через противоположный рукав (вместо косого объезда)!
        let islandAlignBonus = 0;
        const isIslandPair = zones[idxA].isIsland || zones[idxB].isIsland;
        if (isIslandPair && chosen.length > 0) {
          for (const ex of chosen) {
            if (ex.zoneA === idxA || ex.zoneB === idxA || ex.zoneA === idxB || ex.zoneB === idxB) {
              const exDir = norm(sub(ex.bankB, ex.bankA));
              const align = Math.abs(dot(brDir, exDir));
              const endProx = Math.min(
                dist(pA, ex.bankA),
                dist(pA, ex.bankB),
                dist(pB, ex.bankA),
                dist(pB, ex.bankB)
              );
              if (align > 0.72 && endProx < 16.0) {
                islandAlignBonus = Math.max(islandAlignBonus, align * 24.0 - endProx * 0.8);
              }
            }
          }
        }

        const dHub = dist(m, hubPt);
        const wallClear = Math.min(distToPolyEdges(m, wallInnerPoly), 26);
        const minExD =
          chosen.length > 0 ? Math.min(...chosen.map((ex) => dist(ex.center, m))) : 40;
        const spreadBonus = minDistFromExisting > 18 ? Math.min(minExD, 45) * 0.45 : 0;

        const score =
          -waterSpan * 3.1 -
          totalD * 0.75 -
          flowAlign * 24.0 -
          dHub * 0.2 +
          wallClear * 0.32 +
          spreadBonus +
          islandAlignBonus;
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
  // Главные берега и крупные жилые острова (>= 130 кл.²) соединяем в первую очередь (v52),
  // а мелкие переходные островки подключаем сквозной парой мостов + пешеходной дорожкой ниже!
  const majorZones = zones.filter((z) => !z.isIsland || z.area >= 130);
  const activeZoneIndices =
    majorZones.length >= 2 ? majorZones.map((z) => z.id) : zones.map((z) => z.id);

  pairOrder.length = 0;
  for (let idxA = 0; idxA < activeZoneIndices.length; idxA++) {
    for (let idxB = idxA + 1; idxB < activeZoneIndices.length; idxB++) {
      pairOrder.push([activeZoneIndices[idxA], activeZoneIndices[idxB]]);
    }
  }
  pairOrder.sort((a, b) => {
    const scoreA = zones[a[0]].area + zones[a[1]].area + (zones[a[0]].isIsland || zones[a[1]].isIsland ? 500 : 0);
    const scoreB = zones[b[0]].area + zones[b[1]].area + (zones[b[0]].isIsland || zones[b[1]].isIsland ? 500 : 0);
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

  // --- ПРОХОД 2: АВТО-РАСЧЁТ МОСТОВ ПО ДЛИНЕ РЕКИ В ГОРОДЕ + `extraRiverBridges` (v44) ---
  // Если река длинная (пересекает весь город), 1 моста недостаточно — ставим 2–3 равномерно разнесённых моста
  // в пределах `config.maxBridges` (+ любые дополнительные мосты из ползунка `extraRiverBridges`)!
  let shoreSpan = 0;
  if (zoneShorePts.length >= 1 && zoneShorePts[0].length >= 2) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of zoneShorePts[0]) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    shoreSpan = Math.hypot(maxX - minX, maxY - minY);
  }
  const autoCrossings = shoreSpan >= 115 ? 3 : shoreSpan >= 58 ? 2 : 1;
  const extrasWanted = clamp(Math.round(config.extraRiverBridges ?? 0), 0, 6);
  const desiredTotal = clamp(
    Math.max(chosen.length, autoCrossings) + extrasWanted,
    1,
    config.maxBridges
  );
  const minSpreadDist = clamp(shoreSpan / (desiredTotal + 0.65), 22.0, 46.0);

  while (chosen.length < desiredTotal && chosen.length < config.maxBridges) {
    let addedOne = false;
    for (const [i, j] of pairOrder) {
      const br = findBestBridgeForPair(i, j, minSpreadDist);
      if (br) {
        chosen.push(br);
        addedOne = true;
        break;
      }
    }
    if (!addedOne) break;
  }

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

  // Честные ширины улиц и переулков (v54 — 1–3 клетки, никогда не раздуваются в 10-клеточные «взлётки»!)
  const streetW = clamp(config.streetWidth, 1.0, 3.2);
  const alleyW = clamp(config.alleyWidth, 0.7, Math.min(2.0, streetW * 0.92));
  const mainW = clamp(Math.max(config.mainRoadWidth, streetW + 0.3), 1.6, 3.8);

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

  const isParallelDuplicate = (pts: Vec2[], minSep = 7.4): boolean => {
    if (pts.length < 2) return true;
    const len = polylineLength(pts);
    if (len < 3.0) return true;
    const sampleCount = Math.max(4, Math.min(10, Math.floor(len / 3.2)));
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
        // Ровно 1 полноценный дом + полосы дорог (~7.2–8.8 кл.), не ломает плотные кварталы и сетки!
        const isOrthoSep = config.layout === 'grid' || config.layout === 'linear';
        const effSep = isOrthoSep
          ? Math.max(5.6, (r.width + streetW) * 0.5 + 3.6)
          : Math.max(minSep, (r.width + streetW) * 0.5 + clamp(config.minHouseSize * 0.85, 4.4, 6.4));
        if (hit.dist < effSep && Math.abs(dot(dir, hit.tangent)) > 0.78) {
          closeSameDir = true;
          break;
        }
      }
      if (closeSameDir) nearHits++;
    }
    return nearHits >= Math.max(2, Math.ceil((sampleCount - 1) * 0.58));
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
    // Автоматически сглаживаем резкие ломаные повороты на коротких звеньях (>= 3 точек),
    // чтобы дороги у ворот и набережных текли плавно без «лесенок» и ступенек (v42)!
    let preSmooth = rawCtrl;
    const isOrthoCfg = config.layout === 'grid' || config.layout === 'linear';
    if (!smooth && rawCtrl.length >= 3 && !isOrthoCfg && !allowRiver) {
      const smoothedPts: Vec2[] = [rawCtrl[0]];
      for (let i = 1; i < rawCtrl.length - 1; i++) {
        const pr = rawCtrl[i - 1];
        const cu = rawCtrl[i];
        const nx = rawCtrl[i + 1];
        const d1 = dist(pr, cu);
        const d2 = dist(cu, nx);
        if (d1 > 0.4 && d2 > 0.4) {
          const u1 = norm(sub(pr, cu));
          const u2 = norm(sub(nx, cu));
          if (dot(u1, u2) > -0.82) {
            smoothedPts.push(lerp(cu, pr, 0.24), lerp(cu, nx, 0.24));
            continue;
          }
        }
        smoothedPts.push(cu);
      }
      smoothedPts.push(rawCtrl[rawCtrl.length - 1]);
      preSmooth = smoothedPts;
    }

    const sampled = smooth
      ? resamplePolyline(sampleCatmullRom(preSmooth, 8), 1.4)
      : resamplePolyline(preSmooth, 1.4);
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
    if (checkParallel && isParallelDuplicate(sampled, tier === 'alley' ? 6.4 : 7.6)) {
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

  // --- ЧИСТЫЙ ВНУТРЕННИЙ КОНТУР ГОРОДА (v38): набережные реки всегда доходят ровно до стен и ворот! ---
  const perimeterInset = isUnwalled ? 2.0 : 2.3;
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
                if (d > 0.15 && d < bestD && pointInPoly(h, wallInnerPoly) && !segmentCrossesWater(endPt, h, river, sea)) {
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
    const seaOutDirUnw: Vec2 | null = sea
      ? sea.side === 'south'
        ? { x: 0, y: 1 }
        : sea.side === 'north'
          ? { x: 0, y: -1 }
          : sea.side === 'east'
            ? { x: 1, y: 0 }
            : { x: -1, y: 0 }
      : null;

    for (const d of dirs) {
      let hit = rayHitPoly(cityCenter, d, wallInnerPoly) ?? add(cityCenter, scale(d, 35));
      const isSeaSideDir = seaOutDirUnw !== null && dot(d, seaOutDirUnw) > 0.7;

      // Если это морская сторона в открытом городе (без стен, со рвом или без рва!) —
      // НИКОГДА не пропускаем выезд в порт! Если река течёт прямо по центру, сдвигаем въезд на сухой берег!
      if (isSeaSideDir && sea) {
        if (river && isInWater(hit, river, sea)) {
          const sideTan = perp(d);
          let foundDryHit: Vec2 | null = null;
          for (const shift of [12, -12, 22, -22, 32, -32]) {
            const shiftedOrigin = add(cityCenter, scale(sideTan, shift));
            const candHit = rayHitPoly(shiftedOrigin, d, wallInnerPoly);
            if (candHit && !isInWater(candHit, river, sea) && !pointInPoly(candHit, sea.beachPoly)) {
              foundDryHit = candHit;
              break;
            }
          }
          if (foundDryHit) hit = foundDryHit;
          else continue;
        }
        const outer = extendToMapBorder(hit, d, W, H);
        const inner = add(hit, scale(d, -4.2));
        entries.push({ outer, gate: hit, inner, normal: d });
        continue;
      }

      if (sea && pointInPoly(hit, sea.beachPoly)) continue;
      if (river && isInWater(hit, river, sea)) continue;
      const outer = extendToMapBorder(hit, d, W, H);
      if (sea && pointInPoly(outer, sea.waterPoly)) continue;
      const inner = add(hit, scale(d, -4.0));
      entries.push({ outer, gate: hit, inner, normal: d });
    }
  }

  const seaOutVec: Vec2 | null = sea
    ? sea.side === 'south'
      ? { x: 0, y: 1 }
      : sea.side === 'north'
        ? { x: 0, y: -1 }
        : sea.side === 'east'
          ? { x: 1, y: 0 }
          : { x: -1, y: 0 }
    : null;

  // Определяем ЕДИНСТВЕННЫЕ главные портовые ворота (смотрящие прямо на море, dot > 0.62)
  const harborGateSet = new Set<number>();
  if (sea && seaOutVec && entries.length > 0) {
    let bestSeaIdx = -1;
    let bestSeaDot = 0.62;
    for (let i = 0; i < entries.length; i++) {
      const d = dot(entries[i].normal, seaOutVec);
      if (d > bestSeaDot) {
        bestSeaDot = d;
        bestSeaIdx = i;
      }
    }
    if (bestSeaIdx >= 0) {
      harborGateSet.add(bestSeaIdx);
    }
  }

  // Загородные выездные тракты от ворот до края карты (главные портовые ворота уходят в порт в блоке 4!)
  for (let ei = 0; ei < entries.length; ei++) {
    const ent = entries[ei];
    if (harborGateSet.has(ei)) {
      const stepOut = add(ent.gate, scale(ent.normal, 3.2));
      pushRoad('main', mainW, [ent.inner, ent.gate, stepOut], false, true, false, 'r_port');
      continue;
    }

    // 100% ПРЯМОЙ проезд от `ent.inner` сквозь надвратные башни И строго по оси моста через весь ров!
    const straightStemLen =
      config.wallThickness * 0.5 +
      (config.moatType !== 'none' ? config.moatWidth + 5.2 : 4.2);
    const bridgeClearPt = add(ent.gate, scale(ent.normal, straightStemLen));
    const straightInPt = add(ent.gate, scale(ent.normal, -(config.wallThickness * 0.5 + 3.6)));

    // Если боковые ворота выходят прямо на каменную платформу порта — просто стыкуем с портом без разворота вдоль рва!
    if (sea && sea.quayPoly.length >= 3 && pointInPoly(bridgeClearPt, sea.quayPoly)) {
      const intoPort = add(bridgeClearPt, scale(ent.normal, 2.6));
      pushRoad('main', mainW, [ent.inner, straightInPt, ent.gate, bridgeClearPt, intoPort], false, true, false, 'r_port');
      continue;
    }

    // Если боковые ворота целят в море — отворачиваем их ПЛАВНО НАРУЖУ от рва к боковому краю карты
    // (dot(safeDir, ent.normal) >= 0.35 -> НИКОГДА не загибается назад вдоль внешней стенки рва!)
    let targetOuter = ent.outer;
    if (sea && seaOutVec && pointInPoly(targetOuter, sea.waterPoly)) {
      const sideVec = perp(seaOutVec);
      const sideSign = dot(sub(ent.gate, cityCenter), sideVec) >= 0 ? 1 : -1;
      const alongSide = scale(sideVec, sideSign);
      let safeDir = norm(add(scale(alongSide, 0.94), scale(seaOutVec, 0.12)));
      if (dot(safeDir, ent.normal) < 0.35) {
        safeDir = norm(add(scale(alongSide, 0.72), scale(ent.normal, 0.68)));
      }
      targetOuter = extendToMapBorder(bridgeClearPt, safeDir, W, H);
    }

    let exitPath: Vec2[];
    if (dist(bridgeClearPt, targetOuter) > 8.0) {
      const outSpanDir = norm(sub(targetOuter, bridgeClearPt));
      const midOut = add(
        lerp(bridgeClearPt, targetOuter, 0.52),
        scale(perp(outSpanDir), rng.range(-1.6, 1.6) * config.roadCurviness)
      );
      const curvedTail = resamplePolyline(sampleCatmullRom([bridgeClearPt, midOut, targetOuter], 8), 1.6);
      const straightSpan = resamplePolyline([ent.inner, straightInPt, ent.gate, bridgeClearPt], 1.4);
      exitPath = [...straightSpan, ...curvedTail.slice(1)];
    } else {
      exitPath = resamplePolyline([ent.inner, straightInPt, ent.gate, targetOuter], 1.4);
    }

    const added = pushRoad('main', mainW, exitPath, false, true, false);
    if (!added) {
      pushRoad('main', mainW, [ent.inner, ent.gate, bridgeClearPt, targetOuter], false, true, false);
    }
  }

  // --- 2. ТОЧНЫЕ КОНТУРНЫЕ НАБЕРЕЖНЫЕ И ПЕРИМЕТР КАЖДОЙ СУХОЙ ЗОНЫ (БЕРЕГА И ОСТРОВОВ!) ---
  // Каждый берег и остров получает свой замкнутый гладкий контур набережной+периметра,
  // на который идеально приходят все улицы и с которого уходят мосты!
  const ringW = !isUnwalled && config.hasRingRoad ? Math.max(streetW, mainW * 0.88) : streetW;

  const embankmentPolylines: Vec2[][] = [];
  for (const z of landZones) {
    // На мелких переходных островках (< 130 кл.²) НЕ делаем круговую набережную —
    // вместо неё прокладываем аккуратную сквозную дорожку между двумя мостами на оба берега (v52)!
    if (z.isIsland && z.area < 130) continue;
    if (z.insetPoly.length < 4) continue;
    const closedLoop = [...z.insetPoly, z.insetPoly[0]];
    const dense = resamplePolyline(closedLoop, 1.45);
    let seg: Vec2[] = [];
    const flushZoneLoop = () => {
      if (seg.length >= 2 && polylineLength(seg) >= 4.5) {
        const added = pushRoad(
          'street',
          z.isIsland ? streetW * 0.92 : ringW,
          seg,
          false,
          false,
          false,
          'r_embank'
        );
        if (added) embankmentPolylines.push(added.points);
      }
      seg = [];
    };
    for (const p of dense) {
      // Если кольцевая вдоль стен выключена — рисуем СТРОГО вдоль РЕЧНОГО берега (<= 3.9 кл. от воды) и островов,
      // чтобы набережная НЕ разворачивалась шпилькой вдоль городской стены у водных ворот!
      const dToRiver =
        river !== null
          ? river.depthField
            ? -sampleRiverDepth(p, river)
            : 2.5
          : 999;
      const nearRiver = z.isIsland || (river !== null && dToRiver <= 3.9);
      const skipWallPart = !isUnwalled && !config.hasRingRoad && !nearRiver;
      const bad =
        skipWallPart ||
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

  // Прокладываем каждый запланированный мост от набережной A к набережной B с плавным предмостным выездом!
  for (const cr of plannedCrossings) {
    const bDir = norm(sub(cr.bankB, cr.bankA));
    const extA = add(cr.bankA, scale(bDir, -1.6));
    const extB = add(cr.bankB, scale(bDir, 1.6));
    const startPt =
      pointInPoly(extA, wallInnerPoly) && !isInWater(extA, river, sea) && !citKeepOuts.some((ko) => pointInPoly(extA, ko))
        ? extA
        : cr.bankA;
    const endPt =
      pointInPoly(extB, wallInnerPoly) && !isInWater(extB, river, sea) && !citKeepOuts.some((ko) => pointInPoly(extB, ko))
        ? extB
        : cr.bankB;
    pushRoad('main', Math.max(streetW * 1.15, mainW * 0.96), [startPt, cr.bankA, cr.bankB, endPt], false, true, false);
  }

  // --- 3.5. МЕЛКИЕ ПЕРЕХОДНЫЕ ОСТРОВКИ: АККУРАТНАЯ ДОРОЖКА ПО ОСТРОВУ + МОСТЫ НА ОБА БЕРЕГА (v52)! ---
  // Работает и для одиночного переходного островка, и для многоостровных рек (дельта / рукава)!
  if (river && config.riverMode !== 'edge' && config.maxBridges > 0) {
    const smallIslands = landZones.filter(
      (z) =>
        z.isIsland &&
        z.area >= 26 &&
        z.area < 130 &&
        distToPolyEdges(z.center, wallInnerPoly) >= 4.2 &&
        !isNearWaterfall(z.center, river, 4.8) &&
        !(sea && pointInPoly(z.center, sea.harborZonePoly))
    );

    const islandWalkW = clamp(Math.max(alleyW * 1.18, streetW * 0.86), 1.65, streetW);
    let transitionalUsed = 0;

    for (const isl of smallIslands) {
      if (transitionalUsed >= 2) break;
      // Пропускаем островок, если рядом уже есть крупный мост (< 16 кл.)
      if (plannedCrossings.some((cr) => dist(cr.center, isl.center) < 16.0)) continue;

      // Находим локальное направление течения реки рядом с островком -> перпендикуляр к реке!
      let flowTang: Vec2 = { x: 1, y: 0 };
      let bestBrD = Infinity;
      for (const br of river.branches) {
        if (br.centerline.length < 2) continue;
        const h = nearestOnPolyline(isl.center, br.centerline);
        if (h.dist < bestBrD) {
          bestBrD = h.dist;
          flowTang = h.tangent;
        }
      }
      const crossN = perp(flowTang);

      // Ищем чистый выход на ОБА берега (или на соседний остров/берег) в обе стороны от центра островка!
      const castToOppositeShore = (dir: Vec2): { islEdge: Vec2; oppBank: Vec2 } | null => {
        let lastOnIsl: Vec2 = isl.center;
        let sawWater = false;
        let oppShore: Vec2 | null = null;
        for (let d = 0.6; d <= 34.0; d += 0.75) {
          const p = add(isl.center, scale(dir, d));
          if (!pointInPoly(p, wallInnerPoly) || distToPolyEdges(p, wallInnerPoly) < 2.2) return null;
          if (sea && pointInPoly(p, sea.waterPoly)) return null;
          if (isNearWaterfall(p, river, 3.8)) return null;
          if (citKeepOuts.some((ko) => pointInPoly(p, ko))) return null;

          const wet = isInWater(p, river, null);
          if (!wet && !sawWater) {
            if (pointInPoly(p, isl.poly)) lastOnIsl = p;
          } else if (wet) {
            sawWater = true;
          } else if (sawWater && !wet) {
            oppShore = add(p, scale(dir, 1.8));
            break;
          }
        }
        if (!oppShore || !pointInPoly(oppShore, wallInnerPoly) || isInWater(oppShore, river, sea)) {
          return null;
        }
        // Привязываем приземление к ближайшей набережной/улице на том берегу
        let snappedOpp = oppShore;
        let bestSnap = 7.5;
        for (const ep of embankmentPolylines) {
          const h = nearestOnPolyline(oppShore, ep);
          if (h.dist < bestSnap && !segmentCrossesWater(oppShore, h.point, river, sea)) {
            bestSnap = h.dist;
            snappedOpp = h.point;
          }
        }
        return { islEdge: lastOnIsl, oppBank: snappedOpp };
      };

      // Пробуем строгий перпендикуляр и ±18° для идеального попадания по берегам
      let bestPair: { sideA: { islEdge: Vec2; oppBank: Vec2 }; sideB: { islEdge: Vec2; oppBank: Vec2 } } | null = null;
      let bestSpanSum = Infinity;
      for (const angOff of [0, 0.28, -0.28]) {
        const dA = rotate(crossN, angOff);
        const dB = scale(dA, -1);
        const sideA = castToOppositeShore(dA);
        const sideB = castToOppositeShore(dB);
        if (!sideA || !sideB) continue;
        const spanSum = dist(sideA.islEdge, sideA.oppBank) + dist(sideB.islEdge, sideB.oppBank);
        if (spanSum < bestSpanSum) {
          bestSpanSum = spanSum;
          bestPair = { sideA, sideB };
        }
      }

      if (bestPair) {
        // Единая плавная сквозная тропа: Берег A -> Мост 1 -> Дорожка по островку -> Мост 2 -> Берег B!
        const walkPts = resamplePolyline(
          [
            bestPair.sideA.oppBank,
            bestPair.sideA.islEdge,
            isl.center,
            bestPair.sideB.islEdge,
            bestPair.sideB.oppBank,
          ],
          1.35
        );
        const added = pushRoad('street', islandWalkW, walkPts, false, true, false, 'r_isl_walk');
        if (added) {
          transitionalUsed++;
        }
      }
    }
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

    const qStart = Math.floor(sea.coastLine.length * 0.09);
    const qEnd = Math.ceil(sea.coastLine.length * 0.91);
    // Портовый проспект и портовый мост через устье идут на чистом сухом участке (9.6 кл. от воды),
    // далеко южнее стыка реки со рвом, чтобы мост никогда не заезжал на ров!
    const aveLine = resamplePolyline(
      sea.coastLine
        .slice(qStart, qEnd + 1)
        .map((p) => add(p, scale(seaIn, 9.6)))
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

    // ГАРАНТИРОВАННАЯ ГЛАВНАЯ КАМЕННАЯ ДОРОГА ИЗ ГОРОДСКИХ ВОРОТ В ПОРТ (v24):
    const connectGateToHarbor = (ent: VirtualEntry, segs: Vec2[][]): boolean => {
      let bestJoin: Vec2 | null = null;
      let bestScore = Infinity;

      for (const seg of segs) {
        const denseSeg = resamplePolyline(seg, 1.6);
        for (const cand of denseSeg) {
          if (pointInPoly(cand, sea.waterPoly)) continue;
          if (river && isInWater(cand, river, null)) continue;
          const d = dist(ent.gate, cand);
          if (d > 75) continue;
          const dirTo = norm(sub(cand, ent.gate));
          const alignPen = (1 - dot(dirTo, ent.normal)) * 16;
          const crossesRiv = river !== null && segmentCrossesWater(ent.gate, cand, river, null);
          const score = d + alignPen + (crossesRiv ? 28 : 0);
          if (score < bestScore) {
            bestScore = score;
            bestJoin = cand;
          }
        }
      }
      if (!bestJoin) return false;

      const stepOut = add(ent.gate, scale(ent.normal, Math.max(4.5, config.moatWidth + 3.2)));
      let snappedInner = ent.inner;
      if (isUnwalled && embankmentPolylines.length > 0) {
        let bestInD = 18.0;
        for (const ep of embankmentPolylines) {
          const hit = nearestOnPolyline(ent.gate, ep);
          if (hit.dist < bestInD && !segmentCrossesWater(ent.gate, hit.point, river, sea)) {
            bestInD = hit.dist;
            snappedInner = hit.point;
          }
        }
      }

      const directDry = !segmentCrossesWater(ent.gate, bestJoin, river, sea);
      if (directDry) {
        const dir = norm(sub(bestJoin, ent.gate));
        const endOverlap = add(bestJoin, scale(dir, 0.9));
        pushRoad('main', mainW * 0.96, [snappedInner, ent.gate, bestJoin, endOverlap], false, true, false, 'r_port');
        return true;
      }

      if (!pointInPoly(stepOut, sea.waterPoly)) {
        pushRoad('main', mainW * 0.96, [snappedInner, ent.gate, stepOut, bestJoin], false, true, false, 'r_port');
        return true;
      }
      return false;
    };

    // Подключаем ТОЛЬКО главные портовые ворота (смотрящие прямо на порт),
    // БЕЗ вертикальных «лестниц» по бокам от юго-западных и юго-восточных загородных ворот!
    let connectedAnyHarborGate = false;
    for (const ei of harborGateSet) {
      if (connectGateToHarbor(entries[ei], dryPortSegments)) {
        connectedAnyHarborGate = true;
      }
    }

    // Если ни одни ворота не смотрели прямо на море — подключаем ближайшие к центру порта!
    if (!connectedAnyHarborGate && dryPortSegments.length > 0 && entries.length > 0) {
      const portMid = aveLine[Math.floor(aveLine.length * 0.5)] ?? cityCenter;
      const bestEnt = entries
        .slice()
        .sort((a, b) => dist(a.gate, portMid) - dist(b.gate, portMid))[0];
      if (bestEnt && dist(bestEnt.gate, portMid) < 68) {
        connectGateToHarbor(bestEnt, dryPortSegments);
      }
    }

    // Хелпер: дотягивает внутренний конец портового съезда прямо до ближайшей городской периметровой дороги
    // (убирает тупиковые обрывы мостов за 2 клетки до улицы в открытых городах со рвом!)
    const snapInnerToCityPerimeter = (gatePt: Vec2, fallbackInner: Vec2): Vec2 => {
      let bestP = fallbackInner;
      let bestD = 18.0;
      for (const ep of embankmentPolylines) {
        const hit = nearestOnPolyline(gatePt, ep);
        if (hit.dist < bestD && !segmentCrossesWater(gatePt, hit.point, river, sea)) {
          bestD = hit.dist;
          bestP = hit.point;
        }
      }
      return bestP;
    };

    // В открытом городе БЕЗ стен (как со рвом, так и без рва!) добавляем 1–2 прямых портовых съезда
    // с левого/правого берегов, состыкованных НАПРЯМУЮ с городской периметровой улицей!
    if (isUnwalled && dryPortSegments.length > 0) {
      const sideTan = perp(seaOut);
      for (const shiftFrac of [-0.26, 0.26]) {
        const shiftDist = (sea.side === 'south' || sea.side === 'north' ? W : H) * shiftFrac;
        const probeOrig = add(cityCenter, scale(sideTan, shiftDist));
        const rimHit = rayHitPoly(probeOrig, seaOut, wallInnerPoly);
        if (!rimHit) continue;
        if (river && isInWater(rimHit, river, sea)) continue;
        if (entries.some((e) => dist(e.gate, rimHit) < 16.0)) continue;
        const innerPt = snapInnerToCityPerimeter(rimHit, add(rimHit, scale(seaOut, -9.5)));
        const fakeEnt: VirtualEntry = {
          outer: extendToMapBorder(rimHit, seaOut, W, H),
          gate: rimHit,
          inner: innerPt,
          normal: seaOut,
        };
        connectGateToHarbor(fakeEnt, dryPortSegments);
      }
    }

    // НЕЗАВИСИМЫЕ ПОРТОВЫЕ МОСТЫ между частями порта через устья реки (v45)!
    if (config.portBridgesEnabled && river) {
      const pStyle = config.portBridgeStyle === 'wood' ? 'wood' : 'stone';
      const gapsToBridge: { a: Vec2; b: Vec2 }[] = [...riverMouthGaps];

      // Если устье реки пересекает набережную ближе к воде (4.6 кл. от берега), добавляем мост набережной!
      const quayLine = resamplePolyline(
        sea.coastLine
          .slice(qStart, qEnd + 1)
          .map((p) => add(p, scale(seaIn, 4.6)))
          .filter((p) => p.x > 2 && p.x < W - 2 && p.y > 2 && p.y < H - 2 && !pointInPoly(p, sea.waterPoly)),
        1.1
      );
      let qInWet = false;
      let qStartPt: Vec2 | null = null;
      for (const qp of quayLine) {
        const wet = isInWater(qp, river, null);
        if (wet) {
          if (!qInWet) {
            qInWet = true;
            qStartPt = qp;
          }
        } else if (qInWet) {
          qInWet = false;
          if (qStartPt) {
            const cTest = mid(qStartPt, qp);
            if (!gapsToBridge.some((g) => dist(mid(g.a, g.b), cTest) < 12.0)) {
              gapsToBridge.push({ a: qStartPt, b: qp });
            }
            qStartPt = null;
          }
        }
      }

      for (const gap of gapsToBridge) {
        const span = dist(gap.a, gap.b);
        if (span < 1.5 || span > 56) continue;
        const c = mid(gap.a, gap.b);
        const deepSeaProbe = add(c, scale(seaIn, 2.2));
        if (pointInPoly(c, sea.waterPoly) && pointInPoly(deepSeaProbe, sea.waterPoly)) continue;
        if (portBridges.some((pb) => dist(pb.center, c) < 8.5)) continue;
        const ang = angleOf(sub(gap.b, gap.a));
        const len = span + 3.2;
        const wid = pStyle === 'wood' ? Math.max(2.4, portAveW + 0.5) : Math.max(2.9, portAveW + 0.85);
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

  // Опорные точки по набережным всех сухих зон с сохранением их цепочек,
  // чтобы главные тракты текли ПО ИЗГИБУ НАБЕРЕЖНОЙ, а не резали прямую хорду рядом с ней!
  const embNodeChains: number[][] = [];
  const embNodeSet = new Set<number>();

  for (const z of landZones) {
    const loop = z.insetPoly.length >= 4 ? z.insetPoly : z.poly;
    const sampled = resamplePolyline([...loop, loop[0]], 6.8);
    const chain: number[] = [];
    for (const p of sampled) {
      if (isInWater(p, river, sea)) continue;
      // Переиспользуем ближайший узел (например, вход моста bankA/bankB!), если он рядом
      let existingIdx = -1;
      for (let k = 0; k < navNodes.length; k++) {
        if (dist(navNodes[k], p) < 4.8) {
          existingIdx = k;
          break;
        }
      }
      if (existingIdx === -1) {
        existingIdx = navNodes.length;
        navNodes.push(p);
      }
      embNodeSet.add(existingIdx);
      if (chain.length === 0 || chain[chain.length - 1] !== existingIdx) {
        chain.push(existingIdx);
      }
    }
    if (chain.length >= 2) embNodeChains.push(chain);
  }

  interface NavEdge {
    to: number;
    cost: number;
    crossingIdx: number;
    isEmbankEdge?: boolean;
  }
  const navAdj: NavEdge[][] = Array.from({ length: navNodes.length }, () => []);
  const embEdgeKeys = new Set<string>();

  // Хелпер: проверяет, не идёт ли хорда [a, b] параллельно САМОЙ РЕКЕ в узкой полоске (< 6.5 кл. от воды),
  // НЕ касаясь Главной площади `hubPt`!
  const runsParallelNearRiverBank = (a: Vec2, b: Vec2): boolean => {
    if (!river || embankmentPolylines.length === 0) return false;
    if (dist(a, hubPt) < 2.0 || dist(b, hubPt) < 2.0) return false;
    const len = dist(a, b);
    if (len < 7.0) return false;
    const dir = norm(sub(b, a));
    let hits = 0;
    for (const f of [0.25, 0.5, 0.75]) {
      const pt = lerp(a, b, f);
      const dRiv = river.depthField ? -sampleRiverDepth(pt, river) : 20;
      if (dRiv > 8.2) continue;
      for (const ep of embankmentPolylines) {
        const hit = nearestOnPolyline(pt, ep);
        if (hit.dist < 7.8 && Math.abs(dot(dir, hit.tangent)) >= 0.72) {
          hits++;
          break;
        }
      }
    }
    return hits >= 2;
  };

  // 1) Рёбра вдоль набережных: честная стоимость `0.95×` (НЕ воруют главные тракты у Главной площади!)
  for (const chain of embNodeChains) {
    for (let k = 0; k < chain.length; k++) {
      const u = chain[k];
      const v = chain[(k + 1) % chain.length];
      if (u === v) continue;
      const d = dist(navNodes[u], navNodes[v]);
      if (d > 18 || segmentCrossesWater(navNodes[u], navNodes[v], river, sea)) continue;
      if (segmentCrossesAnyPoly(navNodes[u], navNodes[v], citKeepOuts)) continue;
      const key = u < v ? `${u}|${v}` : `${v}|${u}`;
      if (embEdgeKeys.has(key)) continue;
      embEdgeKeys.add(key);
      navAdj[u].push({ to: v, cost: d * 0.95, crossingIdx: -1, isEmbankEdge: true });
      navAdj[v].push({ to: u, cost: d * 0.95, crossingIdx: -1, isEmbankEdge: true });
    }
  }

  // 2) Прямые магистрали к Главной площади (`hubNavIdx`) и к мостам (как в Watabou MFCG!):
  //    ворота на одном берегу с Главной площадью идут НАПРЯМУЮ в центр площади (`0.82×` бонус),
  //    а ворота на другом берегу — напрямую к мосту и от моста прямо в Главную площадь!
  for (let i = 0; i < navNodes.length; i++) {
    for (let j = i + 1; j < navNodes.length; j++) {
      const key = `${i}|${j}`;
      if (embEdgeKeys.has(key)) continue;
      const d = dist(navNodes[i], navNodes[j]);
      if (d > 140) continue;
      if (segmentCrossesWater(navNodes[i], navNodes[j], river, sea)) continue;
      if (segmentCrossesAnyPoly(navNodes[i], navNodes[j], citKeepOuts)) continue;
      if (!pointInPoly(mid(navNodes[i], navNodes[j]), wallInnerPoly)) continue;

      const touchesHub = i === hubNavIdx || j === hubNavIdx;
      const mult = touchesHub
        ? 0.82
        : runsParallelNearRiverBank(navNodes[i], navNodes[j])
          ? 2.2
          : 1.05;
      navAdj[i].push({ to: j, cost: d * mult, crossingIdx: -1 });
      navAdj[j].push({ to: i, cost: d * mult, crossingIdx: -1 });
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

  const topoScript = getStreetTopologyScript(config.layout);
  const gentleCurv = topoScript.orthoStrict
    ? 0
    : clamp(config.roadCurviness * 0.55 * topoScript.curvinessFactor, 0.08, 0.54);
  const isOrthoMode = topoScript.orthoStrict;

  const emitDryMainLeg = (a: Vec2, b: Vec2) => {
    const legLen = dist(a, b);
    if (legLen < 1.5) return;

    // Если участок главного тракта идёт прямо вдоль кромки реки (< 6.5 кл.) и НЕ заходит в Главную площадь,
    // мягко притягиваем его в изогнутую речную набережную (но прямые лучи в Главную площадь не трогаем!)
    if (embankmentPolylines.length > 0 && legLen >= 6.0 && runsParallelNearRiverBank(a, b)) {
      const steps = Math.max(4, Math.ceil(legLen / 2.2));
      const snapped: Vec2[] = [a];
      for (let s = 1; s < steps; s++) {
        const rawPt = lerp(a, b, s / steps);
        let bestPt = rawPt;
        let bestD = 9.0;
        for (const ep of embankmentPolylines) {
          const hit = nearestOnPolyline(rawPt, ep);
          if (hit.dist < bestD) {
            bestD = hit.dist;
            bestPt = hit.point;
          }
        }
        if (!isInWater(bestPt, river, sea)) snapped.push(bestPt);
      }
      snapped.push(b);
      if (snapped.length >= 2 && !segmentCrossesWater(snapped[0], snapped[snapped.length - 1], river, sea)) {
        pushRoad('main', mainW, snapped, false, false, false, 'r_embank');
        return;
      }
    }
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
    if (d > 14 && gentleCurv > 0.05) {
      const n = perp(norm(sub(b, a)));
      const amp = Math.min(d * 0.088, 4.2) * gentleCurv * (rng.chance(0.5) ? 1 : -1);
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

  // ГАРАНТИЯ WATABOU-ПЕРЕКРЁСТКА НА ГЛАВНОЙ ПЛОЩАДИ (v26):
  // Главная площадь — это всегда настоящий узел схождения 3–4 главных магистралей,
  // а НЕ тупиковый «пузырь» на обочине! Если в площадь пришло < 3 лучей (например, из-за реки),
  // добавляем недостающие главные лучи сквозь берег до периметра / набережной!
  if (!useCustomMainRouting && plazas.length > 0) {
    const incomingAngles: number[] = [];
    for (const r of roads) {
      if (r.tier !== 'main' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      for (let i = 0; i < r.points.length; i++) {
        if (dist(r.points[i], hubPt) < 4.5) {
          if (i > 0) incomingAngles.push(angleOf(sub(r.points[i - 1], hubPt)));
          if (i < r.points.length - 1) incomingAngles.push(angleOf(sub(r.points[i + 1], hubPt)));
        }
      }
    }
    const desiredDirs = [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5];
    for (const baseAng of desiredDirs) {
      const ang = isOrthoMode ? baseAng : baseAng + rng.range(-0.14, 0.14);
      // Минимум ~49° (0.85 rad) между лучами из Главной площади — 0 острых «бритвенных» клиньев!
      const covered = incomingAngles.some(
        (ia) => Math.abs(Math.atan2(Math.sin(ia - ang), Math.cos(ia - ang))) < 0.85
      );
      if (covered) continue;
      const dir: Vec2 = { x: Math.cos(ang), y: Math.sin(ang) };

      let endPt: Vec2 | null = null;
      for (let stepD = 6; stepD <= Math.max(W, H) * 0.55; stepD += 1.6) {
        const probe = add(hubPt, scale(dir, stepD));
        if (!pointInPoly(probe, streetDomain) || isInWater(probe, river, sea) || isInRiverOrBank(probe, river, 1.3)) {
          break;
        }
        if (citKeepOuts.some((ko) => pointInPoly(probe, ko))) break;
        endPt = probe;
      }
      if (endPt && dist(hubPt, endPt) >= 12.0) {
        let snappedEnd = endPt;
        let bestSnap = 6.0;
        for (const ep of embankmentPolylines) {
          const hit = nearestOnPolyline(endPt, ep);
          if (hit.dist < bestSnap && !segmentCrossesWater(hubPt, hit.point, river, sea)) {
            bestSnap = hit.dist;
            snappedEnd = hit.point;
          }
        }
        // Проверяем, чтобы новый луч не шёл рядом под острым углом с уже проложенной магистралью!
        const spokeDir = norm(sub(snappedEnd, hubPt));
        const midSpoke = mid(hubPt, snappedEnd);
        const grazesRoad = roads.some((r) => {
          if (r.tier === 'dirt' || r.points.length < 2) return false;
          const hit = nearestOnPolyline(midSpoke, r.points);
          return hit.dist < 9.0 && Math.abs(dot(spokeDir, hit.tangent)) > 0.65;
        });
        if (grazesRoad) continue;

        // В не-сеточных планировках даём лучу живой мягкий средневековый изгиб (не по линейке!)
        const dSpoke = dist(hubPt, snappedEnd);
        if (!isOrthoMode && dSpoke > 16) {
          const bendAmp = Math.min(dSpoke * 0.08, 3.6) * gentleCurv * (rng.chance(0.5) ? 1 : -1);
          const ctrlMid = add(midSpoke, scale(perp(spokeDir), bendAmp));
          if (
            pointInPoly(ctrlMid, streetDomain) &&
            !segmentCrossesWater(hubPt, ctrlMid, river, sea) &&
            !segmentCrossesWater(ctrlMid, snappedEnd, river, sea)
          ) {
            pushRoad('main', mainW * 0.94, [hubPt, ctrlMid, snappedEnd], true, false, false);
            incomingAngles.push(ang);
            continue;
          }
        }
        pushRoad('main', mainW * 0.94, [hubPt, snappedEnd], false, false, false);
        incomingAngles.push(ang);
      }
    }
  }

  // --- 6. ПОЛНОЦЕННАЯ ИНДИВИДУАЛЬНАЯ ГЕНЕРАЦИЯ ВСЕХ 8 АЛГОРИТМОВ УЛИЦ (v40) ---
  // Каждый из 8 режимов имеет собственный яркий характер, покрывает 100% ВСЕХ берегов города
  // (и с кольцевой у стен, и БЕЗ кольцевой!), и формирует замкнутые кварталы без «майнкрафтовых коробок»!

  // Вспомогательная функция: строит мягкую замкнутую коллекторную петлю внутри каждой сухой зоны
  // (на отступе `insetFromWall` от стен при `!hasRingRoad`), чтобы уличные кварталы естественно
  // замыкались вокруг всего города, не обрываясь в пустоте!
  // Строит замкнутую коллекторную улицу, ТОЧНО повторяющую форму городских стен в каждом крыле/выступе города (v54)!
  // Вместо старого рейкаста из центра (который отрезал правые выступы органических городов и оставлял 25 кл. пустоты),
  // использует честный `offsetPoly(wallInnerPoly, insetCells)` с разрывом вдоль реки и стыковкой с набережными!
  const emitInnerCollectorLoop = (
    insetFrac: number,
    jitterAmp: number,
    width: number,
    idPrefix = 'r_coll',
    smoothCurve = true
  ): Vec2[][] => {
    const builtLoops: Vec2[][] = [];
    // Преобразуем долю (0.48..0.90) в реальный метрический отступ от стены (клеток):
    // 0.80..0.90 -> ~6.2..8.2 кл. от стены (ровно 1 ряд домов вдоль стен в каждом крыле!),
    // 0.45..0.60 -> ~22..28 кл. (среднее внутреннее полукольцо).
    const minDim = Math.min(bounds.w, bounds.h);
    const insetCells =
      insetFrac >= 0.72
        ? clamp((1 - insetFrac) * 42.0, 5.4, 10.5)
        : clamp((1 - insetFrac) * minDim * 0.48, 16.0, minDim * 0.34);

    const rawInset = offsetPoly(wallInnerPoly, insetCells);
    if (rawInset.length < 4 || polyArea(rawInset) < 160) return builtLoops;

    const baseLoop =
      jitterAmp > 0.1
        ? rawInset.map((p, idx) => {
            const prev = rawInset[(idx - 1 + rawInset.length) % rawInset.length];
            const next = rawInset[(idx + 1) % rawInset.length];
            const tang = norm(sub(next, prev));
            const n = perp(tang);
            const cand = add(p, scale(n, rng.range(-jitterAmp * 0.55, jitterAmp * 0.55)));
            return pointInPoly(cand, streetDomain) ? cand : p;
          })
        : rawInset;

    const smoothed = smoothCurve ? smoothPolyChaikin(baseLoop, 1, 0.22) : baseLoop;
    const dense = resamplePolyline([...smoothed, smoothed[0]], 1.5);
    let seg: Vec2[] = [];

    const flushLoop = () => {
      if (seg.length >= 2 && polylineLength(seg) >= 5.0) {
        let pts = seg.slice();
        if (embankmentPolylines.length > 0) {
          let bestA = pts[0];
          let bestAD = 7.5;
          let bestB = pts[pts.length - 1];
          let bestBD = 7.5;
          for (const ep of embankmentPolylines) {
            const hA = nearestOnPolyline(pts[0], ep);
            if (hA.dist < bestAD && !segmentCrossesWater(pts[0], hA.point, river, sea)) {
              bestAD = hA.dist;
              bestA = hA.point;
            }
            const hB = nearestOnPolyline(pts[pts.length - 1], ep);
            if (hB.dist < bestBD && !segmentCrossesWater(pts[pts.length - 1], hB.point, river, sea)) {
              bestBD = hB.dist;
              bestB = hB.point;
            }
          }
          if (bestAD < 7.5) pts = [bestA, ...pts];
          if (bestBD < 7.5) pts = [...pts, bestB];
        }
        const r = pushRoad('street', width, pts, false, false, insetFrac < 0.72, idPrefix);
        if (r) builtLoops.push(r.points);
      }
      seg = [];
    };

    // Для средних внутренних колец (`insetFrac < 0.72`) отсекаем зажатые «петли-капли»
    // в узких крыльях органического города (где кольцо сближается само с собой, со стеной или внешним кольцом — v55)!
    const isInnerMidRing = insetFrac < 0.72;
    const outerRingRoads = isInnerMidRing
      ? roads.filter(
          (r) =>
            r.id.startsWith('r_mfcg_ring_') ||
            r.id.startsWith('r_org_ring_') ||
            r.id.startsWith('r_ch_ring_') ||
            r.id.startsWith('r_grid_rim_')
        )
      : [];

    const isHairpinPinch = (idx: number): boolean => {
      if (!isInnerMidRing) return false;
      const p = dense[idx];
      // Проверяем расстояние до противоположной ветви ЭТОЙ же петли (> 10 шагов по периметру, но < 9.5 кл. по прямой!)
      const nD = dense.length;
      for (let j = 0; j < nD; j++) {
        const ringStep = Math.min(Math.abs(idx - j), nD - Math.abs(idx - j));
        if (ringStep < 8) continue;
        if (dist(p, dense[j]) < 9.5) return true;
      }
      return false;
    };

    for (let idx = 0; idx < dense.length; idx++) {
      const p = dense[idx];
      const nearRiverEmb =
        river !== null &&
        (isInWater(p, river, sea) || isInRiverOrBank(p, river, isInnerMidRing ? 7.5 : 3.6));
      const tooCloseOuterRing =
        isInnerMidRing &&
        outerRingRoads.some((or) => nearestOnPolyline(p, or.points).dist < 9.5);
      const bad =
        !pointInPoly(p, streetDomain) ||
        nearRiverEmb ||
        tooCloseOuterRing ||
        isHairpinPinch(idx) ||
        (sea !== null && pointInPoly(p, sea.beachPoly)) ||
        citKeepOuts.some((ko) => pointInPoly(p, ko)) ||
        plazas.some((pl) => dist(p, pl.center) < pl.radius * (isInnerMidRing ? 1.45 : 0.85));
      if (bad) flushLoop();
      else seg.push(p);
    }
    flushLoop();
    return builtLoops;
  };

  // === 1. РЕГУЛЯРНАЯ ОРТОГОНАЛЬНАЯ СЕТКА (`grid` — улицы `streetW` + тонкие переулки `alleyW` по всему городу!) ===
  if (config.layout === 'grid') {
    if (!config.hasRingRoad) {
      emitInnerCollectorLoop(0.86, 0.0, streetW, 'r_grid_rim', false);
    }
    const stepX = clamp(19.5 - config.streetDensity * 6.8, 11.8, 19.5);
    const stepY = clamp(17.5 - config.streetDensity * 5.8, 10.8, 17.5);
    const wantGridAlleys = config.alleyDensity > 0.15;

    pushDryClipped('street', streetW, [{ x: hubPt.x, y: bounds.minY - 2 }, { x: hubPt.x, y: bounds.maxY + 2 }], streetDomain, true);
    pushDryClipped('street', streetW, [{ x: bounds.minX - 2, y: hubPt.y }, { x: bounds.maxX + 2, y: hubPt.y }], streetDomain, true);

    for (let dx = -Math.ceil(bounds.w / stepX); dx <= Math.ceil(bounds.w / stepX); dx++) {
      const x = hubPt.x + dx * stepX;
      if (x < bounds.minX + 4 || x > bounds.maxX - 4 || dx === 0) continue;
      const isAlley = wantGridAlleys && Math.abs(dx) % 2 === 1;
      pushDryClipped(
        isAlley ? 'alley' : 'street',
        isAlley ? alleyW : streetW,
        [{ x, y: bounds.minY - 2 }, { x, y: bounds.maxY + 2 }],
        streetDomain,
        true
      );
    }
    for (let dy = -Math.ceil(bounds.h / stepY); dy <= Math.ceil(bounds.h / stepY); dy++) {
      const y = hubPt.y + dy * stepY;
      if (y < bounds.minY + 4 || y > bounds.maxY - 4 || dy === 0) continue;
      const isAlley = wantGridAlleys && Math.abs(dy) % 2 === 1;
      pushDryClipped(
        isAlley ? 'alley' : 'street',
        isAlley ? alleyW : streetW,
        [{ x: bounds.minX - 2, y }, { x: bounds.maxX + 2, y }],
        streetDomain,
        true
      );
    }

  // === 2. ЛИНЕЙНАЯ ПЛАНИРОВКА (`linear` — продольные бульвары `streetW` + шахматные переулки `alleyW`!) ===
  } else if (config.layout === 'linear') {
    if (!config.hasRingRoad) {
      emitInnerCollectorLoop(0.86, 0.0, streetW, 'r_grid_rim', false);
    }
    const horizSpine = bounds.w >= bounds.h;
    const laneStep = clamp(16.5 - config.streetDensity * 4.5, 11.2, 17.0);
    const ribStep = clamp(15.5 - config.alleyDensity * 4.5 - config.streetDensity * 2.5, 9.5, 16.5);

    if (horizSpine) {
      pushDryClipped('street', streetW, [{ x: bounds.minX - 2, y: hubPt.y }, { x: bounds.maxX + 2, y: hubPt.y }], streetDomain, true);

      const spineYs: number[] = [hubPt.y];
      for (let dy = -Math.ceil(bounds.h / laneStep); dy <= Math.ceil(bounds.h / laneStep); dy++) {
        if (dy === 0) continue;
        const y = hubPt.y + dy * laneStep;
        if (y < bounds.minY + 4 || y > bounds.maxY - 4) continue;
        spineYs.push(y);
        pushDryClipped('street', streetW, [{ x: bounds.minX - 2, y }, { x: bounds.maxX + 2, y }], streetDomain, true);
      }
      spineYs.sort((a, b) => a - b);

      // Шахматные поперечные переулки шириной `alleyW` — чётко отличает Линейную от обычной Сетки!
      for (let band = 0; band < spineYs.length - 1; band++) {
        const yA = spineYs[band];
        const yB = spineYs[band + 1];
        const phase = (band % 2) * (ribStep * 0.5);
        for (let x = bounds.minX + 5 + phase; x <= bounds.maxX - 5; x += ribStep) {
          pushDryClipped('alley', alleyW, [{ x, y: yA - 0.5 }, { x, y: yB + 0.5 }], streetDomain, true);
        }
      }
    } else {
      pushDryClipped('street', streetW, [{ x: hubPt.x, y: bounds.minY - 2 }, { x: hubPt.x, y: bounds.maxY + 2 }], streetDomain, true);
      const spineXs: number[] = [hubPt.x];
      for (let dx = -Math.ceil(bounds.w / laneStep); dx <= Math.ceil(bounds.w / laneStep); dx++) {
        if (dx === 0) continue;
        const x = hubPt.x + dx * laneStep;
        if (x < bounds.minX + 4 || x > bounds.maxX - 4) continue;
        spineXs.push(x);
        pushDryClipped('street', streetW, [{ x, y: bounds.minY - 2 }, { x, y: bounds.maxY + 2 }], streetDomain, true);
      }
      spineXs.sort((a, b) => a - b);

      for (let band = 0; band < spineXs.length - 1; band++) {
        const xA = spineXs[band];
        const xB = spineXs[band + 1];
        const phase = (band % 2) * (ribStep * 0.5);
        for (let y = bounds.minY + 5 + phase; y <= bounds.maxY - 5; y += ribStep) {
          pushDryClipped('alley', alleyW, [{ x: xA - 0.5, y }, { x: xB + 0.5, y }], streetDomain, true);
        }
      }
    }

  // === 3. РАДИАЛЬНО-КОЛЬЦЕВАЯ (`radial` — 3 кольца по контуру города `streetW` + лучи `streetW` + внешние переулки `alleyW`!) ===
  } else if (config.layout === 'radial') {
    const minRad = Math.min(bounds.w, bounds.h) * 0.5;
    const hubClear = (plazas[0]?.radius ?? 6.5) + 10.5;

    // 1) Внешнее кольцо строго повторяет форму городских стен (`wallInset ≈ 6.5 кл.`) -> заполняет ВСЕ крылья города!
    if (!config.hasRingRoad) {
      emitInnerCollectorLoop(0.85, 0.0, streetW, 'r_org_ring', true);
    }
    // 2) Среднее кольцо (~22 кл. от стен)
    if (minRad > 38) {
      emitInnerCollectorLoop(0.56, 0.0, streetW, 'r_mfcg_mid', true);
    }
    // 3) Внутреннее круглое кольцо вокруг Главной площади
    {
      const segs = 48;
      const innerR = clamp(hubClear + 4.5, 13.5, Math.max(14.5, minRad * 0.34));
      const ringPts: Vec2[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        ringPts.push({ x: hubPt.x + Math.cos(a) * innerR, y: hubPt.y + Math.sin(a) * innerR });
      }
      pushDryClipped('street', streetW, ringPts, streetDomain, true);
    }

    // Основные радиальные лучи (`streetW`) из Главной площади
    const desiredSpokes = Math.round(8 + config.streetDensity * 5);
    const gateAngles = entries.map((e) => angleOf(sub(e.gate, hubPt)));
    for (let k = 0; k < desiredSpokes; k++) {
      const a = (k / desiredSpokes) * Math.PI * 2 + 0.14;
      if (gateAngles.some((ga) => Math.abs(Math.atan2(Math.sin(a - ga), Math.cos(a - ga))) < 0.32)) continue;
      const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
      pushDryClipped('street', streetW, [hubPt, add(hubPt, scale(dir, Math.max(W, H)))], streetDomain, true);
    }

    // Промежуточные внешние лучи-переулки (`alleyW`) между средним и внешним кольцом
    if (config.alleyDensity > 0.12 && minRad > 38) {
      const outerSpokes = Math.round(desiredSpokes * 2);
      for (let k = 0; k < outerSpokes; k++) {
        if (k % 2 === 0) continue;
        const a = (k / outerSpokes) * Math.PI * 2 + 0.14;
        const dir: Vec2 = { x: Math.cos(a), y: Math.sin(a) };
        const wallHit = rayHitPoly(hubPt, dir, streetDomain);
        if (!wallHit) continue;
        const maxR = dist(hubPt, wallHit);
        if (maxR < 40) continue;
        const pIn = add(hubPt, scale(dir, maxR * 0.52));
        const pOut = add(hubPt, scale(dir, maxR - 5.5));
        pushDryClipped('alley', alleyW, [pIn, pOut], streetDomain, true);
      }
    }

  // === 4. ДИАГРАММЫ ВОРОНОГО (`voronoi` — 100% полные замкнутые соты-кварталы на ОБОИХ берегах!) ===
  } else if (config.layout === 'voronoi') {
    const vorDomainRaw = offsetPoly(streetDomain, config.hasRingRoad ? 0.5 : 3.2);
    const vorDomain = vorDomainRaw.length >= 4 && polyArea(vorDomainRaw) > 250 ? vorDomainRaw : streetDomain;
    const spacing = clamp(21.5 - config.streetDensity * 6.5, 13.0, 22.0);
    const seeds: Vec2[] = [];

    // Гарантированно засеваем зёрна на ВСЕХ сухих берегах города пропорционально их площади!
    for (let att = 0; att < 1400; att++) {
      const pt: Vec2 = { x: rng.range(bounds.minX, bounds.maxX), y: rng.range(bounds.minY, bounds.maxY) };
      if (!pointInPoly(pt, vorDomain)) continue;
      if (isInWater(pt, river, sea) || isInRiverOrBank(pt, river, 2.2)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
      if (seeds.some((s) => dist(s, pt) < spacing * 0.82)) continue;
      seeds.push(pt);
    }

    if (seeds.length >= 6) {
      const computeCells = (pts: Vec2[]) =>
        pts.map((s, i) => {
          let cell = vorDomain.slice();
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
          return pointInPoly(nxt, vorDomain) && !isInWater(nxt, river, sea) ? nxt : s;
        });
      }
      const cells = computeCells(curSeeds);

      const vVerts: Vec2[] = [];
      const getV = (p: Vec2): number => {
        for (let i = 0; i < vVerts.length; i++) {
          if (dist(vVerts[i], p) < 1.35) return i;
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
      const domEdges = polyEdges(vorDomain);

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
          // Если кольцевая дорога вдоль стен ВКЛЮЧЕНА — пропускаем внешнюю границу, чтобы не дублировать кольцо;
          // если ВЫКЛЮЧЕНА — СОХРАНЯЕМ внешние грани ячеек, чтобы крайние соты были целыми замкнутыми кварталами!
          const onDomEdge = domEdges.some(([d1, d2]) => pointToSegmentDist(m, d1, d2) < 0.85);
          if (config.hasRingRoad && onDomEdge) continue;
          if (segmentCrossesWater(a, b, river, sea)) continue;
          if (isInRiverOrBank(a, river, 1.4) && isInRiverOrBank(b, river, 1.4)) continue;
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
          e.isMain ? mainW : streetW,
          [vVerts[e.u], vVerts[e.v]],
          false,
          e.isBridge,
          false,
          'r_vor'
        );
      }
      // Тонкие переулки (`alleyW`) внутри крупных ячеек Вороного при включённой плотности переулков (v54)
      if (config.alleyDensity > 0.15) {
        for (const cell of cells) {
          if (cell.length < 4 || polyArea(cell) < 260) continue;
          const obb = computeMinOBB(cell);
          const longSpan = Math.max(obb.uSpan, obb.vSpan);
          if (longSpan < 18) continue;
          const crossAxis = obb.uSpan >= obb.vSpan ? obb.dirV : obb.dirU;
          const chord = sliceLineThroughPoly(cell, polyCentroid(cell), crossAxis);
          if (!chord || dist(chord[0], chord[1]) < 7.0) continue;
          if (segmentCrossesWater(chord[0], chord[1], river, sea)) continue;
          if (segmentCrossesAnyPoly(chord[0], chord[1], citKeepOuts)) continue;
          pushRoad('alley', alleyW, chord, false, false, true, 'r_vor_alley');
        }
      }
    }

  // === 5. ПРОТОПТАННЫЕ ТРОПЫ A* + РЕЛЬЕФ (`desire_paths` — живая разветвлённая сеть троп по холмам!) ===
  } else if (config.layout === 'desire_paths') {
    const spacing = clamp(15.2 - config.streetDensity * 4.4, 10.2, 16.0);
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

    // Якорные узлы по реальному внутреннему контуру стен (`offsetPoly`) — тропы A* заполняют ВСЕ крылья города (v54)!
    const rimMeshIdx: number[] = [];
    const rimLoop = offsetPoly(wallInnerPoly, 6.5);
    if (rimLoop.length >= 4) {
      const rimPts = resamplePolyline([...rimLoop, rimLoop[0]], Math.max(12.0, spacing * 0.95));
      for (const pt of rimPts) {
        if (!pointInPoly(pt, streetDomain)) continue;
        if (isInWater(pt, river, sea) || isInRiverOrBank(pt, river, 2.5)) continue;
        if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
        if (meshNodes.some((n) => dist(n, pt) < spacing * 0.68)) continue;
        rimMeshIdx.push(meshNodes.length);
        meshNodes.push(pt);
      }
    }

    for (let att = 0; att < 1500; att++) {
      const pt: Vec2 = { x: rng.range(bounds.minX, bounds.maxX), y: rng.range(bounds.minY, bounds.maxY) };
      if (!pointInPoly(pt, streetDomain)) continue;
      if (isInWater(pt, river, sea) || isInRiverOrBank(pt, river, 2.0)) continue;
      if (citKeepOuts.some((ko) => pointInPoly(pt, ko))) continue;
      if (meshNodes.some((n) => dist(n, pt) < spacing * 0.76)) continue;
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
    const slopeWeight = 28 + config.hillStrength * 110;

    for (let i = 0; i < N; i++) {
      const neighs: { j: number; d: number }[] = [];
      for (let j = 0; j < N; j++) {
        if (i === j) continue;
        const d = dist(meshNodes[i], meshNodes[j]);
        if (d > spacing * 2.25) continue;
        if (segmentCrossesWater(meshNodes[i], meshNodes[j], river, sea)) continue;
        if (segmentCrossesAnyPoly(meshNodes[i], meshNodes[j], citKeepOuts)) continue;
        neighs.push({ j, d });
      }
      neighs.sort((a, b) => a.d - b.d);
      for (const nb of neighs.slice(0, 6)) {
        const dz = Math.abs(elevs[i] - elevs[nb.j]);
        mAdj[i].push({ to: nb.j, cost: nb.d + dz * slopeWeight, isBridge: false });
      }
    }
    for (const cp of crossMeshPairs) {
      const d = dist(meshNodes[cp.idxA], meshNodes[cp.idxB]);
      mAdj[cp.idxA].push({ to: cp.idxB, cost: d, isBridge: true });
      mAdj[cp.idxB].push({ to: cp.idxA, cost: d, isBridge: true });
    }

    // Дедуплицируем рёбра графа, а `reuse = 0.68` не даёт всем тропам схлопываться в 2 магистрали!
    const usedEdgeTier = new Map<string, Road['tier']>();
    const edgeToNodes = new Map<string, [number, number]>();

    const routeAStar = (s: number, g: number, tier: Road['tier']) => {
      if (s === g || s < 0 || g < 0 || s >= N || g >= N) return;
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
          const reuse = usedEdgeTier.has(ek) ? 0.68 : 1.0;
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

      const rankOf = (t: Road['tier']) => (t === 'main' ? 3 : t === 'street' ? 2 : 1);
      for (let k = 0; k < chain.length - 1; k++) {
        const u = chain[k];
        const v = chain[k + 1];
        const ek = u < v ? `${u}|${v}` : `${v}|${u}`;
        const prevT = usedEdgeTier.get(ek);
        if (!prevT || rankOf(tier) > rankOf(prevT)) {
          usedEdgeTier.set(ek, tier);
          edgeToNodes.set(ek, [u, v]);
        }
      }
    };

    // 1) Главные тракты: все ворота -> Главная площадь
    for (const ei of entryMeshIdx) routeAStar(ei, 0, 'main');
    // 2) Окружная цепь по воротам и внешним якорным точкам обоих берегов
    for (let i = 0; i < entryMeshIdx.length; i++) {
      routeAStar(entryMeshIdx[i], entryMeshIdx[(i + 1) % entryMeshIdx.length], 'street');
    }
    for (let i = 0; i < rimMeshIdx.length; i++) {
      routeAStar(rimMeshIdx[i], rimMeshIdx[(i + 1) % rimMeshIdx.length], 'street');
      if (i % 2 === 0) routeAStar(rimMeshIdx[i], 0, 'street');
    }
    // 3) Разветвлённые районные тропы по холмам на обоих берегах
    const extraPairs = Math.round(26 + config.streetDensity * 24);
    for (let k = 0; k < extraPairs; k++) {
      const a = rng.int(1, N - 1);
      const b = rng.int(1, N - 1);
      if (a === b) continue;
      const d = dist(meshNodes[a], meshNodes[b]);
      if (d < 18 || d > 92) continue;
      routeAStar(a, b, k % 3 === 0 ? 'alley' : 'street');
    }

    // Эмитим каждое уникальное ребро A*-сети плавно с мягким изгибом по рельефу!
    for (const [ek, tier] of usedEdgeTier.entries()) {
      const pair = edgeToNodes.get(ek);
      if (!pair) continue;
      const pA = meshNodes[pair[0]];
      const pB = meshNodes[pair[1]];
      const isBr = segmentCrossesWater(pA, pB, river, sea);
      const w = tier === 'main' ? mainW : tier === 'street' ? streetW : alleyW;
      if (isBr) {
        pushRoad(tier, w, [pA, pB], false, true, false, 'r_astar');
      } else {
        const d = dist(pA, pB);
        if (d > 7.5) {
          const perpD = perp(norm(sub(pB, pA)));
          const bend = rng.range(-0.9, 0.9);
          const mPt = add(mid(pA, pB), scale(perpD, bend));
          if (pointInPoly(mPt, streetDomain) && !isInWater(mPt, river, sea)) {
            pushRoad(tier, w, [pA, mPt, pB], true, false, false, 'r_astar');
            continue;
          }
        }
        pushRoad(tier, w, [pA, pB], false, false, false, 'r_astar');
      }
    }

  // === 6. ОРГАНИЧЕСКАЯ (`organic` — настоящие шахматные изогнутые Т-перекрёстки в 3 волны! — v52) ===
  } else if (config.layout === 'organic') {
    if (!config.hasRingRoad) {
      emitInnerCollectorLoop(0.84, 1.8, streetW, 'r_org_ring', true);
    }

    const shootTBranch = (
      parentId: string,
      startPt: Vec2,
      baseDir: Vec2,
      tier: Road['tier'],
      width: number,
      maxLen: number
    ): Road | null => {
      if (isInWater(startPt, river, sea)) return null;
      const stepL = 2.4;
      const pts: Vec2[] = [startPt];
      let cur = startPt;
      let curDir = rotate(baseDir, rng.range(-0.16, 0.16));
      const curveRate = rng.range(-0.055, 0.055) * clamp(0.35 + config.roadCurviness, 0.35, 1.25);

      let hitExisting = false;
      for (let step = 1; step <= Math.ceil(maxLen / stepL); step++) {
        curDir = rotate(curDir, curveRate);
        const nxt = add(cur, scale(curDir, stepL));

        let bestHit: Vec2 | null = null;
        let bestHitD = Infinity;

        for (const pl of plazas) {
          if (dist(nxt, pl.center) <= pl.radius + 1.0) {
            const pEdge = add(pl.center, scale(norm(sub(cur, pl.center)), pl.radius * 0.85));
            if (dist(startPt, pEdge) >= 5.5) {
              bestHit = pEdge;
              bestHitD = dist(cur, pEdge);
              break;
            }
          }
        }

        if (!bestHit) {
          for (const r of roads) {
            if (r.id === parentId || r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
            for (let k = 0; k < r.points.length - 1; k++) {
              const inter = segmentIntersection(cur, nxt, r.points[k], r.points[k + 1]);
              if (inter && dist(startPt, inter) >= 5.5) {
                const d = dist(cur, inter);
                if (d < bestHitD && !segmentCrossesWater(cur, inter, river, sea)) {
                  bestHitD = d;
                  bestHit = inter;
                }
              }
            }
            if (step >= 2) {
              const h = nearestOnPolyline(nxt, r.points);
              if (h.dist < 2.6 && dist(startPt, h.point) >= 6.0 && !segmentCrossesWater(cur, h.point, river, sea)) {
                const d = dist(cur, h.point);
                if (d < bestHitD) {
                  bestHitD = d;
                  bestHit = h.point;
                }
              }
            }
          }
        }

        if (bestHit) {
          pts.push(bestHit);
          hitExisting = true;
          break;
        }

        if (!pointInPoly(nxt, streetDomain) || isInWater(nxt, river, sea) || isInRiverOrBank(nxt, river, 1.25)) {
          let rescuePt: Vec2 | null = null;
          let rescueD = 8.2;
          for (const r of roads) {
            if (r.id === parentId || r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
            const h = nearestOnPolyline(cur, r.points);
            if (h.dist < rescueD && dist(startPt, h.point) >= 6.5 && !segmentCrossesWater(cur, h.point, river, sea)) {
              rescueD = h.dist;
              rescuePt = h.point;
            }
          }
          if (rescuePt) {
            pts.push(rescuePt);
            hitExisting = true;
          }
          break;
        }
        if (citKeepOuts.some((ko) => pointInPoly(nxt, ko))) break;

        pts.push(nxt);
        cur = nxt;
      }

      if (!hitExisting || pts.length < 2 || polylineLength(pts) < 6.5) return null;
      if (isParallelDuplicate(pts, tier === 'alley' ? 5.6 : 6.2)) return null;
      return pushRoad(tier, width, pts, true, false, false, 'r_org_t');
    };

    const branchSpacing = clamp(16.0 - config.streetDensity * 5.2, 9.8, 16.5);
    const seedRoads = roads.filter(
      (r) =>
        (r.tier === 'main' || r.id.startsWith('r_embank_') || r.id.startsWith('r_org_ring_')) &&
        !r.id.startsWith('r_port_')
    );

    const wave1: Road[] = [];
    for (const sr of seedRoads) {
      const len = polylineLength(sr.points);
      if (len < 11) continue;
      const dense = resamplePolyline(sr.points, branchSpacing * 0.72);
      for (let i = 1; i < dense.length - 1; i++) {
        const p = dense[i];
        if (plazas.some((pl) => dist(p, pl.center) < pl.radius + 3.0)) continue;
        const tang = norm(sub(dense[i + 1], dense[i - 1]));
        const sgn = i % 2 === 0 ? 1 : -1;
        const created = shootTBranch(sr.id, p, scale(perp(tang), sgn), 'street', streetW, 78);
        if (created) wave1.push(created);
      }
    }

    const wave2: Road[] = [];
    const subSpacing = clamp(15.0 - config.streetDensity * 4.5, 9.6, 15.5);
    for (const w1 of wave1) {
      const len = polylineLength(w1.points);
      if (len < 13) continue;
      const dense = resamplePolyline(w1.points, subSpacing * 0.78);
      for (let i = 1; i < dense.length - 1; i++) {
        const p = dense[i];
        const tang = norm(sub(dense[i + 1], dense[i - 1]));
        const sgn = i % 2 === 0 ? 1 : -1;
        const created = shootTBranch(w1.id, p, scale(perp(tang), sgn), 'street', streetW, 52);
        if (created) wave2.push(created);
      }
    }

    if (config.alleyDensity > 0.1) {
      const alleySpacing = clamp(16.0 - config.alleyDensity * 5.2, 9.8, 16.5);
      for (const w2 of [...wave2, ...wave1]) {
        const len = polylineLength(w2.points);
        if (len < 14) continue;
        const dense = resamplePolyline(w2.points, alleySpacing);
        for (let i = 1; i < dense.length - 1; i++) {
          const p = dense[i];
          const tang = norm(sub(dense[i + 1], dense[i - 1]));
          const sgn = i % 2 === 0 ? -1 : 1;
          shootTBranch(w2.id, p, scale(perp(tang), sgn), 'alley', alleyW, 36);
        }
      }
    }

  // === 7 & 8. СРЕДНЕВЕКОВЫЕ КВАРТАЛЫ WATABOU MFCG (`mfcg_wards`) И ХАОТИЧНАЯ (`chaotic`) ===
  } else {
    const isChaotic = config.layout === 'chaotic';

    // 1) При выключенной кольцевой у стен создаём естественный замкнутый пояс кварталов
    //    (для MFCG — мягкий средневековый внешний пояс на ~82%, для Хаотичной — ломаный на ~78%!)
    if (!config.hasRingRoad) {
      emitInnerCollectorLoop(
        isChaotic ? 0.82 : 0.84,
        isChaotic ? 3.2 : 1.6,
        streetW,
        isChaotic ? 'r_ch_ring' : 'r_mfcg_ring',
        !isChaotic
      );
    }
    // В крупном Watabou MFCG добавляем внутреннее среднее полукольцо (~48% радиуса), как в настоящем MFCG!
    if (!isChaotic && Math.min(bounds.w, bounds.h) > 78) {
      emitInnerCollectorLoop(0.48, 2.2, streetW, 'r_mfcg_mid', true);
    }

    const getObstacles = (): Polygon[] => [
      ...roads.filter((r) => r.tier !== 'dirt' && r.polygon.length >= 3).map((r) => r.polygon),
      ...plazas.map((p) => p.polygon),
      ...citKeepOuts,
      ...(river ? [...river.waterPolys, ...river.bankPolys] : []),
      ...(sea ? [sea.waterPoly, sea.beachPoly] : []),
    ];

    const targetStreetArea = clamp(
      (isChaotic ? 260 : 340) - config.streetDensity * 145,
      155,
      360
    );
    const targetAlleyArea = clamp(210 - config.alleyDensity * 95, 95, 225);
    const maxDepth = config.alleyDensity > 0.14 || isChaotic ? 3 : 2;

    const subdivideMacroWard = (ward: Polygon, depth: number) => {
      if (depth >= maxDepth) return;
      const area = polyArea(ward);
      const isAlleyLevel = depth >= 1 && area < targetStreetArea;
      const areaGate = isAlleyLevel ? targetAlleyArea : targetStreetArea;
      if (area < areaGate) return;
      if (isAlleyLevel && config.alleyDensity <= 0.12 && !isChaotic) return;

      const obb = computeMinOBB(ward);
      const uLong = obb.uSpan >= obb.vSpan;
      const longSpan = uLong ? obb.uSpan : obb.vSpan;
      const shortSpan = uLong ? obb.vSpan : obb.uSpan;
      const longAxis = uLong ? obb.dirU : obb.dirV;
      const crossAxis = uLong ? obb.dirV : obb.dirU;

      if (longSpan < (isAlleyLevel ? 14.0 : 17.5) || shortSpan < (isAlleyLevel ? 8.8 : 10.5)) {
        return;
      }

      const uMid = (obb.uMin + obb.uMax) * 0.5;
      const vMid = (obb.vMin + obb.vMax) * 0.5;
      const baseOrigin = add(scale(obb.dirU, uMid), scale(obb.dirV, vMid));
      const shift = rng.range(isChaotic ? -0.16 : -0.1, isChaotic ? 0.16 : 0.1) * longSpan;
      const cutOrigin = add(baseOrigin, scale(longAxis, shift));

      const angleJitter = isChaotic ? 0.34 : 0.065;
      const cutDir = rotate(crossAxis, rng.range(-angleJitter, angleJitter));
      const chord = sliceLineThroughPoly(ward, cutOrigin, cutDir);
      if (!chord || dist(chord[0], chord[1]) < 6.8) return;

      const dir = norm(sub(chord[1], chord[0]));
      const pA = add(chord[0], scale(dir, -1.6));
      const pB = add(chord[1], scale(dir, 1.6));
      if (segmentCrossesWater(pA, pB, river, sea)) return;

      const w = isAlleyLevel ? alleyW : streetW;
      const tier: Road['tier'] = isAlleyLevel ? 'alley' : 'street';

      let cutPts: Vec2[] = [pA, pB];
      const cutLen = dist(pA, pB);
      if (cutLen > 10 && (isChaotic || config.roadCurviness > 0.08)) {
        const bendScale = topoScript.curvinessFactor * (isChaotic ? 1.35 : 0.82);
        const maxBend = Math.min(cutLen * 0.1, 2.8) * bendScale * clamp(config.roadCurviness, 0.35, 1.0);
        const bend = rng.range(-maxBend, maxBend);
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
      const minChildArea = isAlleyLevel ? 62 : 98;
      if (subWards.length < 2 || subWards.some((sw) => polyArea(sw) < minChildArea)) return;

      for (const sw of subWards) {
        const swObb = computeMinOBB(sw);
        if (Math.min(swObb.uSpan, swObb.vSpan) < 7.2) return;
      }

      const r = pushRoad(tier, w, cutPts, false, false, true);
      if (!r) return;

      for (const sw of subWards) {
        subdivideMacroWard(sw, depth + 1);
      }
    };

    const obsNow = getObstacles();
    for (const z of landZones) {
      const zBase = z.insetPoly.length >= 4 ? z.insetPoly : z.poly;
      const initialWards = diffPolys([zBase], obsNow);
      for (const ward of initialWards) {
        subdivideMacroWard(ward, 0);
      }
    }

    // В Хаотичной планировке добавляем настоящие кривые средневековые тупички (`r_culdesac_`),
    // защищённые от обрезки в секции 8 — сразу видно характер лабиринта!
    if (isChaotic) {
      const obsAfter = getObstacles();
      for (const z of landZones) {
        const zBase = z.insetPoly.length >= 4 ? z.insetPoly : z.poly;
        for (const fw of diffPolys([zBase], obsAfter)) {
          if (polyArea(fw) < 95 || !rng.chance(0.58)) continue;
          const c = polyCentroid(fw);
          let bestStart: Vec2 | null = null;
          let bestD = 24;
          for (const r of roads) {
            if (r.tier === 'dirt' || r.id.startsWith('r_port_')) continue;
            const hit = nearestOnPolyline(c, r.points);
            if (hit.dist < bestD && !segmentCrossesWater(c, hit.point, river, sea)) {
              bestD = hit.dist;
              bestStart = hit.point;
            }
          }
          if (bestStart && bestD > 6.5) {
            const target = lerp(bestStart, c, rng.range(0.68, 0.88));
            const dirC = norm(sub(target, bestStart));
            const bendPt = add(mid(bestStart, target), scale(perp(dirC), rng.range(-1.8, 1.8)));
            pushRoad('alley', alleyW, [bestStart, bendPt, target], true, false, false, 'r_culdesac');
          }
        }
      }
    }
  }

  // --- 6.5. ДЕЛИКАТНАЯ ЧИСТКА ТОЛЬКО РЕАЛЬНЫХ 1–3 КЛЕТОЧНЫХ ПАРАЛЛЕЛЬНЫХ ДУБЛЕЙ (v40) ---
  // НЕ трогает структурированные соты Вороного, A*-тропы и собственные линии Сетки/Линейной —
  // убирает только случайные наплывы (< 1 дома) параллельно набережным и главным магистралям!
  {
    const minHouseClear = clamp(config.minHouseSize + 2.2, 6.8, 8.8);
    const isStructuredLayout =
      config.layout === 'voronoi' ||
      config.layout === 'desire_paths' ||
      config.layout === 'grid' ||
      config.layout === 'linear';

    const roadPriority = (r: Road): number => {
      if (r.id.startsWith('r_port_')) return 100;
      if (r.tier === 'main') return 90;
      if (r.id.startsWith('r_embank_')) return 85;
      if (r.id.startsWith('r_mfcg_') || r.id.startsWith('r_org_ring_') || r.id.startsWith('r_ch_ring_') || r.id.startsWith('r_grid_rim_')) return 75;
      if (r.tier === 'street') return 50;
      return 30;
    };

    const sortedByPrio = roads.slice().sort((a, b) => {
      const dp = roadPriority(b) - roadPriority(a);
      if (dp !== 0) return dp;
      return polylineLength(b.points) - polylineLength(a.points);
    });

    const acceptedRoads: Road[] = [];
    for (const r of sortedByPrio) {
      if (
        r.tier === 'main' ||
        r.tier === 'dirt' ||
        r.id.startsWith('r_embank_') ||
        r.id.startsWith('r_port_') ||
        r.id.startsWith('r_vor_') ||
        r.id.startsWith('r_astar_') ||
        r.id.startsWith('r_culdesac_') ||
        r.id.startsWith('r_isl_walk_') ||
        r.id.startsWith('r_isl_thru_') ||
        r.id.startsWith('r_mfcg_') ||
        r.id.startsWith('r_org_ring_') ||
        r.id.startsWith('r_ch_ring_') ||
        r.id.startsWith('r_grid_rim_') ||
        r.points.length < 2
      ) {
        acceptedRoads.push(r);
        continue;
      }

      const totalLen = polylineLength(r.points);
      if (totalLen < 2.5) continue;

      const dense = resamplePolyline(r.points, 1.5);
      const trim = Math.min(2.6, totalLen * 0.22);
      let accum = 0;
      let checked = 0;
      let sliverHits = 0;

      for (let i = 0; i < dense.length - 1; i++) {
        const a = dense[i];
        const b = dense[i + 1];
        const sl = dist(a, b);
        if (sl < 1e-4) continue;
        const m = mid(a, b);
        const along = accum + sl * 0.5;
        accum += sl;
        if (along < trim || along > totalLen - trim) continue;

        const segDir = norm(sub(b, a));
        checked++;

        let tooCloseToExisting = false;
        for (const other of acceptedRoads) {
          if (other.tier === 'dirt' || other.points.length < 2) continue;
          // В Сетке/Линейной проверяем параллельные дубли ТОЛЬКО относительно набережной и главных осей!
          if (isStructuredLayout && other.tier !== 'main' && !other.id.startsWith('r_embank_')) continue;
          const hit = nearestOnPolyline(m, other.points);
          const reqDist = Math.max(minHouseClear, (r.width + other.width) * 0.5 + config.minHouseSize * 0.92);
          if (hit.dist < reqDist && Math.abs(dot(segDir, hit.tangent)) >= 0.78) {
            tooCloseToExisting = true;
            break;
          }
        }
        if (tooCloseToExisting) sliverHits++;
      }

      if (checked >= 2 && sliverHits / checked >= 0.55) {
        continue;
      }
      acceptedRoads.push(r);
    }

    roads.length = 0;
    roads.push(...acceptedRoads);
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
      let bestD = r.tier === 'alley' ? 8.5 : 6.5;

      for (let j = 0; j < roads.length; j++) {
        if (i === j) continue;
        const other = roads[j];
        if (other.tier === 'dirt' || other.id.startsWith('r_port_') || other.points.length < 2) continue;
        const hit = nearestOnPolyline(endPt, other.points);
        if (hit.dist < 0.25) return;
        if (hit.dist < bestD) {
          const toHit = norm(sub(hit.point, endPt));
          if (dot(outDir, toHit) < -0.3) continue;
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

  // --- 7.5. ПЛАВНАЯ СШИВКА ВСТРЕЧНЫХ СВОБОДНЫХ КОНЦОВ УЛИЦ (v42) ---
  // Если два свободных конца улиц смотрят навстречу друг другу через небольшой просвет (<= 16.5 кл.),
  // плавно соединяем их кривой Catmull-Rom, чтобы улицы не обрывались посреди квартала!
  if (!isOrthoMode && config.layout !== 'chaotic') {
    const freeEnds: { rIdx: number; atStart: boolean; pt: Vec2; dir: Vec2; width: number }[] = [];
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      for (const atStart of [true, false]) {
        const pt = atStart ? r.points[0] : r.points[r.points.length - 1];
        const prev = atStart ? r.points[1] : r.points[r.points.length - 2];
        if (pt.x < 6 || pt.x > W - 6 || pt.y < 6 || pt.y > H - 6) continue;
        if (plazas.some((pl) => dist(pt, pl.center) < pl.radius + 2.0)) continue;
        const alreadyJoined = roads.some(
          (o, oi) => oi !== i && o.tier !== 'dirt' && o.points.length >= 2 && nearestOnPolyline(pt, o.points).dist < (r.width + o.width) * 0.5 + 0.8
        );
        if (!alreadyJoined) {
          freeEnds.push({ rIdx: i, atStart, pt, dir: norm(sub(pt, prev)), width: r.width });
        }
      }
    }

    const usedEnds = new Set<number>();
    for (let i = 0; i < freeEnds.length; i++) {
      if (usedEnds.has(i)) continue;
      const a = freeEnds[i];
      let bestJ = -1;
      let bestD = 11.5;
      for (let j = i + 1; j < freeEnds.length; j++) {
        if (usedEnds.has(j) || freeEnds[j].rIdx === a.rIdx) continue;
        const b = freeEnds[j];
        const d = dist(a.pt, b.pt);
        if (d < 3.2 || d >= bestD) continue;
        const abDir = norm(sub(b.pt, a.pt));
        // Строго встречное направление (>= 0.58) — никаких изогнутых C-петель и «овальных кругов» (v55)!
        if (dot(a.dir, abDir) < 0.58 || dot(b.dir, scale(abDir, -1)) < 0.58) continue;
        if (segmentCrossesWater(a.pt, b.pt, river, sea)) continue;
        if (segmentCrossesAnyPoly(a.pt, b.pt, citKeepOuts)) continue;
        bestD = d;
        bestJ = j;
      }
      if (bestJ >= 0) {
        const b = freeEnds[bestJ];
        const c1 = add(a.pt, scale(a.dir, bestD * 0.24));
        const c2 = add(b.pt, scale(b.dir, bestD * 0.24));
        const pts = resamplePolyline(sampleCatmullRom([a.pt, c1, c2, b.pt], 6), 1.35);
        pushRoad('street', Math.min(a.width, b.width), pts, false, false, true, 'r_smooth_link');
        usedEnds.add(i);
        usedEnds.add(bestJ);
      }
    }
  }

  // --- 8. ТОПОЛОГИЧЕСКАЯ ЧИСТКА ТУПИКОВЫХ ХВОСТОВ (0 ОБРУБКОВ У СТЕН И РЕКИ!) ---
  const isProtectedEnd = (pt: Vec2, isMainRoad: boolean): boolean => {
    if (pt.x <= 3.5 || pt.x >= W - 3.5 || pt.y <= 3.5 || pt.y >= H - 3.5) return true;
    // Ворота защищают ТОЛЬКО главные тракты — обычная набережная рядом с башней ворот не должна оставлять тупик (v56)!
    if (isMainRoad && entries.some((e) => dist(pt, e.gate) < 5.5 || dist(pt, e.inner) < 4.5)) return true;
    if (citadels.some((c) => dist(pt, c.gate.pos) < 5.5)) return true;
    if (plazas.some((pl) => dist(pt, pl.center) < pl.radius + 2.2)) return true;
    if (isMainRoad && plannedCrossings.some((cr) => dist(pt, cr.bankA) < 3.2 || dist(pt, cr.bankB) < 3.2)) return true;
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

  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    const toRemove = new Set<number>();

    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (
        r.tier === 'dirt' ||
        r.id.startsWith('r_port_') ||
        r.id.startsWith('r_culdesac_') ||
        r.points.length < 2
      ) {
        continue;
      }
      if (config.layout === 'chaotic' && r.tier === 'alley') continue;

      const startProt = isProtectedEnd(r.points[0], r.tier === 'main');
      const endProt = isProtectedEnd(r.points[r.points.length - 1], r.tier === 'main');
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
        const endTouchTol = Math.min(1.05, (r.width + other.width) * 0.24);
        const midTouchTol = 0.42;

        for (let a = 0; a < r.points.length - 1; a++) {
          const p1 = r.points[a];
          const p2 = r.points[a + 1];
          if (nearestOnPolyline(p1, other.points).dist <= (a === 0 ? endTouchTol : midTouchTol)) {
            touchDists.push(cl[a]);
          }
          if (
            a === r.points.length - 2 &&
            nearestOnPolyline(p2, other.points).dist <= endTouchTol
          ) {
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

      // Точная подрезка до последнего стыка (> 0.38 кл.) — убирает торчащие «пеньки» на углах сетки и колец!
      const trimStart = !startProt && minD > 0.22;
      const trimEnd = !endProt && totalLen - maxD > 0.22;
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

  // --- 9. ОТКРЫТЫЙ ГОРОД БЕЗ СТЕН И БЕЗ РВА: ПЛАВНЫЕ ПРОСЁЛОЧНЫЕ ВЫЕЗДЫ СТРОГО НАРУЖУ В ПОЛЯ (v36) ---
  // При наличии рва никаких случайных просёлочных троп через ров не кладём;
  // без рва просёлки стартуют СТРОГО с внешнего края города и НИКОГДА не режут городские кварталы или порт!
  if (isUnwalled && config.moatType === 'none') {
    const outerJunctions: { pt: Vec2; ang: number; distC: number }[] = [];
    for (const r of roads) {
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      for (const endPt of [r.points[0], r.points[r.points.length - 1]]) {
        if (endPt.x < 10 || endPt.x > W - 10 || endPt.y < 10 || endPt.y > H - 10) continue;
        // Только реальный внешний край города (не глубина жилых кварталов!)
        if (distToPolyEdges(endPt, wallInnerPoly) > 7.5) continue;
        if (isInWater(endPt, river, sea)) continue;
        if (sea && (pointInPoly(endPt, sea.quayPoly) || pointInPoly(endPt, sea.harborZonePoly))) continue;
        if (entries.some((e) => dist(e.gate, endPt) < 18 || dist(e.inner, endPt) < 16)) continue;
        outerJunctions.push({ pt: endPt, ang: angleOf(sub(endPt, cityCenter)), distC: dist(endPt, cityCenter) });
      }
    }

    outerJunctions.sort((a, b) => b.distC - a.distC);
    const chosenStarts: { pt: Vec2; ang: number }[] = [];
    const safeInteriorMask = offsetPoly(wallInnerPoly, 8.0);
    for (const cand of outerJunctions) {
      if (chosenStarts.length >= 3) break;
      if (
        chosenStarts.some(
          (ex) =>
            dist(ex.pt, cand.pt) < 28 ||
            Math.abs(Math.atan2(Math.sin(ex.ang - cand.ang), Math.cos(ex.ang - cand.ang))) < 0.95
        )
      ) {
        continue;
      }
      const outDir: Vec2 = { x: Math.cos(cand.ang), y: Math.sin(cand.ang) };
      // Отбрасываем направления в сторону моря/порта
      if (seaOutVec && dot(outDir, seaOutVec) > 0.25) continue;

      const borderPt = extendToMapBorder(cand.pt, outDir, W, H);
      if (sea && pointInPoly(borderPt, sea.waterPoly)) continue;
      const midPt = add(lerp(cand.pt, borderPt, 0.5), scale(perp(outDir), rng.range(-3.8, 3.8)));
      const lanePts = resamplePolyline(sampleCatmullRom([cand.pt, midPt, borderPt], 10), 1.5);

      // Жёсткий контроль: просёлок НЕ пересекает внутренность города, порт, море и реку!
      if (sea && lanePts.some((p) => pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.quayPoly))) continue;
      if (river && lanePts.some((p) => isInWater(p, river, sea))) continue;
      if (
        safeInteriorMask.length >= 3 &&
        lanePts.slice(1).some((p) => pointInPoly(p, safeInteriorMask))
      ) {
        continue;
      }

      const added = pushRoad('dirt', clamp(alleyW * 1.15, 1.45, 2.0), lanePts, false, false, false);
      if (added) chosenStarts.push(cand);
    }
  }

  // --- 9.5. МОСТЫ МЕЖДУ ВСТРЕЧНЫМИ УЛИЦАМИ ПРОТИВОПОЛОЖНЫХ БЕРЕГОВ (v44) ---
  if (river && config.riverMode !== 'edge' && config.maxBridges > 0) {
    const existingCenters: Vec2[] = plannedCrossings.map((c) => c.center);
    const bankEndpoints: { pt: Vec2; dir: Vec2; width: number }[] = [];

    for (const r of roads) {
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.id.startsWith('r_embank_') || r.points.length < 2) {
        continue;
      }
      const ends: [Vec2, Vec2][] = [
        [r.points[0], r.points[1]],
        [r.points[r.points.length - 1], r.points[r.points.length - 2]],
      ];
      for (const [endPt, prevPt] of ends) {
        if (!pointInPoly(endPt, wallInnerPoly)) continue;
        if (distToPolyEdges(endPt, wallInnerPoly) < 6.0) continue;
        if (isInWater(endPt, river, sea)) continue;
        if (sea && pointInPoly(endPt, sea.harborZonePoly)) continue;
        if (isNearWaterfall(endPt, river, 4.5)) continue;
        const dRiv = river.depthField ? -sampleRiverDepth(endPt, river) : 4.0;
        if (dRiv > 4.6) continue;
        bankEndpoints.push({ pt: endPt, dir: norm(sub(endPt, prevPt)), width: r.width });
      }
    }

    for (let i = 0; i < bankEndpoints.length && existingCenters.length < config.maxBridges; i++) {
      const a = bankEndpoints[i];
      let bestPartner: { pt: Vec2; width: number; span: number } | null = null;
      let bestScore = -Infinity;

      for (let j = i + 1; j < bankEndpoints.length; j++) {
        const b = bankEndpoints[j];
        const totalD = dist(a.pt, b.pt);
        if (totalD < 4.5 || totalD > 32.0) continue;

        const m = mid(a.pt, b.pt);
        if (!isInWater(m, river, null)) continue;
        if (sea && pointInPoly(m, sea.waterPoly)) continue;
        if (distToPolyEdges(m, wallInnerPoly) < 6.2) continue;
        if (isNearWaterfall(m, river, 4.5)) continue;
        if (existingCenters.some((ec) => dist(ec, m) < 22.0)) continue;

        const brDir = norm(sub(b.pt, a.pt));
        // Обе улицы должны смотреть друг на друга и идти перпендикулярно руслу реки!
        if (dot(a.dir, brDir) < 0.55 || dot(b.dir, scale(brDir, -1)) < 0.55) continue;

        let flowTang: Vec2 = { x: 1, y: 0 };
        let minChD = Infinity;
        for (const br of river.branches) {
          if (br.centerline.length < 2) continue;
          const h = nearestOnPolyline(m, br.centerline);
          if (h.dist < minChD) {
            minChD = h.dist;
            flowTang = h.tangent;
          }
        }
        const flowAlign = Math.abs(dot(brDir, flowTang));
        if (flowAlign > 0.45) continue;

        // Ровно 1 непрерывный водный пролёт между улицами
        const steps = Math.max(10, Math.ceil(totalD / 0.7));
        let transitions = 0;
        let prevWet = false;
        let blocked = false;
        for (let s = 0; s <= steps; s++) {
          const probe = lerp(a.pt, b.pt, s / steps);
          if (citKeepOuts.some((ko) => pointInPoly(probe, ko)) || isNearWaterfall(probe, river, 3.8)) {
            blocked = true;
            break;
          }
          const wet = isInWater(probe, river, null);
          if (wet !== prevWet) {
            transitions++;
            prevWet = wet;
          }
        }
        if (blocked || transitions !== 2) continue;

        const score = -totalD * 1.2 - flowAlign * 25.0 + dot(a.dir, brDir) * 8.0;
        if (score > bestScore) {
          bestScore = score;
          bestPartner = { pt: b.pt, width: b.width, span: totalD };
        }
      }

      if (bestPartner) {
        const brW = clamp(Math.max(a.width, bestPartner.width, streetW * 1.05), streetW, mainW);
        const added = pushRoad('street', brW, [a.pt, bestPartner.pt], false, true, false);
        if (added) {
          existingCenters.push(mid(a.pt, bestPartner.pt));
        }
      }
    }
  }

  // --- 9.6. ГАРАНТИЯ ОТСУТСТВИЯ ДОРОГ В ВОДУ БЕЗ МОСТА (v45) ---
  // Любой тупиковый конец городской каменной дороги у кромки реки либо перебрасывает мост на другой берег,
  // либо аккуратно подрезается до набережной/перекрёстка — ни одна улица не упирается в воду!
  if (river && config.riverMode !== 'edge') {
    const existingBridgeCenters: Vec2[] = [];
    for (const r of roads) {
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      for (let i = 1; i < r.points.length; i++) {
        if (isInWater(mid(r.points[i - 1], r.points[i]), river, null)) {
          existingBridgeCenters.push(mid(r.points[i - 1], r.points[i]));
        }
      }
    }

    const isEndpointConnected = (idx: number, pt: Vec2): boolean => {
      if (pt.x <= 3.5 || pt.x >= W - 3.5 || pt.y <= 3.5 || pt.y >= H - 3.5) return true;
      if (entries.some((e) => dist(pt, e.gate) < 5.0)) return true;
      if (plazas.some((pl) => dist(pt, pl.center) <= pl.radius + 1.8)) return true;
      for (let j = 0; j < roads.length; j++) {
        if (j === idx || roads[j].tier === 'dirt' || roads[j].points.length < 2) continue;
        if (nearestOnPolyline(pt, roads[j].points).dist <= roads[j].width * 0.55 + 0.9) return true;
      }
      return false;
    };

    for (let idx = 0; idx < roads.length; idx++) {
      const r = roads[idx];
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;

      for (const atStart of [true, false]) {
        if (r.points.length < 2) break;
        const endPt = atStart ? r.points[0] : r.points[r.points.length - 1];
        const prevPt = atStart ? r.points[1] : r.points[r.points.length - 2];
        if (!pointInPoly(endPt, wallInnerPoly)) continue;
        if (isInWater(endPt, river, sea)) continue;
        if (sea && pointInPoly(endPt, sea.harborZonePoly)) continue;

        const outDir = norm(sub(endPt, prevPt));
        const probe1 = add(endPt, scale(outDir, 1.8));
        const probe2 = add(endPt, scale(outDir, 3.4));
        const pointsIntoRiver =
          (isInWater(probe1, river, null) || isInWater(probe2, river, null)) &&
          !(sea && (pointInPoly(probe1, sea.waterPoly) || pointInPoly(probe2, sea.waterPoly)));

        if (!pointsIntoRiver) continue;

        // 1) Пробуем построить перпендикулярный мост через русло на противоположный сухой берег!
        let bridged = false;
        if (
          existingBridgeCenters.length < Math.max(config.maxBridges, 2) &&
          distToPolyEdges(endPt, wallInnerPoly) >= 2.2 &&
          !isNearWaterfall(endPt, river, 4.0)
        ) {
          let landPt: Vec2 | null = null;
          let enteredWater = false;
          const isOnRiverIsland = (pt: Vec2): boolean =>
            river.islandPolys.some((isl) => isl.length >= 3 && pointInPoly(pt, isl));

          for (let d = 1.5; d <= 44.0; d += 0.85) {
            const p = add(endPt, scale(outDir, d));
            if (!pointInPoly(p, wallInnerPoly) || distToPolyEdges(p, wallInnerPoly) < 2.0) break;
            if (sea && pointInPoly(p, sea.waterPoly)) break;
            if (isNearWaterfall(p, river, 3.5)) break;
            if (citKeepOuts.some((ko) => pointInPoly(p, ko))) break;

            const wet = isInWater(p, river, null);
            if (wet) {
              enteredWater = true;
            } else if (enteredWater) {
              // Попали на переходный островок — продолжаем дорожку сквозь островок и кидаем второй мост на берег (v52)!
              if (isOnRiverIsland(p)) continue;
              landPt = add(p, scale(outDir, 1.6));
              break;
            }
          }

          if (landPt && pointInPoly(landPt, wallInnerPoly) && !isInWater(landPt, river, sea)) {
            const cBr = mid(endPt, landPt);
            if (!existingBridgeCenters.some((ec) => dist(ec, cBr) < 13.5)) {
              // Привязываем landPt к ближайшей набережной/улице на том берегу, если она в 4.5 кл.
              let targetLand = landPt;
              let bestSnap = 4.5;
              for (const other of roads) {
                if (other.tier === 'dirt' || other.id.startsWith('r_port_') || other.points.length < 2) continue;
                const hit = nearestOnPolyline(landPt, other.points);
                if (hit.dist < bestSnap && !segmentCrossesWater(landPt, hit.point, river, sea)) {
                  bestSnap = hit.dist;
                  targetLand = hit.point;
                }
              }
              const brW = clamp(r.width, streetW, mainW);
              const added = pushRoad(r.tier === 'main' ? 'main' : 'street', brW, [endPt, targetLand], false, true, false);
              if (added) {
                existingBridgeCenters.push(cBr);
                bridged = true;
              }
            }
          }
        }

        // 2) Если мост здесь не нужен — подрезаем висящий к воде тупик и привязываем торец
        //    РОВНО на осевую линию набережной/перекрёстка (0 вылетов за набережную в песок! — v48)
        if (!bridged) {
          const pts = r.points.slice();
          const snapToCrossRoad = (pt: Vec2): Vec2 | null => {
            let bestP: Vec2 | null = null;
            let bestD = 2.4;
            for (let j = 0; j < roads.length; j++) {
              if (j === idx || roads[j].tier === 'dirt' || roads[j].points.length < 2) continue;
              const hit = nearestOnPolyline(pt, roads[j].points);
              if (hit.dist < bestD && !isInWater(hit.point, river, sea)) {
                bestD = hit.dist;
                bestP = hit.point;
              }
            }
            return bestP;
          };

          while (pts.length > 2) {
            const curEnd = atStart ? pts[0] : pts[pts.length - 1];
            const snapP = snapToCrossRoad(curEnd);
            if (snapP) {
              if (atStart) pts[0] = snapP;
              else pts[pts.length - 1] = snapP;
              break;
            }
            if (isEndpointConnected(idx, curEnd) && !isInRiverOrBank(curEnd, river, 0.4)) break;
            if (atStart) pts.shift();
            else pts.pop();
          }
          if (pts.length >= 2 && polylineLength(pts) >= 2.8) {
            r.points = pts;
            r.polygon = polylineToRibbon(pts, r.width * 0.5);
          } else {
            r.points = [];
          }
        }
      }
    }

    const cleaned = roads.filter((r) => r.points.length >= 2);
    roads.length = 0;
    roads.push(...cleaned);
  }

  // --- 9.7. СКВОЗНАЯ ДОРОЖКА И ВТОРОЙ МОСТ НА ЛЮБОМ ПЕРЕХОДНОМ ОСТРОВКЕ С ТУПИКОВЫМ МОСТОМ (v52) ---
  if (river && river.islandPolys.length > 0 && config.riverMode !== 'edge') {
    const isOnAnyIsland = (pt: Vec2): Polygon | null => {
      for (const isl of river.islandPolys) {
        if (isl.length >= 3 && pointInPoly(pt, isl)) return isl;
      }
      return null;
    };

    const islandAddQueue: { pts: Vec2[]; w: number }[] = [];
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      for (const atStart of [true, false]) {
        const endPt = atStart ? r.points[0] : r.points[r.points.length - 1];
        const prevPt = atStart ? r.points[1] : r.points[r.points.length - 2];
        const hitIsl = isOnAnyIsland(endPt);
        if (!hitIsl) continue;

        const connectedOnIsl = roads.some(
          (o, oi) =>
            oi !== i &&
            o.tier !== 'dirt' &&
            o.points.length >= 2 &&
            nearestOnPolyline(endPt, o.points).dist <= (r.width + o.width) * 0.5 + 0.65
        );
        if (connectedOnIsl) continue;

        const outDir = norm(sub(endPt, prevPt));
        const islCen = polyCentroid(hitIsl);
        // Строим аккуратную дорожку через центр островка и кидаем мост дальше на противоположный берег (или следующий остров)!
        const exitDir = dist(endPt, islCen) > 1.2 ? norm(sub(islCen, endPt)) : outDir;
        let oppBankPt: Vec2 | null = null;
        let sawSecondWater = false;
        const marchOrig = pointInPoly(islCen, hitIsl) ? islCen : endPt;

        for (let d = 0.8; d <= 38.0; d += 0.85) {
          const p = add(marchOrig, scale(exitDir, d));
          if (!pointInPoly(p, wallInnerPoly) || distToPolyEdges(p, wallInnerPoly) < 1.8) break;
          if (sea && pointInPoly(p, sea.waterPoly)) break;
          if (citKeepOuts.some((ko) => pointInPoly(p, ko))) break;
          const wet = isInWater(p, river, null);
          if (wet) {
            sawSecondWater = true;
          } else if (sawSecondWater && isOnAnyIsland(p) !== hitIsl) {
            oppBankPt = add(p, scale(exitDir, 1.8));
            break;
          }
        }

        if (oppBankPt && pointInPoly(oppBankPt, wallInnerPoly) && !isInWater(oppBankPt, river, sea)) {
          let snapTarget = oppBankPt;
          let bestSnap = 8.5;
          for (const other of roads) {
            if (other.tier === 'dirt' || other.id.startsWith('r_port_') || other.points.length < 2) continue;
            const hit = nearestOnPolyline(oppBankPt, other.points);
            if (hit.dist < bestSnap && !segmentCrossesWater(oppBankPt, hit.point, river, sea)) {
              bestSnap = hit.dist;
              snapTarget = hit.point;
            }
          }
          const pathPts =
            pointInPoly(islCen, hitIsl) && dist(endPt, islCen) > 1.2
              ? [endPt, islCen, snapTarget]
              : [endPt, snapTarget];
          islandAddQueue.push({
            pts: resamplePolyline(pathPts, 1.35),
            w: clamp(r.width, alleyW * 1.15, mainW),
          });
        }
      }
    }
    for (const item of islandAddQueue) {
      pushRoad('street', item.w, item.pts, false, true, false, 'r_isl_thru');
    }

    // --- 9.75 (v71): ГАРАНТИРОВАННЫЕ СКВОЗНЫЕ МОСТЫ И ДОРОГИ ДЛЯ КАЖДОГО КРУПНОГО РЕЧНОГО ОСТРОВКА! ---
    // Если остров внутри города имеет тупиковый мост или вообще изолирован -> прокладываем сквозную дорогу
    // через центр островка с выходом мостами на ОБА берега (или на соседний островок)!
    const cityIslands = river.islandPolys.filter((isl) => {
      if (isl.length < 3 || polyArea(isl) < 22) return false;
      const ic = polyCentroid(isl);
      return pointInPoly(ic, wallInnerPoly) && distToPolyEdges(ic, wallInnerPoly) > 4.5;
    });

    for (const isl of cityIslands) {
      const ic = polyCentroid(isl);
      if (!pointInPoly(ic, isl)) continue;

      // Собираем существующие точки входа дорог на этот остров
      const existingEnds: Vec2[] = [];
      for (const rd of roads) {
        if (rd.tier === 'dirt' || rd.id.startsWith('r_port_') || rd.points.length < 2) continue;
        for (const p of rd.points) {
          if (pointInPoly(p, isl)) {
            if (!existingEnds.some((e) => dist(e, p) < 2.2)) existingEnds.push(p);
          }
        }
      }

      // Находим 2 лучших противоположных направления выхода с острова через воду на сушу/другой остров!
      const dirs8 = Array.from({ length: 12 }, (_, k) => {
        const a = (k / 12) * Math.PI * 2;
        return { x: Math.cos(a), y: Math.sin(a) };
      });

      interface IslandExit {
        dir: Vec2;
        landing: Vec2;
        snap: Vec2;
        distWater: number;
      }
      const exits: IslandExit[] = [];

      for (const dir of dirs8) {
        let leftIsland = false;
        let waterDist = 0;
        let landing: Vec2 | null = null;
        for (let d = 1.0; d <= 36.0; d += 0.8) {
          const p = add(ic, scale(dir, d));
          if (!pointInPoly(p, wallInnerPoly) || distToPolyEdges(p, wallInnerPoly) < 2.2) break;
          if (sea && pointInPoly(p, sea.waterPoly)) break;
          if (citKeepOuts.some((ko) => pointInPoly(p, ko))) break;
          const wet = isInWater(p, river, null);
          if (wet) {
            leftIsland = true;
            waterDist += 0.8;
          } else if (leftIsland && !pointInPoly(p, isl)) {
            landing = add(p, scale(dir, 1.8));
            break;
          }
        }
        if (!landing || !pointInPoly(landing, wallInnerPoly) || isInWater(landing, river, sea)) continue;
        if (waterDist < 1.2 || waterDist > 26.0) continue;

        // Ищем ближайшую городскую дорогу на том берегу
        let snap = landing;
        let bestSnap = 12.0;
        for (const other of roads) {
          if (other.tier === 'dirt' || other.id.startsWith('r_port_') || other.points.length < 2) continue;
          const hit = nearestOnPolyline(landing, other.points);
          if (hit.dist < bestSnap && !segmentCrossesWater(landing, hit.point, river, sea)) {
            bestSnap = hit.dist;
            snap = hit.point;
          }
        }
        exits.push({ dir, landing, snap, distWater: waterDist });
      }

      if (exits.length === 0) continue;
      exits.sort((a, b) => a.distWater - b.distWater);

      if (existingEnds.length >= 1) {
        // У острова уже есть 1 тупиковый мост: тянем дорогу от него через центр острова на ПРОТИВОПОЛОЖНЫЙ берег!
        const entryPt = existingEnds[0];
        const inDir = dist(entryPt, ic) > 0.8 ? norm(sub(ic, entryPt)) : exits[0].dir;
        const bestOpp =
          exits.find((ex) => dot(ex.dir, inDir) > 0.25) ??
          exits.find((ex) => dist(ex.landing, entryPt) > 6.5) ??
          exits[0];
        const alreadyNear = roads.some(
          (rd) => rd.tier !== 'dirt' && rd.points.length >= 2 && nearestOnPolyline(bestOpp.landing, rd.points).dist < 3.0 && rd.points.some((p) => pointInPoly(p, isl))
        );
        if (!alreadyNear) {
          const pts = resamplePolyline([entryPt, ic, bestOpp.landing, bestOpp.snap], 1.4);
          pushRoad('street', clamp(streetW, 1.5, mainW * 0.9), pts, false, true, false, 'r_isl_cross');
        }
      } else if (exits.length >= 2) {
        // Изолированный остров: соединяем два противоположных берега (или соседний остров) сквозной дорогой!
        const ex1 = exits[0];
        const ex2 = exits.find((ex) => dot(ex.dir, ex1.dir) < -0.25) ?? exits[1];
        const pts = resamplePolyline([ex1.snap, ex1.landing, ic, ex2.landing, ex2.snap], 1.4);
        pushRoad('street', clamp(streetW, 1.5, mainW * 0.9), pts, false, true, false, 'r_isl_cross');
      }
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
 * Пост-обработка дорожной сети ПОСЛЕ размещения цитаделей (v27):
 * 1) Вокруг КАЖДОГО замка строит чистую объездную улицу (`r_cit_ring_`) с отступом ~2.2 кл. от башен/стен,
 *    чтобы замок можно было красиво объезжать, а городские улицы не обрывались тупиками!
 * 2) Все улицы, подрезанные замком, автоматически притягиваются и вливаются в эту объездную улицу!
 * 3) У замка строго 1 парадный вход (`r_cit_gate_`) прямо от ворот на переднюю улицу!
 * 4) Полная топологическая зачистка любых оставшихся висячих тупиковых огрызков (< 2 стыков)!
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

  const W = config.gridWidth;
  const H = config.gridHeight;
  const streetW = clamp(config.streetWidth, 1.0, 3.2);
  const mainW = clamp(Math.max(config.mainRoadWidth, streetW + 0.3), 1.6, 3.8);

  // Расширяем зону замка с учётом башен (+1.6 кл.) для чистой подрезки проходящих сквозь него дорог
  const citKeepOuts = citadels
    .map((c) => {
      const maxTowerR = c.towers.reduce((m, t) => Math.max(m, t.radius), 0);
      const pad = c.hasWalls === false ? 0.15 : Math.max(2.1, maxTowerR + 0.75);
      const exp = offsetPoly(c.outerPoly, -pad);
      return exp.length >= 3 ? exp : c.outerPoly;
    })
    .filter((p) => p.length >= 3);

  const isInsideAnyCitadel = (pt: Vec2): boolean => {
    for (let i = 0; i < citadels.length; i++) {
      const cit = citadels[i];
      const ko = citKeepOuts[i] ?? cit.outerPoly;
      if (pointInPoly(pt, ko)) return true;
      if (cit.towers.some((t) => dist(pt, t.center) < t.radius + 1.15)) return true;
    }
    return false;
  };

  const clippedRoads: Road[] = [];
  let seq = 1000;

  // --- 1. ЧИСТАЯ ОБЪЕЗДНАЯ УЛИЦА ПО ПЕРИМЕТРУ КАЖДОГО ЗАМКА (`r_cit_ring_`) ---
  // - Для открытого замка БЕЗ стен (`hasWalls === false`): дорога идёт ВПЛОТНУЮ по краю его
  //   каменной террасы (ringOff = streetW * 0.45) -> НОЛЬ уродливой 1-клеточной полоски травы между двумя брусчатками!
  // - Для укреплённого замка СО стенами: объездная улица аккуратно огибает башни с внешней стороны,
  //   а грани, рядом с которыми (< 4.5 кл.) уже проходит городская улица, не дублируются!
  const safeCityIn = offsetPoly(wallInnerPoly, 1.8);
  const cityMask = safeCityIn.length >= 3 && polyArea(safeCityIn) > 200 ? safeCityIn : wallInnerPoly;
  const ringPolylines: Vec2[][] = [];

  for (let ci = 0; ci < citadels.length; ci++) {
    const cit = citadels[ci];
    const maxTowerR = cit.towers.reduce((m, t) => Math.max(m, t.radius), 0);
    const isOpenCastle = cit.hasWalls === false;
    // Для открытого замка без стен делаем очень компактную кромку (`0.45`), без огромной каменной площади вокруг!
    const ringOff = isOpenCastle
      ? Math.max(0.45, streetW * 0.34)
      : Math.max(2.9, maxTowerR + 1.35);
    const rawRing = offsetPoly(cit.outerPoly, -ringOff);
    if (rawRing.length < 3) continue;

    const ringEdges = polyEdges(rawRing);
    const ringW = isOpenCastle ? Math.max(1.45, streetW * 0.88) : Math.max(streetW, mainW * 0.78);

    for (const [eA, eB] of ringEdges) {
      const eDir = norm(sub(eB, eA));
      const eMid = mid(eA, eB);

      // Если с этой стороны ЛЮБОГО замка (со стенами или без) уже проходит параллельная городская улица (< 5.2 кл.),
      // не дублируем рядом вторую объездную, чтобы не плодить узкие закруглённые щели вокруг замков (v55)!
      const dupStreet = roadRes.roads.some((r) => {
        if (r.tier === 'dirt' || r.points.length < 2) return false;
        const hit = nearestOnPolyline(eMid, r.points);
        return hit.dist < (isOpenCastle ? 5.6 : 5.0) && Math.abs(dot(eDir, hit.tangent)) >= 0.76;
      });
      if (dupStreet && dist(eMid, cit.gate.pos) > 5.0) continue;

      const dense = resamplePolyline([eA, eB], 1.35);
      let seg: Vec2[] = [];
      const flushRing = () => {
        if (seg.length >= 2 && polylineLength(seg) >= 3.2) {
          clippedRoads.push({
            id: `r_cit_ring_${ci}_${seq++}`,
            tier: 'street',
            width: ringW,
            points: seg,
            polygon: polylineToRibbon(seg, ringW * 0.5),
            fromNodeId: `rn_cr_a_${seq}`,
            toNodeId: `rn_cr_b_${seq}`,
          });
          ringPolylines.push(seg);
        }
        seg = [];
      };

      for (const p of dense) {
        const blocked =
          !pointInPoly(p, cityMask) ||
          isInWater(p, river, sea) ||
          isInRiverOrBank(p, river, 1.15) ||
          (sea !== null && pointInPoly(p, sea.beachPoly)) ||
          plazas.some((pl) => dist(p, pl.center) < pl.radius * 0.7) ||
          citKeepOuts.some((ko, idx) => idx !== ci && pointInPoly(p, ko));
        if (blocked) flushRing();
        else seg.push(p);
      }
      flushRing();
    }
  }

  // --- 2. ПОДРЕЗАЕМ ГОРОДСКИЕ ДОРОГИ ПО КОНТУРУ ЗАМКОВ И СТЫКУЕМ ИХ С ОБЪЕЗДНОЙ УЛИЦЕЙ! ---
  const snapToCitRing = (pt: Vec2, prevPt: Vec2): Vec2 | null => {
    if (ringPolylines.length === 0) return null;
    const outDir = norm(sub(pt, prevPt));
    let bestPt: Vec2 | null = null;
    let bestD = 7.5;
    for (const rp of ringPolylines) {
      const hit = nearestOnPolyline(pt, rp);
      if (hit.dist < bestD) {
        const toHit = norm(sub(hit.point, pt));
        if (dot(outDir, toHit) < -0.35) continue;
        if (segmentCrossesWater(pt, hit.point, river, sea)) continue;
        bestD = hit.dist;
        bestPt = hit.point;
      }
    }
    return bestPt;
  };

  for (const r of roadRes.roads) {
    const hits = r.points.some((p) => isInsideAnyCitadel(p));
    if (!hits) {
      clippedRoads.push(r);
      continue;
    }

    const dense = resamplePolyline(r.points, 1.05);
    let seg: Vec2[] = [];
    let cutAtStart = false;

    const flush = (cutAtEnd: boolean) => {
      if (seg.length >= 2 && polylineLength(seg) >= 3.2) {
        let pts = seg.slice();
        if (cutAtStart && pts.length >= 2) {
          const sp = snapToCitRing(pts[0], pts[1]);
          if (sp && dist(sp, pts[0]) > 0.25) pts = [sp, ...pts];
        }
        if (cutAtEnd && pts.length >= 2) {
          const sp = snapToCitRing(pts[pts.length - 1], pts[pts.length - 2]);
          if (sp && dist(sp, pts[pts.length - 1]) > 0.25) pts = [...pts, sp];
        }
        clippedRoads.push({
          ...r,
          id: `${r.id}_c${seq++}`,
          points: pts,
          polygon: polylineToRibbon(pts, r.width * 0.5),
        });
      }
      seg = [];
    };

    for (const p of dense) {
      if (isInsideAnyCitadel(p)) {
        flush(true);
        cutAtStart = true;
      } else {
        seg.push(p);
      }
    }
    flush(false);
  }

  // --- 3. ГАРАНТИРОВАННАЯ СВЯЗЬ КАЖДОГО ЗАМКА С ГОРОДСКОЙ ДОРОЖНОЙ СЕТЬЮ И ГЛАВНОЙ ПЛОЩАДЬЮ (v38) ---
  // Исключаем собственное кольцо замка `r_cit_ring_` из целей поиска, чтобы въезд от ворот ВСЕГДА доходил
  // до НАСТОЯЩЕЙ городской улицы или Главной площади, и замок никогда не оставался островом в траве!
  for (let ci = 0; ci < citadels.length; ci++) {
    const cit = citadels[ci];
    const gPos = cit.gate.pos;
    const approach = add(gPos, scale(cit.gate.normal, 2.2));
    const myRingPrefix = `r_cit_ring_${ci}_`;

    const realCityRoads = clippedRoads.filter(
      (r) =>
        r.tier !== 'dirt' &&
        !r.id.startsWith('r_port_') &&
        !r.id.startsWith(myRingPrefix) &&
        !r.id.startsWith('r_cit_gate_') &&
        r.points.length >= 2
    );

    const runsParallelTooClose = (a: Vec2, b: Vec2, targetRoad: Road): boolean => {
      const segL = dist(a, b);
      if (segL < 7.0) return false;
      const segD = norm(sub(b, a));
      const minSep = Math.max(7.2, config.minHouseSize + 2.2);
      for (const f of [0.3, 0.5, 0.7]) {
        const p = lerp(a, b, f);
        for (const r of realCityRoads) {
          if (r === targetRoad) continue;
          const h = nearestOnPolyline(p, r.points);
          if (h.dist < minSep && Math.abs(dot(segD, h.tangent)) >= 0.72) {
            return true;
          }
        }
      }
      return false;
    };

    const connectAnchorToRealNetwork = (
      anchorPt: Vec2,
      outDir: Vec2,
      preferStrictParallel: boolean
    ): Vec2 | null => {
      let bestPt: Vec2 | null = null;
      let bestScore = Infinity;

      for (const r of realCityRoads) {
        const hit = nearestOnPolyline(anchorPt, r.points);
        if (hit.dist > 58) continue;
        if (segmentCrossesWater(anchorPt, hit.point, river, sea)) continue;
        const crossesOwn = segmentCrossesAnyPoly(
          add(anchorPt, scale(outDir, 1.4)),
          hit.point,
          [cit.outerPoly]
        );
        if (crossesOwn) continue;
        const crossesOtherCit = citKeepOuts.some((ko, idx) => {
          if (idx === ci) return false;
          return segmentCrossesAnyPoly(anchorPt, hit.point, [ko]);
        });
        if (crossesOtherCit) continue;
        if (preferStrictParallel && runsParallelTooClose(anchorPt, hit.point, r)) continue;

        const dirTo = norm(sub(hit.point, anchorPt));
        const alignDot = dot(dirTo, outDir);
        const alignMult = alignDot > 0.3 ? 0.65 : alignDot > -0.15 ? 1.05 : 1.7;
        const mainBonus = r.tier === 'main' ? 0.85 : 1.0;
        const score = hit.dist * alignMult * mainBonus;
        if (score < bestScore) {
          bestScore = score;
          bestPt = hit.point;
        }
      }
      return bestPt;
    };

    // 3а) Главный парадный въезд от ворот замка к реальной городской улице/площади
    let gateTarget = connectAnchorToRealNetwork(approach, cit.gate.normal, true);
    if (!gateTarget) {
      gateTarget = connectAnchorToRealNetwork(approach, cit.gate.normal, false);
    }
    if (gateTarget && dist(gPos, gateTarget) < 62 && dist(gPos, gateTarget) > 3.2) {
      const midGate = mid(approach, gateTarget);
      const pts = resamplePolyline(sampleCatmullRom([gPos, approach, midGate, gateTarget], 6), 1.25);
      const w = Math.max(streetW * 1.1, mainW * 0.9);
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

    // 3б) Вторая сквозная связка объездной замка (`r_cit_ring_`) с другой стороной уличной сети,
    // чтобы вокруг замка было нормальное сквозное движение (а не тупиковый аппендикс)!
    const myRingSegs = clippedRoads.filter((r) => r.id.startsWith(myRingPrefix));
    const alreadyTouchedOutside = myRingSegs.some((rs) =>
      rs.points.some((p) =>
        realCityRoads.some((rc) => nearestOnPolyline(p, rc.points).dist < rc.width * 0.5 + 1.5)
      )
    );
    if (!alreadyTouchedOutside && myRingSegs.length > 0) {
      let bestRingPt: Vec2 | null = null;
      let bestTargetPt: Vec2 | null = null;
      let bestPairD = 34.0;
      for (const rs of myRingSegs) {
        const mPt = rs.points[Math.floor(rs.points.length * 0.5)];
        if (dist(mPt, gPos) < 6.0) continue;
        const outD = norm(sub(mPt, cit.center));
        const tgt = connectAnchorToRealNetwork(mPt, outD, true);
        if (tgt && dist(mPt, tgt) < bestPairD) {
          bestPairD = dist(mPt, tgt);
          bestRingPt = mPt;
          bestTargetPt = tgt;
        }
      }
      if (bestRingPt && bestTargetPt) {
        const pts = resamplePolyline([bestRingPt, bestTargetPt], 1.25);
        clippedRoads.push({
          id: `r_cit_link_${seq++}`,
          tier: 'street',
          width: streetW,
          points: pts,
          polygon: polylineToRibbon(pts, streetW * 0.5),
          fromNodeId: `rn_cl_a_${seq}`,
          toNodeId: `rn_cl_b_${seq}`,
        });
      }
    }
  }

  // --- 4. ПРИТЯГИВАНИЕ БЛИЗКИХ СВОБОДНЫХ КОНЦОВ (<= 7.2 КЛ.) К СОСЕДНИМ УЛИЦАМ ---
  for (let i = 0; i < clippedRoads.length; i++) {
    const r = clippedRoads[i];
    if (
      r.tier === 'dirt' ||
      r.id.startsWith('r_port_') ||
      r.id.startsWith('r_cit_gate_') ||
      r.points.length < 2
    ) {
      continue;
    }

    const trySnapEnd = (atStart: boolean) => {
      const endPt = atStart ? r.points[0] : r.points[r.points.length - 1];
      const prevPt = atStart ? r.points[1] : r.points[r.points.length - 2];
      if (endPt.x <= 4 || endPt.x >= W - 4 || endPt.y <= 4 || endPt.y >= H - 4) return;
      if (plazas.some((pl) => dist(endPt, pl.center) < pl.radius + 1.8)) return;
      if (citadels.some((c) => dist(endPt, c.gate.pos) < 4.5)) return;

      const outDir = norm(sub(endPt, prevPt));
      let bestTarget: Vec2 | null = null;
      let bestD = 7.2;

      for (let j = 0; j < clippedRoads.length; j++) {
        if (i === j) continue;
        const other = clippedRoads[j];
        if (other.tier === 'dirt' || other.id.startsWith('r_port_') || other.points.length < 2) continue;
        const hit = nearestOnPolyline(endPt, other.points);
        if (hit.dist < 0.35) return;
        if (hit.dist < bestD) {
          const toHit = norm(sub(hit.point, endPt));
          if (dot(outDir, toHit) < -0.3) continue;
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

    trySnapEnd(true);
    trySnapEnd(false);
  }

  // --- 5. ФИНАЛЬНАЯ ТОПОЛОГИЧЕСКАЯ ЗАЧИСТКА ВИСЯЧИХ ТУПИКОВЫХ ХВОСТОВ ПОСЛЕ ЗАМКОВ! ---
  const isProtectedPostEnd = (pt: Vec2, isMainRoad: boolean): boolean => {
    if (pt.x <= 4 || pt.x >= W - 4 || pt.y <= 4 || pt.y >= H - 4) return true;
    if (plazas.some((pl) => dist(pt, pl.center) < pl.radius + 2.2)) return true;
    if (citadels.some((c) => dist(pt, c.gate.pos) < 5.0)) return true;
    if (isMainRoad && distToPolyEdges(pt, wallInnerPoly) < 1.5) return true;
    return false;
  };

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    const toRemove = new Set<number>();

    for (let i = 0; i < clippedRoads.length; i++) {
      const r = clippedRoads[i];
      if (
        r.tier === 'dirt' ||
        r.id.startsWith('r_port_') ||
        r.id.startsWith('r_cit_') ||
        r.points.length < 2
      ) {
        continue;
      }
      if (config.layout === 'chaotic' && r.tier === 'alley') continue;

      const cl: number[] = [0];
      for (let k = 1; k < r.points.length; k++) cl.push(cl[k - 1] + dist(r.points[k - 1], r.points[k]));
      const totalLen = cl[cl.length - 1];
      if (totalLen < 2.2) {
        toRemove.add(i);
        changed = true;
        continue;
      }

      const startProt = isProtectedPostEnd(r.points[0], r.tier === 'main');
      const endProt = isProtectedPostEnd(r.points[r.points.length - 1], r.tier === 'main');
      const touchDists: number[] = [];
      if (startProt) touchDists.push(0);
      if (endProt) touchDists.push(totalLen);

      for (const pl of plazas) {
        for (let k = 0; k < r.points.length; k++) {
          if (dist(r.points[k], pl.center) <= pl.radius + 1.8) touchDists.push(cl[k]);
        }
      }

      for (let j = 0; j < clippedRoads.length; j++) {
        if (i === j || toRemove.has(j)) continue;
        const other = clippedRoads[j];
        if (other.tier === 'dirt' || other.points.length < 2) continue;
        const endTol = Math.min(1.05, (r.width + other.width) * 0.24);
        const midTol = 0.42;
        for (let a = 0; a < r.points.length - 1; a++) {
          const p1 = r.points[a];
          const p2 = r.points[a + 1];
          if (nearestOnPolyline(p1, other.points).dist <= (a === 0 ? endTol : midTol)) {
            touchDists.push(cl[a]);
          }
          if (a === r.points.length - 2 && nearestOnPolyline(p2, other.points).dist <= endTol) {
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

      const trimStart = !startProt && minD > 0.3;
      const trimEnd = !endProt && totalLen - maxD > 0.3;
      if (trimStart || trimEnd) {
        const lo = trimStart ? minD : 0;
        const hi = trimEnd ? maxD : totalLen;
        const sampleAt = (d: number): Vec2 => {
          for (let k = 1; k < cl.length; k++) {
            if (cl[k] >= d) {
              const sL = cl[k] - cl[k - 1];
              const t = sL > 1e-6 ? (d - cl[k - 1]) / sL : 0;
              return lerp(r.points[k - 1], r.points[k], t);
            }
          }
          return r.points[r.points.length - 1];
        };
        const outPts: Vec2[] = [sampleAt(lo)];
        for (let k = 1; k < r.points.length - 1; k++) {
          if (cl[k] > lo + 0.25 && cl[k] < hi - 0.25) outPts.push(r.points[k]);
        }
        outPts.push(sampleAt(hi));
        const resampled = resamplePolyline(outPts, 1.35);
        if (resampled.length >= 2 && polylineLength(resampled) >= 2.8) {
          r.points = resampled;
          r.polygon = polylineToRibbon(resampled, r.width * 0.5);
          changed = true;
        } else if (r.tier !== 'main') {
          toRemove.add(i);
          changed = true;
        }
      }
    }

    if (toRemove.size > 0) {
      const kept = clippedRoads.filter((_, idx) => !toRemove.has(idx));
      clippedRoads.length = 0;
      clippedRoads.push(...kept);
    }
    if (!changed) break;
  }

  // ФИНАЛЬНЫЙ ГЛОБАЛЬНЫЙ ФИЛЬТР МЕЖУЛИЧНОГО РАССТОЯНИЯ (v37):
  // Между ЛЮБЫМИ двумя параллельными/сходящимися улицами должен помещаться минимум 1 полноценный дом
  // (>= minHouseSize + 3.0, ~7.6–10.2 кл.) — никаких 1–3 клеточных зелёных щелей!
  {
    const minOneHouseDist = clamp(config.minHouseSize + 3.0, 7.6, 10.2);
    const prioOf = (r: Road): number => {
      if (r.id.startsWith('r_port_')) return 100;
      if (r.id.startsWith('r_embank_')) return 95;
      if (r.id.startsWith('r_cit_ring_')) return 92;
      if (r.tier === 'main' && !r.id.startsWith('r_cit_gate_')) return 88;
      if (r.id.startsWith('r_cit_gate_')) return 70;
      if (r.tier === 'street') return 50;
      return 30;
    };

    const sortedPost = clippedRoads.slice().sort((a, b) => {
      const dp = prioOf(b) - prioOf(a);
      if (dp !== 0) return dp;
      return polylineLength(b.points) - polylineLength(a.points);
    });

    const cleanPost: Road[] = [];
    for (const r of sortedPost) {
      if (
        r.tier === 'dirt' ||
        r.id.startsWith('r_port_') ||
        r.id.startsWith('r_embank_') ||
        r.id.startsWith('r_cit_ring_') ||
        r.id.startsWith('r_cit_link_') ||
        r.id.startsWith('r_culdesac_') ||
        r.id.startsWith('r_vor_') ||
        r.id.startsWith('r_astar_') ||
        r.points.length < 2
      ) {
        cleanPost.push(r);
        continue;
      }

      const isProtectedMain = r.tier === 'main' && !r.id.startsWith('r_cit_gate_');
      if (isProtectedMain) {
        cleanPost.push(r);
        continue;
      }

      const totalL = polylineLength(r.points);
      if (totalL < 2.2) continue;
      if (r.id.startsWith('r_cit_gate_') && totalL < 6.5) {
        cleanPost.push(r);
        continue;
      }

      const dense = resamplePolyline(r.points, 1.4);
      const trim = Math.min(2.4, totalL * 0.2);
      let acc = 0;
      let chk = 0;
      let near = 0;
      for (let i = 0; i < dense.length - 1; i++) {
        const sl = dist(dense[i], dense[i + 1]);
        if (sl < 1e-4) continue;
        const m = mid(dense[i], dense[i + 1]);
        acc += sl;
        if (acc < trim || acc > totalL - trim) continue;
        const sd = norm(sub(dense[i + 1], dense[i]));
        chk++;

        const tooClose = cleanPost.some((other) => {
          if (other.tier === 'dirt' || other.points.length < 2) return false;
          const h = nearestOnPolyline(m, other.points);
          const reqSep = Math.max(minOneHouseDist, (r.width + other.width) * 0.5 + config.minHouseSize + 1.0);
          return h.dist < reqSep && Math.abs(dot(sd, h.tangent)) >= 0.68;
        });
        if (tooClose) near++;
      }

      if (chk >= 2 && near / chk >= 0.44) continue;
      cleanPost.push(r);
    }
    clippedRoads.length = 0;
    clippedRoads.push(...cleanPost);
  }

  // Повторная зачистка тупиковых обрубков ПОСЛЕ глобального фильтра параллельных дорог (v56):
  // если фильтр удалил второстепенную улицу, набережная или переулок, упиравшиеся в неё,
  // аккуратно подрезаются до ближайшего живого перекрёстка (0 обрывков у стен и в траве!)
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    const toDrop = new Set<number>();
    for (let i = 0; i < clippedRoads.length; i++) {
      const r = clippedRoads[i];
      if (
        r.tier === 'dirt' ||
        r.id.startsWith('r_port_') ||
        r.id.startsWith('r_cit_') ||
        r.id.startsWith('r_culdesac_') ||
        r.id.startsWith('r_isl_') ||
        r.points.length < 2
      ) {
        continue;
      }
      if (config.layout === 'chaotic' && r.tier === 'alley') continue;

      const cl: number[] = [0];
      for (let k = 1; k < r.points.length; k++) cl.push(cl[k - 1] + dist(r.points[k - 1], r.points[k]));
      const totalLen = cl[cl.length - 1];
      if (totalLen < 2.2) {
        toDrop.add(i);
        changed = true;
        continue;
      }
      const startProt = isProtectedPostEnd(r.points[0], r.tier === 'main');
      const endProt = isProtectedPostEnd(r.points[r.points.length - 1], r.tier === 'main');
      const touches: number[] = [];
      if (startProt) touches.push(0);
      if (endProt) touches.push(totalLen);
      for (const pl of plazas) {
        for (let k = 0; k < r.points.length; k++) {
          if (dist(r.points[k], pl.center) <= pl.radius + 1.8) touches.push(cl[k]);
        }
      }
      for (let j = 0; j < clippedRoads.length; j++) {
        if (i === j || toDrop.has(j)) continue;
        const other = clippedRoads[j];
        if (other.tier === 'dirt' || other.points.length < 2) continue;
        const endTol = Math.min(1.05, (r.width + other.width) * 0.24);
        const midTol = 0.42;
        for (let a = 0; a < r.points.length - 1; a++) {
          const p1 = r.points[a];
          const p2 = r.points[a + 1];
          if (nearestOnPolyline(p1, other.points).dist <= (a === 0 ? endTol : midTol)) touches.push(cl[a]);
          if (a === r.points.length - 2 && nearestOnPolyline(p2, other.points).dist <= endTol) touches.push(cl[a + 1]);
          for (let b = 0; b < other.points.length - 1; b++) {
            const hit = segmentIntersection(p1, p2, other.points[b], other.points[b + 1]);
            if (hit) touches.push(cl[a] + dist(p1, hit));
          }
        }
      }
      if (touches.length < 2) {
        if (r.tier !== 'main') {
          toDrop.add(i);
          changed = true;
        }
        continue;
      }
      const minD = Math.min(...touches);
      const maxD = Math.max(...touches);
      if (maxD - minD < 2.6) {
        if (r.tier !== 'main') {
          toDrop.add(i);
          changed = true;
        }
        continue;
      }
      const trimS = !startProt && minD > 0.28;
      const trimE = !endProt && totalLen - maxD > 0.28;
      if (trimS || trimE) {
        const lo = trimS ? minD : 0;
        const hi = trimE ? maxD : totalLen;
        const sampleAt = (d: number): Vec2 => {
          for (let k = 1; k < cl.length; k++) {
            if (cl[k] >= d) {
              const sL = cl[k] - cl[k - 1];
              const t = sL > 1e-6 ? (d - cl[k - 1]) / sL : 0;
              return lerp(r.points[k - 1], r.points[k], t);
            }
          }
          return r.points[r.points.length - 1];
        };
        const outPts: Vec2[] = [sampleAt(lo)];
        for (let k = 1; k < r.points.length - 1; k++) {
          if (cl[k] > lo + 0.25 && cl[k] < hi - 0.25) outPts.push(r.points[k]);
        }
        outPts.push(sampleAt(hi));
        const resampled = resamplePolyline(outPts, 1.35);
        if (resampled.length >= 2 && polylineLength(resampled) >= 2.6) {
          r.points = resampled;
          r.polygon = polylineToRibbon(resampled, r.width * 0.5);
          changed = true;
        } else if (r.tier !== 'main') {
          toDrop.add(i);
          changed = true;
        }
      }
    }
    if (toDrop.size > 0) {
      const kept = clippedRoads.filter((_, idx) => !toDrop.has(idx));
      clippedRoads.length = 0;
      clippedRoads.push(...kept);
    }
    if (!changed) break;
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

  // Повторная зачистка тупиковых хвостов у кромки реки после подрезки улиц вокруг замков (v47):
  // ни одна подрезанная улица не должна упираться в речной берег или воду без моста!
  if (river && config.riverMode !== 'edge') {
    const isConnectedAfterCit = (idx: number, pt: Vec2): boolean => {
      if (pt.x <= 3.5 || pt.x >= W - 3.5 || pt.y <= 3.5 || pt.y >= H - 3.5) return true;
      if (plazas.some((pl) => dist(pt, pl.center) <= pl.radius + 1.8)) return true;
      if (citadels.some((c) => dist(pt, c.gate.pos) < 5.0)) return true;
      for (let j = 0; j < clippedRoads.length; j++) {
        if (j === idx || clippedRoads[j].tier === 'dirt' || clippedRoads[j].points.length < 2) continue;
        if (nearestOnPolyline(pt, clippedRoads[j].points).dist <= clippedRoads[j].width * 0.55 + 0.9) return true;
      }
      return false;
    };

    for (let idx = 0; idx < clippedRoads.length; idx++) {
      const r = clippedRoads[idx];
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
      for (const atStart of [true, false]) {
        if (r.points.length < 2) break;
        const endPt = atStart ? r.points[0] : r.points[r.points.length - 1];
        const prevPt = atStart ? r.points[1] : r.points[r.points.length - 2];
        if (!pointInPoly(endPt, wallInnerPoly) || isInWater(endPt, river, sea)) continue;
        if (sea && pointInPoly(endPt, sea.harborZonePoly)) continue;

        const outDir = norm(sub(endPt, prevPt));
        const probe1 = add(endPt, scale(outDir, 1.8));
        const probe2 = add(endPt, scale(outDir, 3.4));
        const pointsIntoRiver =
          (isInWater(probe1, river, null) || isInWater(probe2, river, null)) &&
          !(sea && (pointInPoly(probe1, sea.waterPoly) || pointInPoly(probe2, sea.waterPoly)));

        if (pointsIntoRiver) {
          const pts = r.points.slice();
          const snapAfterCit = (pt: Vec2): Vec2 | null => {
            let bestP: Vec2 | null = null;
            let bestD = 2.4;
            for (let j = 0; j < clippedRoads.length; j++) {
              if (j === idx || clippedRoads[j].tier === 'dirt' || clippedRoads[j].points.length < 2) continue;
              const hit = nearestOnPolyline(pt, clippedRoads[j].points);
              if (hit.dist < bestD && !isInWater(hit.point, river, sea)) {
                bestD = hit.dist;
                bestP = hit.point;
              }
            }
            return bestP;
          };

          while (pts.length > 2) {
            const curEnd = atStart ? pts[0] : pts[pts.length - 1];
            const snapP = snapAfterCit(curEnd);
            if (snapP) {
              if (atStart) pts[0] = snapP;
              else pts[pts.length - 1] = snapP;
              break;
            }
            if (isConnectedAfterCit(idx, curEnd) && !isInRiverOrBank(curEnd, river, 0.4)) break;
            if (atStart) pts.shift();
            else pts.pop();
          }
          if (pts.length >= 2 && polylineLength(pts) >= 2.8) {
            r.points = pts;
            r.polygon = polylineToRibbon(pts, r.width * 0.5);
          } else {
            r.points = [];
          }
        }
      }
    }
    const validAfterCit = clippedRoads.filter((r) => r.points.length >= 2);
    clippedRoads.length = 0;
    clippedRoads.push(...validAfterCit);
  }

  // --- УСИЛЕННЫЙ АНТИ-ДУБЛЬ ПАРАЛЛЕЛЬНЫХ УЛИЦ (v77):
  // Вычищает ВСЕ двойные параллельные улицы (включая параллели вдоль периметра и сетки с узкой 2–6 кл. полоской травы)!
  {
    const tierRank = (t: Road['tier']): number =>
      t === 'main' ? 3 : t === 'street' ? 2 : t === 'alley' ? 1 : 0;
    const isEssentialMain = (r: Road): boolean =>
      r.tier === 'main' && !r.id.includes('ring') && !r.id.includes('perim') && !r.id.includes('grid');

    const sortedIdx = clippedRoads
      .map((_, i) => i)
      .sort((a, b) => {
        const ra = clippedRoads[a];
        const rb = clippedRoads[b];
        const ea = isEssentialMain(ra) ? 1 : 0;
        const eb = isEssentialMain(rb) ? 1 : 0;
        if (eb !== ea) return eb - ea;
        const td = tierRank(rb.tier) - tierRank(ra.tier);
        if (td !== 0) return td;
        return polylineLength(rb.points) - polylineLength(ra.points);
      });

    const keptIdx: number[] = [];

    const isSegParallelTooClose = (pt: Vec2, dir: Vec2, selfW: number): boolean => {
      for (const ki of keptIdx) {
        const kr = clippedRoads[ki];
        if (kr.tier === 'dirt' || kr.points.length < 2) continue;
        const hit = nearestOnPolyline(pt, kr.points);
        const minGap = (selfW + kr.width) * 0.5 + 6.6;
        if (hit.dist < minGap) {
          let bestSegDir: Vec2 = { x: 1, y: 0 };
          let bestSegD = Infinity;
          for (let si = 0; si < kr.points.length - 1; si++) {
            const dSeg = pointToSegmentDist(pt, kr.points[si], kr.points[si + 1]);
            if (dSeg < bestSegD) {
              bestSegD = dSeg;
              bestSegDir = norm(sub(kr.points[si + 1], kr.points[si]));
            }
          }
          if (Math.abs(dot(dir, bestSegDir)) > 0.76) {
            return true;
          }
        }
      }
      return false;
    };

    for (const idx of sortedIdx) {
      const r = clippedRoads[idx];
      if (r.tier === 'dirt' || r.id.startsWith('r_port_') || r.points.length < 2) {
        keptIdx.push(idx);
        continue;
      }
      if (isEssentialMain(r)) {
        keptIdx.push(idx);
        continue;
      }

      const sampleN = 10;
      let hits = 0;
      for (let s = 1; s <= sampleN; s++) {
        const frac = s / (sampleN + 1);
        const segIdx = Math.min(r.points.length - 2, Math.max(0, Math.floor(frac * (r.points.length - 1))));
        const a = r.points[segIdx];
        const b = r.points[segIdx + 1];
        const pt = mid(a, b);
        const dir = norm(sub(b, a));
        if (isSegParallelTooClose(pt, dir, r.width)) hits++;
      }

      if (hits < 5) {
        keptIdx.push(idx);
      }
    }

    if (keptIdx.length < clippedRoads.length) {
      const keptSet = new Set(keptIdx);
      const filtered = clippedRoads.filter((_, i) => keptSet.has(i));
      clippedRoads.length = 0;
      clippedRoads.push(...filtered);
    }
  }

  const riverBridges = buildExactCityRiverBridges(clippedRoads, river, sea);
  const junctionDisks = roadNodes
    .filter((n) => n.kind !== 'plaza')
    .map((n) => circlePoly(n.pos, n.radius, 10));
  const pavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...clippedRoads.filter((r) => r.tier !== 'dirt').map((r) => r.polygon),
  ]);

  return {
    roadNodes,
    roads: clippedRoads,
    pavedSurface,
    junctionDisks,
    riverBridges,
    portBridges: roadRes.portBridges,
  };
}
