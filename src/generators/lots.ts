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
import { nearestOnPolyline } from '../core/spline';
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
  Plaza,
  Polygon,
  RiverData,
  Road,
  Segment,
  Tower,
  Vec2,
} from '../types';
import { assignDistrict } from './districts';

export interface BuildingLot {
  footprint: Polygon;
  frontEdge: Segment;
  rotation: number;
  type: BuildingType;
  wallStyle: 'stone' | 'timber';
  districtId: string;
  blockId: string;
}

export interface LotsResult {
  blocks: CityBlock[];
  lots: BuildingLot[];
}

function normalizeHouseAngle(rad: number): number {
  let a = rad % (Math.PI * 0.5);
  if (a > Math.PI * 0.25) a -= Math.PI * 0.5;
  if (a < -Math.PI * 0.25) a += Math.PI * 0.5;
  return a;
}

/**
 * Быстрая и 100% строгая проверка: весь цельный полигон дома лежит строго ВНУТРИ квартала,
 * не вылезая за его границы ни одним углом и ни одним ребром.
 */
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

/** Проверяет, пересекается ли дом с любым из уже занятых участков (с учётом зазора) */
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
    if (pointInPoly(pt, pl.polygon) || dist(pt, pl.center) <= pl.radius + 1.4) return true;
  }
  for (const r of roads) {
    if (pointInPoly(pt, r.polygon)) return true;
    const hit = nearestOnPolyline(pt, r.points);
    if (hit.dist <= r.width * 0.5 + 1.35) return true;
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
    const probe = add(mid(a, b), scale(outward, 0.9));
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
      if (dist(a, b) >= 3.5) chains.push([a, b]);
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

/**
 * Строит ЦЕЛЬНЫЙ архитектурный прямоугольный или Г-образный дом (все углы строго 90°!),
 * стоящий ровно фасадом вдоль линии улицы (от pStart в направлении dir, вглубь inward).
 */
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

  // Г-образный вырез только с задней (дворовой) стороны — фасад всегда идеально ровный!
  if (w >= 6.8 && d >= 6.0 && rng.chance(lShapeChance)) {
    const nw = Math.round(w * rng.range(0.32, 0.44) * 2) / 2;
    const nd = Math.round(d * rng.range(0.32, 0.44) * 2) / 2;
    if (w - nw >= 3.4 && d - nd >= 3.4) {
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

interface LandmarkCounts {
  townhall: number;
  temple: number;
  tavern: number;
  stables: number;
  smithy: number;
  manor: number;
}

const CITY_BUILDING_TYPES: BuildingType[] = [
  'house',
  'tavern',
  'shop',
  'smithy',
  'stables',
  'townhall',
  'temple',
  'barracks',
  'warehouse',
  'manor',
];

function chooseBuildingType(
  config: CityConfig,
  district: District,
  area: number,
  nearMainPlaza: boolean,
  nearGate: boolean,
  counts: LandmarkCounts,
  rng: RNG
): BuildingType | null {
  const en = config.enabledBuildings;
  const allowed = CITY_BUILDING_TYPES.filter((t) => en[t]);
  if (allowed.length === 0) return null;

  const fallback = (): BuildingType => (en.house ? 'house' : rng.pick(allowed));

  if (nearMainPlaza && counts.townhall === 0 && area >= 36 && en.townhall) return 'townhall';
  if ((nearMainPlaza || district.type === 'noble') && counts.temple === 0 && area >= 36 && en.temple && rng.chance(0.45)) {
    return 'temple';
  }
  if (nearGate && counts.stables < 2 && area >= 32 && en.stables && rng.chance(0.45)) return 'stables';
  if (district.type === 'craft' && counts.smithy < 3 && area >= 26 && en.smithy && rng.chance(0.38)) return 'smithy';

  if (district.type === 'noble') {
    if (area >= 42 && en.manor && rng.chance(0.62)) return 'manor';
    return fallback();
  }
  if (district.type === 'military' || (nearGate && rng.chance(0.32))) {
    if (area >= 38 && en.barracks && rng.chance(0.55)) return 'barracks';
    if (area >= 32 && en.stables && rng.chance(0.45)) return 'stables';
  }
  if (district.type === 'market' || nearMainPlaza) {
    if (area >= 40 && en.tavern && rng.chance(0.32)) return 'tavern';
    if (en.shop && rng.chance(0.6)) return 'shop';
  }
  if (district.type === 'craft') {
    if (en.smithy && rng.chance(0.24)) return 'smithy';
    if (area >= 34 && en.stables && rng.chance(0.24)) return 'stables';
    if (area >= 38 && en.warehouse && rng.chance(0.24)) return 'warehouse';
    if (en.shop && rng.chance(0.28)) return 'shop';
  }
  if (district.type === 'slums') {
    if (area >= 40 && en.warehouse && rng.chance(0.25)) return 'warehouse';
    if (area >= 36 && en.tavern && rng.chance(0.16)) return 'tavern';
    return fallback();
  }
  if (area >= 42 && en.tavern && rng.chance(0.2)) return 'tavern';
  if (en.shop && rng.chance(0.2)) return 'shop';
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
  if (type === 'tavern' || type === 'smithy') {
    return rng.chance(0.75) ? 'stone' : 'timber';
  }
  return wealth > 0.65 && rng.chance(0.5) ? 'stone' : 'timber';
}

export function generateLots(
  config: CityConfig,
  wallInnerPoly: Polygon,
  towers: Tower[],
  gates: Gate[],
  plazas: Plaza[],
  roads: Road[],
  junctionDisks: Polygon[],
  river: RiverData | null,
  citadel: CitadelData | null,
  districts: District[],
  rng: RNG
): LotsResult {
  const wallSetback = config.hasWalls && config.wallType !== 'none' ? 1.7 : 0.8;
  const innerZone = offsetPoly(wallInnerPoly, wallSetback);
  const buildableBase = innerZone.length >= 3 ? innerZone : wallInnerPoly;

  const clipPolys: Polygon[] = [];
  const kerb = 0.25;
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
    clipPolys.push(d);
  }
  for (const t of towers) {
    clipPolys.push(circlePoly(t.center, t.radius + 1.4, 12));
  }
  if (river) {
    for (const bp of river.bankPolys) {
      const riverClear = offsetPoly(bp, -0.35);
      clipPolys.push(riverClear.length >= 3 ? riverClear : bp);
    }
  }
  if (citadel) {
    const citClear = offsetPoly(citadel.outerPoly, -1.6);
    clipPolys.push(citClear.length >= 3 ? citClear : citadel.outerPoly);
    for (const ct of citadel.towers) {
      clipPolys.push(circlePoly(ct.center, ct.radius + 1.15, 10));
    }
  }

  // Кварталы города + жилые зоны на речных островах (если есть)
  const rawBlocks = diffPolys([buildableBase], clipPolys);
  if (river && river.islandPolys.length > 0) {
    const islClips = [
      ...roads.map((r) => r.polygon),
      ...plazas.map((p) => p.polygon),
    ];
    for (const isl of river.islandPolys) {
      const innerIsl = offsetPoly(isl, 1.1);
      if (innerIsl.length >= 3 && polyArea(innerIsl) > 28) {
        const islBlocks = diffPolys([innerIsl], islClips);
        for (const ib of islBlocks) rawBlocks.push(ib);
      }
    }
  }

  const minS = clamp(config.minHouseSize, 4.0, 9.5);
  const maxS = Math.max(minS + 1.8, config.maxHouseSize);
  const effectiveGap =
    config.buildingMode === 'dense_row'
      ? Math.min(0.24, config.buildingGap)
      : config.buildingMode === 'chaotic'
        ? Math.max(0.85, config.buildingGap * 1.15)
        : clamp(config.buildingGap, 0.35, 2.2);
  const minArea = Math.max(15, minS * minS * 0.65);

  const blocks: CityBlock[] = [];
  const lots: BuildingLot[] = [];
  const counts: LandmarkCounts = {
    townhall: 0,
    temple: 0,
    tavern: 0,
    stables: 0,
    smithy: 0,
    manor: 0,
  };

  const anyCityBuildingEnabled = CITY_BUILDING_TYPES.some((t) => config.enabledBuildings[t]);

  for (let bIdx = 0; bIdx < rawBlocks.length; bIdx++) {
    const blockPoly = simplifyPoly(rawBlocks[bIdx], 0.2);
    if (blockPoly.length < 3 || polyArea(blockPoly) < minArea) continue;

    const blockId = `blk_${bIdx}`;
    const blockCenter = polyCentroid(blockPoly);
    const district = assignDistrict(blockCenter, districts);
    const wealth = district.wealth;

    const localMin = clamp(minS * (0.9 + wealth * 0.14), 4.0, 9.5);
    const localMax = clamp(maxS * (0.88 + wealth * 0.2), localMin + 1.6, 13.5);

    const occupiedPolys: Polygon[] = [];
    const blockLots: BuildingLot[] = [];

    const chains = extractFrontageChains(blockPoly, roads, plazas)
      .map((c) => ({ chain: c, len: chainLength(c) }))
      .filter((c) => c.len >= localMin * 0.72)
      .sort((a, b) => b.len - a.len);

    const streetSegments: Segment[] = [];
    for (const { chain } of chains) {
      for (let i = 1; i < chain.length; i++) streetSegments.push([chain[i - 1], chain[i]]);
    }

    const tryCommitCleanHouse = (
      housePoly: Polygon,
      frontEdge: Segment,
      rotation: number
    ): boolean => {
      if (!anyCityBuildingEnabled) return false;
      const area = polyArea(housePoly);
      if (area < minArea) return false;
      if (!isPolyStrictlyInside(housePoly, blockPoly)) return false;
      if (overlapsAny(housePoly, occupiedPolys)) return false;

      const c = polyCentroid(housePoly);
      const nearMainPlaza =
        plazas.length > 0 && dist(c, plazas[0].center) < plazas[0].radius + 11.5;
      const nearGate = gates.some((g) => dist(c, g.pos) < 17);

      const type = chooseBuildingType(
        config,
        district,
        area,
        nearMainPlaza,
        nearGate,
        counts,
        rng
      );
      if (!type) return false;

      if (type === 'townhall') counts.townhall++;
      else if (type === 'temple') counts.temple++;
      else if (type === 'tavern') counts.tavern++;
      else if (type === 'stables') counts.stables++;
      else if (type === 'smithy') counts.smithy++;
      else if (type === 'manor') counts.manor++;

      const lot: BuildingLot = {
        footprint: housePoly,
        frontEdge,
        rotation,
        type,
        wallStyle: wallStyleForType(type, wealth, rng),
        districtId: district.id,
        blockId,
      };

      blockLots.push(lot);
      lots.push(lot);

      const expanded = offsetPoly(housePoly, -Math.max(0.2, effectiveGap));
      occupiedPolys.push(expanded.length >= 3 ? expanded : housePoly);
      return true;
    };

    if (anyCityBuildingEnabled && config.buildingMode === 'chaotic') {
      // --- ХАОТИЧНАЯ ЗАСТРОЙКА: цельные 90°-дома под живыми углами, 0 наездов ---
      const b = polyBounds(blockPoly);
      const blockArea = polyArea(blockPoly);
      const attempts = Math.min(110, Math.max(22, Math.round((blockArea / 12) * config.buildingDensity)));

      for (let attempt = 0; attempt < attempts; attempt++) {
        const w = Math.round(rng.range(localMin, localMax * 0.9) * 2) / 2;
        const h = Math.round(rng.range(localMin * 0.85, localMax * 0.82) * 2) / 2;
        const cx = rng.range(b.minX + w * 0.4, b.maxX - w * 0.4);
        const cy = rng.range(b.minY + h * 0.4, b.maxY - h * 0.4);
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
        const rot = baseAng + rng.range(-0.42, 0.42);
        const dir: Vec2 = { x: Math.cos(rot), y: Math.sin(rot) };
        const inward = perp(dir);
        const pStart = add(add(center, scale(dir, -w * 0.5)), scale(inward, -h * 0.5));

        const { poly } = buildCleanArchitecturalHouse(pStart, dir, inward, w, h, 0, config.lShapeChance, rng);
        const frontEdge = findNearestStreetEdgeOfHouse(poly, roads, plazas);
        tryCommitCleanHouse(poly, frontEdge, rot);
      }
    } else if (anyCityBuildingEnabled) {
      // --- ФАСАДНАЯ ЗАСТРОЙКА ('frontage' / 'dense_row'): ЦЕЛЬНЫЕ 90°-ДОМА БЕЗ РЕЗКИ В ОГРЫЗКИ! ---
      const minDepth = Math.max(3.8, localMin * 0.78);

      for (const { chain, len: totalLen } of chains) {
        let cursor = 0.4;

        while (cursor + localMin * 0.75 < totalLen - 0.4) {
          if (
            config.buildingMode !== 'dense_row' &&
            cursor > totalLen * 0.28 &&
            cursor < totalLen * 0.72 &&
            rng.chance((1 - config.buildingDensity) * 0.8)
          ) {
            cursor += rng.range(2.2, 3.6);
            continue;
          }

          const remain = totalLen - 0.4 - cursor;
          const targetW =
            remain < localMin * 1.55
              ? Math.max(localMin * 0.85, remain)
              : clamp(rng.range(localMin, localMax), localMin, remain);
          const targetD = clamp(rng.range(localMin * 0.85, localMax * 0.78), minDepth, 9.6);

          const pStart = sampleChainAt(chain, cursor);
          const pEnd = sampleChainAt(chain, Math.min(totalLen, cursor + targetW));
          const chordLen = dist(pStart, pEnd);
          if (chordLen < 3.4) {
            cursor += 1.4;
            continue;
          }

          const rawDir = norm(sub(pEnd, pStart));
          const rawAngle = angleOf(rawDir);
          const normAngle = normalizeHouseAngle(rawAngle);
          const isNearOrtho = Math.abs(normAngle) < 0.16;

          // На почти прямых улицах — строго ортогонально (под сетку D&D), на наклонных — ровно по касательной улицы!
          let dir = rawDir;
          let rot = normAngle;
          if (isNearOrtho) {
            const snapped = Math.round(rawAngle / (Math.PI * 0.5)) * (Math.PI * 0.5);
            dir = { x: Math.cos(snapped), y: Math.sin(snapped) };
            rot = 0;
          }
          const inward = perp(dir);

          // Пытаемся вписать ЦЕЛЬНЫЙ дом, адаптивно подбирая глубину и ширину (если квартал узкий или угол изогнут)
          const sizeAttempts: [number, number, number][] = [
            [Math.round(chordLen * 2) / 2, Math.round(targetD * 2) / 2, 0.3],
            [Math.round(chordLen * 2) / 2, Math.round(targetD * 0.78 * 2) / 2, 0.35],
            [Math.round(chordLen * 0.84 * 2) / 2, Math.round(targetD * 0.78 * 2) / 2, 0.45],
            [Math.round(chordLen * 0.82 * 2) / 2, minDepth, 0.55],
            [Math.max(4.0, Math.round(localMin * 0.88 * 2) / 2), minDepth, 0.7],
          ];

          let placedW = 0;
          for (const [tryW, tryD, setback] of sizeAttempts) {
            if (tryW < 3.8 || tryD < 3.6) continue;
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
            if (tryCommitCleanHouse(poly, frontEdge, rot)) {
              placedW = tryW;
              break;
            }
          }

          cursor += placedW > 0 ? placedW + effectiveGap : 1.8;
        }
      }

      // Второй эшелон: если в центре крупного квартала осталось большое пустое ядро, ставим 1–2 цельных дома во дворе
      const remPre = diffPolys(
        [blockPoly],
        blockLots.map((l) => l.footprint)
      );
      for (const r of remPre) {
        if (polyArea(r) < 75) continue;
        const rb = polyBounds(r);
        for (let attempt = 0; attempt < 10; attempt++) {
          const w = Math.round(rng.range(localMin, Math.min(localMax, 8.5)) * 2) / 2;
          const h = Math.round(rng.range(localMin * 0.85, Math.min(localMax * 0.85, 7.5)) * 2) / 2;
          const cx = rng.range(rb.minX + w * 0.5, rb.maxX - w * 0.5);
          const cy = rng.range(rb.minY + h * 0.5, rb.maxY - h * 0.5);
          const pStart: Vec2 = { x: Math.round((cx - w * 0.5) * 2) / 2, y: Math.round((cy - h * 0.5) * 2) / 2 };
          const { poly } = buildCleanArchitecturalHouse(
            pStart,
            { x: 1, y: 0 },
            { x: 0, y: 1 },
            w,
            h,
            0,
            0.2,
            rng
          );
          const frontEdge = findNearestStreetEdgeOfHouse(poly, roads, plazas);
          tryCommitCleanHouse(poly, frontEdge, 0);
        }
      }
    }

    // --- Внутренний двор квартала ---
    const remaining = diffPolys(
      [blockPoly],
      blockLots.map((l) => l.footprint)
    );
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
          if (pointToSegmentDist(m, sA, sB) < 0.7) {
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
        if (pointInPoly(backPt, courtyardPoly) && dist(backPt, courtCenter) < 12) {
          paths.push([backPt, courtCenter]);
        }
      }

      const innerCourt = offsetPoly(courtyardPoly, 1.3);
      if (innerCourt.length >= 3 && polyArea(innerCourt) > 15) {
        const cb = polyBounds(innerCourt);
        const bedCount = Math.min(3, Math.floor(polyArea(innerCourt) / 14));
        for (let g = 0; g < bedCount; g++) {
          const bw = rng.range(2.2, 3.6);
          const bh = rng.range(1.2, 2.0);
          const bx = rng.range(cb.minX + 0.5, Math.max(cb.minX + 0.6, cb.maxX - bw - 0.5));
          const by = rng.range(cb.minY + 0.5, Math.max(cb.minY + 0.6, cb.maxY - bh - 0.5));
          const ang = rng.range(-0.3, 0.3);
          const bc: Vec2 = { x: bx + bw * 0.5, y: by + bh * 0.5 };
          const bed = rectPoly(bx, by, bw, bh).map((p) => rotateAround(p, bc, ang));
          if (
            bed.every((p) => pointInPoly(p, innerCourt)) &&
            !paths.some(([pa, pb]) => pointToSegmentDist(bc, pa, pb) < 1.3)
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
          const onStreet = streetSegments.some(([sA, sB]) => pointToSegmentDist(m, sA, sB) < 0.65);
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

  // Гарантируем ключевые знаковые здания, только если они включены пользователем
  if (lots.length >= 10) {
    const byArea = lots
      .filter((l) => l.type === 'house')
      .sort((a, b) => polyArea(b.footprint) - polyArea(a.footprint));
    const promote = (target: BuildingType, idx: number) => {
      if (!config.enabledBuildings[target]) return;
      const cand = byArea[idx];
      if (!cand) return;
      cand.type = target;
      cand.wallStyle = wallStyleForType(target, 0.8, rng);
    };
    let cursor = 0;
    if (counts.townhall === 0 && config.enabledBuildings.townhall) promote('townhall', cursor++);
    if (counts.temple === 0 && config.enabledBuildings.temple) promote('temple', cursor++);
    if (counts.tavern === 0 && config.enabledBuildings.tavern) promote('tavern', cursor++);
    if (counts.stables === 0 && config.enabledBuildings.stables) promote('stables', cursor++);
    if (counts.smithy === 0 && config.enabledBuildings.smithy) promote('smithy', cursor++);
  }

  return { blocks, lots };
}
