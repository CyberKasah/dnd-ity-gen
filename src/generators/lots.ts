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
  polyPerimeter,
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
 * Архитектурный контроль качества контура дома:
 * - Запрещает острые углы < 56° (убирает уродливые треугольные клинья и «носы»)
 * - Запрещает слишком вытянутые щепки (isoperimetric quotient >= 0.34)
 * - Запрещает слишком короткие стены-зубцы
 */
function isValidBuildingShape(poly: Polygon, minArea: number): boolean {
  const n = poly.length;
  if (n < 4) return false; // 3-угольные дома-пирамидки запрещены!

  const area = polyArea(poly);
  if (area < minArea) return false;

  const perim = polyPerimeter(poly);
  if (perim < 10) return false;

  // Компактность: у квадрата ~0.785, у 1:2.5 прямоугольника ~0.58, у тонкой щепки < 0.32
  const isoQ = (4 * Math.PI * area) / (perim * perim);
  if (isoQ < 0.34) return false;

  // Проверка всех углов многоугольника
  const cosLimit = Math.cos((56 * Math.PI) / 180); // ~0.559
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];
    const v1 = norm(sub(prev, curr));
    const v2 = norm(sub(next, curr));
    // Если угол между сторонами острее 56° — отбраковываем!
    if (dot(v1, v2) > cosLimit) return false;
  }

  return true;
}

/** Гарантированная проверка, что дом не пересекается ни с одним уже поставленным домом */
function overlapsAnyHouse(poly: Polygon, existing: Polygon[]): boolean {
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
      if (polyArea(p) > 0.08) return true;
    }
  }
  return false;
}

function isNearStreetOrPlaza(pt: Vec2, roads: Road[], plazas: Plaza[]): boolean {
  for (const pl of plazas) {
    if (pointInPoly(pt, pl.polygon) || dist(pt, pl.center) <= pl.radius + 1.4) {
      return true;
    }
  }
  for (const r of roads) {
    if (pointInPoly(pt, r.polygon)) return true;
    const hit = nearestOnPolyline(pt, r.points);
    if (hit.dist <= r.width * 0.5 + 1.25) return true;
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
    const probe = add(mid(a, b), scale(outward, 0.85));
    isStreetEdge.push(isNearStreetOrPlaza(probe, roads, plazas));
  }

  let startEdge = -1;
  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n;
    const sharpCorner = dot(edgeDirs[prev], edgeDirs[i]) < 0.6;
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

    const sharpCorner = curChain !== null && dot(edgeDirs[prev], edgeDirs[i]) < 0.6;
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

function pointToChainDist(pt: Vec2, chain: Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < chain.length; i++) {
    const d = pointToSegmentDist(pt, chain[i - 1], chain[i]);
    if (d < best) best = d;
  }
  return best;
}

