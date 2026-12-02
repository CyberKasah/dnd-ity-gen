import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  smoothPolyChaikin,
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
  lerp,
  mid,
  norm,
  perp,
  rotate,
  scale,
  sub,
} from '../core/vec';
import type {
  Bridge,
  Building,
  BuildingType,
  CityConfig,
  CityData,
  District,
  FarmField,
  Polygon,
  PropItem,
  ResidentialTier,
  Road,
  RoadNode,
  Segment,
  Vec2,
} from '../types';
import { finalizeDistrictBounds } from './districts';
import { buildUnifiedWaterPolys, generateRiver, generateSea, populateSeaHarbor } from './environment';
import { generateBuildingInterior } from './interiors';
import type { BuildingLot } from './lots';
import { populateBuildingProps } from './props';
import { generateHeightMap } from './terrain_height';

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

function overlapsAnyPoly(poly: Polygon, existing: Polygon[]): boolean {
  const b1 = polyBounds(poly);
  for (const other of existing) {
    const b2 = polyBounds(other);
    if (b1.maxX < b2.minX || b1.minX > b2.maxX || b1.maxY < b2.minY || b1.minY > b2.maxY) {
      continue;
    }
    const inter = intersectPolys(poly, other);
    for (const p of inter) {
      if (polyArea(p) > 0.08) return true;
    }
  }
  return false;
}

/**
 * Генерирует изогнутое поле со скруглёнными углами (как в Blood Lodge!)
 */
function buildCurvedFieldPoly(
  center: Vec2,
  angle: number,
  w: number,
  h: number,
  curve: number
): Polygon {
  const segs = 10;
  const top: Vec2[] = [];
  const bot: Vec2[] = [];
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs - 0.5) * w;
    const arch = Math.cos((i / segs - 0.5) * Math.PI) * curve;
    top.push({ x: u, y: -h * 0.5 + arch });
    bot.push({ x: u, y: h * 0.5 + arch });
  }
  const raw = [...top, ...bot.reverse()].map((p) => add(center, rotate(p, angle)));
  return smoothPolyChaikin(ensurePositiveWinding(cleanPoly(raw, 0.15)), 2, 0.22);
}

/**
 * ОТДЕЛЬНЫЙ ДВИЖОК ДЕРЕВНИ В СТИЛЕ BLOOD LODGE:
 * - Центральный перекрёсток, от которого плавно ветвятся узкие грунтовые дороги до краёв карты.
 * - Дома ставятся строго вдоль касательной каждой дороги, образуя органичную живую улицу.
 * - В центре — знаковая Таверна / Храм-часовня и небольшая деревенская поляна с колодцем.
 * - Вокруг деревни — изогнутые вспаханные поля со скруглёнными краями и плотные сросшиеся рощи!
 */
