import { RNG } from '../core/rng';
import {
  diffPolys,
  ensurePositiveWinding,
  isPavedGreenSliver,
  offsetPoly,
  pointInPoly,
  pointInPolyWithHoles,
  polyArea,
  polyBounds,
  polyCentroid,
  simplifyPoly,
  subtractPolysFromPWH,
  unionPolysWithHoles,
  unionPWHWithPolys,
} from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import { add, clamp, dist, dot, mid, norm, perp, scale, sub } from '../core/vec';
import type { Building, CityBlock, CityConfig, CityData, District, Polygon } from '../types';
import { generateCitadels } from './citadel';
import {
  assignDistrict,
  computeHarborSubDistrictZones,
  finalizeDistrictBounds,
  findHarborSubDistrict,
  generateDistricts,
} from './districts';
import {
  buildUnifiedWaterPolys,
  carveRiverValleyIntoHeightMap,
  generateFields,
  generateRiver,
  generateSea,
  populateSeaHarbor,
} from './environment';
import { generateBuildingInterior } from './interiors';
import { enrichBuildingMultiFloors } from './multifloor';
import { generateSewersAndSecrets } from './sewers';
import { generateLots, type BuildingLot } from './lots';
import { generatePlazas, promoteSecondaryPlazasFromRoads } from './plazas';
import { generateStreetProps, populateBuildingProps } from './props';
import { finalizeRoadsAfterCitadels, generateRoads } from './roads';
import { generateNaturalLandscapeProps } from './river_field';
import { generateHeightMap } from './terrain_height';
import { generateVillageCity } from './village';
import {
  alignInnerWallGatesToRoads,
  alignOuterDefenseToRoadsAndWater,
  generateWalls,
  relocateGatesAwayFromRiver,
} from './walls';

/**
 * ЧИСТЫЙ ПОСЛЕДОВАТЕЛЬНЫЙ ПАЙПЛАЙН ГОРОДА v12:
 * 1) Рельеф + Стены + ВСЯ ВОДА (море, река, порт, сухие доки, ров)
 * 2) Сухие площади + ДОРОГИ + ГАРАНТИРОВАННЫЕ ПЕРЕПРАВЫ через реку
 * 3) РАЙОНЫ (по реальной сетке реки, стен и дорог)
 * 4) ЦИТАДЕЛИ (в чистых кварталах между главными дорогами) + подрезка мелких улиц под замки + подключение ворот
 * 5) ЗНАКОВЫЕ ЗДАНИЯ в своих районах -> затем OBB-НАРЕЗКА оставшихся свободных кварталов на дома и переулки
 * 6) Поля, интерьеры, мебель и уличный декор!
 */