function findFrontEdgeForHouse(poly: Polygon, chain: Vec2[], targetMid: Vec2): Segment | null {
  const edges = polyEdges(poly);
  let best: Segment | null = null;
  let bestScore = -Infinity;

  for (const seg of edges) {
    const segLen = dist(seg[0], seg[1]);
    if (segLen < 1.35) continue;

    const m = mid(seg[0], seg[1]);
    const dMid = pointToChainDist(m, chain);
    const d0 = pointToChainDist(seg[0], chain);
    const d1 = pointToChainDist(seg[1], chain);

    if (dMid < 0.9 && Math.max(d0, d1) < 1.5) {
      const score = segLen * 1.6 - dMid * 4.0 - dist(m, targetMid) * 0.25;
      if (score > bestScore) {
        bestScore = score;
        best = seg;
      }
    }
  }

  if (!best) {
    let minD = Infinity;
    for (const seg of edges) {
      if (dist(seg[0], seg[1]) < 1.35) continue;
      const d = pointToChainDist(mid(seg[0], seg[1]), chain);
      if (d < minD) {
        minD = d;
        best = seg;
      }
    }
    if (minD > 3.2) return null;
  }

  return best;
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

function buildFrontageShape(
  pStart: Vec2,
  dir: Vec2,
  inward: Vec2,
  w: number,
  d: number,
  lShapeChance: number,
  rng: RNG
): Polygon {
  const bleed = 0.45;
  const p0 = add(pStart, scale(inward, -bleed));
  const p1 = add(p0, scale(dir, w));
  const p2 = add(p1, scale(inward, d + bleed));
  const p3 = add(p0, scale(inward, d + bleed));
  const base = ensurePositiveWinding([p0, p1, p2, p3]);

  if (w >= 6.8 && d >= 6.2 && rng.chance(lShapeChance)) {
    const nw = w * rng.range(0.32, 0.44);
    const nd = d * rng.range(0.32, 0.44);
    if (w - nw >= 3.5 && d - nd >= 3.5) {
      const cutRight = rng.chance(0.5);
      const q0 = cutRight
        ? add(add(pStart, scale(dir, w - nw)), scale(inward, d - nd))
        : add(pStart, scale(inward, d - nd));
      const q1 = add(q0, scale(dir, nw + 0.2));
      const q2 = add(q1, scale(inward, nd + 0.2));
      const q3 = add(q0, scale(inward, nd + 0.2));
      const cut = diffPolys([base], [ensurePositiveWinding([q0, q1, q2, q3])]);
      if (cut.length > 0) return cut[0];
    }
  }

  return base;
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
  const pickIf = (t: BuildingType): BuildingType | null => (en[t] ? t : null);

  if (nearMainPlaza && counts.townhall === 0 && area >= 38 && en.townhall) return 'townhall';
  if ((nearMainPlaza || district.type === 'noble') && counts.temple === 0 && area >= 38 && en.temple && rng.chance(0.45)) {
    return 'temple';
  }
  if (nearGate && counts.stables < 2 && area >= 34 && en.stables && rng.chance(0.45)) return 'stables';
  if (district.type === 'craft' && counts.smithy < 3 && area >= 28 && en.smithy && rng.chance(0.38)) return 'smithy';

  if (district.type === 'noble') {
    if (area >= 44 && en.manor && rng.chance(0.62)) return 'manor';
    return fallback();
  }
  if (district.type === 'military' || (nearGate && rng.chance(0.32))) {
    if (area >= 40 && en.barracks && rng.chance(0.55)) return 'barracks';
    if (area >= 34 && en.stables && rng.chance(0.45)) return 'stables';
  }
  if (district.type === 'market' || nearMainPlaza) {
    if (area >= 42 && en.tavern && rng.chance(0.32)) return 'tavern';
    if (en.shop && rng.chance(0.6)) return 'shop';
  }
  if (district.type === 'craft') {
    if (en.smithy && rng.chance(0.24)) return 'smithy';
    if (area >= 36 && en.stables && rng.chance(0.24)) return 'stables';
    if (area >= 40 && en.warehouse && rng.chance(0.24)) return 'warehouse';
    if (en.shop && rng.chance(0.28)) return 'shop';
  }
  if (district.type === 'slums') {
    if (area >= 42 && en.warehouse && rng.chance(0.25)) return 'warehouse';
    if (area >= 38 && en.tavern && rng.chance(0.16)) return 'tavern';
    return fallback();
  }
  if (area >= 44 && en.tavern && rng.chance(0.2)) return pickIf('tavern') ?? fallback();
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
  const wallSetback = config.hasWalls && config.wallType !== 'none' ? 1.8 : 0.8;
  const innerZone = offsetPoly(wallInnerPoly, wallSetback);
  const buildableBase = innerZone.length >= 3 ? innerZone : wallInnerPoly;

  const clipPolys: Polygon[] = [];
  const kerb = 0.28;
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
    clipPolys.push(circlePoly(t.center, t.radius + 1.5, 12));
  }
  if (river) {
    // Вычитаем берега и русла каждого рукава (оставляя центр крупного острова доступным!)
    for (const bp of river.bankPolys) {
      const riverClear = offsetPoly(bp, -0.35);
      clipPolys.push(riverClear.length >= 3 ? riverClear : bp);
    }
  }
  if (citadel) {
    const citClear = offsetPoly(citadel.outerPoly, -1.7);
    clipPolys.push(citClear.length >= 3 ? citClear : citadel.outerPoly);
    for (const ct of citadel.towers) {
      clipPolys.push(circlePoly(ct.center, ct.radius + 1.2, 10));
    }
  }

  const rawBlocks = diffPolys([buildableBase], clipPolys);

  const minS = clamp(config.minHouseSize, 4.4, 10.5);
  const maxS = Math.max(minS + 1.8, config.maxHouseSize);
  const effectiveGap =
    config.buildingMode === 'dense_row'
      ? Math.min(0.28, config.buildingGap)
      : config.buildingMode === 'chaotic'
        ? Math.max(0.85, config.buildingGap * 1.15)
        : clamp(config.buildingGap, 0.35, 2.4);
  const minArea = Math.max(16, minS * minS * 0.56);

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
    const blockPoly = simplifyPoly(rawBlocks[bIdx], 0.24);
    if (blockPoly.length < 3 || polyArea(blockPoly) < minArea) continue;

    const blockId = `blk_${bIdx}`;
    const blockCenter = polyCentroid(blockPoly);
    const district = assignDistrict(blockCenter, districts);
    const wealth = district.wealth;

    const localMin = clamp(minS * (0.9 + wealth * 0.16), 4.4, 10.0);
    const localMax = clamp(maxS * (0.88 + wealth * 0.22), localMin + 1.8, 14.5);

    const occupiedPolys: Polygon[] = [];
    const placedFootprints: Polygon[] = [];
    const blockLots: BuildingLot[] = [];

    const chains = extractFrontageChains(blockPoly, roads, plazas)
      .map((c) => ({ chain: c, len: chainLength(c) }))
      .filter((c) => c.len >= localMin * 0.68)
      .sort((a, b) => b.len - a.len);

    const streetSegments: Segment[] = [];
    for (const { chain } of chains) {
      for (let i = 1; i < chain.length; i++) {
        streetSegments.push([chain[i - 1], chain[i]]);
      }
    }

    const tryCommitLot = (
      cleaned: Polygon,
      frontEdge: Segment,
      rotation: number
    ): boolean => {
      if (!anyCityBuildingEnabled) return false;
      if (!isValidBuildingShape(cleaned, minArea)) return false;
      if (overlapsAnyHouse(cleaned, placedFootprints)) return false;

      const area = polyArea(cleaned);
      const c = polyCentroid(cleaned);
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
        footprint: cleaned,
        frontEdge,
        rotation,
        type,
        wallStyle: wallStyleForType(type, wealth, rng),
        districtId: district.id,
        blockId,
      };

      blockLots.push(lot);
      lots.push(lot);
      placedFootprints.push(cleaned);

      // Отступ от каждого поставленного дома (гарантирует зазор между соседями)
      const expanded = offsetPoly(cleaned, -Math.max(0.22, effectiveGap));
      occupiedPolys.push(expanded.length >= 3 ? expanded : cleaned);
      return true;
    };

    if (anyCityBuildingEnabled && config.buildingMode === 'chaotic') {
      // --- ХАОТИЧНАЯ ЗАСТРОЙКА: живой средневековый беспорядок с разными углами и отступами, 0 наездов ---
      const b = polyBounds(blockPoly);
      const blockArea = polyArea(blockPoly);
      const attempts = Math.min(95, Math.max(18, Math.round((blockArea / 14) * config.buildingDensity)));

      for (let attempt = 0; attempt < attempts; attempt++) {
        const w = rng.range(localMin, localMax * 0.92);
        const h = rng.range(localMin * 0.82, localMax * 0.85);
        const cx = rng.range(b.minX + w * 0.4, b.maxX - w * 0.4);
        const cy = rng.range(b.minY + h * 0.4, b.maxY - h * 0.4);
        const center: Vec2 = { x: cx, y: cy };
        if (!pointInPoly(center, blockPoly)) continue;

        // Ориентируем дом примерно вдоль ближайшей улицы + хаотичный разворот ±22°
        let baseAng = rng.range(-Math.PI * 0.25, Math.PI * 0.25);
        let bestRoadD = Infinity;
        for (const r of roads) {
          const hit = nearestOnPolyline(center, r.points);
          if (hit.dist < bestRoadD) {
            bestRoadD = hit.dist;
            baseAng = normalizeHouseAngle(angleOf(hit.tangent));
          }
        }
        const rot = baseAng + rng.range(-0.38, 0.38);

        let shape = rectPoly(cx - w * 0.5, cy - h * 0.5, w, h).map((p) =>
          rotateAround(p, center, rot)
        );

        // В хаотичном режиме дома целиком вписываются в квартал (не режутся в острые треугольники!)
        if (!shape.every((p) => pointInPoly(p, blockPoly))) continue;
        if (occupiedPolys.some((occ) => intersectPolys(shape, occ).length > 0)) continue;

        // Опционально Г-образный вырез
        if (w >= 6.8 && h >= 6.4 && rng.chance(config.lShapeChance)) {
          const nw = w * 0.38;
          const nh = h * 0.38;
          const notch = rectPoly(cx + w * 0.5 - nw, cy + h * 0.5 - nh, nw + 0.1, nh + 0.1).map((p) =>
            rotateAround(p, center, rot)
          );
          const cut = diffPolys([shape], [notch]);
          if (cut.length === 1) shape = cut[0];
        }

        const cleaned = ensurePositiveWinding(cleanPoly(shape, 0.12));
        const frontEdge = findNearestStreetEdgeOfHouse(cleaned, roads, plazas);
        tryCommitLot(cleaned, frontEdge, rot);
      }
    } else if (anyCityBuildingEnabled) {
      // --- ФАСАДНАЯ ЗАСТРОЙКА ('frontage') или ПЛОТНЫЙ РЯД ('dense_row') ---
      for (const { chain, len: totalLen } of chains) {
        let cursor = 0.25;

        while (cursor + localMin * 0.72 < totalLen - 0.25) {
          if (
            config.buildingMode !== 'dense_row' &&
            cursor > totalLen * 0.28 &&
            cursor < totalLen * 0.72 &&
            rng.chance((1 - config.buildingDensity) * 0.85)
          ) {
            cursor += rng.range(2.2, 3.6);
            continue;
          }

          const remain = totalLen - 0.25 - cursor;
          const targetW =
            remain < localMin * 1.55
              ? remain
              : clamp(rng.range(localMin, localMax), localMin, remain);
          const targetD = clamp(rng.range(localMin * 0.86, localMax * 0.8), 4.6, 10.6);

          const pStart = sampleChainAt(chain, cursor);
          const pEnd = sampleChainAt(chain, Math.min(totalLen, cursor + targetW));
          const chordLen = dist(pStart, pEnd);
          if (chordLen < 2.4) {
            cursor += 1.6;
            continue;
          }

          const dir = norm(sub(pEnd, pStart));
          const inward = perp(dir);
          const normAngle = normalizeHouseAngle(angleOf(dir));
          const isNearOrtho = Math.abs(normAngle) < 0.22;
          const useStreetAligned =
            !isNearOrtho &&
            (config.buildingMode === 'dense_row' ||
              rng.chance(Math.max(0.45, config.rotatedHouseRatio)));

          let candidatePoly: Polygon;
          let rotation: number;

          if (isNearOrtho || !useStreetAligned) {
            const pMid = mid(pStart, pEnd);
            const pCenter = add(pMid, scale(inward, targetD * 0.45));
            const rw =
              Math.round((Math.abs(dir.x) * chordLen + Math.abs(inward.x) * targetD) * 2) / 2;
            const rd =
              Math.round((Math.abs(dir.y) * chordLen + Math.abs(inward.y) * targetD) * 2) / 2;
            const clampedW = clamp(rw, localMin * 0.84, localMax * 1.02);
            const clampedD = clamp(rd, localMin * 0.84, localMax * 1.02);
            const rx = Math.round((pCenter.x - clampedW * 0.5) * 2) / 2;
            const ry = Math.round((pCenter.y - clampedD * 0.5) * 2) / 2;
            candidatePoly = rectPoly(rx, ry, clampedW, clampedD);
            rotation = 0;
          } else {
            candidatePoly = buildFrontageShape(
              pStart,
              dir,
              inward,
              chordLen,
              targetD,
              config.lShapeChance,
              rng
            );
            rotation = normAngle;
          }

          let pieces = intersectPolys(candidatePoly, blockPoly);
          if (pieces.length > 0 && occupiedPolys.length > 0) {
            pieces = diffPolys(pieces, occupiedPolys);
          }

          let placedHere = false;
          for (const piece of pieces) {
            const cleaned = ensurePositiveWinding(cleanPoly(piece, 0.16));
            if (cleaned.length < 4) continue;

            const frontEdge = findFrontEdgeForHouse(cleaned, chain, mid(pStart, pEnd));
            if (!frontEdge) continue;

            if (tryCommitLot(cleaned, frontEdge, rotation)) {
              placedHere = true;
              break;
            }
          }

          cursor += placedHere ? targetW + effectiveGap : Math.min(2.2, localMin * 0.42);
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
          if (pointToSegmentDist(m, sA, sB) < 0.65) {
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
          const onStreet = streetSegments.some(([sA, sB]) => pointToSegmentDist(m, sA, sB) < 0.6);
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

  // Гарантируем ключевые знаковые здания, ТОЛЬКО если они включены пользователем в enabledBuildings!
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