export function generateVillageCity(rawConfig: CityConfig): CityData {
  const config: CityConfig = {
    ...rawConfig,
    hasWalls: false,
    wallType: 'none',
    moatType: 'none',
    hasInnerWall: false,
    innerWallType: 'none',
    outerDefense: 'none',
    hasCitadel: false,
    citadelCount: 0,
  };

  const W = config.gridWidth;
  const H = config.gridHeight;
  const rootRng = new RNG(config.seed ^ 0x77b10d);
  const heightMap = generateHeightMap(config, rootRng.fork(13));

  const dummyWall: Polygon = ensurePositiveWinding([
    { x: W * 0.18, y: H * 0.18 },
    { x: W * 0.82, y: H * 0.18 },
    { x: W * 0.82, y: H * 0.82 },
    { x: W * 0.18, y: H * 0.82 },
  ]);

  const sea = generateSea(config, dummyWall, rootRng.fork(31));
  const river = generateRiver(config, [], [], [], 'none', sea, [], rootRng.fork(41));
  populateSeaHarbor(sea, river, config, rootRng.fork(47));
  const { unifiedWater, unifiedWaterBanks } = buildUnifiedWaterPolys([], 'none', river, sea);

  const isWet = (pt: Vec2): boolean => {
    if (sea && (pointInPoly(pt, sea.waterPoly) || pointInPoly(pt, sea.beachPoly))) return true;
    if (river && river.waterPolys.some((wp) => pointInPoly(pt, wp))) return true;
    return false;
  };

  // --- 1. Центральный перекрёсток (на сухом месте!) ---
  let hub: Vec2 = { x: W * rootRng.range(0.45, 0.55), y: H * rootRng.range(0.45, 0.55) };
  for (let att = 0; att < 40 && isWet(hub); att++) {
    hub = { x: W * rootRng.range(0.28, 0.72), y: H * rootRng.range(0.28, 0.72) };
  }

  // --- 2. Плавное ветвящееся дерево узких грунтовых дорог (как в blood_lodge.json!) ---
  const roadRng = rootRng.fork(101);
  const suburbRoads: Road[] = [];
  const roadNodes: RoadNode[] = [{ id: 'v_hub', pos: hub, kind: 'junction', radius: 1.4 }];
  let rSeq = 0;
  const baseRoadW = clamp(config.alleyWidth * 1.15, 1.35, 2.0);

  const growBranch = (
    start: Vec2,
    initAngle: number,
    maxSteps: number,
    width: number,
    canSplit: boolean,
    isMain: boolean
  ): Vec2[] => {
    const pts: Vec2[] = [start];
    let cur = start;
    let ang = initAngle;
    const stepLen = 3.2;

    for (let s = 0; s < maxSteps; s++) {
      // Плавный поворот дороги (как в Blood Lodge)
      ang += roadRng.range(-0.14, 0.14) * (0.45 + config.roadCurviness * 0.75);
      const next = { x: cur.x + Math.cos(ang) * stepLen, y: cur.y + Math.sin(ang) * stepLen };

      if (sea && pointInPoly(next, sea.waterPoly)) break;
      pts.push(next);
      cur = next;

      // Разветвление в жилую улочку
      if (canSplit && s >= 4 && s <= maxSteps - 6 && s % 5 === 0 && roadRng.chance(0.55)) {
        const side = roadRng.chance(0.5) ? 1 : -1;
        const bAng = ang + side * roadRng.range(0.95, 1.42);
        growBranch(cur, bAng, roadRng.int(7, 13), width * 0.85, false, false);
      }

      if (cur.x < -2 || cur.x > W + 2 || cur.y < -2 || cur.y > H + 2) break;
    }

    if (pts.length >= 3) {
      const smooth = resamplePolyline(sampleCatmullRom(pts, 6), 1.4);
      suburbRoads.push({
        id: `v_road_${rSeq++}`,
        tier: 'dirt',
        width: isMain ? width : width * 0.86,
        points: smooth,
        polygon: polylineToRibbon(smooth, width * 0.5),
        fromNodeId: 'v_hub',
        toNodeId: `v_end_${rSeq}`,
      });
      return smooth;
    }
    return pts;
  };

  // 4 главных выездных тракта из центрального перекрёстка (~под 90° друг к другу с живым смещением)
  const baseAng = roadRng.range(0, Math.PI * 0.5);
  const armCount = 4;
  for (let i = 0; i < armCount; i++) {
    const a = baseAng + (i / armCount) * Math.PI * 2 + roadRng.range(-0.22, 0.22);
    const maxS = Math.ceil(Math.hypot(W, H) * 0.62 / 3.2);
    growBranch(hub, a, maxS, baseRoadW, true, true);
  }

  // Строгая логика мостов: 1 пересечение дороги с рекой = 1 деревянный мост!
  const riverBridges: Bridge[] = [];
  if (river) {
    for (const r of suburbRoads) {
      const dense = resamplePolyline(r.points, 0.45);
      let inWet = false;
      let sIdx = 0;
      for (let i = 0; i < dense.length; i++) {
        const wet = river.waterPolys.some((wp) => pointInPoly(dense[i], wp));
        if (wet && !inWet) {
          inWet = true;
          sIdx = Math.max(0, i - 1);
        } else if (!wet && inWet) {
          inWet = false;
          const c = mid(dense[sIdx], dense[i]);
          if (!riverBridges.some((br) => dist(br.center, c) < 4.0)) {
            const len = dist(dense[sIdx], dense[i]) + 1.8;
            const ang = angleOf(sub(dense[i], dense[sIdx]));
            riverBridges.push({
              center: c,
              angle: ang,
              length: len,
              width: Math.max(1.8, r.width + 0.35),
              style: 'wood',
              polygon: makeBridgePoly(c, ang, len, Math.max(1.8, r.width + 0.35)),
            });
          }
        }
      }
    }
  }

  // --- 3. Единый деревенский округ + застройка вдоль касательных дорог! ---
  const villageDist: District = {
    id: 'dist_village',
    code: 'ДР',
    name: 'Деревня',
    type: 'residential',
    wealth: 0.36,
    center: hub,
    color: 'rgba(116, 178, 108, 0.22)',
    strokeColor: '#88cf7c',
    description: 'Свободная сельская застройка вдоль просёлочных дорог, рощи и вспаханные поля.',
    blockIds: [],
    buildingIds: [],
  };
  const districts: District[] = [villageDist];

  const lotRng = rootRng.fork(202);
  const lots: BuildingLot[] = [];
  const occupied: Polygon[] = [];
  const maxVillageRad = Math.min(W, H) * 0.34;
  const roofPalette = ['#8c6442', '#7d5a3b', '#966d48', '#6b5c4d', '#586470'];

  const canPlaceVillageLot = (poly: Polygon): boolean => {
    const pts = [...poly, polyCentroid(poly)];
    for (const [a, b] of polyEdges(poly)) pts.push(mid(a, b));

    for (const p of pts) {
      if (p.x < 4 || p.x > W - 4 || p.y < 4 || p.y > H - 4) return false;
      if (isWet(p)) return false;
      if (river && river.bankPolys.some((bp) => pointInPoly(p, bp))) return false;
      for (const r of suburbRoads) {
        if (nearestOnPolyline(p, r.points).dist < r.width * 0.5 + 0.75) return false;
      }
    }
    return !overlapsAnyPoly(poly, occupied);
  };

  // Сначала ставим 1–2 знаковых здания рядом с центром деревни (Таверна / Храм-часовня)
  let landmarksPlaced = 0;
  for (const r of suburbRoads) {
    if (landmarksPlaced >= 2) break;
    const len = polylineLength(r.points);
    if (len < 12) continue;

    for (let idx = 3; idx < Math.min(r.points.length - 3, 14); idx += 3) {
      if (landmarksPlaced >= 2) break;
      const p = r.points[idx];
      if (dist(p, hub) < 5 || dist(p, hub) > maxVillageRad * 0.55) continue;
      const tang = norm(sub(r.points[idx + 1], r.points[idx - 1]));
      const sideN = perp(tang);

      for (const side of [-1, 1]) {
        const w = landmarksPlaced === 0 ? 9.2 : 8.2;
        const d = landmarksPlaced === 0 ? 7.2 : 6.4;
        const inward = scale(sideN, side);
        const p0 = add(p, scale(inward, r.width * 0.5 + 1.1));
        const p1 = add(p0, scale(tang, w));
        const p2 = add(p1, scale(inward, d));
        const p3 = add(p0, scale(inward, d));
        const poly = ensurePositiveWinding([p0, p1, p2, p3]);
        if (!canPlaceVillageLot(poly)) continue;

        const bType: BuildingType = landmarksPlaced === 0 ? 'tavern' : 'temple';
        lots.push({
          footprint: poly,
          frontEdge: [p0, p1],
          rotation: normalizeHouseAngle(angleOf(tang)),
          type: bType,
          residentialTier: 'merchant',
          wallStyle: bType === 'temple' ? 'stone' : 'timber',
          roofColor: bType === 'temple' ? '#516070' : '#8c4232',
          districtId: villageDist.id,
          blockId: 'v_core',
          isLandmark: true,
        });
        occupied.push(offsetPoly(poly, -1.2));
        landmarksPlaced++;
        break;
      }
    }
  }

  // Плотные, но дышащие ряды деревенских домов вдоль всех веток дорог (плотность спадает к краям!)
  for (const r of suburbRoads) {
    const pts = r.points;
    if (pts.length < 5) continue;
    for (let idx = 2; idx < pts.length - 3; idx += 3) {
      const p = pts[idx];
      const dHub = dist(p, hub);
      if (dHub > maxVillageRad * 1.15) continue;
      const prob = clamp((1.05 - dHub / (maxVillageRad * 1.18)) * (0.45 + config.buildingDensity * 0.6), 0.12, 0.92);

      const tang = norm(sub(pts[idx + 1], pts[idx - 1]));
      const sideN = perp(tang);

      for (const side of [-1, 1]) {
        if (!lotRng.chance(prob)) continue;
        const w = Math.round(lotRng.range(4.4, 6.6) * 2) / 2;
        const d = Math.round(lotRng.range(4.0, 5.8) * 2) / 2;
        const setback = r.width * 0.5 + lotRng.range(0.9, 1.9);
        const inward = scale(sideN, side);

        const p0 = add(p, scale(inward, setback));
        const p1 = add(p0, scale(tang, w));
        const p2 = add(p1, scale(inward, d));
        const p3 = add(p0, scale(inward, d));
        const poly = ensurePositiveWinding([p0, p1, p2, p3]);
        if (!canPlaceVillageLot(poly)) continue;

        const isShop = dHub < maxVillageRad * 0.4 && lotRng.chance(0.2);
        const tier: ResidentialTier = w * d < 23 ? 'slum' : 'common';

        lots.push({
          footprint: poly,
          frontEdge: [p0, p1],
          rotation: normalizeHouseAngle(angleOf(tang)),
          type: isShop ? 'shop' : 'house',
          residentialTier: tier,
          wallStyle: 'timber',
          roofColor: lotRng.pick(roofPalette),
          districtId: villageDist.id,
          blockId: 'v_houses',
        });
        occupied.push(offsetPoly(poly, -Math.max(0.95, config.buildingGap)));
      }
    }
  }

  // --- 4. Изогнутые скруглённые поля на окраинах деревни (как в Blood Lodge!) ---
  const fields: FarmField[] = [];
  if (config.hasFields && config.fieldDensity > 0.05) {
    const fieldRng = rootRng.fork(303);
    const fieldCount = Math.round(5 + config.fieldDensity * 7);
    const placedFields: Polygon[] = [];

    for (let attempt = 0; attempt < fieldCount * 16 && fields.length < fieldCount; attempt++) {
      const ang = fieldRng.range(0, Math.PI * 2);
      const rad = fieldRng.range(maxVillageRad * 0.92, Math.min(W, H) * 0.45);
      const fc: Vec2 = { x: hub.x + Math.cos(ang) * rad, y: hub.y + Math.sin(ang) * rad };
      const fw = fieldRng.range(16, 28);
      const fh = fieldRng.range(11, 19);
      const fAng = ang + Math.PI * 0.5 + fieldRng.range(-0.22, 0.22);
      const poly = buildCurvedFieldPoly(fc, fAng, fw, fh, fieldRng.range(1.4, 3.2));

      let bad = false;
      for (const p of [...poly, fc]) {
        if (p.x < 2 || p.x > W - 2 || p.y < 2 || p.y > H - 2 || isWet(p)) {
          bad = true;
          break;
        }
        for (const r of suburbRoads) {
          if (nearestOnPolyline(p, r.points).dist < r.width * 0.5 + 2.4) {
            bad = true;
            break;
          }
        }
        if (bad) break;
      }
      if (bad) continue;
      if (overlapsAnyPoly(poly, occupied) || overlapsAnyPoly(poly, placedFields)) continue;

      fields.push({
        id: `vf_${fields.length}`,
        polygon: poly,
        crop: fieldRng.chance(0.68) ? 'plowed' : 'wheat',
        furrowAngle: fAng + Math.PI * 0.5,
        fenceEdges: [],
      });
      placedFields.push(offsetPoly(poly, -2.2));
    }
  }

  // --- 5. Генерируем полноценные интерьеры и мебель внутри каждого деревенского дома ---
  const interiorsRng = rootRng.fork(404);
  const propsRng = rootRng.fork(505);
  const buildings: Building[] = lots.map((lot, idx) => {
    const b = generateBuildingInterior(
      `vb_${idx}`,
      lot,
      [],
      villageDist,
      idx + 1,
      config,
      interiorsRng.fork(idx + 31)
    );
    populateBuildingProps(b, config, propsRng.fork(idx + 71));
    return b;
  });

  // --- 6. ПЛОТНЫЕ СРОСШИЕСЯ РОЩИ ДЕРЕВЬЕВ (как в Blood Lodge!) + колодец и повозка в центре ---
  const streetProps: PropItem[] = [];
  // Колодец возле центрального перекрёстка
  const wellPt = add(hub, { x: 2.8, y: 2.2 });
  if (!isWet(wellPt) && !lots.some((l) => pointInPoly(wellPt, l.footprint))) {
    streetProps.push({ kind: 'well', pos: wellPt, w: 1.6, h: 1.6, angle: 0 });
  }

  if (config.greeneryDensity > 0.05) {
    const groveRng = rootRng.fork(606);
    const groveCount = Math.round(9 + config.greeneryDensity * 14);

    for (let g = 0; g < groveCount; g++) {
      // Ставим центры рощ вокруг деревни и в зелёных карманах между улицами
      const gAng = groveRng.range(0, Math.PI * 2);
      const gRad = groveRng.range(maxVillageRad * 0.35, Math.min(W, H) * 0.44);
      const gc: Vec2 = { x: hub.x + Math.cos(gAng) * gRad, y: hub.y + Math.sin(gAng) * gRad };
      if (gc.x < 4 || gc.x > W - 4 || gc.y < 4 || gc.y > H - 4 || isWet(gc)) continue;

      const treesInGrove = groveRng.int(6, 16);
      const spread = groveRng.range(4.5, 9.5);

      for (let t = 0; t < treesInGrove; t++) {
        const a = groveRng.range(0, Math.PI * 2);
        const r = Math.sqrt(groveRng.next()) * spread;
        const pos: Vec2 = { x: gc.x + Math.cos(a) * r, y: gc.y + Math.sin(a) * r };
        if (pos.x < 2 || pos.x > W - 2 || pos.y < 2 || pos.y > H - 2 || isWet(pos)) continue;
        if (suburbRoads.some((rd) => nearestOnPolyline(pos, rd.points).dist < rd.width * 0.5 + 1.8)) {
          continue;
        }
        if (fields.some((f) => pointInPoly(pos, f.polygon))) continue;
        if (lots.some((l) => pointInPoly(pos, offsetPoly(l.footprint, -1.4)))) continue;
        // Деревья внутри одной рощи стоят ПЛОТНО (перекрываются кронами!), как на референсе Blood Lodge!
        if (streetProps.some((pr) => pr.kind === 'tree' && dist(pr.pos, pos) < 1.35)) continue;

        const sz = groveRng.range(2.3, 4.1);
        streetProps.push({ kind: 'tree', pos, w: sz, h: sz, angle: groveRng.range(0, Math.PI * 2) });
      }
    }
  }

  finalizeDistrictBounds(districts, [], buildings);

  return {
    config,
    heightMap,
    wallOutline: [],
    wallInnerPoly: [],
    wallOuterPoly: [],
    towers: [],
    bastions: [],
    gates: [],
    moatPoly: [],
    moatBridges: [],
    unifiedWater,
    unifiedWaterBanks,
    innerWall: null,
    outerDefense: null,
    sea,
    river,
    riverBridges,
    citadel: null,
    citadels: [],
    fields,
    plazas: [],
    roadNodes,
    roads: [],
    suburbRoads,
    pavedSurface: [],
    districts,
    blocks: [],
    buildings,
    streetProps,
    isVillageStyle: true,
  };
}