export function generateCity(rawConfig: CityConfig): CityData {
  if (rawConfig.layout === 'village_bl') {
    return generateVillageCity(rawConfig);
  }

  const baseConfig: CityConfig = {
    ...rawConfig,
    hasWalls: rawConfig.wallType !== 'none',
    hasInnerWall: rawConfig.innerWallType !== 'none',
    hasCitadel: rawConfig.citadelCount > 0 && rawConfig.enabledBuildings.castle,
  };
  const rootRng = new RNG(baseConfig.seed);

  // --- ЭТАП 1: РЕЛЬЕФ, СТЕНЫ И ВСЯ ВОДА (МОРЕ, РЕКА, ПОРТ, РОВ) ---
  const heightMap = generateHeightMap(baseConfig, rootRng.fork(55));

  // === ЧИСТЫЙ РЕЖИМ «ТОЛЬКО РЕЛЬЕФ И РЕКИ» (`riversOnlyMode === true`):
  // Ноль стен, ноль рвов, ноль дорог, ноль площадей, ноль домов и декора —
  // ТОЛЬКО живой рельеф долины, изолинии и чистая река (с островами, косами, притоком или старицами)!
  if (baseConfig.riversOnlyMode) {
    const pureConfig: CityConfig = {
      ...baseConfig,
      hasWalls: false,
      wallType: 'none',
      hasInnerWall: false,
      innerWallType: 'none',
      moatType: 'none',
      outerDefense: 'none',
      hasCitadel: false,
      citadelCount: 0,
      riverMode:
        baseConfig.riverMode === 'none' && baseConfig.seaSide === 'none'
          ? 'through'
          : baseConfig.riverMode,
    };

    // Море в режиме «Рельеф, море и реки» работает 100% полноценно (без бетонного порта — чистый природный берег!)
    const W = pureConfig.gridWidth;
    const H = pureConfig.gridHeight;
    const coastFrame: Polygon = [
      { x: W * 0.16, y: H * 0.16 },
      { x: W * 0.84, y: H * 0.16 },
      { x: W * 0.84, y: H * 0.84 },
      { x: W * 0.16, y: H * 0.84 },
    ];
    const sea = generateSea(pureConfig, coastFrame, rootRng.fork(131));
    if (sea) {
      // В чисто природном режиме убираем искусственную бетонную плиту порта (остаются природные пляжи и волны!)
      sea.quayPoly = [];
      sea.harborZonePoly = [];
    }

    const river = generateRiver(
      pureConfig,
      [],
      [],
      [],
      'none',
      sea,
      [],
      rootRng.fork(151)
    );
    carveRiverValleyIntoHeightMap(heightMap, river, sea);
    const { unifiedWater, unifiedWaterBanks } = buildUnifiedWaterPolys([], 'none', river, sea);
    const landscapeProps = generateNaturalLandscapeProps(
      pureConfig,
      river,
      sea,
      heightMap,
      rootRng.fork(171)
    );

    return {
      config: pureConfig,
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
      riverBridges: [],
      portBridges: [],
      citadel: null,
      citadels: [],
      fields: [],
      plazas: [],
      roadNodes: [],
      roads: [],
      suburbRoads: [],
      pavedSurface: [],
      alleyPaving: [],
      districts: [],
      blocks: [],
      buildings: [],
      streetProps: landscapeProps,
    };
  }

  const walls = generateWalls(baseConfig, rootRng.fork(101));

  const config: CityConfig = {
    ...baseConfig,
    moatType: walls.effectiveMoatType,
  };

  const sea = generateSea(config, walls.wallOuterPoly, rootRng.fork(131));
  const river = generateRiver(
    config,
    walls.wallOutline,
    walls.wallInnerPoly,
    walls.moatPoly,
    walls.effectiveMoatType,
    sea,
    walls.gates,
    rootRng.fork(151)
  );
  relocateGatesAwayFromRiver(walls, river, sea, config);
  populateSeaHarbor(sea, river, config, rootRng.fork(161));
  carveRiverValleyIntoHeightMap(heightMap, river, sea);

  const { unifiedWater, unifiedWaterBanks } = buildUnifiedWaterPolys(
    walls.moatPoly,
    walls.effectiveMoatType,
    river,
    sea
  );

  // --- ЭТАП 2: ГЛАВНАЯ ПЛОЩАДЬ -> ЕДИНАЯ ДОРОЖНАЯ СЕТЬ С МОСТАМИ -> ВТОРИЧНЫЕ ПЛОЩАДИ НА РЕАЛЬНЫХ ПЕРЕКРЁСТКАХ! ---
  const mainPlazas = generatePlazas(
    config,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    river,
    sea,
    rootRng.fork(202)
  );

  const initialRoadRes = generateRoads(
    config,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    mainPlazas,
    river,
    sea,
    [],
    heightMap,
    rootRng.fork(303)
  );

  // Вторичные площади формируются СТРОГО поверх реальных перекрёстков (>= 3 улиц),
  // соединённых с Главной площадью по тракту (0 «чупа-чупсов»!)
  const plazas = promoteSecondaryPlazasFromRoads(
    config,
    mainPlazas,
    initialRoadRes.roads,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    river,
    sea,
    rootRng.fork(209)
  );

  // Обновляем pavedSurface с учётом вторичных площадей на перекрёстках
  if (plazas.length > mainPlazas.length) {
    initialRoadRes.pavedSurface = unionPolysWithHoles([
      ...plazas.map((p) => p.polygon),
      ...initialRoadRes.roads.filter((r) => r.tier !== 'dirt').map((r) => r.polygon),
    ]);
  }

  // === РЕЖИМ ПЛАНИРОВКИ УЛИЦ И РАЙОНОВ (`streetsOnlyMode === true`):
  // Показываем ТОЛЬКО рельеф, воду (река/море/ров), стены (если включены), площади,
  // единую дорожную сеть с мостами, чистые кварталы (`blocks`) и районы (`districts`) — БЕЗ домов, замков и декора!
  if (config.streetsOnlyMode) {
    const districts = generateDistricts(
      config,
      walls.wallInnerPoly,
      plazas,
      walls.gates,
      rootRng.fork(255),
      sea,
      [],
      river
    );
    computeHarborSubDistrictZones(
      districts,
      sea,
      river,
      walls.wallOuterPoly,
      walls.moatPoly,
      walls.effectiveMoatType,
      config
    );

    const isUnwalled = !config.hasWalls || config.wallType === 'none';
    const innerBase = offsetPoly(walls.wallInnerPoly, isUnwalled ? 0.5 : 1.0);
    const buildableBase = innerBase.length >= 3 ? innerBase : walls.wallInnerPoly;

    const blockClips: Polygon[] = [
      ...plazas.map((p) => offsetPoly(p.polygon, -0.35)).filter((p) => p.length >= 3),
      ...initialRoadRes.roads
        .filter((r) => r.polygon.length >= 3)
        .map((r) => offsetPoly(r.polygon, -0.3))
        .filter((p) => p.length >= 3),
      ...(river ? [...river.waterPolys, ...river.bankPolys] : []),
      ...(sea ? [sea.waterPoly, sea.beachPoly] : []),
    ];

    const rawBlocks = diffPolys([buildableBase], blockClips);
    const blocks: CityBlock[] = [];
    for (let i = 0; i < rawBlocks.length; i++) {
      const bp = simplifyPoly(rawBlocks[i], 0.16);
      if (bp.length < 3 || polyArea(bp) < 16) continue;
      const d = assignDistrict(polyCentroid(bp), districts, sea, walls.innerWall, river);
      blocks.push({
        id: `plan_blk_${i}`,
        districtId: d.id,
        polygon: bp,
        courtyardPoly: [],
        paths: [],
        fences: [],
        gardenBeds: [],
      });
    }

    finalizeDistrictBounds(districts, blocks, []);
    const planBridges = [...walls.moatBridges, ...initialRoadRes.riverBridges, ...initialRoadRes.portBridges];
    alignInnerWallGatesToRoads(walls.innerWall, initialRoadRes.roads, config, walls.moatPoly, walls.moatBridges, river, sea, planBridges);
    alignOuterDefenseToRoadsAndWater(walls.outerDefense, initialRoadRes.roads, river, sea, config, planBridges);

    return {
      config,
      heightMap,
      wallOutline: walls.wallOutline,
      wallInnerPoly: walls.wallInnerPoly,
      wallOuterPoly: walls.wallOuterPoly,
      towers: walls.towers,
      bastions: walls.bastions,
      gates: walls.gates,
      moatPoly: walls.moatPoly,
      moatBridges: walls.moatBridges,
      unifiedWater,
      unifiedWaterBanks,
      innerWall: walls.innerWall,
      outerDefense: walls.outerDefense,
      sea,
      river,
      riverBridges: initialRoadRes.riverBridges,
      portBridges: initialRoadRes.portBridges,
      citadel: null,
      citadels: [],
      fields: [],
      plazas,
      roadNodes: initialRoadRes.roadNodes,
      roads: initialRoadRes.roads,
      suburbRoads: [],
      pavedSurface: initialRoadRes.pavedSurface,
      alleyPaving: [],
      districts,
      blocks,
      buildings: [],
      streetProps: [],
    };
  }

  // --- ЭТАП 3: ЦИТАДЕЛИ (РАЗМЕЩАЮТСЯ В ЧИСТЫХ КВАРТАЛАХ МЕЖДУ ГЛАВНЫМИ ДОРОГАМИ!) ---
  const citadels = generateCitadels(
    config,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    plazas,
    river,
    sea,
    heightMap,
    rootRng.fork(181),
    initialRoadRes.roads
  );

  // Вырезаем мелкие улицы, попавшие под стены замков, и подключаем ворота замков к дорожной сети
  const roadRes = finalizeRoadsAfterCitadels(
    initialRoadRes,
    citadels,
    walls.wallInnerPoly,
    plazas,
    river,
    sea,
    config
  );

  // --- ЭТАП 4: РАЙОНЫ ГОРОДА (ПО РЕАЛЬНОЙ ВОДЕ, СТЕНАМ, ПЛОЩАДЯМ И ЦИТАДЕЛЯМ) ---
  const districts = generateDistricts(
    config,
    walls.wallInnerPoly,
    plazas,
    walls.gates,
    rootRng.fork(255),
    sea,
    citadels,
    river
  );
  computeHarborSubDistrictZones(
    districts,
    sea,
    river,
    walls.wallOuterPoly,
    walls.moatPoly,
    walls.effectiveMoatType,
    config
  );

  // Заполняем кликабельные паспорта для каждой верфи / сухого дока (v33)
  if (sea && sea.dryDocks && sea.dryDocks.length > 0) {
    const dockRng = rootRng.fork(771);
    const shipNames = [
      'Торговый когг «Морская Чайка»',
      'Королевская каравелла «Альбатрос»',
      'Военная галера «Гроза Рифов»',
      'Купеческий неф «Золотой Якорь»',
      'Быстроходный бриг «Северный Ветер»',
    ];
    const stages = [
      'Сборка дубового набора и шпангоутов',
      'Обшивка бортов и конопатка смолой',
      'Установка палубных бимсов и мачтовых степсов',
    ];
    sea.dryDocks.forEach((dd, idx) => {
      const subD = findHarborSubDistrict(dd.pos, districts);
      dd.id = `drydock_${idx + 1}`;
      dd.code = `${subD?.code ?? 'ВФ'}-С${idx + 1}`;
      dd.title = idx === 0 ? 'Большой сухой док-эллинг' : `Малый стапель верфи №${idx + 1}`;
      dd.shipName = dockRng.pick(shipNames);
      dd.stage = dockRng.pick(stages);
      dd.districtId = subD?.id;
    });
  }

  // --- ЭТАП 5: ЗНАКОВЫЕ ЗДАНИЯ В РАЙОНАХ -> И ТОЛЬКО ПОТОМ НАРЕЗКА СВОБОДНЫХ ЗОН НА ДОМА И ПЕРЕУЛКИ ---
  const lotsRes = generateLots(
    config,
    walls.wallInnerPoly,
    walls.wallOuterPoly,
    walls.towers,
    walls.gates,
    walls.moatPoly,
    unifiedWater,
    walls.innerWall,
    walls.outerDefense,
    plazas,
    roadRes.roads,
    roadRes.junctionDisks,
    river,
    sea,
    citadels,
    districts,
    rootRng.fork(404),
    [...roadRes.riverBridges, ...walls.moatBridges, ...roadRes.portBridges]
  );

  const finalRoads = lotsRes.keptRoads;
  const finalPavedSurface = unionPolysWithHoles([
    ...plazas.map((p) => p.polygon),
    ...finalRoads.filter((r) => r.tier !== 'dirt').map((r) => r.polygon),
  ]);

  const cityAllBridges = [...walls.moatBridges, ...roadRes.riverBridges, ...roadRes.portBridges];
  alignInnerWallGatesToRoads(walls.innerWall, finalRoads, config, walls.moatPoly, walls.moatBridges, river, sea, cityAllBridges);
  alignOuterDefenseToRoadsAndWater(walls.outerDefense, finalRoads, river, sea, config, cityAllBridges);

  // --- ЭТАП 6: ПОЛЯ, ИНТЕРЬЕРЫ, МЕБЕЛЬ И УЛИЧНЫЙ ДЕКОР ---
  const fields = generateFields(
    config,
    walls.wallOuterPoly,
    walls.moatPoly,
    walls.outerDefense,
    sea,
    river,
    finalRoads,
    lotsRes.suburbRoads,
    lotsRes.outsideBuildingPolys,
    rootRng.fork(455)
  );

  const districtMap = new Map<string, District>(districts.map((d) => [d.id, d]));
  const locationCounters = new Map<string, number>();

  const interiorsRng = rootRng.fork(505);
  const propsRng = rootRng.fork(606);
  const lotBounds = lotsRes.lots.map((l) => polyBounds(l.footprint));

  const buildings: Building[] = lotsRes.lots.map((lot, idx) => {
    const distObj = districtMap.get(lot.districtId) ?? districts[0];
    const nextNum = (locationCounters.get(distObj.id) ?? 0) + 1;
    locationCounters.set(distObj.id, nextNum);

    const b1 = lotBounds[idx];
    const neighbors = [];
    for (let j = 0; j < lotsRes.lots.length; j++) {
      if (j === idx) continue;
      const b2 = lotBounds[j];
      if (
        b1.maxX + 2.0 < b2.minX ||
        b1.minX - 2.0 > b2.maxX ||
        b1.maxY + 2.0 < b2.minY ||
        b1.minY - 2.0 > b2.maxY
      ) {
        continue;
      }
      neighbors.push(lotsRes.lots[j].footprint);
    }

    const building = generateBuildingInterior(
      `b_${idx}`,
      lot,
      neighbors,
      distObj,
      nextNum,
      config,
      interiorsRng.fork(idx + 17)
    );
    populateBuildingProps(building, config, propsRng.fork(idx + 97));
    return building;
  });

  // Донжоны и флигели ВСЕХ цитаделей
  citadels.forEach((cit, cIdx) => {
    const citDist = assignDistrict(cit.center, districts, sea, walls.innerWall, river);
    const eraRoofColor =
      cit.era === 'gothic'
        ? '#2e3545'
        : cit.era === 'late_medieval'
          ? '#364d6b'
          : cit.era === 'romanesque'
            ? '#7c766b'
            : cIdx === 0
              ? '#485466'
              : '#594b42';

    const keepLot: BuildingLot = {
      footprint: cit.keepFootprint,
      frontEdge: cit.keepFrontEdge,
      rotation: cit.keepRotation,
      type: 'castle',
      residentialTier: 'noble',
      wallStyle: 'stone',
      roofColor: eraRoofColor,
      districtId: citDist.id,
      blockId: `citadel_keep_${cIdx}`,
      isLandmark: true,
      authoredRooms: cit.keepRooms,
    };
    const keep = generateBuildingInterior(
      `b_citadel_keep_${cIdx}`,
      keepLot,
      [],
      citDist,
      cIdx + 1,
      config,
      interiorsRng.fork(9001 + cIdx * 100)
    );
    keep.castleEra = cit.era ?? 'medieval';
    populateBuildingProps(keep, config, propsRng.fork(9007 + cIdx * 100));
    buildings.push(keep);

    cit.wings.forEach((wing, wIdx) => {
      const wingLot: BuildingLot = {
        footprint: wing.footprint,
        frontEdge: wing.frontEdge,
        rotation: 0,
        type: 'barracks',
        wallStyle: 'stone',
        roofColor: '#4f5d70',
        districtId: citDist.id,
        blockId: `citadel_wing_${cIdx}_${wIdx}`,
        isLandmark: true,
        authoredRooms: wing.authoredRooms,
      };
      const wingB = generateBuildingInterior(
        `b_citadel_wing_${cIdx}_${wIdx}`,
        wingLot,
        [cit.keepFootprint],
        citDist,
        cIdx * 10 + wIdx + 2,
        config,
        interiorsRng.fork(9100 + cIdx * 100 + wIdx)
      );
      populateBuildingProps(wingB, config, propsRng.fork(9200 + cIdx * 100 + wIdx));
      buildings.push(wingB);
    });
  });

  // --- УНИКАЛЬНОЕ ВХОДИМОЕ ЗНАКОВОЕ ЗДАНИЕ: БОЛЬШОЙ МАЯК ГАВАНИ (v32) ---
  if (sea && config.hasLighthouse !== false && sea.harborBeacons.length > 0) {
    const beacon = sea.harborBeacons[0];
    const r = Math.max(4.2, beacon.radius);
    const c = beacon.center;
    const beamAngle =
      sea.side === 'south'
        ? Math.PI * 0.5
        : sea.side === 'north'
          ? -Math.PI * 0.5
          : sea.side === 'east'
            ? 0
            : Math.PI;
    // Входная дверь Маяка смотрит ровно НАЗАД по каменному брусчатому молу (в сторону порта!)
    const landAngle = beamAngle + Math.PI;

    // 8-гранный крупный каменный контур башни Маяка (одна из граней ровно перпендикулярна каменному пирсу!)
    const octPts: { x: number; y: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const a = landAngle - Math.PI / 8 + (i / 8) * Math.PI * 2;
      octPts.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
    }
    const lhFootprint = ensurePositiveWinding(octPts);
    // Находим грань, смотрящую к каменному пирсу (ближайшую к `c + landDir * r`)
    const landProbe = { x: c.x + Math.cos(landAngle) * r, y: c.y + Math.sin(landAngle) * r };
    let frontA = lhFootprint[0];
    let frontB = lhFootprint[1];
    let bestFD = Infinity;
    for (let i = 0; i < lhFootprint.length; i++) {
      const a = lhFootprint[i];
      const b = lhFootprint[(i + 1) % lhFootprint.length];
      const d = dist(mid(a, b), landProbe);
      if (d < bestFD) {
        bestFD = d;
        frontA = a;
        frontB = b;
      }
    }

    const harborDistObj =
      findHarborSubDistrict(c, districts) ??
      districts.find((d) => d.type === 'harbor') ??
      districts[0];
    const lhLot: BuildingLot = {
      footprint: lhFootprint,
      frontEdge: [frontA, frontB],
      rotation: landAngle + Math.PI * 0.5,
      type: 'barracks',
      residentialTier: 'common',
      wallStyle: 'stone',
      roofColor: '#9e342d',
      districtId: harborDistObj.id,
      blockId: 'harbor_lighthouse',
      isLandmark: true,
      authoredRooms: [
        {
          role: 'rotunda',
          polygon: lhFootprint,
          floorMaterial: 'stone_tile',
        },
      ],
    };

    const lhBuilding = generateBuildingInterior(
      'b_harbor_lighthouse',
      lhLot,
      [],
      harborDistObj,
      99,
      config,
      interiorsRng.fork(9551)
    );
    lhBuilding.isLighthouse = true;
    lhBuilding.lighthouseBeamAngle = beamAngle;
    lhBuilding.location = {
      ...lhBuilding.location,
      code: `${harborDistObj.code}-М`,
      title: 'Большой Маяк Гавани',
      districtId: harborDistObj.id,
    };
    populateBuildingProps(lhBuilding, config, propsRng.fork(9557));
    buildings.push(lhBuilding);
  }

  // --- ЭТАП 6.4 (v61): МНОГОЭТАЖНОСТЬ (ПОДВАЛ / 1 / 2 / 3 ЭТАЖИ) И ВИНТОВЫЕ ЛЕСТНИЦЫ В БАШНЯХ! ---
  for (let bi = 0; bi < buildings.length; bi++) {
    enrichBuildingMultiFloors(buildings[bi], config, propsRng.fork(61000 + bi * 31));
  }

  finalizeDistrictBounds(districts, lotsRes.blocks, buildings);

  // --- ЭТАП 6.5 (v33): ГАРАНТИРОВАННЫЕ КАМЕННЫЕ ДОРОЖКИ ПРЯМО КО ВХОДУ КАЖДОГО ГОРОДСКОГО ДОМА! ---
  const doorWalkwayPolys: Polygon[] = [];
  const steppingPaths: { x: number; y: number }[][] = [];
  // Для дорожек к дверям городских домов берём СТРОГО внутригородские каменные улицы (не загородные за стеной!)
  const pavedUrbanRoads = finalRoads.filter(
    (r) =>
      r.tier !== 'dirt' &&
      !r.id.startsWith('r_port_') &&
      r.points.length >= 2 &&
      r.points.some((p) => pointInPoly(p, walls.wallInnerPoly))
  );
  const mergedAlleyOutersPre: Polygon[] = lotsRes.alleyPaving
    .map((pwh) => pwh.outer)
    .filter((p) => p.length >= 3);

  const segmentHitsOtherBuilding = (a: { x: number; y: number }, b: { x: number; y: number }, ownId: string): boolean => {
    const steps = Math.max(3, Math.ceil(dist(a, b) / 0.85));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      for (const ob of buildings) {
        if (ob.id === ownId) continue;
        if (pointInPoly(p, ob.footprint)) return true;
      }
    }
    return false;
  };

  const pushWalkRibbon = (a: { x: number; y: number }, b: { x: number; y: number }, halfW: number) => {
    const v = sub(b, a);
    const l = Math.hypot(v.x, v.y);
    if (l < 0.15) return;
    const d = norm(v);
    const s = perp(d);
    const midP = mid(a, b);
    const st = add(a, scale(d, -0.35));
    let en = add(b, scale(d, 0.45));
    // Не даём дорожке вылезать за дорожное полотно в песчаный берег или воду реки (v47)!
    if (
      river &&
      (river.waterPolys.some((wp) => pointInPoly(en, wp)) ||
        river.bankPolys.some((bp) => pointInPoly(en, bp)))
    ) {
      en = b;
    }
    if (!pointInPoly(midP, walls.wallInnerPoly)) return;
    if (citadels.some((c) => pointInPoly(midP, c.outerPoly) || pointInPoly(en, c.outerPoly))) return;
    if (
      river &&
      (river.waterPolys.some((wp) => pointInPoly(midP, wp) || pointInPoly(en, wp)) ||
        river.bankPolys.some((bp) => pointInPoly(midP, bp) || pointInPoly(en, bp)))
    ) {
      return;
    }
    if (sea && (pointInPoly(midP, sea.waterPoly) || pointInPoly(en, sea.waterPoly))) return;
    doorWalkwayPolys.push(
      ensurePositiveWinding([
        add(st, scale(s, -halfW)),
        add(st, scale(s, halfW)),
        add(en, scale(s, halfW)),
        add(en, scale(s, -halfW)),
      ])
    );
  };

  for (const b of buildings) {
    if (b.type === 'castle' || b.isLighthouse) continue;
    const bCen = polyCentroid(b.footprint);
    const inCity = pointInPoly(bCen, walls.wallInnerPoly);
    if (!inCity) continue; // В порту дома стоят на сплошной каменной платформе, в пригороде — грунтовые дороги

    const entranceDoors = (b.floors[0]?.doors ?? []).filter((d) => d.isEntrance);
    const doorTargets: { a: { x: number; y: number }; b: { x: number; y: number } }[] =
      entranceDoors.length > 0
        ? entranceDoors
        : [{ a: b.frontEdge[0], b: b.frontEdge[1] }];

    for (const d of doorTargets) {
      const dm = mid(d.a, d.b);
      const dVec = sub(d.b, d.a);
      const dLen = Math.hypot(dVec.x, dVec.y);
      if (dLen < 0.4) continue;
      const dTang = norm(dVec);
      let outN = perp(dTang);
      if (dot(outN, sub(dm, bCen)) < 0) outN = scale(outN, -1);

      const halfW = b.isLandmark
        ? clamp(dLen * 0.68, 0.92, 1.45)
        : clamp(dLen * 0.58, 0.65, 0.88);

      // 1) ЧИСТЫЕ ПОРОГИ И САДОВЫЕ ТРОПКИ К ДОМАМ (v59):
      //    - Вход прямо на красной линии улицы (<= 2.7 кл.) -> аккуратное каменное крыльцо к бордюру.
      //    - Дом глубже во дворе (2.7 .. 16 кл.) -> изящная тропинка из каменных плит-шагов (`steppingPaths`)
      //      к ближайшей улице, площади или парковой аллее (0 тупиковых «языков» улицы к одной двери!).
      let bestTarget: { x: number; y: number } | null = null;
      let bestDist = 16.0;
      let bestEdgeDist = 16.0;

      for (const r of pavedUrbanRoads) {
        const hit = nearestOnPolyline(dm, r.points);
        const edgeDist = Math.max(0, hit.dist - r.width * 0.46);
        if (edgeDist >= bestEdgeDist) continue;
        const toHit = sub(hit.point, dm);
        const toLen = Math.hypot(toHit.x, toHit.y);
        if (toLen > 0.25 && dot(norm(toHit), outN) < 0.08) continue;
        if (segmentHitsOtherBuilding(dm, hit.point, b.id)) continue;
        bestEdgeDist = edgeDist;
        bestDist = toLen;
        bestTarget = hit.point;
      }

      for (const pl of plazas) {
        const toPl = sub(pl.center, dm);
        const plLen = Math.hypot(toPl.x, toPl.y);
        const plDist = Math.max(0, plLen - pl.radius * 0.88);
        if (plDist < bestEdgeDist && dot(norm(toPl), outN) >= 0.08 && !segmentHitsOtherBuilding(dm, pl.center, b.id)) {
          bestEdgeDist = plDist;
          bestDist = plLen;
          bestTarget = add(pl.center, scale(norm(sub(dm, pl.center)), pl.radius * 0.86));
        }
      }

      if (bestTarget && bestEdgeDist <= 2.7) {
        if (bestEdgeDist > 0.05) {
          const curbHalfW = b.isLandmark
            ? Math.max(halfW, Math.min(dist(b.frontEdge[0], b.frontEdge[1]) * 0.3, 1.55))
            : clamp(dLen * 0.62, 0.62, 0.88);
          pushWalkRibbon(dm, bestTarget, curbHalfW);
        }
        continue;
      }

      if (!config.urbanizedPaving) {
        const stepOut = add(dm, scale(outN, 1.05));
        let gardenEnd: { x: number; y: number } | null = bestTarget;
        let gardenD = bestDist;

        for (const blk of lotsRes.blocks) {
          if (!blk.isPark || blk.paths.length === 0) continue;
          if (!pointInPoly(bCen, blk.polygon)) continue;
          for (const [pa, pb] of blk.paths) {
            const mP = mid(pa, pb);
            const dP = dist(stepOut, mP);
            if (dP < gardenD && !segmentHitsOtherBuilding(stepOut, mP, b.id)) {
              gardenD = dP;
              gardenEnd = mP;
            }
          }
        }

        if (!gardenEnd) {
          let bestRoad: { x: number; y: number } | null = null;
          let bestRoadD = 14.0;
          for (const r of pavedUrbanRoads) {
            const hit = nearestOnPolyline(stepOut, r.points);
            if (hit.dist < bestRoadD && pointInPoly(hit.point, walls.wallInnerPoly)) {
              bestRoadD = hit.dist;
              bestRoad = hit.point;
            }
          }
          if (bestRoad) {
            if (!segmentHitsOtherBuilding(stepOut, bestRoad, b.id)) {
              steppingPaths.push([dm, stepOut, bestRoad]);
            } else {
              const toT = sub(bestRoad, stepOut);
              const cA = add(stepOut, scale(dTang, dot(toT, dTang)));
              const cB = add(stepOut, scale(outN, dot(toT, outN)));
              if (!segmentHitsOtherBuilding(stepOut, cA, b.id) && !segmentHitsOtherBuilding(cA, bestRoad, b.id)) {
                steppingPaths.push([dm, stepOut, cA, bestRoad]);
              } else if (!segmentHitsOtherBuilding(stepOut, cB, b.id) && !segmentHitsOtherBuilding(cB, bestRoad, b.id)) {
                steppingPaths.push([dm, stepOut, cB, bestRoad]);
              }
            }
          }
        } else if (gardenD > 0.8 && gardenD <= 14.5) {
          const toE = sub(gardenEnd, dm);
          const sideN = perp(norm(toE));
          const midPt = add(mid(dm, gardenEnd), scale(sideN, Math.min(0.65, gardenD * 0.08)));
          const safeMid =
            !segmentHitsOtherBuilding(dm, midPt, b.id) && !segmentHitsOtherBuilding(midPt, gardenEnd, b.id)
              ? midPt
              : mid(dm, gardenEnd);
          steppingPaths.push([dm, safeMid, gardenEnd]);
        }
      }
    }
  }

  void mergedAlleyOutersPre;

  // Объединяем В ОДИН МОНОЛИТНЫЙ ПОЛИГОН: площади + улицы + переулки + дорожки к дверям + каменные террасы открытых замков!
  // -> 0 швов и 0 разрывов между брусчаткой замка, улиц, переулков и подходов к домам!
  const unwalledStoneTerraces: Polygon[] = citadels
    .filter((c) => c.hasWalls === false && c.era !== 'late_medieval' && c.era !== 'gothic' && c.innerPoly.length >= 3)
    .map((c) => c.innerPoly);

  // v43: lotsRes.alleyPaving вплавляется целиком через unionPWHWithPolys (с сохранением всех зелёных двориков-дыр!)

  // ВПЛАВЛЯЕМ ОГРОМНУЮ КАМЕННУЮ ПЛАТФОРМУ ПОРТА (`sea.quayPoly`) НАПРЯМУЮ В `unifiedPavedSurface` (v31):
  // - Вырезаем устье реки, чаши сухих доков, ров и (если есть стены) контур городских стен;
  // - БЕЗ РВА платформа вплотную сливается со стенами и дорогами города в ОДНУ единую неразрывную брусчатку!
  // Удаляем пустые узкие 0-домовые полосы травы на кромке между городом и портом (v36):
  // в открытом городе без стен и без рва там должна быть единая брусчатка, примыкающая к улице города!
  const isUnwalledNoMoat =
    (!config.hasWalls || config.wallType === 'none') && walls.effectiveMoatType === 'none';

  const blockHasBuilding = (blk: CityBlock): boolean => {
    for (const b of buildings) {
      if (pointInPoly(polyCentroid(b.footprint), blk.polygon)) return true;
    }
    return false;
  };

  if (sea && isUnwalledNoMoat) {
    const seaExpand = offsetPoly(sea.quayPoly, -4.5);
    const portTouchPoly = seaExpand.length >= 3 ? seaExpand : sea.quayPoly;
    lotsRes.blocks = lotsRes.blocks.filter((blk) => {
      if (blockHasBuilding(blk)) return true;
      // Пустой 0-домовый квартал, лежащий прямо на стыке с портом -> убираем, чтобы он не резал зелёную траншею!
      const c = polyCentroid(blk.polygon);
      if (pointInPoly(c, portTouchPoly) || pointInPoly(c, sea.harborZonePoly)) {
        return false;
      }
      return true;
    });
  }

  // Каменная платформа порта аккуратно ПРИМЫКАЕТ к нижней улице города (0 зелёных полос без домов!):
  let harborPlatformPieces: Polygon[] = [];
  if (sea && sea.quayPoly.length >= 3) {
    // Без стен и без рва чуть расширяем платформу в сторону города, чтобы она 100% дотянулась до нижней улицы города,
    // а затем чисто вырезаем ТОЛЬКО реально застроенные кварталы и глубокое ядро города!
    const baseQuayForUnion =
      isUnwalledNoMoat && offsetPoly(sea.quayPoly, -4.2).length >= 3
        ? offsetPoly(sea.quayPoly, -4.2)
        : sea.quayPoly;

    const quayClips: Polygon[] = [
      ...(river
        ? river.waterPolys.map((wp) => {
            const exp = offsetPoly(wp, -0.45);
            return exp.length >= 3 ? exp : wp;
          })
        : []),
      ...(sea.dryDocks ?? []).map((dd) => dd.basinPoly),
      ...(walls.effectiveMoatType !== 'none'
        ? walls.moatPoly.map((mp) => {
            const exp = offsetPoly(mp.outer, -0.75);
            return exp.length >= 3 ? exp : mp.outer;
          })
        : []),
      ...(walls.wallOuterPoly.length >= 3
        ? !isUnwalledNoMoat
          ? [walls.wallOuterPoly]
          : [
              // Подрезаем ТОЛЬКО по глубокому ядру города (+9.5 кл.) и реальным жилым кварталам с домами
              // — пустая 2-клеточная полоса между городом и портом полностью заливается единой брусчаткой!
              ...(offsetPoly(walls.wallInnerPoly, 9.5).length >= 3
                ? [offsetPoly(walls.wallInnerPoly, 9.5)]
                : []),
              ...lotsRes.blocks
                .filter((blk) => blockHasBuilding(blk))
                .map((blk) => blk.polygon)
                .filter((p) => p.length >= 3),
              ...buildings
                .filter((b) => pointInPoly(polyCentroid(b.footprint), walls.wallInnerPoly))
                .map((b) => {
                  const ex = offsetPoly(b.footprint, -0.5);
                  return ex.length >= 3 ? ex : b.footprint;
                }),
            ]
        : []),
    ];
    harborPlatformPieces = (
      quayClips.length > 0 ? diffPolys([baseQuayForUnion], quayClips) : [baseQuayForUnion]
    ).filter((p) => p.length >= 3 && polyArea(p) >= 8.0);
  }

  const bridgeheadAprons: Polygon[] = [];
  for (const br of roadRes.riverBridges) {
    const bDir = { x: Math.cos(br.angle), y: Math.sin(br.angle) };
    const bSide = { x: -bDir.y, y: bDir.x };
    const hw = br.width * 0.68;
    for (const sgn of [-1, 1]) {
      const landPt = add(br.center, scale(bDir, sgn * (br.length * 0.5 - 0.3)));
      const outPt = add(landPt, scale(bDir, sgn * 2.4));
      if (!pointInPoly(outPt, walls.wallInnerPoly)) continue;
      if (river && river.waterPolys.some((wp) => pointInPoly(outPt, wp))) continue;
      if (citadels.some((c) => pointInPoly(outPt, c.outerPoly))) continue;
      bridgeheadAprons.push(
        ensurePositiveWinding([
          add(landPt, scale(bSide, -hw)),
          add(landPt, scale(bSide, hw)),
          add(outPt, scale(bSide, hw * 1.15)),
          add(outPt, scale(bSide, -hw * 1.15)),
        ])
      );
    }
  }

  // В режиме «Город полностью в плитке» (`urbanizedPaving === true`) заливаем 100% территории
  // внутри `wallInnerPoly` от стены до стены сплошной брусчаткой (v58 — 0 случайных зелёных каёмок у стен и башен!),
  // вырезая только воду/реку, дворы цитаделей и явно включённые парки (`cityParksMode`) / сады особняков (`privateGardensMode`)!
  let fullCityStoneBase: Polygon[] = [];
  if (config.urbanizedPaving && walls.wallInnerPoly.length >= 3) {
    const stoneFillIn = offsetPoly(walls.wallInnerPoly, -0.35);
    const cityStoneDomain = stoneFillIn.length >= 3 ? stoneFillIn : walls.wallInnerPoly;
    const stoneCutouts: Polygon[] = [
      ...citadels.map((c) => c.outerPoly),
      ...(river ? [...river.waterPolys, ...river.bankPolys] : []),
      ...(sea ? [sea.waterPoly, sea.beachPoly] : []),
      ...(config.cityParksMode
        ? lotsRes.blocks.filter((b) => b.isPark && b.courtyardPoly.length >= 3).map((b) => b.courtyardPoly)
        : []),
      ...(config.privateGardensMode
        ? lotsRes.lots.filter((l) => l.yardPoly && l.yardPoly.length >= 3 && l.yardKind === 'garden').map((l) => l.yardPoly!)
        : []),
    ];
    fullCityStoneBase =
      stoneCutouts.length > 0 ? diffPolys([cityStoneDomain], stoneCutouts) : [cityStoneDomain];
  }

  let unifiedPavedSurface = unionPWHWithPolys(lotsRes.alleyPaving, [
    ...fullCityStoneBase,
    ...plazas.map((p) => p.polygon),
    ...finalRoads.filter((r) => r.tier !== 'dirt').map((r) => r.polygon),
    ...unwalledStoneTerraces,
    ...harborPlatformPieces,
    ...doorWalkwayPolys,
    ...bridgeheadAprons,
  ]);

  // Защищаем песчаный речной берег (`river.bankPolys`) от случайного наползания брусчатки,
  // оставляя открытыми только реальные пролёты мостов (v48)!
  if (river && river.bankPolys.length > 0 && unifiedPavedSurface.length > 0) {
    const activeBridges = [
      ...roadRes.riverBridges,
      ...(config.portBridgesEnabled !== false ? roadRes.portBridges : []),
    ];
    const bridgeKeepZones: Polygon[] = activeBridges.map((br) => {
      const bDir = { x: Math.cos(br.angle), y: Math.sin(br.angle) };
      const bSide = { x: -bDir.y, y: bDir.x };
      const hl = br.length * 0.5 + 1.8;
      const hw = br.width * 0.85 + 0.6;
      return ensurePositiveWinding([
        add(add(br.center, scale(bDir, -hl)), scale(bSide, -hw)),
        add(add(br.center, scale(bDir, hl)), scale(bSide, -hw)),
        add(add(br.center, scale(bDir, hl)), scale(bSide, hw)),
        add(add(br.center, scale(bDir, -hl)), scale(bSide, hw)),
      ]);
    });
    const bankCuts =
      bridgeKeepZones.length > 0
        ? diffPolys(river.bankPolys, bridgeKeepZones)
        : river.bankPolys;
    if (bankCuts.length > 0) {
      unifiedPavedSurface = subtractPolysFromPWH(unifiedPavedSurface, bankCuts);
    }
  }

  const effectivePavedSurface =
    unifiedPavedSurface.length > 0 ? unifiedPavedSurface : finalPavedSurface;

  // Убираем любые грядки огородов, если они попали на каменную плитку (v52 — 0 огородов на брусчатке!)
  const solidPavedCheck = effectivePavedSurface.map((pwh) => ({
    outer: pwh.outer,
    holes: pwh.holes.filter((h) => !isPavedGreenSliver(h, Boolean(config.urbanizedPaving))),
  }));
  const isPtOnStone = (pt: { x: number; y: number }): boolean =>
    solidPavedCheck.some((pwh) => pointInPolyWithHoles(pt, pwh));
  // Жёсткий пост-фильтр огородов (v57): НИ ОДНА грядка не может оказаться под домом или поверх камня!
  const buildingBoxesForBeds = buildings.map((b) => ({ fp: b.footprint, box: polyBounds(b.footprint) }));
  const bedHitsAnyBuilding = (bed: Polygon): boolean => {
    const bb = polyBounds(bed);
    const c = polyCentroid(bed);
    const samples = [c, ...bed];
    for (let i = 0; i < bed.length; i++) {
      samples.push(mid(bed[i], bed[(i + 1) % bed.length]));
    }
    for (const item of buildingBoxesForBeds) {
      if (
        bb.maxX < item.box.minX - 0.1 ||
        bb.minX > item.box.maxX + 0.1 ||
        bb.maxY < item.box.minY - 0.1 ||
        bb.minY > item.box.maxY + 0.1
      ) {
        continue;
      }
      if (samples.some((p) => pointInPoly(p, item.fp))) return true;
      if (item.fp.some((p) => pointInPoly(p, bed))) return true;
    }
    return false;
  };
  for (const blk of lotsRes.blocks) {
    if (blk.gardenBeds.length > 0) {
      blk.gardenBeds = blk.gardenBeds.filter((bed) => {
        const c = polyCentroid(bed);
        if (bedHitsAnyBuilding(bed)) return false;
        return !isPtOnStone(c) && bed.every((vp) => !isPtOnStone(vp));
      });
    }
  }

  const allBridges = [...walls.moatBridges, ...roadRes.riverBridges, ...roadRes.portBridges];
  if (river && river.rocks && allBridges.length > 0) {
    river.rocks = river.rocks.filter(
      (rk) => !allBridges.some((br) => dist(rk.pos, br.center) < Math.max(br.length, br.width) * 0.6 + 2.2)
    );
  }
  const streetProps = generateStreetProps(
    config,
    walls.wallOuterPoly,
    walls.towers,
    walls.innerWall,
    walls.outerDefense,
    plazas,
    finalRoads,
    lotsRes.suburbRoads,
    effectivePavedSurface,
    unifiedWater,
    walls.moatPoly,
    river,
    sea,
    allBridges,
    citadels,
    districts,
    fields,
    lotsRes.blocks,
    buildings,
    propsRng.fork(9991)
  );

  // --- ЭТАП 9 (v74): ГОРОДСКАЯ КАНАЛИЗАЦИЯ, ТАЙНЫЕ ХОДЫ И СКРЫТЫЕ ЛОКАЦИИ (по Справочнику!) ---
  const sewers = generateSewersAndSecrets(
    config,
    walls.wallInnerPoly,
    finalRoads,
    plazas,
    districts,
    buildings,
    river,
    sea,
    rootRng.fork(7401)
  );

  return {
    config,
    heightMap,
    wallOutline: walls.wallOutline,
    wallInnerPoly: walls.wallInnerPoly,
    wallOuterPoly: walls.wallOuterPoly,
    towers: walls.towers,
    bastions: walls.bastions,
    gates: walls.gates,
    moatPoly: walls.moatPoly,
    moatBridges: walls.moatBridges,
    unifiedWater,
    unifiedWaterBanks,
    innerWall: walls.innerWall,
    outerDefense: walls.outerDefense,
    sea,
    river,
    riverBridges: roadRes.riverBridges,
    portBridges: roadRes.portBridges,
    citadel: citadels[0] ?? null,
    citadels,
    fields,
    plazas,
    roadNodes: roadRes.roadNodes,
    roads: finalRoads,
    suburbRoads: lotsRes.suburbRoads,
    pavedSurface: effectivePavedSurface,
    alleyPaving: [],
    steppingPaths,
    districts,
    blocks: lotsRes.blocks,
    buildings,
    streetProps,
    sewers,
  };
}
