import polygonClipping from 'polygon-clipping';
import { RNG } from '../core/rng';
import {
  cleanPoly,
  diffPolys,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  rectPoly,
  unionPolysWithHoles,
} from '../core/poly';
import {
  nearestOnPolyline,
  polylineLength,
  polylineToRibbon,
  resamplePolyline,
} from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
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
  Building,
  BuildingType,
  CitadelData,
  CityBlock,
  CityConfig,
  CityData,
  FarmField,
  Gate,
  Pier,
  Plaza,
  Polygon,
  PolygonWithHoles,
  PropItem,
  ResidentialTier,
  RiverBranch,
  RiverData,
  Road,
  RoadNode,
  SeaData,
  Segment,
  Ship,
  Tower,
  Vec2,
} from '../types';
import { assignDistrict, finalizeDistrictBounds, generateDistricts } from './districts';
import { buildUnifiedWaterPolys } from './environment';
import { generateBuildingInterior } from './interiors';
import type { BuildingLot } from './lots';
import { populateBuildingProps } from './props';
import { generateHeightMap } from './terrain_height';

type PCRing = [number, number][];
type PCPoly = PCRing[];

interface GeoFeature {
  type: string;
  id?: string;
  generator?: string;
  roadWidth?: number;
  riverWidth?: number;
  towerRadius?: number;
  wallThickness?: number;
  width?: number;
  coordinates?: unknown;
  geometries?: GeoFeature[];
}

interface GeoCollection {
  type?: string;
  features?: GeoFeature[];
}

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

/** Быстрое бинарное булево объединение сотен полигонов без фриза браузера */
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

