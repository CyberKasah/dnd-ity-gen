import { RNG } from '../core/rng';
import type { Building, CityConfig, CityData, District } from '../types';
import { generateCitadels } from './citadel';
import { assignDistrict, generateDistricts } from './districts';
import {
  buildUnifiedWaterPolys,
  generateFields,
  generateRiver,
  generateSea,
} from './environment';
import { generateBuildingInterior } from './interiors';
import { generateLots, type BuildingLot } from './lots';
import { generatePlazas } from './plazas';
import { generateStreetProps, populateBuildingProps } from './props';
import { generateRoads } from './roads';
import { generateHeightMap } from './terrain_height';
import { alignInnerWallGatesToRoads, generateWalls } from './walls';

export function generateCity(rawConfig: CityConfig): CityData {
  const baseConfig: CityConfig = {
    ...rawConfig,
    hasWalls: rawConfig.wallType !== 'none',
    hasInnerWall: rawConfig.innerWallType !== 'none',
    hasCitadel: rawConfig.citadelCount > 0 && rawConfig.enabledBuildings.castle,
  };
  const rootRng = new RNG(baseConfig.seed);

  // 1. Карта высот и рельеф
  const heightMap = generateHeightMap(baseConfig, rootRng.fork(55));

  // 2. Основные стены, внутренний пояс, ров и передовая линия за рвом
  const walls = generateWalls(baseConfig, rootRng.fork(101));

  // Фиксируем гидрологически корректный тип рва (нет воды -> сухой, есть река/море -> водный)
  const config: CityConfig = {
    ...baseConfig,
    moatType: walls.effectiveMoatType,
  };

  // 3. Море и портовая гавань с пирсами и кораблями (если seaSide !== 'none')
  const sea = generateSea(config, walls.wallOuterPoly, rootRng.fork(131));

  // 4. Гладкая многорукавная река (0–6 компактных островов, 0–5 притоков, устье в море)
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

  // 5. Единое булево зеркало воды (море + река + каналы подпитки + водный ров МИНУС острова)
  const { unifiedWater, unifiedWaterBanks } = buildUnifiedWaterPolys(
    walls.moatPoly,
    walls.effectiveMoatType,
    river,
    sea
  );

  // 6. Сухие площади: главная площадь ставится в узле пересечения главных осей от ворот!
  const plazas = generatePlazas(
    config,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    river,
    sea,
    rootRng.fork(202)
  );

  // 7. 0, 1 или 2 замка РАЗНЫХ ФОРМ — в стороне от въездных коридоров ворот!
  const citadels = generateCitadels(
    config,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    plazas,
    river,
    sea,
    heightMap,
    rootRng.fork(181)
  );

  // 8. Районы города
  const districts = generateDistricts(
    config,
    walls.wallInnerPoly,
    plazas,
    walls.gates,
    rootRng.fork(255)
  );

  // 9. Осевая сеть улиц ("метод дебила": ворота -> главная площадь -> выбранный алгоритм по всему городу)
  const roadRes = generateRoads(
    config,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    plazas,
    river,
    sea,
    citadels,
    heightMap,
    rootRng.fork(303)
  );

  // Автоматически прорезаем ворота внутренней стены строго там, где её пересекают дороги!
  alignInnerWallGatesToRoads(walls.innerWall, roadRes.roads, config);

  // 10. Знаковые здания (с гарантированными особняками), фоновые дома и пригородные слободы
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

  // 11. Поля и сады за стенами (обходят море, реки, равелины, слободы и загородные усадьбы)
  const fields = generateFields(
    config,
    walls.wallOuterPoly,
    walls.moatPoly,
    walls.outerDefense,
    sea,
    river,
    roadRes.roads,
    lotsRes.suburbRoads,
    lotsRes.outsideBuildingPolys,
    rootRng.fork(455)
  );

  const districtMap = new Map<string, District>(districts.map((d) => [d.id, d]));
  const locationCounters = new Map<string, number>();

  const interiorsRng = rootRng.fork(505);
  const propsRng = rootRng.fork(606);

  const buildings: Building[] = lotsRes.lots.map((lot, idx) => {
    const distObj = districtMap.get(lot.districtId) ?? districts[0];
    const nextNum = (locationCounters.get(distObj.id) ?? 0) + 1;
    locationCounters.set(distObj.id, nextNum);

    const neighbors = lotsRes.lots
      .filter((other, j) => j !== idx && other.blockId === lot.blockId)
      .map((other) => other.footprint);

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

  // Донжоны и крылья ВСЕХ цитаделей (1 или 2 замка!)
  citadels.forEach((cit, cIdx) => {
    const citDist = assignDistrict(cit.center, districts);
    const keepLot: BuildingLot = {
      footprint: cit.keepFootprint,
      frontEdge: cit.keepFrontEdge,
      rotation: cit.keepRotation,
      type: 'castle',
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

  const allBridges = [...walls.moatBridges, ...roadRes.riverBridges];
  const streetProps = generateStreetProps(
    config,
    walls.wallOuterPoly,
    walls.towers,
    walls.innerWall,
    walls.outerDefense,
    plazas,
    roadRes.roads,
    lotsRes.suburbRoads,
    roadRes.pavedSurface,
    unifiedWater,
    walls.moatPoly,
    river,
    sea,
    allBridges,
    citadels,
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
    citadel: citadels[0] ?? null,
    citadels,
    fields,
    plazas,
    roadNodes: roadRes.roadNodes,
    roads: roadRes.roads,
    suburbRoads: lotsRes.suburbRoads,
    pavedSurface: roadRes.pavedSurface,
    districts,
    blocks: lotsRes.blocks,
    buildings,
    streetProps,
  };
}
