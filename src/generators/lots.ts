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
} from '../core/poly';
import { nearestOnPolyline, polylineToRibbon } from '../core/spline';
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
  rotateAround,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  BuildingType,
  CitadelData,
  CityBlock,
  CityConfig,
  District,
  Gate,
  InnerWallData,
  OuterDefenseData,
  Plaza,
  Polygon,
  PolygonWithHoles,
  ResidentialTier,
  RiverData,
  Road,
  SeaData,
  Segment,
  Tower,
  Vec2,
} from '../types';
import { assignDistrict } from './districts';
import {
  generateLandmarks,
  generateSuburbsAndEstates,
  type BuildingLot,
  type LandmarkBlockInfo,
} from './landmarks';

export type { BuildingLot };

export interface LotsResult {
  blocks: CityBlock[];
  lots: BuildingLot[];
  suburbRoads: Road[];
  outsideBuildingPolys: Polygon[];
  keptRoads: Road[];
  alleyPaving: PolygonWithHoles[];
}

const SHOP_AWNING_COLORS = ['#a63b32', '#355f8f', '#b0862e', '#3c7349', '#7d4473'];
const ROOF_PALETTE_RICH = ['#9e4638', '#485b70', '#8f5236', '#566475', '#a6573c'];
const ROOF_PALETTE_POOR = ['#7c5d3e', '#6d5740', '#876947', '#61564a'];

function normalizeHouseAngle(rad: number): number {
  let a = rad % (Math.PI * 0.5);
  if (a > Math.PI * 0.25) a -= Math.PI * 0.5;
  if (a < -Math.PI * 0.25) a += Math.PI * 0.5;
  return a;
}

