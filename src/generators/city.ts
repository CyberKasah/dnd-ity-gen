import { RNG } from '../core/rng';
import {
  diffPolys,
  offsetPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  simplifyPoly,
  unionPolysWithHoles,
} from '../core/poly';
import type { Building, CityBlock, CityConfig, CityData, District, Polygon } from '../types';
import { generateCitadels } from './citadel';
import { assignDistrict, finalizeDistrictBounds, generateDistricts } from './districts';
import {
  buildUnifiedWaterPolys,
  carveRiverValleyIntoHeightMap,
  generateFields,
  generateRiver,
  generateSea,
  populateSeaHarbor,
} from './environment';
import { generateBuildingInterior } from './interiors';
import { generateLots, type BuildingLot } from './lots';
import { generatePlazas, promoteSecondaryPlazasFromRoads } from './plazas';
import { generateStreetProps, populateBuildingProps } from './props';
import { finalizeRoadsAfterCitadels, generateRoads } from './roads';
import { generateNaturalLandscapeProps } from './river_field';
import { generateHeightMap } from './terrain_height';
import { generateVillageCity } from './village';
import { alignInnerWallGatesToRoads, alignOuterDefenseToRoadsAndWater, generateWalls } from './walls';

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
    alignInnerWallGatesToRoads(walls.innerWall, initialRoadRes.roads, config, walls.moatPoly, walls.moatBridges);
    alignOuterDefenseToRoadsAndWater(walls.outerDefense, initialRoadRes.roads, river, sea, config);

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
    rootRng.fork(404)
  );

  const finalRoads = lotsRes.keptRoads;
  const finalPavedSurface =
    finalRoads.length !== roadRes.roads.length
      ? unionPolysWithHoles([
          ...plazas.map((p) => p.polygon),
          ...finalRoads.filter((r) => r.tier !== 'dirt').map((r) => r.polygon),
        ])
      : roadRes.pavedSurface;

  alignInnerWallGatesToRoads(walls.innerWall, finalRoads, config, walls.moatPoly, walls.moatBridges);
  alignOuterDefenseToRoadsAndWater(walls.outerDefense, finalRoads, river, sea, config);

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
    const keepLot: BuildingLot = {
      footprint: cit.keepFootprint,
      frontEdge: cit.keepFrontEdge,
      rotation: cit.keepRotation,
      type: 'castle',
      residentialTier: 'noble',
      wallStyle: 'stone',
      roofColor: cIdx === 0 ? '#485466' : '#594b42',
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

  finalizeDistrictBounds(districts, lotsRes.blocks, buildings);

  const allBridges = [...walls.moatBridges, ...roadRes.riverBridges, ...roadRes.portBridges];
  const streetProps = generateStreetProps(
    config,
    walls.wallOuterPoly,
    walls.towers,
    walls.innerWall,
    walls.outerDefense,
    plazas,
    finalRoads,
    lotsRes.suburbRoads,
    finalPavedSurface,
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
    pavedSurface: finalPavedSurface,
    alleyPaving: lotsRes.alleyPaving,
    districts,
    blocks: lotsRes.blocks,
    buildings,
    streetProps,
  };
}
