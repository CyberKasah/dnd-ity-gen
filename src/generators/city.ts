import { RNG } from '../core/rng';
import type { Building, CityConfig, CityData } from '../types';
import { generateBuildingInterior } from './interiors';
import { generateLots } from './lots';
import { generatePlazas } from './plazas';
import { generateStreetProps, populateBuildingProps } from './props';
import { generateRoads } from './roads';
import { generateWalls } from './walls';

/**
 * Главный пайплайн генерации города.
 * Каждый этап использует свой независимый fork(salt) от сида,
 * чтобы изменение мебели или декора не перестраивало улицы и дома.
 */
export function generateCity(config: CityConfig): CityData {
  const rootRng = new RNG(config.seed);

  const walls = generateWalls(config, rootRng.fork(101));
  const plazas = generatePlazas(config, walls.wallInnerPoly, rootRng.fork(202));
  const roads = generateRoads(
    config,
    walls.wallInnerPoly,
    walls.gates,
    plazas,
    rootRng.fork(303)
  );
  const lots = generateLots(
    config,
    walls.wallInnerPoly,
    walls.towers,
    walls.gates,
    plazas,
    roads,
    rootRng.fork(404)
  );

  const interiorsRng = rootRng.fork(505);
  const propsRng = rootRng.fork(606);

  const buildings: Building[] = lots.map((lot, idx) => {
    const b = generateBuildingInterior(
      `b_${idx}`,
      lot,
      config,
      interiorsRng.fork(idx + 17)
    );
    populateBuildingProps(b, config, propsRng.fork(idx + 97));
    return b;
  });

  const streetProps = generateStreetProps(
    config,
    walls.wallOuterPoly,
    walls.towers,
    plazas,
    roads,
    buildings,
    propsRng.fork(9991)
  );

  return {
    config: { ...config },
    wallOutline: walls.wallOutline,
    wallInnerPoly: walls.wallInnerPoly,
    wallOuterPoly: walls.wallOuterPoly,
    towers: walls.towers,
    gates: walls.gates,
    plazas,
    roads,
    buildings,
    streetProps,
  };
}
