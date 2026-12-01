import { RNG } from '../core/rng';
import type { Building, CityConfig, CityData, District } from '../types';
import { generateCitadel } from './citadel';
import { assignDistrict, generateDistricts } from './districts';
import { generateFields, generateRiver } from './environment';
import { generateBuildingInterior } from './interiors';
import { generateLots, type BuildingLot } from './lots';
import { generatePlazas } from './plazas';
import { generateStreetProps, populateBuildingProps } from './props';
import { generateRoads } from './roads';
import { generateWalls } from './walls';

export function generateCity(rawConfig: CityConfig): CityData {
  const config: CityConfig = {
    ...rawConfig,
    hasWalls: rawConfig.wallType !== 'none',
  };
  const rootRng = new RNG(config.seed);

  // 1. Внешний силуэт, крепостные стены, бастионы, ров и ворота
  const walls = generateWalls(config, rootRng.fork(101));

  // 2. Река, набережные и водные ворота в стенах
  const river = generateRiver(
    config,
    walls.wallOutline,
    walls.wallInnerPoly,
    walls.gates,
    rootRng.fork(151)
  );

  // 3. Внутренняя укреплённая цитадель с замком
  const citadel = generateCitadel(config, walls.wallInnerPoly, river, rootRng.fork(181));

  // 4. Площади (обходят реку и цитадель)
  const plazas = generatePlazas(config, walls.wallInnerPoly, river, citadel, rootRng.fork(202));

  // 5. Районы (задел под Песочницу Мастера)
  const districts = generateDistricts(
    config,
    walls.wallInnerPoly,
    plazas,
    walls.gates,
    rootRng.fork(255)
  );

  // 6. Органичная сеть дорог (Т-образное деление кварталов) + мосты через реку
  const roadRes = generateRoads(
    config,
    walls.wallInnerPoly,
    walls.gates,
    plazas,
    river,
    citadel,
    rootRng.fork(303)
  );

  // 7. Фасадные кварталы, дома и дворы
  const lotsRes = generateLots(
    config,
    walls.wallInnerPoly,
    walls.towers,
    walls.gates,
    plazas,
    roadRes.roads,
    roadRes.junctionDisks,
    river,
    citadel,
    districts,
    rootRng.fork(404)
  );

  // 8. Поля и сады за крепостными стенами
  const fields = generateFields(
    config,
    walls.wallOuterPoly,
    river,
    roadRes.roads,
    rootRng.fork(455)
  );

  // 9. Интерьеры и мебель зданий (включая главный донжон цитадели)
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

  if (citadel) {
    const citDist = assignDistrict(citadel.center, districts);
    const keepLot: BuildingLot = {
      footprint: citadel.keepFootprint,
      frontEdge: citadel.keepFrontEdge,
      rotation: citadel.keepRotation,
      type: 'castle',
      wallStyle: 'stone',
      districtId: citDist.id,
      blockId: 'citadel_keep',
    };
    const keep = generateBuildingInterior(
      'b_citadel_keep',
      keepLot,
      [],
      citDist,
      1,
      config,
      interiorsRng.fork(9001)
    );
    populateBuildingProps(keep, config, propsRng.fork(9007));
    buildings.push(keep);
  }

  // 10. Уличный декор, фонари, телеги, деревья, кусты, сады
  const allBridges = [...walls.moatBridges, ...roadRes.riverBridges];
  const streetProps = generateStreetProps(
    config,
    walls.wallOuterPoly,
    walls.towers,
    plazas,
    roadRes.roads,
    roadRes.pavedSurface,
    walls.moatPoly,
    river,
    allBridges,
    citadel,
    fields,
    lotsRes.blocks,
    buildings,
    propsRng.fork(9991)
  );

  return {
    config,
    wallOutline: walls.wallOutline,
    wallInnerPoly: walls.wallInnerPoly,
    wallOuterPoly: walls.wallOuterPoly,
    towers: walls.towers,
    bastions: walls.bastions,
    gates: walls.gates,
    moatPoly: walls.moatPoly,
    moatBridges: walls.moatBridges,
    river,
    riverBridges: roadRes.riverBridges,
    citadel,
    fields,
    plazas,
    roadNodes: roadRes.roadNodes,
    roads: roadRes.roads,
    pavedSurface: roadRes.pavedSurface,
    districts,
    blocks: lotsRes.blocks,
    buildings,
    streetProps,
  };
}
