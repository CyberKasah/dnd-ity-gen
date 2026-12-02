import { RNG } from '../core/rng';
import { unionPolysWithHoles } from '../core/poly';
import type { Building, CityConfig, CityData, District } from '../types';
import { generateCitadels } from './citadel';
import { assignDistrict, finalizeDistrictBounds, generateDistricts } from './districts';
import {
  buildUnifiedWaterPolys,
  generateFields,
  generateRiver,
  generateSea,
  populateSeaHarbor,
} from './environment';
import { generateBuildingInterior } from './interiors';
import { generateLots, type BuildingLot } from './lots';
import { generatePlazas } from './plazas';
import { generateStreetProps, populateBuildingProps } from './props';
import { generateRoads } from './roads';
import { generateHeightMap } from './terrain_height';
import { generateVillageCity } from './village';
import { alignInnerWallGatesToRoads, generateWalls } from './walls';

export function generateCity(rawConfig: CityConfig): CityData {
  // Отдельный движок открытой деревни в стиле Blood Lodge!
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

  // 1. Карта высот и рельеф
  const heightMap = generateHeightMap(baseConfig, rootRng.fork(55));

  // 2. Основные стены, внутренний пояс, ров и передовая линия за рвом
  const walls = generateWalls(baseConfig, rootRng.fork(101));

  // Фиксируем гидрологически корректный тип рва (нет воды -> сухой, есть река/море -> водный)
  const config: CityConfig = {
    ...baseConfig,
    moatType: walls.effectiveMoatType,
  };

  // 3. Этап 1 моря: береговая линия, бухта и просторная территория портового района
  const sea = generateSea(config, walls.wallOuterPoly, rootRng.fork(131));

  // 4. Гидрологически чистая река (4 стиля, непересекающиеся острова и притоки, устье в море)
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

  // 4.5. Этап 2 порта (СТРОГО ПОСЛЕ РЕКИ!): пирсы, верфи, краны и корабли на СУХИХ участках набережной!
  populateSeaHarbor(sea, river, config, rootRng.fork(161));

  // 5. Единое булево зеркало воды
  const { unifiedWater, unifiedWaterBanks } = buildUnifiedWaterPolys(
    walls.moatPoly,
    walls.effectiveMoatType,
    river,
    sea
  );

  // 6. Сухие площади
  const plazas = generatePlazas(
    config,
    walls.wallInnerPoly,
    walls.gates,
    walls.innerWall,
    river,
    sea,
    rootRng.fork(202)
  );

  // 7. 0, 1 или 2 замка разных форм (строго не пересекаются с внутренней стеной!)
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

  // 8. Районы города (включая Портовый район и разделение по реке/стенам!)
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

  // 9. Уличная сеть + непрерывный Портовый проспект с мостом через устье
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

  // 10. Знаковые здания (с автоподрезкой лишних мелких улочек!), жильё, портовые склады и пригороды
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

  // Синхронизируем финальные дороги и мощёную поверхность (если мелкие улочки были подрезаны под знаковые здания!)
  const finalRoads = lotsRes.keptRoads;
  const finalPavedSurface =
    finalRoads.length !== roadRes.roads.length
      ? unionPolysWithHoles([
          ...plazas.map((p) => p.polygon),
          ...finalRoads.map((r) => r.polygon),
        ])
      : roadRes.pavedSurface;

  // Прорезаем ворота внутренней стены строго по финальным дорогам!
  alignInnerWallGatesToRoads(walls.innerWall, finalRoads, config);

  // 11. Поля и сады за стенами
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

  // Донжоны и крылья ВСЕХ цитаделей (1 или 2 замка)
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

  // Финализируем реальные границы и центры районов по их кварталам и зданиям
  finalizeDistrictBounds(districts, lotsRes.blocks, buildings);

  const allBridges = [...walls.moatBridges, ...roadRes.riverBridges];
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
    citadel: citadels[0] ?? null,
    citadels,
    fields,
    plazas,
    roadNodes: roadRes.roadNodes,
    roads: finalRoads,
    suburbRoads: lotsRes.suburbRoads,
    pavedSurface: finalPavedSurface,
    districts,
    blocks: lotsRes.blocks,
    buildings,
    streetProps,
  };
}
