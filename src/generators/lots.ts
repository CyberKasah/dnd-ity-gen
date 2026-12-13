import polygonClipping from 'polygon-clipping';
import { RNG } from '../core/rng';
import { getBuildingScript, resolveUrbanGroundPolicy } from './urban_scripts';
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
import { nearestOnPolyline, polylineLength, polylineToRibbon, resamplePolyline } from '../core/spline';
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
  Bridge,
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
  plazas: Plaza[],
  extraMargin = 0.32
): boolean {
  const b = polyBounds(poly);
  const cx = (b.minX + b.maxX) * 0.5;
  const cy = (b.minY + b.maxY) * 0.5;
  const bRad = Math.hypot(b.w, b.h) * 0.5 + 1.0;

  const samplePts: Vec2[] = [...poly, polyCentroid(poly)];
  for (const [e1, e2] of polyEdges(poly)) {
    samplePts.push(lerp(e1, e2, 0.25), mid(e1, e2), lerp(e1, e2, 0.75));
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
    const minClear = r.width * 0.5 + extraMargin;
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
  const c = polyCentroid(poly);
  let best: Segment = edges[0];
  let bestScore = Infinity;

  for (const seg of edges) {
    const segLen = dist(seg[0], seg[1]);
    if (segLen < 1.8) continue;
    const m = mid(seg[0], seg[1]);
    const dir = norm(sub(seg[1], seg[0]));
    let outN = perp(dir);
    if (dot(outN, sub(m, c)) < 0) outN = scale(outN, -1);

    let d = Infinity;
    let targetPt: Vec2 | null = null;
    for (const pl of plazas) {
      const pd = Math.max(0, dist(m, pl.center) - pl.radius);
      if (pd < d) {
        d = pd;
        targetPt = pl.center;
      }
    }
    for (const r of roads) {
      if (r.tier === 'dirt' || r.points.length < 2) continue;
      const hit = nearestOnPolyline(m, r.points);
      const rd = Math.max(0, hit.dist - r.width * 0.5);
      if (rd < d) {
        d = rd;
        targetPt = hit.point;
      }
    }

    // Штрафуем задние/боковые стены, смотрящие ПРОТИВ улицы, чтобы парадная дверь ВСЕГДА выходила к улице!
    let facingPen = 0;
    if (targetPt) {
      const toRoad = sub(targetPt, m);
      const tl = Math.hypot(toRoad.x, toRoad.y);
      if (tl > 0.25) {
        const align = dot(outN, norm(toRoad));
        if (align < 0.25) facingPen = (0.25 - align) * 8.0;
      }
    }
    const score = d + facingPen;
    if (score < bestScore) {
      bestScore = score;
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
    return area < 38 || rng.chance(0.84) ? 'slum' : 'common';
  }
  if (district.type === 'noble') {
    return area >= 36 ? 'noble' : rng.chance(0.74) ? 'noble' : 'merchant';
  }
  if (district.type === 'market') {
    return area >= 34 || rng.chance(0.72) ? 'merchant' : 'common';
  }
  if (district.type === 'military') {
    return area >= 44 && rng.chance(0.45) ? 'merchant' : 'common';
  }
  if (district.type === 'harbor' || district.type === 'craft') {
    return area >= 46 && rng.chance(0.25) ? 'merchant' : area < 24 && rng.chance(0.42) ? 'slum' : 'common';
  }
  return area >= 44 && rng.chance(0.38) ? 'merchant' : area < 22 && rng.chance(0.22) ? 'slum' : 'common';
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

  // Знатный район — богатые жилые дома и редкие престижные лавки ювелиров/портных (0 складов!)
  if (district.type === 'noble') {
    if (nearMainPlaza && en.shop && rng.chance(0.35)) return 'shop';
    if (en.shop && rng.chance(0.14)) return 'shop';
    return fallback();
  }
  if (nearHarbor || district.type === 'harbor') {
    if (area >= 30 && en.warehouse && rng.chance(0.55)) return 'warehouse';
    if (en.shop && rng.chance(0.38)) return 'shop';
  }
  // Торговый квартал и центр у Главной площади — плотные торговые лавки и купеческие дома!
  if ((district.type === 'market' || nearMainPlaza) && en.shop && rng.chance(0.68)) {
    return 'shop';
  }
  // Ремесленный посад — мастерские-лавки и склады материалов
  if (district.type === 'craft') {
    if (area >= 38 && en.warehouse && rng.chance(0.34)) return 'warehouse';
    if (en.shop && rng.chance(0.44)) return 'shop';
  }
  // Трущобы — мелкие дома и редкие тёмные склады
  if (district.type === 'slums') {
    if (area >= 40 && en.warehouse && rng.chance(0.22)) return 'warehouse';
    if (en.shop && rng.chance(0.08)) return 'shop';
    return fallback();
  }
  if (en.shop && rng.chance(0.22)) return 'shop';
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
  out: Polygon[],
  outAlleySegs: { a: Vec2; b: Vec2; width: number }[] = []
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

  // Записываем реальный проезд-переулок ровно по линии разреза между инсулами (v35):
  // между рядами домов внутри больших кварталов теперь идёт настоящая каменная улочка,
  // а не пустая полоса газона!
  const stripHalf = Math.max(0.75, alleyGap * 0.44);
  const pad = 4.0;
  const cutBox = cutAlongU
    ? uvBoxPoly(obb.dirU, obb.dirV, cutCoord - stripHalf, cutCoord + stripHalf, obb.vMin - pad, obb.vMax + pad)
    : uvBoxPoly(obb.dirU, obb.dirV, obb.uMin - pad, obb.uMax + pad, cutCoord - stripHalf, cutCoord + stripHalf);
  const cutStrips = intersectPolys(poly, cutBox);
  for (const cs of cutStrips) {
    if (cs.length < 3 || polyArea(cs) < 2.5) continue;
    const axis = cutAlongU ? obb.dirV : obb.dirU;
    const ortho = cutAlongU ? obb.dirU : obb.dirV;
    let pMin = Infinity;
    let pMax = -Infinity;
    for (const pt of cs) {
      const pr = dot(pt, axis);
      if (pr < pMin) pMin = pr;
      if (pr > pMax) pMax = pr;
    }
    if (pMax - pMin >= 3.5) {
      // Продлеваем концы на +1.35 кл., чтобы переулок влился в окружающие улицы без зазора!
      const pA = add(scale(ortho, cutCoord), scale(axis, pMin - 1.35));
      const pB = add(scale(ortho, cutCoord), scale(axis, pMax + 1.35));
      outAlleySegs.push({ a: pA, b: pB, width: clamp(alleyGap * 0.88, 1.55, 2.2) });
    }
  }

  for (const p of pieces) {
    subdivideMacroWardIntoInsulas(p, targetArea, maxSpan, alleyGap, depth + 1, rng, out, outAlleySegs);
  }
}

/**
 * Вписывает КРАСИВЫЙ ЛОГИЧНЫЙ АРХИТЕКТУРНЫЙ ДОМ с прямыми углами (90° прямоугольник или Г-образный дом)
 * строго внутрь произвольного (даже косого или изогнутого у реки) участка `poly` (v34)!
 * - 0 кривых трапеций, 0 гнутых стен, 0 уродливых треугольных обрезков!
 */
function fitArchitecturalHouseInLot(
  poly: Polygon,
  obb: MinOBB,
  minHouseArea: number,
  minSide: number,
  maxSide: number,
  lShapeChance: number,
  rng: RNG,
  streetHint: Vec2 | null = null
): Polygon | null {
  const { dirU, dirV, uMin, uMax, vMin, vMax } = obb;
  const uSpan = uMax - uMin;
  const vSpan = vMax - vMin;
  if (uSpan < 3.55 || vSpan < 3.4) return null;

  const toW = (u: number, v: number): Vec2 => add(scale(dirU, u), scale(dirV, v));
  const rectFits = (a0: number, a1: number, b0: number, b1: number): boolean => {
    const r = ensurePositiveWinding([toW(a0, b0), toW(a1, b0), toW(a1, b1), toW(a0, b1)]);
    return isPolyStrictlyInside(r, poly);
  };

  // 1) Быстрый тест: если почти весь OBB-прямоугольник сам влезает внутрь участка -> идеальный ровный дом!
  let best = { a0: uMin, a1: uMax, b0: vMin, b1: vMax, area: 0 };
  const pad = 0.08;
  const capU = Math.min(uSpan - pad * 2, maxSide);
  const capV = Math.min(vSpan - pad * 2, maxSide);

  if (capU >= 3.55 && capV >= 3.4) {
    const cU = (uMin + uMax) * 0.5;
    const cV = (vMin + vMax) * 0.5;
    const a0 = cU - capU * 0.5;
    const a1 = cU + capU * 0.5;
    const b0 = cV - capV * 0.5;
    const b1 = cV + capV * 0.5;
    if (rectFits(a0, a1, b0, b1)) {
      best = { a0, a1, b0, b1, area: capU * capV };
    }
  }

  // 2) Если участок трапециевидный, треугольный или изогнутый — находим лучший чистый
  //    прямоугольник, ПРИЖАТЫЙ К БЛИЖАЙШЕЙ УЛИЦЕ (`streetHint`), а не висящий в середине травы!
  if (best.area < minHouseArea) {
    const minW = Math.max(3.6, minSide * 0.88);
    const minH = Math.max(3.4, minSide * 0.84);
    const maxW = Math.min(uSpan, maxSide);
    const maxH = Math.min(vSpan, maxSide);
    const stepPos = 0.65;
    const stepDim = 0.75;
    let bestScore = -Infinity;

    for (let w = maxW; w >= minW; w -= stepDim) {
      for (let h = maxH; h >= minH; h -= stepDim) {
        const candArea = w * h;
        if (candArea < minHouseArea) continue;
        if (Math.max(w, h) / Math.max(0.1, Math.min(w, h)) > 2.35) continue;

        for (let a0 = uMin + 0.05; a0 <= uMax - w - 0.05; a0 += stepPos) {
          for (let b0 = vMin + 0.05; b0 <= vMax - h - 0.05; b0 += stepPos) {
            if (!rectFits(a0, a0 + w, b0, b0 + h)) continue;
            const cPt = toW(a0 + w * 0.5, b0 + h * 0.5);
            const streetBonus = streetHint ? -dist(cPt, streetHint) * 2.4 : 0;
            const score = candArea + streetBonus;
            if (score > bestScore) {
              bestScore = score;
              best = { a0, a1: a0 + w, b0, b1: b0 + h, area: candArea };
            }
          }
        }
      }
    }
  }

  if (best.area < minHouseArea) return null;

  let w = best.a1 - best.a0;
  let h = best.b1 - best.b0;
  // Защита от чересчур вытянутых «сосисок» (максимум 2.35:1)
  if (w / Math.max(0.1, h) > 2.35) {
    const targetW = h * 2.2;
    const cut = (w - targetW) * 0.5;
    best.a0 += cut;
    best.a1 -= cut;
    w = targetW;
  } else if (h / Math.max(0.1, w) > 2.35) {
    const targetH = w * 2.2;
    const cut = (h - targetH) * 0.5;
    best.b0 += cut;
    best.b1 -= cut;
    h = targetH;
  }

  if (w < 3.55 || h < 3.4 || w * h < minHouseArea) return null;

  // 3) Для средних и крупных домов (`>= 6.3 × 5.4`) добавляем красивые логичные 90° Г-образные
  //    и ступенчатые архитектурные формы (как в настоящем средневековом городе!)
  if (w >= 6.3 && h >= 5.4 && rng.chance(clamp(lShapeChance, 0.2, 0.48))) {
    const nw = clamp(w * rng.range(0.32, 0.44), 2.1, w - 3.4);
    const nh = clamp(h * rng.range(0.32, 0.44), 1.9, h - 3.3);
    if (w - nw >= 3.4 && h - nh >= 3.3) {
      const cornerIdx = rng.int(0, 3);
      const { a0, a1, b0, b1 } = best;
      let lPts: Vec2[];
      if (cornerIdx === 0) {
        lPts = [
          toW(a0, b0),
          toW(a1, b0),
          toW(a1, b1 - nh),
          toW(a1 - nw, b1 - nh),
          toW(a1 - nw, b1),
          toW(a0, b1),
        ];
      } else if (cornerIdx === 1) {
        lPts = [
          toW(a0, b0),
          toW(a1, b0),
          toW(a1, b1),
          toW(a0 + nw, b1),
          toW(a0 + nw, b1 - nh),
          toW(a0, b1 - nh),
        ];
      } else if (cornerIdx === 2) {
        lPts = [
          toW(a0, b0),
          toW(a1 - nw, b0),
          toW(a1 - nw, b0 + nh),
          toW(a1, b0 + nh),
          toW(a1, b1),
          toW(a0, b1),
        ];
      } else {
        lPts = [
          toW(a0 + nw, b0),
          toW(a1, b0),
          toW(a1, b1),
          toW(a0, b1),
          toW(a0, b0 + nh),
          toW(a0 + nw, b0 + nh),
        ];
      }
      const lPoly = ensurePositiveWinding(lPts);
      if (polyArea(lPoly) >= minHouseArea && isPolyStrictlyInside(lPoly, poly)) {
        return lPoly;
      }
    }
  }

  return ensurePositiveWinding([
    toW(best.a0, best.b0),
    toW(best.a1, best.b0),
    toW(best.a1, best.b1),
    toW(best.a0, best.b1),
  ]);
}

/**
 * Шаг 2 нарезки квартала (v34): рекурсивная OBB-субдивизия квартала/полосы с вписыванием
 * чистых архитектурных 90° домов (прямоугольники и Г-образные дома без кривых трапеций и клиньев)!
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
  out: Polygon[],
  lShapeChance = 0.28,
  roadsForSnap: Road[] = []
): void {
  const nearestRoadHint = (p: Polygon): Vec2 | null => {
    if (roadsForSnap.length === 0) return null;
    const cen = polyCentroid(p);
    let bestPt: Vec2 | null = null;
    let bestD = Infinity;
    for (const r of roadsForSnap) {
      if (r.tier === 'dirt' || r.points.length < 2) continue;
      const hit = nearestOnPolyline(cen, r.points);
      if (hit.dist < bestD) {
        bestD = hit.dist;
        bestPt = hit.point;
      }
    }
    return bestPt;
  };
  const area = polyArea(poly);
  if (area < minHouseArea) return;

  const obb = computeMinOBB(poly);
  const longSpan = Math.max(obb.uSpan, obb.vSpan);
  const shortSpan = Math.min(obb.uSpan, obb.vSpan);

  if (shortSpan < 3.55) return;

  const shouldStop =
    depth >= 6 ||
    (area <= maxHouseArea && longSpan <= maxSide) ||
    longSpan < minSide * 1.85;

  if (shouldStop) {
    const fitted = fitArchitecturalHouseInLot(
      poly,
      obb,
      minHouseArea,
      minSide,
      maxSide,
      lShapeChance,
      rng,
      nearestRoadHint(poly)
    );
    if (fitted) out.push(fitted);
    return;
  }

  const cutAlongU = obb.uSpan >= obb.vSpan;
  const lo = cutAlongU ? obb.uMin : obb.vMin;
  const hi = cutAlongU ? obb.uMax : obb.vMax;
  const span = hi - lo;

  const safeMargin = Math.min(0.42, (minSide * 0.92) / Math.max(1, span));
  const t = rng.range(Math.max(0.35, safeMargin), Math.min(0.65, 1 - safeMargin));
  const cutCoord = lo + span * t;

  const pieces = splitPolyAlongOBB(poly, obb, cutAlongU, cutCoord, wallGap);
  if (pieces.length < 2) {
    const fitted = fitArchitecturalHouseInLot(
      poly,
      obb,
      minHouseArea,
      minSide,
      maxSide,
      lShapeChance,
      rng,
      nearestRoadHint(poly)
    );
    if (fitted) out.push(fitted);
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
      out,
      lShapeChance,
      roadsForSnap
    );
  }
}

void subdivideMacroWardIntoInsulas;
void subdivideInsulaIntoHousesOBB;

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
  rng: RNG,
  bridges: Bridge[] = []
): LotsResult {
  const isUnwalled = !config.hasWalls || config.wallType === 'none';
  // Аккуратный отступ от стен, башен, внутренней стены и замков (v53):
  // дома не врезаются в укрепления, но вокруг внутренней стены и башен больше нет 8-клеточных мёртвых пустырей!
  const wallSetback = isUnwalled ? 0.9 : 1.35;
  const innerZone = offsetPoly(wallInnerPoly, wallSetback);
  const buildableBase = innerZone.length >= 3 ? innerZone : wallInnerPoly;
  const cityCenter = polyCentroid(wallInnerPoly);
  const cityBounds = polyBounds(wallInnerPoly);
  const cityMaxR = Math.hypot(cityBounds.w, cityBounds.h) * 0.5;

  const kerb = 0.36;
  const staticClips: Polygon[] = [];
  for (const pl of plazas) {
    if (pl.polygon.length >= 3) {
      const exp = offsetPoly(pl.polygon, -1.05);
      staticClips.push(exp.length >= 3 ? exp : pl.polygon);
    }
  }
  for (const d of junctionDisks) {
    const exp = offsetPoly(d, -0.45);
    staticClips.push(exp.length >= 3 ? exp : d);
  }
  for (const t of towers) {
    staticClips.push(circlePoly(t.center, t.radius + 1.05, 12));
  }
  if (innerWall && innerWall.outline.length >= 3) {
    const loop = [...innerWall.outline, innerWall.outline[0]];
    const rib = polylineToRibbon(loop, innerWall.thickness * 0.5 + 0.85);
    if (rib.length >= 3) staticClips.push(rib);
    for (const it of innerWall.towers) {
      staticClips.push(circlePoly(it.center, it.radius + 0.85, 12));
    }
    for (const bs of innerWall.bastions) {
      const bPad = offsetPoly(bs.polygon, -1.0);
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
      const riverClear = offsetPoly(bp, -0.75);
      staticClips.push(riverClear.length >= 3 ? riverClear : bp);
    }
  }
  for (const cit of citadels) {
    const citClear = offsetPoly(cit.outerPoly, -1.25);
    staticClips.push(citClear.length >= 3 ? citClear : cit.outerPoly);
    for (const ct of cit.towers) {
      staticClips.push(circlePoly(ct.center, ct.radius + 1.15, 12));
    }
  }

  const minS = clamp(config.minHouseSize, 4.2, 10.0);
  const maxS = Math.max(minS + 1.8, config.maxHouseSize);
  // Честный зазор между домами по ползунку `buildingGap` и режиму застройки (v52):
  // - `dense_row`: плотная рядная застройка (0.38..1.0 кл.)
  // - `frontage`: классические бургажи вдоль улиц (0.58..2.2 кл.)
  // - `chaotic`: свободные проулки между развёрнутыми домами (0.78..2.4 кл.)
  const buildScript = getBuildingScript(config);
  const groundPolicy = resolveUrbanGroundPolicy(config);
  const urbanTighten = groundPolicy.fullWallToWallPaving ? 0.76 : 1.0;
  const effectiveGap = clamp(
    config.buildingGap * buildScript.gapMultiplier * urbanTighten,
    buildScript.minGap * urbanTighten,
    buildScript.maxGap
  );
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
    rng.fork(707),
    bridges
  );

  // v50: НИКОГДА не удаляем уже построенные улицы города — каркас улиц с домами и без домов
  // остаётся 100% идентичным, чтобы дома не вырастали посреди дорог!

  const keptRoads = activeRoads.slice();

  // Защита от дублирования/скученности знаковых мест (v32):
  // - В городе максимум 1 Ратуша и 1 главный Храм/Собор (если не задано явно больше — но даже при клике на карте не лепим вплотную!);
  // - Таверны не ставятся ближе 22 кл. друг от друга, чтобы не стояли впритык!
  const filteredLandmarks: BuildingLot[] = [];
  let townhallCount = 0;
  let templeCount = 0;
  const placedTavernCenters: Vec2[] = [];

  for (const lm of lmRes.lots) {
    const c = polyCentroid(lm.footprint);
    if (lm.type === 'townhall') {
      if (townhallCount >= 1) continue;
      townhallCount++;
    } else if (lm.type === 'temple') {
      if (templeCount >= 1) continue;
      templeCount++;
    } else if (lm.type === 'tavern') {
      if (placedTavernCenters.some((tc) => dist(tc, c) < 22.0)) continue;
      placedTavernCenters.push(c);
    }
    filteredLandmarks.push(lm);
  }

  const lots: BuildingLot[] = [...filteredLandmarks];

  // --- ЭТАП 1.5 (v28): ЧИСТЫЕ ПАРАДНЫЕ ПЛОЩАДКИ ПЕРЕД ВХОДОМ ЗНАКОВЫХ ЗДАНИЙ ---
  // Никаких кривых П-образных тупиковых дорог вокруг кузниц и никаких «пальцев» в газон!
  // Знаковые здания стоят фасадом прямо по красной линии улиц; если редкое знаковое здание
  // (например, собор в парке) встало чуть в глубине квартала (1.5..6.5 кл.), перед его главным
  // фасадом рисуется ровный прямоугольный мощёный парадный двор, сливающийся с улицей!
  const landmarkAprons: Polygon[] = [];
  if (filteredLandmarks.length > 0) {
    const pavedCityRoads = keptRoads.filter((r) => r.tier !== 'dirt' && r.points.length >= 2);
    for (const lm of filteredLandmarks) {
      const fA = lm.frontEdge[0];
      const fB = lm.frontEdge[1];
      const fLen = dist(fA, fB);
      if (fLen < 2.4) continue;
      const fm = mid(fA, fB);

      let bestPt: Vec2 | null = null;
      let bestD = 3.2;
      for (const r of pavedCityRoads) {
        const hit = nearestOnPolyline(fm, r.points);
        if (hit.dist < bestD) {
          bestD = hit.dist;
          bestPt = hit.point;
        }
      }
      // Если фасад уже на улице (<= 1.6 кл.) — ничего лишнего не дорисовываем!
      if (!bestPt || bestD <= 1.6) continue;

      const toRoad = sub(bestPt, fm);
      const apronDir = norm(toRoad);
      const sideDir = perp(apronDir);
      // Широкая ровная парадная площадка (не узкий «отросток»!) шириной 65% фасада (3.4..6.5 кл.)
      const halfW = clamp(fLen * 0.34, 1.7, 3.4);
      const startPt = add(fm, scale(apronDir, -0.3));
      const endPt = add(bestPt, scale(apronDir, 0.4));
      const apron = ensurePositiveWinding([
        add(startPt, scale(sideDir, -halfW)),
        add(startPt, scale(sideDir, halfW)),
        add(endPt, scale(sideDir, halfW)),
        add(endPt, scale(sideDir, -halfW)),
      ]);

      // Проверяем, чтобы площадка не залезала в воду, замок или соседние знаковые здания
      const aMid = polyCentroid(apron);
      const badApron =
        (river !== null && river.waterPolys.some((wp) => pointInPoly(aMid, wp))) ||
        (sea !== null && pointInPoly(aMid, sea.waterPoly)) ||
        citadels.some((c) => pointInPoly(aMid, c.outerPoly));
      if (!badApron) {
        landmarkAprons.push(apron);
      }
    }
  }
  // Магниты знатного притяжения (усадьбы знати + главная цитадель):
  // дома вокруг них автоматически получают каменную кладку, богатые крыши и более просторные участки!
  const nobleMagnets: Vec2[] = [
    ...filteredLandmarks.filter((l) => l.type === 'manor').map((l) => polyCentroid(l.footprint)),
    ...citadels.map((c) => c.center),
  ];
  const blocks: CityBlock[] = [];
  const privateCourtyardsMFCG: Polygon[] = [];
  const openGapPavePolys: Polygon[] = [];
  const anyBgEnabled =
    config.enabledBuildings.house ||
    config.enabledBuildings.shop ||
    config.enabledBuildings.warehouse;

  // Защита цитаделей, башен, воды и предмостных выездов без выжигания соседних кварталов (v53)
  const citadelKeepOutPolys: Polygon[] = citadels.map((cit) => {
    const pad = offsetPoly(cit.outerPoly, -1.2);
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
        if (pts.some((p) => dist(p, ct.center) < ct.radius + 1.05)) return false;
      }
    }

    for (const t of towers) {
      if (pts.some((p) => dist(p, t.center) < t.radius + 1.0)) return false;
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

    if (bridges.length > 0) {
      for (const br of bridges) {
        const bDir: Vec2 = { x: Math.cos(br.angle), y: Math.sin(br.angle) };
        const landA = add(br.center, scale(bDir, -br.length * 0.5));
        const landB = add(br.center, scale(bDir, br.length * 0.5));
        const exitA = add(landA, scale(bDir, -1.8));
        const exitB = add(landB, scale(bDir, 1.8));
        for (const p of pts) {
          if (dist(p, exitA) < 2.8 || dist(p, exitB) < 2.8) return false;
        }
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

    const occupiedPolys: Polygon[] = (lmRes.occupiedByBlock.get(blockId) ?? []).map((op) => {
      const extraPad = offsetPoly(op, -0.45);
      return extraPad.length >= 3 ? extraPad : op;
    });
    const blockLots: BuildingLot[] = filteredLandmarks.filter((l) => l.blockId === blockId);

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
      const housePad = offsetPoly(housePoly, -0.45);
      if (overlapsAny(housePad.length >= 3 ? housePad : housePoly, occupiedPolys)) return false;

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
      if (type === 'shop' || (buildScript.extraAwningChance > 0 && type === 'house' && rng.chance(buildScript.extraAwningChance))) {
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

      const expanded = offsetPoly(housePoly, -Math.max(0.36, effectiveGap));
      occupiedPolys.push(expanded.length >= 3 ? expanded : housePoly);
      return true;
    };

    // РАЗНАЯ ГЕНЕРАЦИЯ ДОМОВ И ПЛОТНОСТЬ ПО РАЙОНАМ (v25):
    // - `slums` (трущобы): плотные мелкие хаотичные хибары/домики (используют хаотичную/сверхплотную посадку!)
    // - `noble` (знатный) + зона притяжения усадеб знати: просторные каменные особняки и дома с садами!
    // - `market` (торговый): плотная рядная застройка вдоль улиц с лавками и навесами!
    // - `harbor` (порт): длинные вытянутые склады и конторы!
    // - `residential` / `craft` / `military`: кварталы-каре (дома-колодцы) и плотная OBB-нарезка,
    //   ЧЕСТНО управляемая ползунком `config.buildingDensity`!
    const blockCenterPt = polyCentroid(blockPoly);
    const nearNobleMagnet = nobleMagnets.some((mp) => dist(mp, blockCenterPt) < 26.0);
    const isNobleZone = district.type === 'noble' || nearNobleMagnet;
    const isMarketZone = district.type === 'market';
    const isHarborZone = district.type === 'harbor';

    // === 3 ЧЁТКИХ АЛГОРИТМА ЗАСТРОЙКИ + ЧЕСТНАЯ ПЛОТНОСТЬ `buildingDensity` (v52) ===
    const isDenseRow = config.buildingMode === 'dense_row';
    const useChaoticScatter =
      anyBgEnabled && (config.buildingMode === 'chaotic' || config.layout === 'chaotic');
    const useObbSubdivision = false;
    const rawDensity = clamp(config.buildingDensity + (config.urbanizedPaving ? 0.14 : 0), 0.3, 1.0);

    // Проверка, что грань реально выходит на улицу/площадь (по 3 точкам, а не только по середине — 0 пропущенных кварталов!)
    const isChainOnStreet = (chain: Vec2[], totalLen: number): boolean => {
      for (const frac of [0.22, 0.5, 0.78]) {
        const pt = sampleChainAt(chain, totalLen * frac);
        for (const pl of plazas) {
          if (dist(pt, pl.center) <= pl.radius + 2.8) return true;
        }
        for (const r of keptRoads) {
          if (r.tier === 'dirt' || r.points.length < 2) continue;
          if (nearestOnPolyline(pt, r.points).dist <= r.width * 0.5 + 2.6) return true;
        }
      }
      return false;
    };

    if (anyBgEnabled && !useChaoticScatter) {
      const lineHousesAlongChains = (
        targetPoly: Polygon,
        targetChains: Vec2[][],
        densityBoost = 1.0
      ) => {
        const minDepth = isSlumDist ? 3.5 : isNobleZone ? 4.8 : Math.max(3.8, localMin * 0.76);
        const maxDepth = isSlumDist ? 5.8 : isNobleZone ? 8.8 : isHarborZone ? 8.6 : Math.min(8.4, localMax * 0.88);
        const minFront = isSlumDist ? 3.6 : isNobleZone ? 5.0 : Math.max(3.9, localMin * 0.82);
        const maxFront = isSlumDist ? 6.0 : isNobleZone ? 9.8 : isHarborZone ? 10.2 : Math.min(9.2, localMax * 0.94);

        // Зазор по фасаду напрямую следует за `buildingGap` и режимом застройки!
        const gapBetween = isDenseRow
          ? clamp(config.buildingGap * 0.48, 0.34, 0.92)
          : isNobleZone
            ? clamp(config.buildingGap * 1.25, 0.85, 2.4)
            : isMarketZone || isSlumDist
              ? clamp(config.buildingGap * 0.82, 0.48, 1.65)
              : clamp(config.buildingGap, 0.58, 2.2);

        const effDensity = clamp(rawDensity * densityBoost, 0.28, 1.0);
        // Вероятность пропуска участка на улице: при density=0.35 -> ~55% пропусков (просторный зелёный город),
        // при density=0.65 -> ~26%, при density=0.90..1.0 -> ~0..4% (плотные улицы)!
        const skipChance = isDenseRow
          ? clamp((0.82 - effDensity) * 0.72, 0, 0.45)
          : clamp((0.95 - effDensity) * 0.92, 0, 0.62);

        const sortedChains = targetChains
          .slice()
          .sort((a, b) => chainLength(b) - chainLength(a));

        for (const chain of sortedChains) {
          const totalLen = chainLength(chain);
          if (totalLen < minFront * 0.85) continue;
          if (!isChainOnStreet(chain, totalLen)) continue;

          let cursor = isDenseRow ? 0.15 : 0.22;
          while (cursor + minFront * 0.82 < totalLen - 0.15) {
            if (skipChance > 0.01 && rng.chance(skipChance)) {
              cursor += rng.range(minFront * 0.75, minFront * 1.35);
              continue;
            }

            const remain = totalLen - 0.15 - cursor;
            const targetW =
              remain < minFront * 1.55
                ? clamp(remain, minFront, maxFront)
                : clamp(rng.range(minFront * 1.0, maxFront), minFront, remain);
            const targetD = clamp(rng.range(minDepth * 1.02, maxDepth), minDepth, maxDepth);

            const pStart = sampleChainAt(chain, cursor);
            const pEnd = sampleChainAt(chain, Math.min(totalLen - 0.1, cursor + targetW));
            const chordLen = dist(pStart, pEnd);
            if (chordLen < minFront * 0.8) {
              cursor += 0.9;
              continue;
            }

            const dir = norm(sub(pEnd, pStart));
            let inward = perp(dir);
            const midSeg = lerp(pStart, pEnd, 0.5);
            if (!pointInPoly(add(midSeg, scale(inward, 0.55)), targetPoly)) {
              inward = scale(inward, -1);
              if (!pointInPoly(add(midSeg, scale(inward, 0.55)), targetPoly)) {
                cursor += 1.0;
                continue;
              }
            }

            const pMidCurve = sampleChainAt(chain, Math.min(totalLen - 0.1, cursor + chordLen * 0.5));
            const sagitta = Math.max(0, dot(sub(pMidCurve, midSeg), inward));
            const baseSb = (isDenseRow ? 0.04 : 0.08) + sagitta;
            const rot = normalizeHouseAngle(angleOf(dir));
            const lChance = isDenseRow
              ? clamp(config.lShapeChance * 0.55, 0.05, 0.28)
              : isSlumDist
                ? 0.08
                : Math.max(0.2, config.lShapeChance);

            const sizeAttempts: [number, number, number][] = [
              [Math.round(chordLen * 2) / 2, Math.round(targetD * 2) / 2, baseSb],
              [Math.round(chordLen * 2) / 2, Math.round(targetD * 0.82 * 2) / 2, baseSb + 0.06],
              [Math.round(chordLen * 0.88 * 2) / 2, Math.round(targetD * 0.76 * 2) / 2, baseSb + 0.1],
              [Math.round(chordLen * 0.78 * 2) / 2, minDepth, baseSb + 0.14],
              [Math.max(3.6, Math.round(minFront * 2) / 2), minDepth, baseSb + 0.18],
            ];

            let placedW = 0;
            for (const [tryW, tryD, setback] of sizeAttempts) {
              if (tryW < 3.55 || tryD < 3.45) continue;
              if (Math.max(tryW, tryD) / Math.min(tryW, tryD) > 2.35) continue;
              const { poly, frontEdge } = buildCleanArchitecturalHouse(
                pStart,
                dir,
                inward,
                tryW,
                tryD,
                setback,
                lChance,
                rng
              );
              if (!isPolyStrictlyInside(poly, targetPoly)) continue;
              if (tryCommitBgHouse(poly, frontEdge, rot)) {
                placedW = tryW;
                break;
              }
            }

            cursor += placedW > 0 ? placedW + gapBetween : 0.95;
          }
        }
      };

      // 1) Выстраиваем чистые Watabou-ряды домов СТРОГО ПО ВСЕМ УЛИЧНЫМ ГРАНЯМ квартала!
      const distBoost = isSlumDist ? 1.08 : isMarketZone ? 1.06 : isNobleZone ? 0.9 : 1.0;
      const spChains = extractFrontageChains(blockPoly, keptRoads, plazas);
      lineHousesAlongChains(blockPoly, spChains, distBoost);

      // 2) Интеллектуальная дозастройка пустых/разреженных кварталов по OBB (v53):
      //    работает для скошенных кварталов пятиугольника/треугольника и кварталов у внутренней стены,
      //    где фасадная линия короткая или обрезана башнями, но внутри полно места!
      const blkArea = polyArea(blockPoly);
      const usedAreaSoFar = blockLots.reduce((acc, l) => acc + polyArea(l.footprint), 0);
      const targetCoverage = isDenseRow
        ? clamp(rawDensity * 0.52, 0.16, 0.54)
        : clamp(rawDensity * 0.42, 0.12, 0.44);

      if (blkArea >= minArea * 1.35 && usedAreaSoFar / Math.max(1, blkArea) < targetCoverage * 0.72) {
        const freePieces = diffPolys([blockPoly], occupiedPolys);
        for (const fp of freePieces) {
          if (polyArea(fp) < minArea * 1.25) continue;
          const obbHouses: Polygon[] = [];
          subdivideInsulaIntoHousesOBB(
            fp,
            minArea * 0.88,
            Math.max(minArea * 2.2, localMax * localMax * 0.68),
            Math.max(3.8, localMin * 0.82),
            Math.min(10.5, localMax * 0.92),
            Math.max(0.55, effectiveGap * 0.95),
            0,
            rng,
            obbHouses,
            isSlumDist ? 0.08 : config.lShapeChance,
            keptRoads
          );
          for (const hp of obbHouses) {
            if (rng.chance(clamp(1 - rawDensity * 1.05, 0, 0.55))) continue;
            const fEdge = findNearestStreetEdgeOfHouse(hp, keptRoads, plazas);
            const fAng = normalizeHouseAngle(angleOf(sub(fEdge[1], fEdge[0])));
            tryCommitBgHouse(hp, fEdge, fAng);
          }
        }
      }

      // 3) Второй внутренний ряд домов в очень глубоких кварталах при высокой плотности (`>= 0.78` или `dense_row >= 0.68`)!
      const allowSecondRow = isDenseRow ? rawDensity >= 0.68 : rawDensity >= 0.82;
      if (allowSecondRow && blockLots.length >= 2) {
        const blkObb = computeMinOBB(blockPoly);
        const minSpan = Math.min(blkObb.uSpan, blkObb.vSpan);
        if (minSpan >= 20.5 && polyArea(blockPoly) >= 340) {
          const innerRing = offsetPoly(blockPoly, Math.max(6.8, localMax * 0.72));
          if (innerRing.length >= 4 && polyArea(innerRing) >= minArea * 2.2) {
            const innerEdges = polyEdges(innerRing).filter(([a, b]) => dist(a, b) >= localMin);
            for (const [eA, eB] of innerEdges) {
              const eLen = dist(eA, eB);
              const dir = norm(sub(eB, eA));
              let inward = perp(dir);
              if (!pointInPoly(add(mid(eA, eB), scale(inward, 0.5)), innerRing)) {
                inward = scale(inward, -1);
              }
              let cur = 0.4;
              while (cur + localMin * 0.85 < eLen - 0.3) {
                if (rng.chance(isDenseRow ? 0.25 : 0.42)) {
                  cur += rng.range(3.5, 5.5);
                  continue;
                }
                const w = clamp(Math.round(rng.range(localMin * 0.85, localMax * 0.72) * 2) / 2, 4.0, 7.5);
                const d = clamp(Math.round(rng.range(localMin * 0.78, localMax * 0.64) * 2) / 2, 3.8, 6.2);
                const p0 = add(eA, scale(dir, cur));
                const { poly, frontEdge } = buildCleanArchitecturalHouse(p0, dir, inward, w, d, 0.1, 0.14, rng);
                if (tryCommitBgHouse(poly, frontEdge, normalizeHouseAngle(angleOf(dir)))) {
                  cur += w + Math.max(1.25, effectiveGap * 1.15);
                } else {
                  cur += 1.4;
                }
              }
            }
          }
        }
      }
    } else if (useChaoticScatter) {
      // ХАОТИЧНАЯ ЗАСТРОЙКА v52 (2 фазы):
      // Фаза 1: кривые «средневековые» дома вдоль улиц с живым угловым разбросом (±14°) и разным отступом от края;
      // Фаза 2: органическая подсадка дворовых хибар/мастерских внутри квартала с честным учётом `buildingDensity`!
      const sortedChains = extractFrontageChains(blockPoly, keptRoads, plazas).sort(
        (a, b) => chainLength(b) - chainLength(a)
      );
      const minF = Math.max(3.7, localMin * 0.8);
      const maxF = Math.min(8.0, localMax * 0.84);
      const chaoticSkip = clamp((0.96 - rawDensity) * 0.88, 0.04, 0.62);

      for (const chain of sortedChains) {
        const totalLen = chainLength(chain);
        if (totalLen < minF || !isChainOnStreet(chain, totalLen)) continue;
        let cursor = 0.3;
        while (cursor + minF < totalLen - 0.2) {
          if (rng.chance(chaoticSkip)) {
            cursor += rng.range(2.6, 5.0);
            continue;
          }
          const w = Math.round(rng.range(minF, maxF) * 2) / 2;
          const h = Math.round(rng.range(minF * 0.9, maxF * 0.88) * 2) / 2;
          const p0 = sampleChainAt(chain, cursor);
          const p1 = sampleChainAt(chain, Math.min(totalLen - 0.1, cursor + w));
          if (dist(p0, p1) < minF * 0.75) {
            cursor += 1.2;
            continue;
          }
          const baseDir = norm(sub(p1, p0));
          let baseIn = perp(baseDir);
          if (!pointInPoly(add(mid(p0, p1), scale(baseIn, 0.6)), blockPoly)) {
            baseIn = scale(baseIn, -1);
          }
          const jitterAng = rng.range(-0.24, 0.24);
          const cA = Math.cos(jitterAng);
          const sA = Math.sin(jitterAng);
          const dir: Vec2 = { x: baseDir.x * cA - baseDir.y * sA, y: baseDir.x * sA + baseDir.y * cA };
          const inward: Vec2 = { x: baseIn.x * cA - baseIn.y * sA, y: baseIn.x * sA + baseIn.y * cA };
          const setback = rng.range(0.18, 1.55);
          const { poly } = buildCleanArchitecturalHouse(
            p0,
            dir,
            inward,
            w,
            h,
            setback,
            isSlumDist ? 0.12 : config.lShapeChance,
            rng
          );
          const frontEdge = findNearestStreetEdgeOfHouse(poly, keptRoads, plazas);
          const placed = tryCommitBgHouse(poly, frontEdge, normalizeHouseAngle(angleOf(dir)));
          cursor += placed ? w + Math.max(0.85, effectiveGap) : 1.35;
        }
      }

      // Фаза 2: внутренняя дворово-проулочная подсадка для плотных хаотичных кварталов
      const b = polyBounds(blockPoly);
      const blockArea = polyArea(blockPoly);
      const attempts = Math.min(
        95,
        Math.max(12, Math.round((blockArea / 14) * rawDensity * rawDensity))
      );
      for (let attempt = 0; attempt < attempts; attempt++) {
        const w = Math.round(rng.range(localMin * 0.84, localMax * 0.78) * 2) / 2;
        const h = Math.round(rng.range(localMin * 0.78, localMax * 0.72) * 2) / 2;
        const cx = rng.range(b.minX + w * 0.35, b.maxX - w * 0.35);
        const cy = rng.range(b.minY + h * 0.35, b.maxY - h * 0.35);
        const center: Vec2 = { x: cx, y: cy };
        if (!pointInPoly(center, blockPoly)) continue;

        let baseAng = rng.range(-Math.PI * 0.25, Math.PI * 0.25);
        let bestRoadD = Infinity;
        for (const r of keptRoads) {
          if (r.tier === 'dirt' || r.points.length < 2) continue;
          const hit = nearestOnPolyline(center, r.points);
          if (hit.dist < bestRoadD) {
            bestRoadD = hit.dist;
            baseAng = normalizeHouseAngle(angleOf(hit.tangent));
          }
        }
        if (bestRoadD > 12.5) continue;

        const rot = baseAng + rng.range(-0.36, 0.36);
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
          isSlumDist ? 0.1 : config.lShapeChance,
          rng
        );
        const frontEdge = findNearestStreetEdgeOfHouse(poly, keptRoads, plazas);
        tryCommitBgHouse(poly, frontEdge, rot);
      }
    }

    // Внутренний двор квартала: тропинки, огороды, заборы
    const allUsedInBlock: Polygon[] = [];
    for (const l of blockLots) {
      allUsedInBlock.push(l.footprint);
      if (l.yardPoly) allUsedInBlock.push(l.yardPoly);
    }

    if (useObbSubdivision) {
      // Выделяем СТРОГО внутреннюю зелёную лужайку двора (>= 2.05 кл. от ВСЕХ стен домов — v44):
      // не расширяем её обратно к домам, чтобы вокруг каждого дома оставалась сплошная каменная плитка (-1.85),
      // а деревья, кусты и редкие огороды ставились строго на зелёной траве внутри просторных дворов!
      const remObb = diffPolys([blockPoly], allUsedInBlock);
      let obbCourt: Polygon = [];
      let bestObbArea = 0;
      for (const rm of remObb) {
        if (polyArea(rm) < 28) continue;
        const eroded = offsetPoly(rm, 2.05);
        if (eroded.length < 3) continue;
        const a = polyArea(eroded);
        if (a > bestObbArea) {
          bestObbArea = a;
          obbCourt = eroded;
        }
      }

      const obbBeds: Polygon[] = [];
      const allowObbVeggie =
        (district.type === 'residential' || district.type === 'slums' || district.type === 'craft') &&
        rng.chance(0.34);
      if (allowObbVeggie && obbCourt.length >= 3 && bestObbArea > 26) {
        const innerC = offsetPoly(obbCourt, 0.55);
        if (innerC.length >= 3 && polyArea(innerC) > 16) {
          const cb = polyBounds(innerC);
          if (cb.w >= 4.2 && cb.h >= 3.2) {
            const bc = polyCentroid(innerC);
            const bw = clamp(cb.w * 0.48, 2.3, 3.6);
            const bh = clamp(cb.h * 0.42, 1.4, 2.0);
            const bed = rectPoly(bc.x - bw * 0.5, bc.y - bh * 0.5, bw, bh);
            const existingBeds = blocks.flatMap((b) => b.gardenBeds);
            if (bed.every((p) => pointInPoly(p, innerC)) && !overlapsAny(bed, existingBeds)) {
              obbBeds.push(bed);
            }
          }
        }
      }
      blocks.push({
        id: blockId,
        districtId: district.id,
        polygon: blockPoly,
        courtyardPoly: bestObbArea > 12 ? obbCourt : [],
        paths: [],
        fences: [],
        gardenBeds: obbBeds,
      });
      continue;
    }

    const remaining = diffPolys([blockPoly], allUsedInBlock);
    let courtyardPoly: Polygon = [];
    let maxCourtArea = 0;

    // Проверяем, окружён ли остаток домами (настоящий закрытый двор Watabou)
    // или это открытый уличный треугольник/щель (который нужно замостить, чтобы не было дыр!)
    const computeEnclosureRatio = (poly: Polygon): number => {
      let totalP = 0;
      let shelteredP = 0;
      for (const [cA, cB] of polyEdges(poly)) {
        const l = dist(cA, cB);
        if (l < 0.2) continue;
        totalP += l;
        const m = mid(cA, cB);
        const shelteredByHouse = blockLots.some((lot) =>
          polyEdges(lot.footprint).some(([h1, h2]) => pointToSegmentDist(m, h1, h2) < 1.15)
        );
        const shelteredByWall = polyEdges(wallInnerPoly).some(
          ([w1, w2]) => pointToSegmentDist(m, w1, w2) < 1.6
        );
        if (shelteredByHouse || shelteredByWall) {
          shelteredP += l;
        }
      }
      return totalP > 1e-4 ? shelteredP / totalP : 0;
    };

    for (const r of remaining) {
      const a = polyArea(r);
      if (a < 5) continue;
      const enc = computeEnclosureRatio(r);
      const erodedCore = offsetPoly(r, 1.85);
      const hasUsableCore = erodedCore.length >= 3 && polyArea(erodedCore) >= 12;
      const isGenuineCourtyard =
        blockLots.length >= 2 && a >= 38 && hasUsableCore && (enc >= 0.52 || a >= 95);

      if (isGenuineCourtyard && a > maxCourtArea) {
        maxCourtArea = a;
        courtyardPoly = r;
      } else if (!isGenuineCourtyard && a < 68) {
        // Любой узкий или незамкнутый уличный клин/дырка без полноценного двора -> замащиваем!
        const expGap = offsetPoly(r, -0.42);
        openGapPavePolys.push(expGap.length >= 3 ? expGap : r);
      }
    }

    const paths: Segment[] = [];
    const fences: Segment[] = [];
    const gardenBeds: Polygon[] = [];
    let isParkBlock = false;
    let parkCenterPt: Vec2 | undefined;

    if (courtyardPoly.length >= 3 && maxCourtArea >= 32) {
      const courtCenter = polyCentroid(courtyardPoly);
      let bestGatePt: Vec2 | null = null;
      let bestGateD = Infinity;

      for (const [sA, sB] of streetSegments) {
        for (const [cA, cB] of polyEdges(courtyardPoly)) {
          const m = mid(cA, cB);
          if (pointToSegmentDist(m, sA, sB) < 0.85) {
            const d = dist(m, courtCenter);
            if (d < bestGateD) {
              bestGateD = d;
              bestGatePt = m;
            }
          }
        }
      }

      // 1) ФОРМАЛИЗОВАННЫЕ ГОРОДСКИЕ ПАРКИ И СКВЕРЫ (`cityParksMode` — v59):
      //    Парк создаётся ТОЛЬКО если внутри двора есть полноценное свободное ядро (`erode 3.2 кл.` >= 24 кл.²),
      //    чтобы центральная ротонда/фонтан НИКОГДА не залезали под стены соседних домов!
      //    Парковые аллеи ведут СТРОГО от улицы через центр сквера к другой улице (0 палок в глухие стены!).
      const parksAlready = blocks.filter((b) => b.isPark).length;
      const parkSafeCore = offsetPoly(courtyardPoly, 3.2);
      const hasSafeParkCore = parkSafeCore.length >= 3 && polyArea(parkSafeCore) >= 24;
      const wantParkHere =
        groundPolicy.enableFormalParks &&
        parksAlready < 4 &&
        maxCourtArea >= 56 &&
        hasSafeParkCore &&
        (district.type === 'noble' ||
          district.type === 'market' ||
          (district.type === 'residential' && rng.chance(0.45)));

      if (wantParkHere) {
        const safeCenter = polyCentroid(parkSafeCore);
        const centerClear =
          pointInPoly(safeCenter, parkSafeCore) &&
          blockLots.every((l) => {
            if (pointInPoly(safeCenter, l.footprint)) return false;
            return polyEdges(l.footprint).every(([e1, e2]) => pointToSegmentDist(safeCenter, e1, e2) >= 2.85);
          });

        if (centerClear) {
          isParkBlock = true;
          parkCenterPt = safeCenter;

          const streetExits: Vec2[] = [];
          for (const [cA, cB] of polyEdges(courtyardPoly)) {
            const segLen = dist(cA, cB);
            if (segLen < 2.6) continue;
            const em = mid(cA, cB);
            const onStreet = streetSegments.some(([sA, sB]) => pointToSegmentDist(em, sA, sB) < 1.0);
            if (!onStreet) continue;
            const pathHitsHouse = blockLots.some((l) => {
              for (const t of [0.15, 0.35, 0.55, 0.75, 0.9]) {
                const probe = lerp(em, safeCenter, t);
                if (pointInPoly(probe, l.footprint)) return true;
                if (polyEdges(l.footprint).some(([h1, h2]) => pointToSegmentDist(probe, h1, h2) < 1.35)) return true;
              }
              return false;
            });
            if (pathHitsHouse) continue;
            if (streetExits.some((ex) => dist(ex, em) < 6.0)) continue;
            streetExits.push(em);
          }

          if (streetExits.length >= 2) {
            streetExits.sort((a, b) => angleOf(sub(a, safeCenter)) - angleOf(sub(b, safeCenter)));
            for (const ex of streetExits.slice(0, 4)) {
              paths.push([ex, safeCenter]);
            }
          }
        }
      }

      // 2) ОГОРОДЫ СТРОГО НА СВОБОДНЫХ ГРАНЯХ ДОМОВ (`privateGardensMode` — v57):
      const allowHouseEdgeGardens =
        !isParkBlock &&
        !config.urbanizedPaving &&
        (Boolean(config.privateGardensMode) ||
          ((district.type === 'residential' || district.type === 'slums' || district.type === 'craft') &&
            config.greeneryDensity > 0.25 &&
            rng.chance(0.42)));

      if (allowHouseEdgeGardens && blockLots.length > 0) {
        const allBlockBuildingPolys: Polygon[] = [];
      for (const l of blockLots) {
        allBlockBuildingPolys.push(l.footprint);
        if (l.yardPoly && l.yardPoly.length >= 3) {
          const yPad = offsetPoly(l.yardPoly, -0.75);
          allBlockBuildingPolys.push(yPad.length >= 3 ? yPad : l.yardPoly);
        }
      }
        const existingBedsGlobal = blocks.flatMap((b) => b.gardenBeds);

        for (const bl of blockLots) {
          if (bl.isLandmark || gardenBeds.length >= (config.privateGardensMode ? 6 : 3)) continue;
          if (!config.privateGardensMode && rng.chance(0.45)) continue;
          const bc = polyCentroid(bl.footprint);
          const fMid = mid(bl.frontEdge[0], bl.frontEdge[1]);

          const candEdges = polyEdges(bl.footprint)
            .filter(([a, b]) => dist(a, b) >= 3.4 && dist(mid(a, b), fMid) > 1.2)
            .sort((e1, e2) => dist(e2[0], e2[1]) - dist(e1[0], e1[1]));

          for (const [eA, eB] of candEdges) {
            const eLen = dist(eA, eB);
            const eDir = norm(sub(eB, eA));
            let outN = perp(eDir);
            if (dot(outN, sub(mid(eA, eB), bc)) < 0) outN = scale(outN, -1);

            const bedW = clamp(eLen - 0.5, 3.4, 5.2);
            const bedD = clamp(rng.range(2.3, 3.3), 2.3, 3.4);
            const startOff = (eLen - bedW) * 0.5;
            const b0 = add(add(eA, scale(eDir, startOff)), scale(outN, 0.35));
            const b1 = add(b0, scale(eDir, bedW));
            const b2 = add(b1, scale(outN, bedD));
            const b3 = add(b0, scale(outN, bedD));
            const bed = ensurePositiveWinding([b0, b1, b2, b3]);

            if (!bed.every((p) => pointInPoly(p, courtyardPoly))) continue;
            if (!isClearOfRoadsAndPlazas(bed, keptRoads, plazas, 0.55)) continue;
            if (!isClearOfProtectedZones(bed)) continue;

            const bedPad = offsetPoly(bed, -0.35);
            const testPoly = bedPad.length >= 3 ? bedPad : bed;
            if (overlapsAny(testPoly, allBlockBuildingPolys)) continue;
            if (overlapsAny(testPoly, [...gardenBeds, ...existingBedsGlobal])) continue;

            gardenBeds.push(bed);
            if (config.courtyardFences) {
              const f0 = add(b0, scale(outN, -0.15));
              const f1 = add(b1, scale(outN, -0.15));
              const f2 = add(b2, scale(outN, 0.2));
              const f3 = add(b3, scale(outN, 0.2));
              fences.push([f1, f2], [f2, f3], [f3, f0]);
            }
            break;
          }
        }
      }

      // Аккуратные деревянные заборы дворов вдоль открытых к улице сторон двора
      const allowFencesHere =
        config.courtyardFences &&
        blockLots.length >= 2 &&
        maxCourtArea >= 36 &&
        (district.type === 'residential' || district.type === 'craft' || district.type === 'slums');

      if (allowFencesHere) {
        for (const [cA, cB] of polyEdges(courtyardPoly)) {
          const segLen = dist(cA, cB);
          if (segLen < 3.8 || segLen > 13.0) continue;
          const dirF = norm(sub(cB, cA));
          const fA = add(cA, scale(dirF, 0.55));
          const fB = add(cB, scale(dirF, -0.55));
          if (dist(fA, fB) < 2.6) continue;

          const m = mid(fA, fB);
          const onStreet = streetSegments.some(([sA, sB]) => pointToSegmentDist(m, sA, sB) < 0.9);
          if (!onStreet) continue;
          if (bestGatePt && dist(m, bestGatePt) < 2.1) continue;

          const hitsHouseOrAwning = blockLots.some((lot) => {
            for (const pt of [fA, m, fB]) {
              if (pointInPoly(pt, lot.footprint)) return true;
              for (const [e1, e2] of polyEdges(lot.footprint)) {
                if (pointToSegmentDist(pt, e1, e2) < 1.05) return true;
              }
              if (lot.awningEdge && pointToSegmentDist(pt, lot.awningEdge[0], lot.awningEdge[1]) < 1.45) {
                return true;
              }
            }
            return false;
          });
          if (hitsHouseOrAwning) continue;

          fences.push([fA, fB]);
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
      isPark: isParkBlock,
      parkCenter: parkCenterPt,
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
    rng.fork(888),
    bridges
  );
  const outsideBuildingPolys: Polygon[] = [];
  for (const s of subRes.lots) {
    lots.push(s);
    outsideBuildingPolys.push(s.footprint);
    if (s.yardPoly) outsideBuildingPolys.push(s.yardPoly);
  }

  // ЕСТЕСТВЕННОЕ КАМЕННОЕ МОЩЕНИЕ ВОКРУГ ДОМОВ И В УЗКИХ ПРОУЛКАХ (v45):
  // - Каждый городской дом получает аккуратную каменную отмостку/дорожку по периметру (~0.78 кл. = ~4 фт),
  //   а узкие проходы (< 2.5 кл.) между стоящими рядом домами сшиваются в единую брусчатку.
  // - Внутренние дворы, сады, кусты и лужайки между домами остаются живыми и зелёными!
  let alleyPaving: PolygonWithHoles[] = [];
  if (lots.length > 0) {
    try {
      const urbanLots = lots.filter(
        (l) =>
          l.blockId !== 'suburb_gate' &&
          l.blockId !== 'suburb_lane' &&
          !l.blockId.startsWith('suburb_estate') &&
          l.blockId !== 'harbor_docks' &&
          l.blockId !== 'harbor_warehouses' &&
          l.blockId !== 'harbor_sailors' &&
          l.blockId !== 'harbor_shipyard_homes' &&
          l.blockId !== 'harbor_shipyard_store'
      );

      // Режим мощения вокруг домов (v52):
      // - `urbanizedPaving === false` (по умолчанию): чистый зелёный город с чёткими улицами и тропинками,
      //   без сплошной заливки дворов брусчаткой!
      // - `urbanizedPaving === true`: урбанизированный каменный город со сплошной плиткой вокруг домов и переулками!
      // Режим мощения вокруг домов (v56):
      // - `urbanizedPaving === false`: зелёный город с чёткими улицами и мягкими тропинками во дворах;
      // - `urbanizedPaving === true`: АККУРАТНАЯ тонкая плиточка-отмостка вокруг домов (~0.42 кл.)
      //   и сшивка только тесных щелей (< 1.45 кл.) между близкими стенами —
      //   НЕ заливаем весь квартал сплошным бетоном, оставляем простор для зелени, деревьев и дворов!
      // Режим мощения города (v57):
      // - `urbanizedPaving === true`: ПОЛНОЕ каменное мощение — плитка сжигает траву между домами (-2.25 кл.)
      //   и превращает весь город в сплошной каменный мегаполис (сохраняя только парки, если включён `cityParksMode`!)
      // - `urbanizedPaving === false`: чистые улицы + брусчаточные подходы к дверям + живые сады/парки!
      const pavingPieces: Polygon[] = [...landmarkAprons];
      if (config.urbanizedPaving) {
        pavingPieces.push(...openGapPavePolys);
        for (const blk of blocks) {
          if (!blk.isPark && blk.polygon.length >= 3) {
            pavingPieces.push(blk.polygon);
          }
        }
        for (const l of urbanLots) {
          const apron = offsetPoly(l.footprint, -2.25);
          if (apron.length >= 3) {
            pavingPieces.push(apron);
          }
          if (l.yardPoly && l.yardPoly.length >= 3 && (l.yardKind === 'forge_yard' || l.yardKind === 'paddock')) {
            const yExp = offsetPoly(l.yardPoly, -1.4);
            if (yExp.length >= 3) {
              pavingPieces.push(yExp);
            }
          }
        }
      }

      if (pavingPieces.length > 0) {
        let streetPC = fastUnionPC(pavingPieces);
        const clipIn = offsetPoly(wallInnerPoly, 0.35);
        if (clipIn.length >= 3 && streetPC.length > 0) {
          const allowPolys: Polygon[] = [clipIn];
          if (sea && sea.harborZonePoly.length >= 3) allowPolys.push(sea.harborZonePoly);
          streetPC = polygonClipping.intersection(streetPC, fastUnionPC(allowPolys));
        }

        const cutPolys: Polygon[] = [
          ...(groundPolicy.fullWallToWallPaving ? [] : privateCourtyardsMFCG),
          ...(groundPolicy.enableFormalParks
            ? blocks.filter((b) => b.isPark && b.courtyardPoly.length >= 3).map((b) => b.courtyardPoly)
            : []),
          ...(!groundPolicy.fullWallToWallPaving || groundPolicy.enablePrivateGardens
            ? lots.filter((l) => l.yardPoly && l.yardPoly.length >= 3 && l.yardKind === 'garden').map((l) => l.yardPoly!)
            : []),
          ...citadels.map((c) => c.outerPoly),
          ...(sea ? [sea.waterPoly, sea.beachPoly] : []),
          ...(river ? [...river.waterPolys, ...river.bankPolys] : []),
        ];
        if (cutPolys.length > 0 && streetPC.length > 0) {
          streetPC = polygonClipping.difference(streetPC, fastUnionPC(cutPolys));
        }

        const urbanCenters = urbanLots.map((l) => polyCentroid(l.footprint));
        const apronCenters = landmarkAprons.map((ap) => polyCentroid(ap));

        alleyPaving = pcToPWHList(streetPC).filter((pwh) => {
          if (polyArea(pwh.outer) < 5.0) return false;
          const bP = polyBounds(pwh.outer);
          for (const c of urbanCenters) {
            if (
              c.x >= bP.minX - 0.5 &&
              c.x <= bP.maxX + 0.5 &&
              c.y >= bP.minY - 0.5 &&
              c.y <= bP.maxY + 0.5 &&
              pointInPoly(c, pwh.outer)
            ) {
              return true;
            }
          }
          for (const c of apronCenters) {
            if (
              c.x >= bP.minX - 0.5 &&
              c.x <= bP.maxX + 0.5 &&
              c.y >= bP.minY - 0.5 &&
              c.y <= bP.maxY + 0.5 &&
              pointInPoly(c, pwh.outer)
            ) {
              return true;
            }
          }
          return false;
        });
      }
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