function isPolyStrictlyInside(inner: Polygon, outer: Polygon): boolean {
  if (inner.length < 4 || outer.length < 3) return false;
  if (!pointInPoly(polyCentroid(inner), outer)) return false;

  for (const p of inner) {
    if (!pointInPoly(p, outer)) return false;
  }

  const innerEdges = polyEdges(inner);
  const outerEdges = polyEdges(outer);
  for (const [a1, a2] of innerEdges) {
    if (!pointInPoly(mid(a1, a2), outer)) return false;
    for (const [b1, b2] of outerEdges) {
      if (segmentIntersection(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

function isClearOfRoadsAndPlazas(
  poly: Polygon,
  roads: Road[],
  plazas: Plaza[]
): boolean {
  const b = polyBounds(poly);
  const cx = (b.minX + b.maxX) * 0.5;
  const cy = (b.minY + b.maxY) * 0.5;
  const bRad = Math.hypot(b.w, b.h) * 0.5 + 1.0;

  const samplePts: Vec2[] = [...poly];
  for (const [e1, e2] of polyEdges(poly)) {
    samplePts.push(mid(e1, e2));
  }

  for (const pl of plazas) {
    if (dist({ x: cx, y: cy }, pl.center) > pl.radius + bRad + 1.0) continue;
    for (const p of samplePts) {
      if (pointInPoly(p, pl.polygon)) return false;
    }
  }

  for (const r of roads) {
    const rb = polyBounds(r.polygon);
    if (
      b.maxX < rb.minX - 0.5 ||
      b.minX > rb.maxX + 0.5 ||
      b.maxY < rb.minY - 0.5 ||
      b.minY > rb.maxY + 0.5
    ) {
      continue;
    }
    const minClear = r.width * 0.5 + 0.25;
    for (const p of samplePts) {
      if (nearestOnPolyline(p, r.points).dist < minClear) return false;
    }
  }

  return true;
}

function overlapsAny(poly: Polygon, existing: Polygon[]): boolean {
  const b1 = polyBounds(poly);
  for (const other of existing) {
    const b2 = polyBounds(other);
    if (
      b1.maxX < b2.minX - 0.05 ||
      b1.minX > b2.maxX + 0.05 ||
      b1.maxY < b2.minY - 0.05 ||
      b1.minY > b2.maxY + 0.05
    ) {
      continue;
    }
    const inter = intersectPolys(poly, other);
    for (const p of inter) {
      if (polyArea(p) > 0.05) return true;
    }
  }
  return false;
}

function isNearStreetOrPlaza(pt: Vec2, roads: Road[], plazas: Plaza[]): boolean {
  for (const pl of plazas) {
    if (pointInPoly(pt, pl.polygon) || dist(pt, pl.center) <= pl.radius + 1.5) return true;
  }
  for (const r of roads) {
    if (pointInPoly(pt, r.polygon)) return true;
    const hit = nearestOnPolyline(pt, r.points);
    if (hit.dist <= r.width * 0.5 + 1.65) return true;
  }
  return false;
}

function extractFrontageChains(
  blockPoly: Polygon,
  roads: Road[],
  plazas: Plaza[]
): Vec2[][] {
  const n = blockPoly.length;
  if (n < 3) return [];

  const isStreetEdge: boolean[] = [];
  const edgeDirs: Vec2[] = [];

  for (let i = 0; i < n; i++) {
    const a = blockPoly[i];
    const b = blockPoly[(i + 1) % n];
    const dir = norm(sub(b, a));
    edgeDirs.push(dir);
    const outward = scale(perp(dir), -1);
    const probe = add(mid(a, b), scale(outward, 1.0));
    isStreetEdge.push(isNearStreetOrPlaza(probe, roads, plazas));
  }

  let startEdge = -1;
  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n;
    const sharpCorner = dot(edgeDirs[prev], edgeDirs[i]) < 0.65;
    if (!isStreetEdge[i] || (isStreetEdge[i] && (!isStreetEdge[prev] || sharpCorner))) {
      startEdge = i;
      break;
    }
  }
  if (startEdge === -1) startEdge = 0;

  const chains: Vec2[][] = [];
  let curChain: Vec2[] | null = null;

  for (let step = 0; step < n; step++) {
    const i = (startEdge + step) % n;
    const prev = (i - 1 + n) % n;
    const a = blockPoly[i];
    const b = blockPoly[(i + 1) % n];

    if (!isStreetEdge[i]) {
      if (curChain && curChain.length >= 2) chains.push(curChain);
      curChain = null;
      continue;
    }

    const sharpCorner = curChain !== null && dot(edgeDirs[prev], edgeDirs[i]) < 0.65;
    if (sharpCorner && curChain && curChain.length >= 2) {
      chains.push(curChain);
      curChain = [a, b];
    } else if (!curChain) {
      curChain = [a, b];
    } else {
      curChain.push(b);
    }
  }

  if (curChain && curChain.length >= 2) chains.push(curChain);

  if (chains.length === 0) {
    for (let i = 0; i < n; i++) {
      const a = blockPoly[i];
      const b = blockPoly[(i + 1) % n];
      if (dist(a, b) >= 3.2) chains.push([a, b]);
    }
  }

  return chains;
}

function chainLength(chain: Vec2[]): number {
  let total = 0;
  for (let i = 1; i < chain.length; i++) total += dist(chain[i - 1], chain[i]);
  return total;
}

function sampleChainAt(chain: Vec2[], distance: number): Vec2 {
  if (distance <= 0) return chain[0];
  let acc = 0;
  for (let i = 1; i < chain.length; i++) {
    const l = dist(chain[i - 1], chain[i]);
    if (acc + l >= distance && l > 1e-6) {
      return lerp(chain[i - 1], chain[i], (distance - acc) / l);
    }
    acc += l;
  }
  return chain[chain.length - 1];
}

function findNearestStreetEdgeOfHouse(
  poly: Polygon,
  roads: Road[],
  plazas: Plaza[]
): Segment {
  const edges = polyEdges(poly);
  let best: Segment = edges[0];
  let bestD = Infinity;
  for (const seg of edges) {
    if (dist(seg[0], seg[1]) < 1.3) continue;
    const m = mid(seg[0], seg[1]);
    let d = Infinity;
    for (const pl of plazas) {
      d = Math.min(d, Math.abs(dist(m, pl.center) - pl.radius));
    }
    for (const r of roads) {
      d = Math.min(d, Math.max(0, nearestOnPolyline(m, r.points).dist - r.width * 0.5));
    }
    if (d < bestD) {
      bestD = d;
      best = seg;
    }
  }
  return best;
}

function buildCleanArchitecturalHouse(
  pStart: Vec2,
  dir: Vec2,
  inward: Vec2,
  w: number,
  d: number,
  setback: number,
  lShapeChance: number,
  rng: RNG
): { poly: Polygon; frontEdge: Segment } {
  const p0 = add(pStart, scale(inward, setback));
  const p1 = add(p0, scale(dir, w));
  const p2 = add(p1, scale(inward, d));
  const p3 = add(p0, scale(inward, d));

  const frontEdge: Segment = [p0, p1];

  if (w >= 6.4 && d >= 5.6 && rng.chance(lShapeChance)) {
    const nw = Math.round(w * rng.range(0.32, 0.44) * 2) / 2;
    const nd = Math.round(d * rng.range(0.32, 0.44) * 2) / 2;
    if (w - nw >= 3.2 && d - nd >= 3.2) {
      const cutRight = rng.chance(0.5);
      if (cutRight) {
        const a = p0;
        const b = p1;
        const c = add(p1, scale(inward, d - nd));
        const e = add(c, scale(dir, -nw));
        const f = add(e, scale(inward, nd));
        const g = p3;
        return { poly: ensurePositiveWinding([a, b, c, e, f, g]), frontEdge };
      } else {
        const a = p0;
        const b = p1;
        const c = p2;
        const e = add(p3, scale(dir, nw));
        const f = add(e, scale(inward, -nd));
        const g = add(p0, scale(inward, d - nd));
        return { poly: ensurePositiveWinding([a, b, c, e, f, g]), frontEdge };
      }
    }
  }

  return { poly: ensurePositiveWinding([p0, p1, p2, p3]), frontEdge };
}

function pickResidentialTier(
  district: District,
  area: number,
  rng: RNG
): ResidentialTier {
  if (district.type === 'slums') {
    return area < 34 || rng.chance(0.78) ? 'slum' : 'common';
  }
  if (district.type === 'noble') {
    return area >= 44 ? 'noble' : rng.chance(0.65) ? 'noble' : 'merchant';
  }
  if (district.type === 'market') {
    return area >= 42 ? 'merchant' : rng.chance(0.55) ? 'merchant' : 'common';
  }
  if (district.type === 'harbor' || district.type === 'craft') {
    return area < 24 && rng.chance(0.45) ? 'slum' : 'common';
  }
  return area >= 48 && rng.chance(0.35) ? 'merchant' : area < 23 && rng.chance(0.3) ? 'slum' : 'common';
}

function chooseBackgroundType(
  config: CityConfig,
  district: District,
  area: number,
  nearMainPlaza: boolean,
  nearHarbor: boolean,
  rng: RNG
): BuildingType | null {
  const en = config.enabledBuildings;
  const bgAllowed = (['house', 'shop', 'warehouse'] as BuildingType[]).filter((t) => en[t]);
  if (bgAllowed.length === 0) return null;

  const fallback = (): BuildingType => (en.house ? 'house' : rng.pick(bgAllowed));

  if (nearHarbor || district.type === 'harbor') {
    if (area >= 32 && en.warehouse && rng.chance(0.52)) return 'warehouse';
    if (en.shop && rng.chance(0.35)) return 'shop';
  }
  if ((district.type === 'market' || nearMainPlaza) && en.shop && rng.chance(0.55)) {
    return 'shop';
  }
  if (district.type === 'craft') {
    if (area >= 40 && en.warehouse && rng.chance(0.28)) return 'warehouse';
    if (en.shop && rng.chance(0.32)) return 'shop';
  }
  if (district.type === 'slums' && area >= 40 && en.warehouse && rng.chance(0.24)) {
    return 'warehouse';
  }
  if (en.shop && rng.chance(0.18)) return 'shop';
  return fallback();
}

function wallStyleForType(
  type: BuildingType,
  tier: ResidentialTier,
  rng: RNG
): 'stone' | 'timber' {
  if (
    type === 'townhall' ||
    type === 'temple' ||
    type === 'manor' ||
    type === 'barracks' ||
    type === 'castle'
  ) {
    return 'stone';
  }
  if (tier === 'noble') return 'stone';
  if (tier === 'slum') return 'timber';
  if (type === 'tavern' || type === 'smithy') return rng.chance(0.75) ? 'stone' : 'timber';
  return tier === 'merchant' && rng.chance(0.5) ? 'stone' : 'timber';
}

type PCRing = [number, number][];
type PCPoly = PCRing[];

const snapPC = (v: number): number => Math.round(v * 1000) / 1000;

function polyToPC(poly: Polygon): PCPoly {
  if (poly.length < 3) return [];
  const ring: PCRing = poly.map((p) => [snapPC(p.x), snapPC(p.y)]);
  ring.push([ring[0][0], ring[0][1]]);
  return [ring];
}

function pcToPWHList(mp: polygonClipping.MultiPolygon): PolygonWithHoles[] {
  const out: PolygonWithHoles[] = [];
  for (const poly of mp) {
    if (!poly[0] || poly[0].length < 4) continue;
    const outer = ensurePositiveWinding(
      cleanPoly(
        poly[0].slice(0, -1).map(([x, y]) => ({ x, y })),
        0.06
      )
    );
    if (outer.length < 3 || polyArea(outer) < 0.8) continue;
    const holes: Polygon[] = [];
    for (let h = 1; h < poly.length; h++) {
      const hole = ensurePositiveWinding(
        cleanPoly(
          poly[h].slice(0, -1).map(([x, y]) => ({ x, y })),
          0.06
        )
      );
      if (hole.length >= 3 && polyArea(hole) > 0.8) holes.push(hole);
    }
    out.push({ outer, holes });
  }
  return out;
}

function fastUnionPC(polys: Polygon[]): polygonClipping.MultiPolygon {
  const valid = polys.map(polyToPC).filter((p) => p.length > 0);
  if (valid.length === 0) return [];
  let queue: polygonClipping.MultiPolygon[] = [];
  const batchSize = 24;
  for (let i = 0; i < valid.length; i += batchSize) {
    const slice = valid.slice(i, i + batchSize);
    queue.push(slice.length === 1 ? [slice[0]] : polygonClipping.union(slice[0], ...slice.slice(1)));
  }
  while (queue.length > 1) {
    const next: polygonClipping.MultiPolygon[] = [];
    for (let i = 0; i < queue.length; i += 2) {
      if (i + 1 < queue.length) {
        next.push(polygonClipping.union(queue[i], queue[i + 1]));
      } else {
        next.push(queue[i]);
      }
    }
    queue = next;
  }
  return queue[0] ?? [];
}

/**
 * БЕЗДЫРНОЕ БУЛЕВО ВЫЧИТАНИЕ (ФИКС БАГА ДОМОВ ВНУТРИ ЗАМКА!):
 * Обычный `diffPolys` отбрасывает внутренние дыры, из-за чего цитадель или площадь посреди
 * крупного квартала просто исчезала и застраивалась обычными домами!
 * Эта функция честно сохраняет все дыры: если у полигона есть дыра, она аккуратно разрезает
 * его через центр дыры на 2–4 чистых простых под-полигона ВОКРУГ дыры (0% внутри замка, 100% вокруг него!).
 */
function splitPwhAroundHoles(pwh: PolygonWithHoles, depth = 0): Polygon[] {
  if (pwh.holes.length === 0 || depth >= 5) {
    return polyArea(pwh.outer) > 8 ? [pwh.outer] : [];
  }

  // Берём самую крупную дыру и режем исходный полигон-с-дырами пополам через её центр
  const biggestHole = pwh.holes.slice().sort((a, b) => polyArea(b) - polyArea(a))[0];
  const hc = polyCentroid(biggestHole);
  const bb = polyBounds(pwh.outer);
  const pad = 4.0;

  // Режем поперёк более длинной стороны исходного полигона (или чередуем оси)
  const cutVertical = depth % 2 === 0 ? bb.w >= bb.h : bb.h > bb.w;
  const halfA: Polygon = cutVertical
    ? ensurePositiveWinding(rectPoly(bb.minX - pad, bb.minY - pad, hc.x - bb.minX + pad, bb.h + pad * 2))
    : ensurePositiveWinding(rectPoly(bb.minX - pad, bb.minY - pad, bb.w + pad * 2, hc.y - bb.minY + pad));
  const halfB: Polygon = cutVertical
    ? ensurePositiveWinding(rectPoly(hc.x, bb.minY - pad, bb.maxX - hc.x + pad, bb.h + pad * 2))
    : ensurePositiveWinding(rectPoly(bb.minX - pad, hc.y, bb.w + pad * 2, bb.maxY - hc.y + pad));

  const rings: PCRing[] = [];
  const oRing: PCRing = pwh.outer.map((p) => [snapPC(p.x), snapPC(p.y)]);
  oRing.push([oRing[0][0], oRing[0][1]]);
  rings.push(oRing);
  for (const h of pwh.holes) {
    if (h.length < 3) continue;
    const hr: PCRing = h.map((p) => [snapPC(p.x), snapPC(p.y)]);
    hr.push([hr[0][0], hr[0][1]]);
    rings.push(hr);
  }
  const srcPC: PCPoly = rings;

  const out: Polygon[] = [];
  for (const half of [halfA, halfB]) {
    try {
      const mp = polygonClipping.intersection(srcPC, polyToPC(half));
      const pieces = pcToPWHList(mp);
      for (const piece of pieces) {
        if (piece.holes.length === 0) {
          if (polyArea(piece.outer) > 8) out.push(piece.outer);
        } else {
          out.push(...splitPwhAroundHoles(piece, depth + 1));
        }
      }
    } catch {
      // ignore degenerate split
    }
  }
  return out;
}

function diffPolysPreserveHoles(subjects: Polygon[], clips: Polygon[]): Polygon[] {
  const validSubj = subjects.filter((p) => p.length >= 3 && polyArea(p) > 4);
  if (validSubj.length === 0) return [];
  const validClips = clips.filter((p) => p.length >= 3 && polyArea(p) > 0.5);
  if (validClips.length === 0) return validSubj;

  try {
    const subjPC = fastUnionPC(validSubj);
    const clipPC = fastUnionPC(validClips);
    if (subjPC.length === 0) return [];
    const diffMP = clipPC.length > 0 ? polygonClipping.difference(subjPC, clipPC) : subjPC;
    const pwhList = pcToPWHList(diffMP);
    const out: Polygon[] = [];
    for (const pwh of pwhList) {
      if (pwh.holes.length === 0) {
        if (polyArea(pwh.outer) > 8) out.push(pwh.outer);
      } else {
        out.push(...splitPwhAroundHoles(pwh, 0));
      }
    }
    return out;
  } catch {
    return diffPolys(validSubj, validClips);
  }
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

/** Точный OBB минимальной площади (ориентирован строго по рёбрам квартала, как в Watabou MFCG!) */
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
    if (dist(a, b) < 0.25) continue;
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

function uvBoxPoly(dirU: Vec2, dirV: Vec2, u0: number, u1: number, v0: number, v1: number): Polygon {
  const pt = (u: number, v: number): Vec2 => add(scale(dirU, u), scale(dirV, v));
  return ensurePositiveWinding([pt(u0, v0), pt(u1, v0), pt(u1, v1), pt(u0, v1)]);
}

/**
 * Режет полигон на 2 части вдоль заданной оси OBB (с зазором `gap`) с гарантией чистых полигонов.
 */
function splitPolyAlongOBB(
  poly: Polygon,
  obb: MinOBB,
  cutAlongU: boolean,
  cutCoord: number,
  gap: number
): Polygon[] {
  const pad = 4.0;
  const halfGap = gap * 0.5;
  let boxA: Polygon;
  let boxB: Polygon;

  if (cutAlongU) {
    boxA = uvBoxPoly(obb.dirU, obb.dirV, obb.uMin - pad, cutCoord - halfGap, obb.vMin - pad, obb.vMax + pad);
    boxB = uvBoxPoly(obb.dirU, obb.dirV, cutCoord + halfGap, obb.uMax + pad, obb.vMin - pad, obb.vMax + pad);
  } else {
    boxA = uvBoxPoly(obb.dirU, obb.dirV, obb.uMin - pad, obb.uMax + pad, obb.vMin - pad, cutCoord - halfGap);
    boxB = uvBoxPoly(obb.dirU, obb.dirV, obb.uMin - pad, obb.uMax + pad, cutCoord + halfGap, obb.vMax + pad);
  }

  const out: Polygon[] = [];
  for (const p of intersectPolys(poly, boxA)) {
    const c = simplifyPoly(cleanPoly(p, 0.08), 0.08);
    if (c.length >= 3 && polyArea(c) > 4.0) out.push(ensurePositiveWinding(c));
  }
  for (const p of intersectPolys(poly, boxB)) {
    const c = simplifyPoly(cleanPoly(p, 0.08), 0.08);
    if (c.length >= 3 && polyArea(c) > 4.0) out.push(ensurePositiveWinding(c));
  }
  return out;
}

/**
 * Шаг 1 MFCG-нарезки: дробит крупный макро-квартал на плотные кварталы-инсулы (`insulas`)
 * с мощёными переулками-проходами (`alleyGap`) между ними!
 */
function subdivideMacroWardIntoInsulas(
  poly: Polygon,
  targetArea: number,
  maxSpan: number,
  alleyGap: number,
  depth: number,
  rng: RNG,
  out: Polygon[]
): void {
  const area = polyArea(poly);
  if (area < 32) return;

  const obb = computeMinOBB(poly);
  const longSpan = Math.max(obb.uSpan, obb.vSpan);
  const shortSpan = Math.min(obb.uSpan, obb.vSpan);

  if (
    depth >= 5 ||
    (area <= targetArea && longSpan <= maxSpan) ||
    longSpan < 14.5 ||
    shortSpan < 6.8
  ) {
    out.push(poly);
    return;
  }

  const cutAlongU = obb.uSpan >= obb.vSpan;
  const lo = cutAlongU ? obb.uMin : obb.vMin;
  const hi = cutAlongU ? obb.uMax : obb.vMax;
  const t = rng.range(0.4, 0.6);
  const cutCoord = lo + (hi - lo) * t;

  const pieces = splitPolyAlongOBB(poly, obb, cutAlongU, cutCoord, alleyGap);
  if (pieces.length < 2) {
    out.push(poly);
    return;
  }
  for (const p of pieces) {
    subdivideMacroWardIntoInsulas(p, targetArea, maxSpan, alleyGap, depth + 1, rng, out);
  }
}

/**
 * Шаг 2 MFCG-нарезки: рекурсивная OBB-субдивизия квартала/полосы в плотные дома-многоугольники,
 * на 100% повторяющие кривизну и углы улиц, стен и набережных (как в rainy_vale.json / feywall.json)!
 */
function subdivideInsulaIntoHousesOBB(
  poly: Polygon,
  minHouseArea: number,
  maxHouseArea: number,
  minSide: number,
  maxSide: number,
  wallGap: number,
  depth: number,
  rng: RNG,
  out: Polygon[]
): void {
  const area = polyArea(poly);
  if (area < minHouseArea) return;

  const obb = computeMinOBB(poly);
  const longSpan = Math.max(obb.uSpan, obb.vSpan);
  const shortSpan = Math.min(obb.uSpan, obb.vSpan);

  // Отбрасываем слишком узкие обрезки-иголки (< 3.45 кл.) и сильно вогнутые артефакты
  if (shortSpan < 3.45) return;
  const fillRatio = area / Math.max(1e-4, obb.uSpan * obb.vSpan);

  const shouldStop =
    depth >= 6 ||
    (area <= maxHouseArea && longSpan <= maxSide) ||
    longSpan < minSide * 1.85;

  if (shouldStop) {
    if (fillRatio >= 0.48 && shortSpan >= 3.55 && area >= minHouseArea) {
      const clean = simplifyPoly(cleanPoly(poly, 0.1), 0.1);
      if (clean.length >= 4 && clean.length <= 8 && polyArea(clean) >= minHouseArea) {
        out.push(ensurePositiveWinding(clean));
      }
    }
    return;
  }

  // Выбираем более длинную сторону OBB (иногда немного смещаем линию разреза для живого средневекового ритма!)
  const cutAlongU = obb.uSpan >= obb.vSpan;
  const lo = cutAlongU ? obb.uMin : obb.vMin;
  const hi = cutAlongU ? obb.uMax : obb.vMax;
  const span = hi - lo;

  // Гарантируем, что обе половинки будут не уже minSide
  const safeMargin = Math.min(0.42, (minSide * 0.92) / Math.max(1, span));
  const t = rng.range(Math.max(0.34, safeMargin), Math.min(0.66, 1 - safeMargin));
  const cutCoord = lo + span * t;

  const pieces = splitPolyAlongOBB(poly, obb, cutAlongU, cutCoord, wallGap);
  if (pieces.length < 2) {
    if (fillRatio >= 0.5 && shortSpan >= 3.6 && area >= minHouseArea) {
      out.push(poly);
    }
    return;
  }

  for (const p of pieces) {
    subdivideInsulaIntoHousesOBB(
      p,
      minHouseArea,
      maxHouseArea,
      minSide,
      maxSide,
      wallGap,
      depth + 1,
      rng,
      out
    );
  }
}

export function generateLots(
  config: CityConfig,
  wallInnerPoly: Polygon,
  wallOuterPoly: Polygon,
  towers: Tower[],
  gates: Gate[],
  moatPoly: PolygonWithHoles[],
  unifiedWater: PolygonWithHoles[],
  innerWall: InnerWallData | null,
  outerDefense: OuterDefenseData | null,
  plazas: Plaza[],
  roads: Road[],
  junctionDisks: Polygon[],
  river: RiverData | null,
  sea: SeaData | null,
  citadels: CitadelData[],
  districts: District[],
  rng: RNG
): LotsResult {
  const isUnwalled = !config.hasWalls || config.wallType === 'none';
  const wallSetback = isUnwalled ? 0.6 : 1.18;
  const innerZone = offsetPoly(wallInnerPoly, wallSetback);
  const buildableBase = innerZone.length >= 3 ? innerZone : wallInnerPoly;
  const cityCenter = polyCentroid(wallInnerPoly);
  const cityBounds = polyBounds(wallInnerPoly);
  const cityMaxR = Math.hypot(cityBounds.w, cityBounds.h) * 0.5;

  // Базовые не-уличные вырезы (площади, башни, внутренняя стена, река, море, замки)
  const kerb = 0.58;
  const staticClips: Polygon[] = [];
  for (const pl of plazas) {
    if (pl.polygon.length >= 3) {
      const exp = offsetPoly(pl.polygon, -kerb);
      staticClips.push(exp.length >= 3 ? exp : pl.polygon);
    }
  }
  for (const d of junctionDisks) {
    const exp = offsetPoly(d, -0.35);
    staticClips.push(exp.length >= 3 ? exp : d);
  }
  for (const t of towers) {
    staticClips.push(circlePoly(t.center, t.radius + 1.5, 12));
  }
  if (innerWall && innerWall.outline.length >= 3) {
    const loop = [...innerWall.outline, innerWall.outline[0]];
    const rib = polylineToRibbon(loop, innerWall.thickness * 0.5 + 1.45);
    if (rib.length >= 3) staticClips.push(rib);
    for (const it of innerWall.towers) {
      staticClips.push(circlePoly(it.center, it.radius + 1.45, 12));
    }
    for (const bs of innerWall.bastions) {
      const bPad = offsetPoly(bs.polygon, -1.2);
      staticClips.push(bPad.length >= 3 ? bPad : bs.polygon);
    }
  }
  if (sea) {
    if (sea.beachPoly.length >= 3) staticClips.push(sea.beachPoly);
    for (const dd of sea.dryDocks ?? []) {
      staticClips.push(dd.basinPoly, dd.wallPoly);
    }
  }
  if (river) {
    for (const bp of river.bankPolys) {
      const riverClear = offsetPoly(bp, -0.45);
      staticClips.push(riverClear.length >= 3 ? riverClear : bp);
    }
  }
  for (const cit of citadels) {
    const citClear = offsetPoly(cit.outerPoly, -1.7);
    staticClips.push(citClear.length >= 3 ? citClear : cit.outerPoly);
    for (const ct of cit.towers) {
      staticClips.push(circlePoly(ct.center, ct.radius + 1.25, 10));
    }
  }

  const minS = clamp(config.minHouseSize, 4.2, 10.0);
  const maxS = Math.max(minS + 1.8, config.maxHouseSize);
  const effectiveGap =
    config.buildingMode === 'dense_row'
      ? clamp(Math.max(1.0, config.buildingGap), 1.0, 1.35)
      : config.buildingMode === 'chaotic'
        ? Math.max(1.15, config.buildingGap * 1.15)
        : clamp(Math.max(1.15, config.buildingGap), 1.15, 2.4);
  const minArea = Math.max(15, minS * minS * 0.56);

  interface PreparedBlock {
    blockId: string;
    poly: Polygon;
    district: District;
    chains: Vec2[][];
  }

  const buildPreparedBlocks = (activeRoads: Road[]): PreparedBlock[] => {
    const roadClips: Polygon[] = [];
    for (const r of activeRoads) {
      if (r.polygon.length >= 3) {
        const exp = offsetPoly(r.polygon, -kerb);
        roadClips.push(exp.length >= 3 ? exp : r.polygon);
      }
    }
    const rawBlocks = diffPolysPreserveHoles([buildableBase], [...staticClips, ...roadClips]);
    if (river && river.islandPolys.length > 0) {
      const islClips = [
        ...activeRoads.map((r) => offsetPoly(r.polygon, -kerb)).filter((p) => p.length >= 3),
        ...plazas.map((p) => offsetPoly(p.polygon, -kerb)).filter((p) => p.length >= 3),
      ];
      for (const isl of river.islandPolys) {
        // Застраиваем речной остров ТОЛЬКО если к нему реально ведёт дорога с мостом (никаких отрезанных домиков!)
        const islandHasRoad = activeRoads.some((r) =>
          r.points.some((p) => pointInPoly(p, isl))
        );
        if (!islandHasRoad) continue;

        const innerIsl = offsetPoly(isl, 1.0);
        if (innerIsl.length >= 3 && polyArea(innerIsl) > 28) {
          const islBlocks = diffPolysPreserveHoles([innerIsl], islClips);
          for (const ib of islBlocks) rawBlocks.push(ib);
        }
      }
    }

    const out: PreparedBlock[] = [];
    for (let i = 0; i < rawBlocks.length; i++) {
      const bp = simplifyPoly(rawBlocks[i], 0.18);
      if (bp.length < 3 || polyArea(bp) < minArea) continue;
      const blockId = `blk_${i}`;
      const district = assignDistrict(polyCentroid(bp), districts, sea, innerWall, river);
      const chains = extractFrontageChains(bp, activeRoads, plazas)
        .filter((c) => chainLength(c) >= 3.4)
        .sort((a, b) => chainLength(b) - chainLength(a));
      out.push({ blockId, poly: bp, district, chains });
    }
    return out;
  };

  // --- ЭТАП 1: Крупные знаковые здания + АВТОПОДРЕЗКА мелких улиц, если какому-то не хватило места! ---
  let activeRoads = roads.slice();
  let prepared = buildPreparedBlocks(activeRoads);
  let lmRes = generateLandmarks(
    config,
    prepared.map((p) => ({ blockId: p.blockId, poly: p.poly, chains: p.chains })),
    plazas,
    gates,
    districts,
    sea,
    innerWall,
    river,
    rng.fork(707)
  );

  // Если хоть одно знаковое здание (особняк, храм, ратуша, таверна...) не влезло —
  // до 3 раз аккуратно убираем 2–3 мешающих внутренних переулка/улочки (не главные тракты и не мосты!),
  // объединяя мелкие кварталы в просторные участки!
  if (lmRes.unplacedTypes.length > 0) {
    let bestRoads = activeRoads;
    let bestPrepared = prepared;
    let bestLmRes = lmRes;

    const isPrunableMinorRoad = (r: Road): boolean => {
      if (r.tier !== 'alley' && r.tier !== 'street') return false;
      if (r.points.length < 2) return false;
      // Не трогаем улицы снаружи городских стен (портовые съезды к пирсам и т.д.)
      const midPt = r.points[Math.floor(r.points.length * 0.5)];
      if (!pointInPoly(midPt, wallInnerPoly)) return false;
      // Не трогаем мосты через реку!
      if (river && r.points.some((p) => river.waterPolys.some((wp) => pointInPoly(p, wp)))) {
        return false;
      }
      // Не трогаем портовую зону
      if (sea && pointInPoly(midPt, sea.harborZonePoly)) return false;
      return true;
    };

    const prunedIds = new Set<string>();
    for (let pass = 0; pass < 3 && bestLmRes.unplacedTypes.length > 0; pass++) {
      const candidates = activeRoads
        .filter((r) => !prunedIds.has(r.id) && isPrunableMinorRoad(r))
        .sort((a, b) => {
          // Сначала убираем короткие переулки, затем короткие второстепенные улочки
          const tierScoreA = a.tier === 'alley' ? 0 : 100;
          const tierScoreB = b.tier === 'alley' ? 0 : 100;
          return tierScoreA + a.points.length - (tierScoreB + b.points.length);
        });

      if (candidates.length === 0) break;
      const dropCount = Math.min(3, candidates.length);
      for (let d = 0; d < dropCount; d++) {
        prunedIds.add(candidates[d].id);
      }

      const nextRoads = activeRoads.filter((r) => !prunedIds.has(r.id));
      const nextPrepared = buildPreparedBlocks(nextRoads);
      const nextLmRes = generateLandmarks(
        config,
        nextPrepared.map((p) => ({ blockId: p.blockId, poly: p.poly, chains: p.chains })),
        plazas,
        gates,
        districts,
        sea,
        innerWall,
        river,
        rng.fork(707 + pass * 17)
      );

      activeRoads = nextRoads;
      if (nextLmRes.unplacedTypes.length < bestLmRes.unplacedTypes.length) {
        bestRoads = nextRoads;
        bestPrepared = nextPrepared;
        bestLmRes = nextLmRes;
      }
    }

    activeRoads = bestRoads;
    prepared = bestPrepared;
    lmRes = bestLmRes;
  }

  const keptRoads = activeRoads;
  const lots: BuildingLot[] = [...lmRes.lots];
  const blocks: CityBlock[] = [];
  const privateCourtyardsMFCG: Polygon[] = [];
  const anyBgEnabled =
    config.enabledBuildings.house ||
    config.enabledBuildings.shop ||
    config.enabledBuildings.warehouse;

  // ЖЕЛЕЗНАЯ ЗАЩИТА v12: НИ ОДИН ДОМ НИ ПРИ КАКИХ УСЛОВИЯХ НЕ МОЖЕТ ПОПАСТЬ В ЦИТАДЕЛЬ, БАШНЮ, ВОДУ ИЛИ СТЕНУ!
  const citadelKeepOutPolys: Polygon[] = citadels.map((cit) => {
    const pad = offsetPoly(cit.outerPoly, -1.55);
    return pad.length >= 3 ? pad : cit.outerPoly;
  });

  const isClearOfProtectedZones = (poly: Polygon): boolean => {
    const pts: Vec2[] = [...poly, polyCentroid(poly)];
    for (const [e1, e2] of polyEdges(poly)) pts.push(mid(e1, e2));

    for (let i = 0; i < citadels.length; i++) {
      const cit = citadels[i];
      const ko = citadelKeepOutPolys[i];
      for (const p of pts) {
        if (pointInPoly(p, ko) || pointInPoly(p, cit.outerPoly)) return false;
      }
      if (intersectPolys(poly, ko).length > 0) return false;
      for (const ct of cit.towers) {
        if (pts.some((p) => dist(p, ct.center) < ct.radius + 1.1)) return false;
      }
    }

    for (const t of towers) {
      if (pts.some((p) => dist(p, t.center) < t.radius + 1.15)) return false;
    }

    if (river) {
      for (const p of pts) {
        if (
          river.waterPolys.some((wp) => pointInPoly(p, wp)) ||
          river.bankPolys.some((bp) => pointInPoly(p, bp))
        ) {
          return false;
        }
      }
    }

    if (sea) {
      for (const p of pts) {
        if (pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly)) return false;
      }
    }

    return true;
  };

  // --- ЭТАП 2: Фоновая застройка кварталов (с социальной дифференциацией от лачуг до богатых домов!) ---
  for (const pb of prepared) {
    const { blockId, poly: blockPoly, district, chains } = pb;
    const wealth = district.wealth;
    const isSlumDist = district.type === 'slums';
    const localMin = isSlumDist
      ? clamp(minS * 0.82, 4.0, 6.2)
      : clamp(minS * (0.9 + wealth * 0.16), 4.2, 9.6);
    const localMax = isSlumDist
      ? clamp(maxS * 0.65, localMin + 1.2, 7.2)
      : clamp(maxS * (0.88 + wealth * 0.24), localMin + 1.5, 13.5);

    const occupiedPolys: Polygon[] = [...(lmRes.occupiedByBlock.get(blockId) ?? [])];
    const blockLots: BuildingLot[] = lmRes.lots.filter((l) => l.blockId === blockId);

    const streetSegments: Segment[] = [];
    for (const chain of chains) {
      for (let i = 1; i < chain.length; i++) streetSegments.push([chain[i - 1], chain[i]]);
    }

    const tryCommitBgHouse = (
      housePoly: Polygon,
      frontEdge: Segment,
      rotation: number
    ): boolean => {
      if (!anyBgEnabled) return false;
      const area = polyArea(housePoly);
      if (area < minArea) return false;
      if (!isPolyStrictlyInside(housePoly, blockPoly)) return false;
      if (!isClearOfRoadsAndPlazas(housePoly, keptRoads, plazas)) return false;
      if (!isClearOfProtectedZones(housePoly)) return false;
      if (overlapsAny(housePoly, occupiedPolys)) return false;

      const c = polyCentroid(housePoly);

      // В городе БЕЗ СТЕН застройка органично редеет на самых окраинах, растворяясь в полях и садах!
      if (isUnwalled) {
        const edgeFrac = dist(c, cityCenter) / Math.max(1, cityMaxR);
        if (edgeFrac > 0.72 && rng.chance((edgeFrac - 0.72) * 2.1)) {
          return false;
        }
      }

      const nearMainPlaza =
        plazas.length > 0 && dist(c, plazas[0].center) < plazas[0].radius + 12.5;
      const nearHarbor =
        sea !== null && nearestOnPolyline(c, sea.coastLine).dist < 22.0;

      const type = chooseBackgroundType(config, district, area, nearMainPlaza, nearHarbor, rng);
      if (!type) return false;

      const resTier = pickResidentialTier(district, area, rng);

      let awningEdge: Segment | undefined;
      let awningColor: string | undefined;
      if (type === 'shop') {
        const fl = dist(frontEdge[0], frontEdge[1]);
        if (fl >= 2.8) {
          awningEdge = [
            lerp(frontEdge[0], frontEdge[1], 0.15),
            lerp(frontEdge[0], frontEdge[1], 0.85),
          ];
          awningColor = rng.pick(SHOP_AWNING_COLORS);
        }
      }

      const roofColor =
        resTier === 'noble' || resTier === 'merchant'
          ? rng.pick(ROOF_PALETTE_RICH)
          : rng.pick(ROOF_PALETTE_POOR);

      const lot: BuildingLot = {
        footprint: housePoly,
        frontEdge,
        rotation,
        type,
        residentialTier: resTier,
        wallStyle: wallStyleForType(type, resTier, rng),
        roofColor,
        districtId: district.id,
        blockId,
        awningEdge,
        awningColor,
      };

      blockLots.push(lot);
      lots.push(lot);

      const expanded = offsetPoly(housePoly, -Math.max(0.24, effectiveGap));
      occupiedPolys.push(expanded.length >= 3 ? expanded : housePoly);
      return true;
    };

    const useObbSubdivision =
      anyBgEnabled && config.buildingMode !== 'chaotic' && config.layout !== 'chaotic';

    if (useObbSubdivision) {
      // === ЕДИНАЯ OBB-НАРЕЗКА КВАРТАЛОВ ДЛЯ ВСЕХ ПЛАНИРОВОК (mfcg_wards, organic, grid, radial, linear, voronoi, desire_paths):
      // 1) Вычитаем знаковые здания с проходом >= 1.35 клетки вокруг них.
      // 2) Режем крупные кварталы на инсулы с полноценными мощёными переулками (~2.1–2.8 кл. = 10–14 фт).
      // 3) Крупные инсулы образуют кварталы-каре с зелёным двориком внутри; остальные делятся OBB-нарезкой
      //    с ГАРАНТИРОВАННЫМ ИГРОВЫМ ПРОХОДОМ >= 1.10 клетки (5+ фт) между КАЖДОЙ парой соседних домов!
      const isOrthoLayout = config.layout === 'grid' || config.layout === 'linear';

      const landmarkClips = blockLots
        .flatMap((l) => (l.yardPoly ? [l.footprint, l.yardPoly] : [l.footprint]))
        .map((p) => {
          const ex = offsetPoly(p, -1.4);
          return ex.length >= 3 ? ex : p;
        });

      const freeWardPieces =
        landmarkClips.length > 0 ? diffPolysPreserveHoles([blockPoly], landmarkClips) : [blockPoly];

      const insulas: Polygon[] = [];
      const alleyGap = clamp(Math.max(2.05, config.alleyWidth * 1.55), 2.05, 2.85);
      const targetInsulaArea = clamp(
        (isOrthoLayout ? 480 : 440) - config.alleyDensity * 165,
        240,
        460
      );
      const maxInsulaSpan = clamp(31 - config.alleyDensity * 7.0, 21, 32);

      for (const piece of freeWardPieces) {
        if (polyArea(piece) < minArea * 1.25) continue;
        subdivideMacroWardIntoInsulas(
          piece,
          targetInsulaArea,
          maxInsulaSpan,
          alleyGap,
          0,
          rng,
          insulas
        );
      }

      const houseMinArea = isSlumDist ? Math.max(15, minArea * 0.85) : Math.max(18, minArea * 0.95);
      const houseMaxArea = isSlumDist
        ? 36
        : district.type === 'noble' || district.type === 'market'
          ? 66
          : 50;
      const houseMinSide = isSlumDist ? 3.85 : 4.25;
      const houseMaxSide = isSlumDist ? 7.4 : district.type === 'noble' ? 10.4 : 8.8;
      // МИНИМУМ 1 ПОЛНАЯ КЛЕТКА D&D (1.05–1.65 кл.) между домами, чтобы персонаж мог свободно пройти!
      const wallGap =
        config.buildingMode === 'dense_row'
          ? clamp(Math.max(1.02, config.buildingGap), 1.02, 1.32)
          : clamp(Math.max(1.15, config.buildingGap), 1.15, 1.85);

      const commitMfcgHouse = (hPoly: Polygon): void => {
        const area = polyArea(hPoly);
        if (area < houseMinArea) return;
        const c = polyCentroid(hPoly);
        if (isUnwalled) {
          const edgeFrac = dist(c, cityCenter) / Math.max(1, cityMaxR);
          if (edgeFrac > 0.72 && rng.chance((edgeFrac - 0.72) * 2.1)) return;
        }
        if (overlapsAny(hPoly, occupiedPolys)) return;
        if (!isClearOfRoadsAndPlazas(hPoly, keptRoads, plazas)) return;
        if (!isClearOfProtectedZones(hPoly)) return;

        // Входная дверь смотрит на ближайшую главную дорогу или на внешнюю сторону инсулы
        const frontEdge = findNearestStreetEdgeOfHouse(hPoly, keptRoads, plazas);
        const obb = computeMinOBB(hPoly);
        const rot = normalizeHouseAngle(obb.angle);

        const nearMainPlaza =
          plazas.length > 0 && dist(c, plazas[0].center) < plazas[0].radius + 13.0;
        const nearHarbor =
          sea !== null && nearestOnPolyline(c, sea.coastLine).dist < 22.0;

        const type = chooseBackgroundType(config, district, area, nearMainPlaza, nearHarbor, rng);
        if (!type) return;

        const resTier = pickResidentialTier(district, area, rng);
        let awningEdge: Segment | undefined;
        let awningColor: string | undefined;
        if (type === 'shop' && dist(frontEdge[0], frontEdge[1]) >= 2.6) {
          awningEdge = [
            lerp(frontEdge[0], frontEdge[1], 0.16),
            lerp(frontEdge[0], frontEdge[1], 0.84),
          ];
          awningColor = rng.pick(SHOP_AWNING_COLORS);
        }

        const roofColor =
          resTier === 'noble' || resTier === 'merchant'
            ? rng.pick(ROOF_PALETTE_RICH)
            : rng.pick(ROOF_PALETTE_POOR);

        const lot: BuildingLot = {
          footprint: hPoly,
          frontEdge,
          rotation: rot,
          type,
          residentialTier: resTier,
          wallStyle: wallStyleForType(type, resTier, rng),
          roofColor,
          districtId: district.id,
          blockId,
          awningEdge,
          awningColor,
        };
        blockLots.push(lot);
        lots.push(lot);
        const padH = offsetPoly(hPoly, -Math.max(0.48, wallGap * 0.45));
        occupiedPolys.push(padH.length >= 3 ? padH : hPoly);
      };

      for (let insIdx = 0; insIdx < insulas.length; insIdx++) {
        const ins = insulas[insIdx];
        const insArea = polyArea(ins);
        const obb = computeMinOBB(ins);
        const minDim = Math.min(obb.uSpan, obb.vSpan);

        // КВАРТАЛ-КАРЕ С ЗЕЛЁНЫМ ДВОРИКОМ (как на скрине rainy_vale.json!)
        let builtCourtyardRing = false;
        if (insArea >= 185 && minDim >= 14.2 && rng.chance(0.58)) {
          const ringDepth = rng.range(4.5, 5.6);
          const u0 = obb.uMin + ringDepth;
          const u1 = obb.uMax - ringDepth;
          const v0 = obb.vMin + ringDepth;
          const v1 = obb.vMax - ringDepth;

          if (u1 - u0 >= 4.4 && v1 - v0 >= 4.4) {
            const rawYard = uvBoxPoly(obb.dirU, obb.dirV, u0, u1, v0, v1);
            const safeIn = offsetPoly(ins, 3.6);
            const yardClipped = safeIn.length >= 3 ? intersectPolys(rawYard, safeIn) : [];
            const yardPoly = yardClipped.sort((a, b) => polyArea(b) - polyArea(a))[0];

            if (yardPoly && polyArea(yardPoly) >= 16) {
              builtCourtyardRing = true;
              privateCourtyardsMFCG.push(yardPoly);

              // Создаём отдельный CityBlock под этот зелёный дворик (чтобы props.ts поставил колодец, кусты и грядки!)
              const yardBeds: Polygon[] = [];
              const innerYard = offsetPoly(yardPoly, 0.9);
              if (innerYard.length >= 3 && polyArea(innerYard) > 10 && rng.chance(0.55)) {
                const yb = polyBounds(innerYard);
                const bw = Math.min(2.8, yb.w * 0.55);
                const bh = Math.min(1.6, yb.h * 0.42);
                const bc = polyCentroid(innerYard);
                const bed = rectPoly(bc.x - bw * 0.5, bc.y - bh * 0.5, bw, bh).map((p) =>
                  rotateAround(p, bc, obb.angle)
                );
                if (bed.every((p) => pointInPoly(p, innerYard))) yardBeds.push(bed);
              }
              blocks.push({
                id: `${blockId}_yard_${insIdx}`,
                districtId: district.id,
                polygon: ins,
                courtyardPoly: yardPoly,
                paths: [],
                fences: [],
                gardenBeds: yardBeds,
              });

              // Нарезаем периметр каре на 4 чистых полосы без дыр -> OBB-нарезка каждой полосы на дома!
              const pad = 4.0;
              const gapH = wallGap * 0.55;
              const stripBoxes: Polygon[] = [
                uvBoxPoly(obb.dirU, obb.dirV, obb.uMin - pad, obb.uMax + pad, obb.vMin - pad, v0 - gapH),
                uvBoxPoly(obb.dirU, obb.dirV, obb.uMin - pad, obb.uMax + pad, v1 + gapH, obb.vMax + pad),
                uvBoxPoly(obb.dirU, obb.dirV, obb.uMin - pad, u0 - gapH, v0 + gapH, v1 - gapH),
                uvBoxPoly(obb.dirU, obb.dirV, u1 + gapH, obb.uMax + pad, v0 + gapH, v1 - gapH),
              ];

              const ringHouses: Polygon[] = [];
              for (const sb of stripBoxes) {
                for (const strip of intersectPolys(ins, sb)) {
                  if (polyArea(strip) < houseMinArea) continue;
                  subdivideInsulaIntoHousesOBB(
                    strip,
                    houseMinArea,
                    houseMaxArea,
                    houseMinSide,
                    houseMaxSide,
                    wallGap,
                    0,
                    rng,
                    ringHouses
                  );
                }
              }
              for (const hp of ringHouses) commitMfcgHouse(hp);
            }
          }
        }

        // Если не каре — плотная OBB-субдивизия всей инсулы на прижатые друг к другу дома!
        if (!builtCourtyardRing) {
          const insHouses: Polygon[] = [];
          subdivideInsulaIntoHousesOBB(
            ins,
            houseMinArea,
            houseMaxArea,
            houseMinSide,
            houseMaxSide,
            wallGap,
            0,
            rng,
            insHouses
          );
          for (const hp of insHouses) commitMfcgHouse(hp);
        }
      }
    } else if (anyBgEnabled && config.buildingMode === 'chaotic') {
      const b = polyBounds(blockPoly);
      const blockArea = polyArea(blockPoly);
      const attempts = Math.min(
        130,
        Math.max(28, Math.round((blockArea / 11) * config.buildingDensity))
      );

      for (let attempt = 0; attempt < attempts; attempt++) {
        const w = Math.round(rng.range(localMin * 0.9, localMax * 0.88) * 2) / 2;
        const h = Math.round(rng.range(localMin * 0.82, localMax * 0.8) * 2) / 2;
        const cx = rng.range(b.minX + w * 0.35, b.maxX - w * 0.35);
        const cy = rng.range(b.minY + h * 0.35, b.maxY - h * 0.35);
        const center: Vec2 = { x: cx, y: cy };
        if (!pointInPoly(center, blockPoly)) continue;

        let baseAng = rng.range(-Math.PI * 0.25, Math.PI * 0.25);
        let bestRoadD = Infinity;
        for (const r of keptRoads) {
          const hit = nearestOnPolyline(center, r.points);
          if (hit.dist < bestRoadD) {
            bestRoadD = hit.dist;
            baseAng = normalizeHouseAngle(angleOf(hit.tangent));
          }
        }
        const rot = baseAng + rng.range(-0.4, 0.4);
        const dir: Vec2 = { x: Math.cos(rot), y: Math.sin(rot) };
        const inward = perp(dir);
        const pStart = add(add(center, scale(dir, -w * 0.5)), scale(inward, -h * 0.5));

        const { poly } = buildCleanArchitecturalHouse(
          pStart,
          dir,
          inward,
          w,
          h,
          0,
          isSlumDist ? 0.08 : config.lShapeChance,
          rng
        );
        const frontEdge = findNearestStreetEdgeOfHouse(poly, keptRoads, plazas);
        tryCommitBgHouse(poly, frontEdge, rot);
      }
    } else if (anyBgEnabled) {
      const minDepth = Math.max(3.8, localMin * 0.74);

      for (const chain of chains) {
        const totalLen = chainLength(chain);
        if (totalLen < localMin * 0.68) continue;

        let cursor = 0.25;
        while (cursor + localMin * 0.65 < totalLen - 0.25) {
          if (
            config.buildingMode !== 'dense_row' &&
            cursor > totalLen * 0.28 &&
            cursor < totalLen * 0.72 &&
            rng.chance((1 - config.buildingDensity) * 0.75)
          ) {
            cursor += rng.range(2.2, 3.4);
            continue;
          }

          const remain = totalLen - 0.25 - cursor;
          const targetW =
            remain < localMin * 1.45
              ? Math.max(localMin * 0.8, remain)
              : clamp(rng.range(localMin * 0.9, localMax * 0.92), localMin * 0.85, remain);
          const targetD = clamp(rng.range(localMin * 0.92, localMax * 0.88), minDepth, 10.2);

          const pStart = sampleChainAt(chain, cursor);
          const pEnd = sampleChainAt(chain, Math.min(totalLen, cursor + targetW));
          const chordLen = dist(pStart, pEnd);
          if (chordLen < 3.4) {
            cursor += 1.0;
            continue;
          }

          const rawDir = norm(sub(pEnd, pStart));
          const rawAngle = angleOf(rawDir);
          const normAngle = normalizeHouseAngle(rawAngle);
          const isNearOrtho = config.layout === 'mfcg_wards' ? Math.abs(normAngle) < 0.06 : Math.abs(normAngle) < 0.16;

          let dir = rawDir;
          let rot = normAngle;
          if (isNearOrtho) {
            const snapped = Math.round(rawAngle / (Math.PI * 0.5)) * (Math.PI * 0.5);
            dir = { x: Math.cos(snapped), y: Math.sin(snapped) };
            rot = 0;
          }
          const inward = perp(dir);

          const baseSb = config.layout === 'mfcg_wards' ? 0.14 : 0.22;
          const sizeAttempts: [number, number, number][] = [
            [Math.round(chordLen * 2) / 2, Math.round(targetD * 2) / 2, baseSb],
            [Math.round(chordLen * 2) / 2, Math.round(targetD * 0.8 * 2) / 2, baseSb + 0.06],
            [Math.round(chordLen * 0.88 * 2) / 2, Math.round(targetD * 0.76 * 2) / 2, baseSb + 0.12],
            [Math.round(chordLen * 0.8 * 2) / 2, minDepth, baseSb + 0.2],
            [Math.max(3.8, Math.round(localMin * 0.84 * 2) / 2), minDepth, baseSb + 0.32],
            [Math.max(3.6, Math.round(localMin * 0.74 * 2) / 2), 3.7, baseSb + 0.45],
          ];

          let placedW = 0;
          for (const [tryW, tryD, setback] of sizeAttempts) {
            if (tryW < 3.8 || tryD < 3.7) continue;
            const { poly, frontEdge } = buildCleanArchitecturalHouse(
              pStart,
              dir,
              inward,
              tryW,
              tryD,
              setback,
              isSlumDist ? 0.08 : config.lShapeChance,
              rng
            );
            if (tryCommitBgHouse(poly, frontEdge, rot)) {
              placedW = tryW;
              break;
            }
          }

          cursor += placedW > 0 ? placedW + effectiveGap : 1.1;
        }
      }

      const usedNow = blockLots.flatMap((l) =>
        l.yardPoly ? [l.footprint, l.yardPoly] : [l.footprint]
      );
      const remPre = diffPolys([blockPoly], usedNow);
      for (const r of remPre) {
        if (polyArea(r) < 62) continue;
        const rb = polyBounds(r);
        for (let attempt = 0; attempt < 18; attempt++) {
          const w = Math.round(rng.range(localMin * 0.9, Math.min(localMax, 8.5)) * 2) / 2;
          const h = Math.round(rng.range(localMin * 0.8, Math.min(localMax * 0.8, 7.5)) * 2) / 2;
          const cx = rng.range(rb.minX + w * 0.45, rb.maxX - w * 0.45);
          const cy = rng.range(rb.minY + h * 0.45, rb.maxY - h * 0.45);
          const pStart: Vec2 = {
            x: Math.round((cx - w * 0.5) * 2) / 2,
            y: Math.round((cy - h * 0.5) * 2) / 2,
          };
          const { poly } = buildCleanArchitecturalHouse(
            pStart,
            { x: 1, y: 0 },
            { x: 0, y: 1 },
            w,
            h,
            0,
            isSlumDist ? 0.05 : 0.22,
            rng
          );
          const frontEdge = findNearestStreetEdgeOfHouse(poly, keptRoads, plazas);
          tryCommitBgHouse(poly, frontEdge, 0);
        }
      }
    }

    // Внутренний двор квартала: тропинки, огороды, заборы
    const allUsedInBlock: Polygon[] = [];
    for (const l of blockLots) {
      allUsedInBlock.push(l.footprint);
      if (l.yardPoly) allUsedInBlock.push(l.yardPoly);
    }

    if (useObbSubdivision) {
      blocks.push({
        id: blockId,
        districtId: district.id,
        polygon: blockPoly,
        courtyardPoly: [],
        paths: [],
        fences: [],
        gardenBeds: [],
      });
      continue;
    }

    const remaining = diffPolys([blockPoly], allUsedInBlock);
    let courtyardPoly: Polygon = [];
    let maxCourtArea = 0;
    for (const r of remaining) {
      const a = polyArea(r);
      if (a > maxCourtArea) {
        maxCourtArea = a;
        courtyardPoly = r;
      }
    }

    const paths: Segment[] = [];
    const fences: Segment[] = [];
    const gardenBeds: Polygon[] = [];

    if (courtyardPoly.length >= 3 && maxCourtArea > 14) {
      const courtCenter = polyCentroid(courtyardPoly);
      let bestGatePt: Vec2 | null = null;
      let bestGateD = Infinity;

      for (const [sA, sB] of streetSegments) {
        for (const [cA, cB] of polyEdges(courtyardPoly)) {
          const m = mid(cA, cB);
          if (pointToSegmentDist(m, sA, sB) < 0.75) {
            const d = dist(m, courtCenter);
            if (d < bestGateD) {
              bestGateD = d;
              bestGatePt = m;
            }
          }
        }
      }
      if (bestGatePt) paths.push([bestGatePt, courtCenter]);

      for (const lot of blockLots) {
        const lc = polyCentroid(lot.footprint);
        const dirToCourt = norm(sub(courtCenter, lc));
        const backPt = add(lc, scale(dirToCourt, 2.5));
        if (pointInPoly(backPt, courtyardPoly) && dist(backPt, courtCenter) < 13) {
          paths.push([backPt, courtCenter]);
        }
      }

      const innerCourt = offsetPoly(courtyardPoly, 1.25);
      if (innerCourt.length >= 3 && polyArea(innerCourt) > 14) {
        const cb = polyBounds(innerCourt);
        const bedTarget = Math.min(
          5,
          Math.max(1, Math.floor((polyArea(innerCourt) / 14) * (0.4 + config.greeneryDensity * 0.8)))
        );
        for (let attempt = 0; attempt < bedTarget * 5 && gardenBeds.length < bedTarget; attempt++) {
          const bw = rng.range(2.2, 3.8);
          const bh = rng.range(1.2, 2.1);
          const bx = rng.range(cb.minX + 0.4, Math.max(cb.minX + 0.5, cb.maxX - bw - 0.4));
          const by = rng.range(cb.minY + 0.4, Math.max(cb.minY + 0.5, cb.maxY - bh - 0.4));
          const ang = rng.range(-0.25, 0.25);
          const bc: Vec2 = { x: bx + bw * 0.5, y: by + bh * 0.5 };
          const bed = rectPoly(bx, by, bw, bh).map((p) => rotateAround(p, bc, ang));
          if (
            bed.every((p) => pointInPoly(p, innerCourt)) &&
            !paths.some(([pa, pb]) => pointToSegmentDist(bc, pa, pb) < 1.25) &&
            !overlapsAny(bed, gardenBeds)
          ) {
            gardenBeds.push(bed);
          }
        }
      }

      if (config.courtyardFences) {
        for (const [cA, cB] of polyEdges(courtyardPoly)) {
          const segLen = dist(cA, cB);
          if (segLen < 1.6) continue;
          const m = mid(cA, cB);
          const onStreet = streetSegments.some(([sA, sB]) => pointToSegmentDist(m, sA, sB) < 0.7);
          if (onStreet && (!bestGatePt || dist(m, bestGatePt) > 1.4)) {
            fences.push([cA, cB]);
          }
        }
      }
    }

    blocks.push({
      id: blockId,
      districtId: district.id,
      polygon: blockPoly,
      courtyardPoly,
      paths,
      fences,
      gardenBeds,
    });
  }

  // --- ЭТАП 3: Портовые склады/доки + пригородные слободы + загородные усадьбы ---
  const subRes = generateSuburbsAndEstates(
    config,
    wallOuterPoly,
    moatPoly,
    unifiedWater,
    outerDefense,
    sea,
    gates,
    keptRoads,
    river,
    districts,
    lmRes.placedCounts.manor,
    rng.fork(888)
  );
  const outsideBuildingPolys: Polygon[] = [];
  for (const s of subRes.lots) {
    lots.push(s);
    outsideBuildingPolys.push(s.footprint);
    if (s.yardPoly) outsideBuildingPolys.push(s.yardPoly);
  }

  // ЕДИНОЕ МОЩЕНИЕ УЛОЧЕК, ПЕРЕУЛКОВ И 1-КЛЕТОЧНЫХ ПРОХОДОВ ДЛЯ ВСЕХ ПЛАНИРОВОК ГОРОДА!
  // (замкнутые зелёные дворики-каре, дворы кварталов, сады особняков, замки и вода вычитаются -> остаются зелёными!)
  let alleyPaving: PolygonWithHoles[] = [];
  if (lots.length > 0) {
    try {
      const innerHouses = lots
        .filter(
          (l) =>
            l.blockId !== 'suburb_gate' &&
            l.blockId !== 'suburb_lane' &&
            !l.blockId.startsWith('suburb_estate')
        )
        .map((l) => offsetPoly(l.footprint, -2.05))
        .filter((p) => p.length >= 3);

      let streetPC = fastUnionPC(innerHouses);
      const clipIn = offsetPoly(wallInnerPoly, 0.3);
      if (clipIn.length >= 3 && streetPC.length > 0) {
        const allowPolys: Polygon[] = [clipIn];
        if (sea && sea.harborZonePoly.length >= 3) allowPolys.push(sea.harborZonePoly);
        streetPC = polygonClipping.intersection(streetPC, fastUnionPC(allowPolys));
      }

      const cutPolys: Polygon[] = [
        ...privateCourtyardsMFCG,
        ...blocks
          .filter((blk) => blk.courtyardPoly.length >= 3 && !blk.id.includes('_yard_'))
          .map((blk) => blk.courtyardPoly),
        ...lots.filter((l) => l.yardPoly && l.yardPoly.length >= 3).map((l) => l.yardPoly!),
        ...citadels.map((c) => c.outerPoly),
        ...(sea ? [sea.waterPoly] : []),
        ...(river ? [...river.waterPolys, ...river.bankPolys] : []),
      ];
      if (cutPolys.length > 0 && streetPC.length > 0) {
        streetPC = polygonClipping.difference(streetPC, fastUnionPC(cutPolys));
      }
      alleyPaving = pcToPWHList(streetPC);
    } catch {
      alleyPaving = [];
    }
  }

  return {
    blocks,
    lots,
    suburbRoads: subRes.suburbRoads,
    outsideBuildingPolys,
    keptRoads,
    alleyPaving,
  };
}