function normalizeHouseAngle(rad: number): number {
  let a = rad % (Math.PI * 0.5);
  if (a > Math.PI * 0.25) a -= Math.PI * 0.5;
  if (a < -Math.PI * 0.25) a += Math.PI * 0.5;
  return a;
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

function parseRing(raw: unknown): Vec2[] {
  if (!Array.isArray(raw)) return [];
  const pts: Vec2[] = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const x = Number(item[0]);
      const y = Number(item[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
    }
  }
  if (pts.length >= 2 && dist(pts[0], pts[pts.length - 1]) < 1e-4) {
    pts.pop();
  }
  return pts;
}

function parseLine(raw: unknown): Vec2[] {
  if (!Array.isArray(raw)) return [];
  const pts: Vec2[] = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const x = Number(item[0]);
      const y = Number(item[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
    }
  }
  return pts;
}

function parseMultiPolygonFeature(feat: GeoFeature | undefined): Polygon[] {
  if (!feat) return [];
  const out: Polygon[] = [];
  if (feat.type === 'MultiPolygon' && Array.isArray(feat.coordinates)) {
    for (const polyCoords of feat.coordinates as unknown[]) {
      if (Array.isArray(polyCoords) && polyCoords.length > 0) {
        const ring = parseRing(polyCoords[0]);
        if (ring.length >= 3) out.push(ring);
      }
    }
  } else if (feat.type === 'Polygon' && Array.isArray(feat.coordinates) && feat.coordinates.length > 0) {
    const ring = parseRing((feat.coordinates as unknown[])[0]);
    if (ring.length >= 3) out.push(ring);
  } else if (feat.type === 'GeometryCollection' && Array.isArray(feat.geometries)) {
    for (const g of feat.geometries) {
      if (g.type === 'Polygon' && Array.isArray(g.coordinates) && g.coordinates.length > 0) {
        const ring = parseRing((g.coordinates as unknown[])[0]);
        if (ring.length >= 3) out.push(ring);
      }
    }
  }
  return out;
}

/**
 * Прямой импорт карт из Watabou GeoJSON (v9):
 * - Читает здания, стены, замки, главные тракты, ПЛОЩАДИ (`plazas`/`squares`), парки (`greens`),
 *   реки, море, пирсы, поля и деревья.
 * - АВТОМАТИЧЕСКИ ВОССТАНАВЛИВАЕТ И МОСТИТ ВСЕ ВТОРОСТЕПЕННЫЕ УЛИЦЫ И ПЕРЕУЛКИ между домами
 *   (через векторную морфологию кварталов), сохраняя при этом замкнутые внутренние дворы зелёными!
 */
export function importWatabouGeoJSON(
  rawJson: string,
  fileName: string,
  baseConfig: CityConfig
): CityData {
  const parsed = JSON.parse(rawJson) as GeoCollection;
  if (!parsed || !Array.isArray(parsed.features)) {
    throw new Error('Неверный формат GeoJSON: отсутствует массив features.');
  }

  const byId = new Map<string, GeoFeature>();
  for (const f of parsed.features) {
    if (f && typeof f.id === 'string') byId.set(f.id, f);
  }

  const values = byId.get('values');
  const genKind = values?.generator ?? 'mfcg';
  const isVillage = genKind === 'vg';

  // --- 1. Считываем все геометрии из GeoJSON ---
  const rawBuildings = parseMultiPolygonFeature(byId.get('buildings'));
  const rawPlazas = [
    ...parseMultiPolygonFeature(byId.get('plazas')),
    ...parseMultiPolygonFeature(byId.get('squares')),
  ];
  const rawGreens = parseMultiPolygonFeature(byId.get('greens'));
  const rawFields = parseMultiPolygonFeature(byId.get('fields'));

  const rawWalls: { poly: Polygon; width: number }[] = [];
  const wFeat = byId.get('walls');
  if (wFeat && Array.isArray(wFeat.geometries)) {
    for (const g of wFeat.geometries) {
      if (g.type === 'Polygon' && Array.isArray(g.coordinates) && g.coordinates.length > 0) {
        const ring = parseRing((g.coordinates as unknown[])[0]);
        if (ring.length >= 3) {
          rawWalls.push({ poly: ring, width: Number(g.width ?? values?.wallThickness ?? 7.6) });
        }
      }
    }
  }

  const rawRoads: { pts: Vec2[]; width: number }[] = [];
  const rFeat = byId.get('roads');
  if (rFeat && Array.isArray(rFeat.geometries)) {
    for (const g of rFeat.geometries) {
      if (g.type === 'LineString') {
        const line = parseLine(g.coordinates);
        if (line.length >= 2) {
          rawRoads.push({ pts: line, width: Number(g.width ?? values?.roadWidth ?? 6) });
        }
      }
    }
  }

  const rawRivers: { pts: Vec2[]; width: number }[] = [];
  const rvFeat = byId.get('rivers');
  if (rvFeat && Array.isArray(rvFeat.geometries)) {
    for (const g of rvFeat.geometries) {
      if (g.type === 'LineString') {
        const line = parseLine(g.coordinates);
        if (line.length >= 2) {
          rawRivers.push({ pts: line, width: Number(g.width ?? values?.riverWidth ?? 24) });
        }
      }
    }
  }

  const rawPlanks: { pts: Vec2[]; width: number }[] = [];
  const pFeat = byId.get('planks');
  if (pFeat && Array.isArray(pFeat.geometries)) {
    for (const g of pFeat.geometries) {
      if (g.type === 'LineString') {
        const line = parseLine(g.coordinates);
        if (line.length >= 2) {
          rawPlanks.push({ pts: line, width: Number(g.width ?? 4.5) });
        }
      }
    }
  }

  const rawTrees: Vec2[] = [];
  const tFeat = byId.get('trees');
  if (tFeat && tFeat.type === 'MultiPoint' && Array.isArray(tFeat.coordinates)) {
    for (const item of tFeat.coordinates as unknown[]) {
      if (Array.isArray(item) && item.length >= 2) {
        const x = Number(item[0]);
        const y = Number(item[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) rawTrees.push({ x, y });
      }
    }
  }

  let rawEarth: Polygon = [];
  const eFeat = byId.get('earth');
  if (eFeat && eFeat.type === 'Polygon' && Array.isArray(eFeat.coordinates) && eFeat.coordinates.length > 0) {
    rawEarth = parseRing((eFeat.coordinates as unknown[])[0]);
  }

  // --- 2. Масштаб под 5×5 фт сетку ---
  const focusPts: Vec2[] = [];
  for (const b of rawBuildings) focusPts.push(...b);
  for (const w of rawWalls) focusPts.push(...w.poly);
  if (isVillage) {
    for (const f of rawFields) focusPts.push(...f);
    for (const t of rawTrees) focusPts.push(t);
  }
  if (focusPts.length < 3) {
    throw new Error('В выбранном Watabou JSON не найдено зданий или стен.');
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of focusPts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const houseSizes: number[] = rawBuildings
    .map((b) => Math.sqrt(Math.max(1, polyArea(b))))
    .sort((a, b) => a - b);
  const medRawSize = houseSizes.length > 0 ? houseSizes[Math.floor(houseSizes.length * 0.5)] : 14;
  const targetCellSize = isVillage ? 5.6 : 6.2;
  let scaleFactor = targetCellSize / Math.max(2, medRawSize);

  const rawW = Math.max(10, maxX - minX);
  const rawH = Math.max(10, maxY - minY);
  const maxGridDim = isVillage ? 190 : 265;
  const minGridDim = 115;

  if (Math.max(rawW, rawH) * scaleFactor > maxGridDim - 24) {
    scaleFactor = (maxGridDim - 24) / Math.max(rawW, rawH);
  } else if (Math.max(rawW, rawH) * scaleFactor < minGridDim - 20) {
    scaleFactor = (minGridDim - 20) / Math.max(rawW, rawH);
  }

  const pad = isVillage ? 10 : 14;
  const gridWidth = clamp(Math.round(rawW * scaleFactor + pad * 2), 95, 280);
  const gridHeight = clamp(Math.round(rawH * scaleFactor + pad * 2), 75, 230);

  const cxRaw = (minX + maxX) * 0.5;
  const cyRaw = (minY + maxY) * 0.5;
  const tx = (p: Vec2): Vec2 => ({
    x: (p.x - cxRaw) * scaleFactor + gridWidth * 0.5,
    y: (p.y - cyRaw) * scaleFactor + gridHeight * 0.5,
  });

  const config: CityConfig = {
    ...baseConfig,
    gridWidth,
    gridHeight,
    hasWalls: rawWalls.length > 0,
    wallType: rawWalls.length > 0 ? 'stone' : 'none',
    moatType: 'none',
    riverMode: rawRivers.length > 0 ? 'through' : 'none',
    seaSide: 'none',
    hasInnerWall: false,
    innerWallType: 'none',
    outerDefense: 'none',
    hasCitadel: rawWalls.length > 1,
    citadelCount: rawWalls.length > 1 ? 1 : 0,
    showContours: isVillage ? true : baseConfig.showContours,
    hillStrength: isVillage ? 0.55 : baseConfig.hillStrength,
  };

  const rng = new RNG(config.seed ^ 0x51a72b);
  const heightMap = generateHeightMap(config, rng.fork(11));

  // --- 3. Стены и цитадели ---
  let wallOutline: Polygon = [];
  let wallInnerPoly: Polygon = [];
  let wallOuterPoly: Polygon = [];
  const towers: Tower[] = [];
  const gates: Gate[] = [];
  const citadels: CitadelData[] = [];

  const sortedWalls = rawWalls
    .map((w) => ({
      poly: ensurePositiveWinding(cleanPoly(w.poly.map(tx), 0.2)),
      width: clamp(w.width * scaleFactor, 1.3, 2.8),
    }))
    .filter((w) => w.poly.length >= 3)
    .sort((a, b) => polyArea(b.poly) - polyArea(a.poly));

  const mainWall = sortedWalls[0] ?? null;
  if (mainWall) {
    wallOutline = mainWall.poly;
    const halfT = mainWall.width * 0.5;
    wallInnerPoly = offsetPoly(wallOutline, halfT);
    wallOuterPoly = offsetPoly(wallOutline, -halfT);
    if (wallInnerPoly.length < 3) wallInnerPoly = wallOutline;
    if (wallOuterPoly.length < 3) wallOuterPoly = wallOutline;
    config.wallThickness = mainWall.width;
  } else {
    wallOutline = ensurePositiveWinding(
      rectPoly(pad * 0.6, pad * 0.6, gridWidth - pad * 1.2, gridHeight - pad * 1.2)
    );
    wallInnerPoly = wallOutline;
    wallOuterPoly = wallOutline;
  }

  for (let wi = 1; wi < sortedWalls.length; wi++) {
    const cw = sortedWalls[wi];
    const cOut = cw.poly;
    const cHalf = cw.width * 0.5;
    const cIn = offsetPoly(cOut, cHalf);
    const cExt = offsetPoly(cOut, -cHalf);
    const cCenter = polyCentroid(cOut);
    const tRad = clamp((values?.towerRadius ?? 7.6) * scaleFactor * 0.9, 1.4, 2.4);

    const cTowers: Tower[] = cOut.map((p) => ({
      center: p,
      radius: tRad,
      shape: 'round',
      angle: 0,
      isGatehouse: false,
    }));

    const edges = polyEdges(cOut);
    const [gA, gB] = edges[0];
    const gDir = norm(sub(gB, gA));
    const gOut = scale(perp(gDir), -1);
    const gPos = mid(gA, gB);
    const lt: Tower = {
      center: add(gPos, scale(gDir, -2.0)),
      radius: tRad * 0.85,
      shape: 'square',
      angle: angleOf(gDir),
      isGatehouse: true,
    };
    const rt: Tower = {
      center: add(gPos, scale(gDir, 2.0)),
      radius: tRad * 0.85,
      shape: 'square',
      angle: angleOf(gDir),
      isGatehouse: true,
    };
    cTowers.push(lt, rt);

    citadels.push({
      id: `watabou_citadel_${wi}`,
      isPrimary: wi === 1,
      shape: 'organic',
      center: cCenter,
      wallOutline: cOut,
      innerPoly: cIn.length >= 3 ? cIn : cOut,
      outerPoly: cExt.length >= 3 ? cExt : cOut,
      towers: cTowers,
      gate: { pos: gPos, normal: gOut, angle: angleOf(gOut), width: 2.8, leftTower: lt, rightTower: rt },
      keepFootprint: [],
      keepFrontEdge: [cCenter, cCenter],
      keepRotation: 0,
      keepRooms: [],
      wings: [],
    });
  }

  // --- 4. Главные дороги + импорт площадей (`plazas`/`squares`) ---
  const roads: Road[] = [];
  const suburbRoads: Road[] = [];
  const roadNodes: RoadNode[] = [];
  let rSeq = 0;

  for (const r of rawRoads) {
    const pts = resamplePolyline(r.pts.map(tx), 1.4);
    if (pts.length < 2 || polylineLength(pts) < 1.5) continue;
    const w = clamp(r.width * scaleFactor, isVillage ? 1.1 : 1.85, isVillage ? 2.2 : 3.5);
    const tier: Road['tier'] = isVillage ? 'dirt' : 'main';
    const road: Road = {
      id: `w_road_${rSeq++}`,
      tier,
      width: w,
      points: pts,
      polygon: polylineToRibbon(pts, w * 0.5),
      fromNodeId: `wn_${rSeq}_a`,
      toNodeId: `wn_${rSeq}_b`,
    };
    if (isVillage) {
      suburbRoads.push(road);
    } else {
      roads.push(road);
    }
    roadNodes.push(
      { id: road.fromNodeId, pos: pts[0], kind: 'junction', radius: w * 0.5 },
      { id: road.toNodeId, pos: pts[pts.length - 1], kind: 'junction', radius: w * 0.5 }
    );
  }

  const plazas: Plaza[] = [];
  for (let i = 0; i < rawPlazas.length; i++) {
    const poly = ensurePositiveWinding(cleanPoly(rawPlazas[i].map(tx), 0.14));
    if (poly.length < 3 || polyArea(poly) < 16) continue;
    const c = polyCentroid(poly);
    const rad = Math.sqrt(polyArea(poly) / Math.PI);
    plazas.push({
      id: `w_plaza_${i}`,
      center: c,
      radius: rad,
      shape: 'polygon',
      polygon: poly,
      centerpiece: i === 0 ? 'fountain' : 'market',
      isMainCivic: i === 0,
    });
  }

  // Находим ворота на пересечениях главных дорог со стеной + башни
  if (mainWall) {
    const tRad = clamp((values?.towerRadius ?? 7.6) * scaleFactor, 1.5, 2.7);
    const wEdges = polyEdges(wallOutline);

    for (const r of roads) {
      for (let i = 0; i < r.points.length - 1; i++) {
        for (const [wA, wB] of wEdges) {
          const hit = segmentIntersection(r.points[i], r.points[i + 1], wA, wB);
          if (!hit) continue;
          if (gates.some((g) => dist(g.pos, hit) < 6.0)) continue;
          const dir = norm(sub(wB, wA));
          const outN = scale(perp(dir), -1);
          const gw = Math.max(r.width + 0.8, 3.2);
          const off = gw * 0.5 + tRad * 0.65;
          const lt: Tower = {
            center: add(hit, scale(dir, -off)),
            radius: tRad,
            shape: 'square',
            angle: angleOf(dir),
            isGatehouse: true,
          };
          const rt: Tower = {
            center: add(hit, scale(dir, off)),
            radius: tRad,
            shape: 'square',
            angle: angleOf(dir),
            isGatehouse: true,
          };
          towers.push(lt, rt);
          gates.push({ pos: hit, normal: outN, angle: angleOf(outN), width: gw, leftTower: lt, rightTower: rt });
        }
      }
    }

    for (const p of wallOutline) {
      if (gates.some((g) => dist(p, g.pos) < g.width + 2.6)) continue;
      if (towers.some((t) => dist(p, t.center) < Math.max(7.5, tRad * 3.0))) continue;
      towers.push({ center: p, radius: tRad * 0.95, shape: 'round', angle: 0, isGatehouse: false });
    }
  }

  // --- 5. Море и реки ---
  let sea: SeaData | null = null;
  if (rawEarth.length >= 4 && !isVillage) {
    const earthWorld = ensurePositiveWinding(cleanPoly(rawEarth.map(tx), 0.15));
    const mapBox = ensurePositiveWinding(rectPoly(-4, -4, gridWidth + 8, gridHeight + 8));
    const waterPieces = diffPolys([mapBox], [earthWorld]);
    const biggestSea = waterPieces.sort((a, b) => polyArea(b) - polyArea(a))[0];

    if (biggestSea && polyArea(biggestSea) > gridWidth * gridHeight * 0.04) {
      const sb = polyBounds(biggestSea);
      const seaSide: SeaData['side'] =
        sb.maxX > gridWidth - 2 && sb.minX > gridWidth * 0.25
          ? 'east'
          : sb.minX < 2 && sb.maxX < gridWidth * 0.75
            ? 'west'
            : sb.maxY > gridHeight - 2 && sb.minY > gridHeight * 0.25
              ? 'south'
              : 'north';

      const piers: Pier[] = [];
      const ships: Ship[] = [];
      const sailColors = ['#ebe2cc', '#b83c32', '#355e8a', '#cfa036'];

      for (const pl of rawPlanks) {
        const pts = pl.pts.map(tx);
        const pA = pts[0];
        const pB = pts[pts.length - 1];
        const pMid = mid(pA, pB);
        if (!pointInPoly(pMid, biggestSea) && !pointInPoly(pB, biggestSea) && !pointInPoly(pA, biggestSea)) {
          continue;
        }
        const len = dist(pA, pB);
        if (len < 1.2) continue;
        const w = clamp(pl.width * scaleFactor, 1.3, 2.8);
        const dir = norm(sub(pB, pA));
        const ang = angleOf(dir);
        const poly = makeBridgePoly(pMid, ang, len + 0.6, w);
        piers.push({ start: pA, end: pB, width: w, angle: ang, style: 'wood', polygon: poly, bollards: [pB] });

        if (rng.chance(0.42)) {
          const sideN = perp(dir);
          const shipPos = add(pMid, scale(sideN, w * 0.5 + 1.3));
          if (pointInPoly(shipPos, biggestSea) && !ships.some((s) => dist(s.pos, shipPos) < 5.0)) {
            ships.push({
              pos: shipPos,
              angle: ang,
              length: rng.range(4.2, 6.2),
              width: rng.range(1.6, 2.2),
              kind: rng.chance(0.55) ? 'cog' : 'boat',
              sailColor: rng.pick(sailColors),
            });
          }
        }
      }

      const beachPoly = offsetPoly(biggestSea, -1.8);
      sea = {
        side: seaSide,
        waterPoly: biggestSea,
        beachPoly: beachPoly.length >= 3 ? beachPoly : biggestSea,
        quayPoly: [],
        harborZonePoly: [],
        coastLine: [],
        piers,
        ships,
        shipyardSlots: [],
        harborBeacons: [],
        craneSpots: [],
      };
      config.seaSide = seaSide;
    }
  }

  let river: RiverData | null = null;
  const riverBridges: Bridge[] = [];
  if (rawRivers.length > 0) {
    const branches: RiverBranch[] = [];
    for (const rv of rawRivers) {
      const cl = resamplePolyline(rv.pts.map(tx), 1.4);
      if (cl.length < 2) continue;
      const rw = clamp(rv.width * scaleFactor, 2.8, 11.5);
      const waterPoly = polylineToRibbon(cl, rw * 0.5);
      const bankPoly = polylineToRibbon(cl, rw * 0.5 + 1.1);
      branches.push({
        centerline: cl,
        widths: cl.map(() => rw),
        waterPoly,
        bankPoly,
      });
    }
    if (branches.length > 0) {
      const waterPolys = branches.map((b) => b.waterPoly);
      const bankPolys = branches.map((b) => b.bankPoly);
      const watergates: { pos: Vec2; angle: number; width: number }[] = [];

      if (mainWall) {
        const wEdges = polyEdges(wallOutline);
        for (const br of branches) {
          for (const [wA, wB] of wEdges) {
            for (let i = 0; i < br.centerline.length - 1; i++) {
              const hit = segmentIntersection(br.centerline[i], br.centerline[i + 1], wA, wB);
              if (hit && !watergates.some((wg) => dist(wg.pos, hit) < 5.0)) {
                watergates.push({ pos: hit, angle: angleOf(sub(wB, wA)), width: (br.widths[i] ?? 5) + 1.0 });
              }
            }
          }
        }
      }

      for (const pl of rawPlanks) {
        const pts = pl.pts.map(tx);
        const pA = pts[0];
        const pB = pts[pts.length - 1];
        const pMid = mid(pA, pB);
        if (!waterPolys.some((wp) => pointInPoly(pMid, wp))) continue;
        const len = dist(pA, pB) + 1.6;
        const w = clamp(pl.width * scaleFactor * 1.15, 1.8, 3.6);
        const ang = angleOf(sub(pB, pA));
        riverBridges.push({
          center: pMid,
          angle: ang,
          length: len,
          width: w,
          style: 'stone',
          polygon: makeBridgePoly(pMid, ang, len, w),
        });
      }

      for (const r of roads) {
        const dense = resamplePolyline(r.points, 0.5);
        let inWet = false;
        let sIdx = 0;
        for (let i = 0; i < dense.length; i++) {
          const wet = waterPolys.some((wp) => pointInPoly(dense[i], wp));
          if (wet && !inWet) {
            inWet = true;
            sIdx = Math.max(0, i - 1);
          } else if (!wet && inWet) {
            inWet = false;
            const c = mid(dense[sIdx], dense[i]);
            if (!riverBridges.some((br) => dist(br.center, c) < 4.5)) {
              const len = dist(dense[sIdx], dense[i]) + 2.2;
              const ang = angleOf(sub(dense[i], dense[sIdx]));
              riverBridges.push({
                center: c,
                angle: ang,
                length: len,
                width: Math.max(2.0, r.width),
                style: 'stone',
                polygon: makeBridgePoly(c, ang, len, Math.max(2.0, r.width)),
              });
            }
          }
        }
      }

      river = {
        mode: 'through',
        branches,
        waterPolys,
        bankPolys,
        islandPolys: [],
        sandbars: [],
        rocks: [],
        embankmentPolys: [],
        watergates,
        moatFeederPolys: [],
      };
    }
  }

  const { unifiedWater, unifiedWaterBanks } = buildUnifiedWaterPolys([], 'none', river, sea);

  // --- 6. Подготавливаем здания и АВТОМАТИЧЕСКИ МОСТИМ ВСЕ ВТОРОСТЕПЕННЫЕ УЛИЦЫ И ПЕРЕУЛКИ! ---
  const worldBuildings = rawBuildings
    .map((poly) => ensurePositiveWinding(cleanPoly(poly.map(tx), 0.14)))
    .filter((poly) => {
      if (poly.length < 3) return false;
      const c = polyCentroid(poly);
      if (c.x < 1 || c.x > gridWidth - 1 || c.y < 1 || c.y > gridHeight - 1) return false;
      return polyArea(poly) >= 8.0;
    });

  const worldGreens = rawGreens
    .map((g) => ensurePositiveWinding(cleanPoly(g.map(tx), 0.15)))
    .filter((g) => g.length >= 3 && polyArea(g) > 10);

  let alleyPaving: PolygonWithHoles[] = [];
  const privateCourtyards: Polygon[] = [];
  const streetProps: PropItem[] = [];

  if (!isVillage && worldBuildings.length > 0) {
    try {
      // Шаг А: Склеиваем стоящие вплотную дома (offset -0.82) -> находим ЗАМКНУТЫЕ ПРИВАТНЫЕ ДВОРЫ (дыры внутри кварталов)!
      const fusedBlocksPC = fastUnionPC(
        worldBuildings
          .map((fp) => offsetPoly(fp, -0.82))
          .filter((p) => p.length >= 3)
      );
      const fusedBlocks = pcToPWHList(fusedBlocksPC);

      for (const blk of fusedBlocks) {
        for (const hole of blk.holes) {
          const area = polyArea(hole);
          if (area < 5 || area > 260) continue;
          const hc = polyCentroid(hole);
          // Если в дыре проходит главная дорога или площадь — это площадь, НЕ закрытый двор!
          const touchesMain =
            roads.some((r) => nearestOnPolyline(hc, r.points).dist < r.width * 0.5 + 1.4) ||
            plazas.some((pl) => pointInPoly(hc, pl.polygon));
          if (!touchesMain) {
            privateCourtyards.push(hole);
          }
        }
      }

      // Шаг Б: Строим сплошную зону мощения всех улиц и переулков (радиус 3.35 кл. вокруг домов ->
      // все улицы шириной до ~6.7 клеток между кварталами полностью сливаются в единую сеть мостовых,
      // а большие парки и луга остаются зелёными!)
      const streetEnvelopeInputs: Polygon[] = [
        ...worldBuildings.map((fp) => offsetPoly(fp, -3.35)).filter((p) => p.length >= 3),
        ...plazas.map((pl) => offsetPoly(pl.polygon, -0.8)).filter((p) => p.length >= 3),
      ];
      let streetPC = fastUnionPC(streetEnvelopeInputs);

      // Шаг В: Вычитаем замкнутые зелёные дворы, парки Watabou (`greens`), цитадели и воду!
      const subtractions: polygonClipping.MultiPolygon[] = [];
      const cutPolys: Polygon[] = [
        ...privateCourtyards,
        ...worldGreens,
        ...citadels.map((c) => c.outerPoly),
        ...(sea ? [sea.waterPoly] : []),
        ...(river ? [...river.waterPolys, ...river.bankPolys] : []),
      ];
      if (cutPolys.length > 0) {
        subtractions.push(fastUnionPC(cutPolys));
      }
      if (subtractions.length > 0 && streetPC.length > 0) {
        streetPC = polygonClipping.difference(streetPC, ...subtractions);
      }

      alleyPaving = pcToPWHList(streetPC);

      // Оживляем замкнутые зелёные дворы кустами, колодцами и редкими деревьями!
      for (const yard of privateCourtyards) {
        const yArea = polyArea(yard);
        const yc = polyCentroid(yard);
        if (yArea > 26 && rng.chance(0.45)) {
          streetProps.push({ kind: 'well', pos: yc, w: 1.45, h: 1.45, angle: 0 });
        } else if (yArea > 16 && rng.chance(0.65)) {
          const isTree = yArea > 32 && rng.chance(0.42);
          const sz = isTree ? rng.range(1.8, 2.6) : rng.range(0.95, 1.45);
          streetProps.push({ kind: isTree ? 'tree' : 'bush', pos: yc, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
        }
      }
    } catch {
      alleyPaving = [];
    }
  }

  // Декор на импортированных площадях (фонтан / рынок / лавочки)
  for (const pl of plazas) {
    if (pl.centerpiece === 'fountain') {
      const sz = clamp(pl.radius * 0.45, 2.0, 3.8);
      streetProps.push({ kind: 'fountain', pos: pl.center, w: sz, h: sz, angle: 0 });
    } else {
      streetProps.push({ kind: 'well', pos: pl.center, w: 1.8, h: 1.8, angle: 0 });
    }
  }

  // --- 7. Районы и интерьеры каждого здания ---
  const districts = generateDistricts(config, wallInnerPoly, plazas, gates, rng.fork(22), sea, citadels, river);
  const allRoads = [...roads, ...suburbRoads];

  const buildings: Building[] = [];
  const locationCounters = new Map<string, number>();
  const roofRich = ['#9e4638', '#485b70', '#8f5236', '#566475', '#a6573c'];
  const roofVillage = ['#8a6342', '#7d5b3e', '#6f5a46', '#966b47', '#5a6672'];

  const areasSorted = worldBuildings
    .map((p, idx) => ({ idx, area: polyArea(p) }))
    .sort((a, b) => b.area - a.area);
  const largestIndices = new Set(
    areasSorted.slice(0, Math.min(4, Math.ceil(worldBuildings.length * 0.03))).map((x) => x.idx)
  );

  for (let i = 0; i < worldBuildings.length; i++) {
    const fp = worldBuildings[i];
    const c = polyCentroid(fp);
    const area = polyArea(fp);
    const distObj = assignDistrict(c, districts, sea, null, river);
    const nextNum = (locationCounters.get(distObj.id) ?? 0) + 1;
    locationCounters.set(distObj.id, nextNum);

    const edges = polyEdges(fp);
    let frontEdge: Segment = edges[0];
    let bestRoadD = Infinity;
    for (const seg of edges) {
      if (dist(seg[0], seg[1]) < 1.2) continue;
      const m = mid(seg[0], seg[1]);
      let d = Infinity;
      for (const r of allRoads) {
        d = Math.min(d, nearestOnPolyline(m, r.points).dist);
      }
      if (d < bestRoadD) {
        bestRoadD = d;
        frontEdge = seg;
      }
    }
    const rot = normalizeHouseAngle(angleOf(sub(frontEdge[1], frontEdge[0])));

    const inCitadel = citadels.some((cit) => pointInPoly(c, cit.innerPoly));
    const nearSea = sea !== null && sea.piers.some((p) => dist(c, p.start) < 16);

    let bType: BuildingType = 'house';
    let isLandmark = false;
    if (inCitadel) {
      bType = 'castle';
      isLandmark = true;
    } else if (largestIndices.has(i)) {
      bType =
        i === areasSorted[0]?.idx
          ? isVillage
            ? 'tavern'
            : 'townhall'
          : rng.pick(['temple', 'tavern', 'manor']);
      isLandmark = true;
    } else if (nearSea && area > 28 && rng.chance(0.48)) {
      bType = 'warehouse';
    } else if (!isVillage && distObj.type === 'market' && rng.chance(0.45)) {
      bType = 'shop';
    } else if (rng.chance(0.14)) {
      bType = 'shop';
    }

    const resTier: ResidentialTier =
      inCitadel || distObj.type === 'noble'
        ? 'noble'
        : distObj.type === 'market'
          ? 'merchant'
          : isVillage || distObj.type === 'slums'
            ? area < 22
              ? 'slum'
              : 'common'
            : 'common';

    const lot: BuildingLot = {
      footprint: fp,
      frontEdge,
      rotation: rot,
      type: bType,
      residentialTier: resTier,
      wallStyle:
        inCitadel || bType === 'townhall' || bType === 'temple' || resTier === 'noble'
          ? 'stone'
          : 'timber',
      roofColor: isVillage ? rng.pick(roofVillage) : rng.pick(roofRich),
      districtId: distObj.id,
      blockId: `wb_${i}`,
      isLandmark,
    };

    const building = generateBuildingInterior(
      `wb_b_${i}`,
      lot,
      [],
      distObj,
      nextNum,
      config,
      rng.fork(500 + i * 19)
    );
    populateBuildingProps(building, config, rng.fork(900 + i * 23));
    buildings.push(building);
  }

  // --- 8. Поля и деревья ---
  const fields: FarmField[] = [];
  for (let i = 0; i < rawFields.length; i++) {
    const poly = ensurePositiveWinding(cleanPoly(rawFields[i].map(tx), 0.12));
    if (poly.length < 3 || polyArea(poly) < 10) continue;
    let longestLen = 0;
    let furrowAngle = 0;
    for (const [e1, e2] of polyEdges(poly)) {
      const l = dist(e1, e2);
      if (l > longestLen) {
        longestLen = l;
        furrowAngle = angleOf(sub(e2, e1));
      }
    }
    fields.push({
      id: `wf_${i}`,
      polygon: poly,
      crop: isVillage ? 'plowed' : rng.pick(['wheat', 'plowed', 'pasture']),
      furrowAngle,
      fenceEdges: [],
    });
  }

  for (const tp of rawTrees) {
    const pos = tx(tp);
    if (pos.x < 1 || pos.x > gridWidth - 1 || pos.y < 1 || pos.y > gridHeight - 1) continue;
    const sz = rng.range(isVillage ? 2.4 : 2.1, isVillage ? 4.2 : 3.6);
    streetProps.push({ kind: 'tree', pos, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
  }

  const blocks: CityBlock[] = [];
  finalizeDistrictBounds(districts, blocks, buildings);

  const pavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...roads.map((r) => r.polygon),
  ]);

  return {
    config,
    heightMap,
    wallOutline,
    wallInnerPoly,
    wallOuterPoly,
    towers,
    bastions: [],
    gates,
    moatPoly: [],
    moatBridges: [],
    unifiedWater,
    unifiedWaterBanks,
    innerWall: null,
    outerDefense: null,
    sea,
    river,
    riverBridges,
    citadel: citadels[0] ?? null,
    citadels,
    fields,
    plazas,
    roadNodes,
    roads,
    suburbRoads,
    pavedSurface,
    alleyPaving,
    districts,
    blocks,
    buildings,
    streetProps,
    isVillageStyle: isVillage,
    importedSourceName: fileName,
  };
}
