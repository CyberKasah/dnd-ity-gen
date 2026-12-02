import { RNG } from '../core/rng';
import {
  circlePoly,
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

  // У портовой набережной много товарных складов и торговых лавок!
  if (nearHarbor) {
    if (area >= 34 && en.warehouse && rng.chance(0.48)) return 'warehouse';
    if (en.shop && rng.chance(0.35)) return 'shop';
  }
  if ((district.type === 'market' || nearMainPlaza) && en.shop && rng.chance(0.55)) {
    return 'shop';
  }
  if (district.type === 'craft') {
    if (area >= 40 && en.warehouse && rng.chance(0.28)) return 'warehouse';
    if (en.shop && rng.chance(0.3)) return 'shop';
  }
  if (district.type === 'slums' && area >= 40 && en.warehouse && rng.chance(0.26)) {
    return 'warehouse';
  }
  if (en.shop && rng.chance(0.18)) return 'shop';
  return fallback();
}

function wallStyleForType(type: BuildingType, wealth: number, rng: RNG): 'stone' | 'timber' {
  if (
    type === 'townhall' ||
    type === 'temple' ||
    type === 'manor' ||
    type === 'barracks' ||
    type === 'castle'
  ) {
    return 'stone';
  }
  if (type === 'tavern' || type === 'smithy') return rng.chance(0.75) ? 'stone' : 'timber';
  return wealth > 0.65 && rng.chance(0.45) ? 'stone' : 'timber';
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
  const wallSetback = config.hasWalls && config.wallType !== 'none' ? 1.8 : 0.8;
  const innerZone = offsetPoly(wallInnerPoly, wallSetback);
  const buildableBase = innerZone.length >= 3 ? innerZone : wallInnerPoly;

  const clipPolys: Polygon[] = [];
  const kerb = 0.58;
  for (const r of roads) {
    if (r.polygon.length >= 3) {
      const exp = offsetPoly(r.polygon, -kerb);
      clipPolys.push(exp.length >= 3 ? exp : r.polygon);
    }
  }
  for (const pl of plazas) {
    if (pl.polygon.length >= 3) {
      const exp = offsetPoly(pl.polygon, -kerb);
      clipPolys.push(exp.length >= 3 ? exp : pl.polygon);
    }
  }
  for (const d of junctionDisks) {
    const exp = offsetPoly(d, -0.35);
    clipPolys.push(exp.length >= 3 ? exp : d);
  }
  for (const t of towers) {
    clipPolys.push(circlePoly(t.center, t.radius + 1.5, 12));
  }
  if (innerWall && innerWall.outline.length >= 3) {
    const loop = [...innerWall.outline, innerWall.outline[0]];
    const rib = polylineToRibbon(loop, innerWall.thickness * 0.5 + 1.45);
    if (rib.length >= 3) clipPolys.push(rib);
    for (const it of innerWall.towers) {
      clipPolys.push(circlePoly(it.center, it.radius + 1.45, 12));
    }
    for (const bs of innerWall.bastions) {
      const bPad = offsetPoly(bs.polygon, -1.2);
      clipPolys.push(bPad.length >= 3 ? bPad : bs.polygon);
    }
  }
  if (sea && sea.beachPoly.length >= 3) {
    clipPolys.push(sea.beachPoly);
  }
  if (river) {
    for (const bp of river.bankPolys) {
      const riverClear = offsetPoly(bp, -0.45);
      clipPolys.push(riverClear.length >= 3 ? riverClear : bp);
    }
  }
  for (const cit of citadels) {
    const citClear = offsetPoly(cit.outerPoly, -1.7);
    clipPolys.push(citClear.length >= 3 ? citClear : cit.outerPoly);
    for (const ct of cit.towers) {
      clipPolys.push(circlePoly(ct.center, ct.radius + 1.25, 10));
    }
  }

  const rawBlocks = diffPolys([buildableBase], clipPolys);
  if (river && river.islandPolys.length > 0) {
    const islClips = [
      ...roads.map((r) => offsetPoly(r.polygon, -kerb)).filter((p) => p.length >= 3),
      ...plazas.map((p) => offsetPoly(p.polygon, -kerb)).filter((p) => p.length >= 3),
    ];
    for (const isl of river.islandPolys) {
      const innerIsl = offsetPoly(isl, 1.0);
      if (innerIsl.length >= 3 && polyArea(innerIsl) > 28) {
        const islBlocks = diffPolys([innerIsl], islClips);
        for (const ib of islBlocks) rawBlocks.push(ib);
      }
    }
  }

  const minS = clamp(config.minHouseSize, 4.2, 10.0);
  const maxS = Math.max(minS + 1.8, config.maxHouseSize);
  const effectiveGap =
    config.buildingMode === 'dense_row'
      ? Math.min(0.28, config.buildingGap)
      : config.buildingMode === 'chaotic'
        ? Math.max(0.85, config.buildingGap * 1.1)
        : clamp(config.buildingGap, 0.38, 2.4);
  const minArea = Math.max(16, minS * minS * 0.58);

  interface PreparedBlock {
    blockId: string;
    poly: Polygon;
    district: District;
    chains: Vec2[][];
  }
  const prepared: PreparedBlock[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const bp = simplifyPoly(rawBlocks[i], 0.18);
    if (bp.length < 3 || polyArea(bp) < minArea) continue;
    const blockId = `blk_${i}`;
    const district = assignDistrict(polyCentroid(bp), districts);
    const chains = extractFrontageChains(bp, roads, plazas)
      .filter((c) => chainLength(c) >= 3.4)
      .sort((a, b) => chainLength(b) - chainLength(a));
    prepared.push({ blockId, poly: bp, district, chains });
  }

  // --- ЭТАП 1: Крупные авторские знаковые здания (3-фазный гарантированный спавн!) ---
  const lmInput: LandmarkBlockInfo[] = prepared.map((p) => ({
    blockId: p.blockId,
    poly: p.poly,
    chains: p.chains,
  }));
  const lmRes = generateLandmarks(config, lmInput, plazas, gates, districts, rng.fork(707));

  const lots: BuildingLot[] = [...lmRes.lots];
  const blocks: CityBlock[] = [];
  const anyBgEnabled =
    config.enabledBuildings.house ||
    config.enabledBuildings.shop ||
    config.enabledBuildings.warehouse;

  // --- ЭТАП 2: Фоновая застройка кварталов + живые дворы с огородами и заборами ---
  for (const pb of prepared) {
    const { blockId, poly: blockPoly, district, chains } = pb;
    const wealth = district.wealth;
    const localMin = clamp(minS * (0.9 + wealth * 0.14), 4.2, 9.6);
    const localMax = clamp(maxS * (0.88 + wealth * 0.2), localMin + 1.5, 13.5);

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
      if (!isClearOfRoadsAndPlazas(housePoly, roads, plazas)) return false;
      if (overlapsAny(housePoly, occupiedPolys)) return false;

      const c = polyCentroid(housePoly);
      const nearMainPlaza =
        plazas.length > 0 && dist(c, plazas[0].center) < plazas[0].radius + 12.5;
      const nearHarbor =
        sea !== null && nearestOnPolyline(c, sea.coastLine).dist < 18.0;

      const type = chooseBackgroundType(config, district, area, nearMainPlaza, nearHarbor, rng);
      if (!type) return false;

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
        wealth >= 0.45 ? rng.pick(ROOF_PALETTE_RICH) : rng.pick(ROOF_PALETTE_POOR);

      const lot: BuildingLot = {
        footprint: housePoly,
        frontEdge,
        rotation,
        type,
        wallStyle: wallStyleForType(type, wealth, rng),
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

    if (anyBgEnabled && config.buildingMode === 'chaotic') {
      const b = polyBounds(blockPoly);
      const blockArea = polyArea(blockPoly);
      const attempts = Math.min(130, Math.max(28, Math.round((blockArea / 11) * config.buildingDensity)));

      for (let attempt = 0; attempt < attempts; attempt++) {
        const w = Math.round(rng.range(localMin * 0.9, localMax * 0.88) * 2) / 2;
        const h = Math.round(rng.range(localMin * 0.82, localMax * 0.8) * 2) / 2;
        const cx = rng.range(b.minX + w * 0.35, b.maxX - w * 0.35);
        const cy = rng.range(b.minY + h * 0.35, b.maxY - h * 0.35);
        const center: Vec2 = { x: cx, y: cy };
        if (!pointInPoly(center, blockPoly)) continue;

        let baseAng = rng.range(-Math.PI * 0.25, Math.PI * 0.25);
        let bestRoadD = Infinity;
        for (const r of roads) {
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
          config.lShapeChance,
          rng
        );
        const frontEdge = findNearestStreetEdgeOfHouse(poly, roads, plazas);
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
          const isNearOrtho = Math.abs(normAngle) < 0.16;

          let dir = rawDir;
          let rot = normAngle;
          if (isNearOrtho) {
            const snapped = Math.round(rawAngle / (Math.PI * 0.5)) * (Math.PI * 0.5);
            dir = { x: Math.cos(snapped), y: Math.sin(snapped) };
            rot = 0;
          }
          const inward = perp(dir);

          const sizeAttempts: [number, number, number][] = [
            [Math.round(chordLen * 2) / 2, Math.round(targetD * 2) / 2, 0.25],
            [Math.round(chordLen * 2) / 2, Math.round(targetD * 0.78 * 2) / 2, 0.3],
            [Math.round(chordLen * 0.85 * 2) / 2, Math.round(targetD * 0.75 * 2) / 2, 0.4],
            [Math.round(chordLen * 0.8 * 2) / 2, minDepth, 0.5],
            [Math.max(4.0, Math.round(localMin * 0.85 * 2) / 2), minDepth, 0.65],
            [Math.max(4.0, Math.round(localMin * 0.78 * 2) / 2), 3.8, 0.8],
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
              config.lShapeChance,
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

      // Второй эшелон в крупных пустых ядрах квартала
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
            0.22,
            rng
          );
          const frontEdge = findNearestStreetEdgeOfHouse(poly, roads, plazas);
          tryCommitBgHouse(poly, frontEdge, 0);
        }
      }
    }

    // Живой внутренний двор квартала: тропинки, огороды, заборы
    const allUsedInBlock: Polygon[] = [];
    for (const l of blockLots) {
      allUsedInBlock.push(l.footprint);
      if (l.yardPoly) allUsedInBlock.push(l.yardPoly);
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

  // --- ЭТАП 3: Пригородные слободы + загородные усадьбы + пристыкованные грунтовые тропы ---
  const subRes = generateSuburbsAndEstates(
    config,
    wallOuterPoly,
    moatPoly,
    unifiedWater,
    outerDefense,
    sea,
    gates,
    roads,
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

  return { blocks, lots, suburbRoads: subRes.suburbRoads, outsideBuildingPolys };
}
