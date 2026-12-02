import { RNG } from '../core/rng';
import { pointInPoly, polyBounds, polyCentroid } from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import { add, dist, lerp, scale, sub } from '../core/vec';
import type {
  Building,
  CitadelData,
  CityBlock,
  CityConfig,
  District,
  DistrictType,
  Gate,
  InnerWallData,
  Plaza,
  Polygon,
  RiverData,
  SeaData,
  Vec2,
} from '../types';

interface DistrictSpec {
  type: DistrictType;
  code: string;
  names: string[];
  wealth: number;
  color: string;
  strokeColor: string;
  description: string;
}

const SPECS: Record<DistrictType, DistrictSpec> = {
  noble: {
    type: 'noble',
    code: 'ЗН',
    names: ['Верхний город', 'Дворцовый квартал', 'Знатная слобода', 'Патрицианский холм'],
    wealth: 0.92,
    color: 'rgba(176, 128, 224, 0.24)',
    strokeColor: '#c79cf2',
    description: 'Богатые каменные дома, особняки знати, сады и внутренние ванные комнаты.',
  },
  market: {
    type: 'market',
    code: 'ТК',
    names: ['Торговый квартал', 'Рыночный посад', 'Купеческий ряд', 'Гильдейская площадь'],
    wealth: 0.72,
    color: 'rgba(235, 186, 68, 0.24)',
    strokeColor: '#f2c85b',
    description: 'Лавки, постоялые дворы, ратуша, дома зажиточных купцов и торговые ряды.',
  },
  craft: {
    type: 'craft',
    code: 'РМ',
    names: ['Ремесленный посад', 'Кузнечная слобода', 'Мастеровой квартал', 'Кожевенный ряд'],
    wealth: 0.48,
    color: 'rgba(218, 126, 64, 0.24)',
    strokeColor: '#eb9454',
    description: 'Мастерские, кузницы, лавки ремесленников и добротные жилые дома с дворами.',
  },
  military: {
    type: 'military',
    code: 'ГВ',
    names: ['Гарнизонный квартал', 'Стражевой округ', 'Оружейный посад', 'Замковое подворье'],
    wealth: 0.56,
    color: 'rgba(208, 76, 76, 0.24)',
    strokeColor: '#e86868',
    description: 'Цитадель, казармы стражи, конюшни, оружейные и укреплённые подступы к воротам.',
  },
  residential: {
    type: 'residential',
    code: 'ЖК',
    names: ['Старый квартал', 'Мещанская сторона', 'Тихий посад', 'Соборный округ'],
    wealth: 0.52,
    color: 'rgba(92, 168, 118, 0.24)',
    strokeColor: '#76cc94',
    description: 'Обычные горожане, небольшие сады, огороды во дворах и приходские храмы.',
  },
  slums: {
    type: 'slums',
    code: 'НК',
    names: ['Нижний квартал', 'Задворки', 'Бедняцкая слобода', 'Грязный посад'],
    wealth: 0.16,
    color: 'rgba(132, 122, 108, 0.26)',
    strokeColor: '#a89f90',
    description: 'Тесные деревянные лачуги («всё в одной комнате»), уличные уборные и склады.',
  },
  harbor: {
    type: 'harbor',
    code: 'ПР',
    names: ['Портовый район', 'Гавань и доки', 'Корабельная сторона', 'Причальный посад'],
    wealth: 0.44,
    color: 'rgba(64, 168, 214, 0.26)',
    strokeColor: '#5cc4f2',
    description: 'Большие доки, верфи со строящимися кораблями, портовые краны, склады и таверны моряков.',
  },
};

function makeDistrict(
  id: string,
  type: DistrictType,
  center: Vec2,
  rng: RNG,
  usedNames: Set<string>
): District {
  const sp = SPECS[type];
  const avail = sp.names.filter((n) => !usedNames.has(n));
  const name = rng.pick(avail.length > 0 ? avail : sp.names);
  usedNames.add(name);
  return {
    id,
    code: sp.code,
    name,
    type,
    wealth: sp.wealth,
    center,
    color: sp.color,
    strokeColor: sp.strokeColor,
    description: sp.description,
    blockIds: [],
    buildingIds: [],
  };
}

/**
 * Генерирует логичные исторические районы города:
 * - Торговый квартал — вокруг Главной площади.
 * - Знатный квартал — возле главного замка или на возвышенном центре.
 * - Портовый район — на всей прибрежной территории гавани и доков (если город портовый).
 * - Гарнизонный, Ремесленный, Жилой и Нижний квартал — по разным секторам и берегам реки.
 */
export function generateDistricts(
  config: CityConfig,
  wallInnerPoly: Polygon,
  plazas: Plaza[],
  gates: Gate[],
  rng: RNG,
  sea: SeaData | null = null,
  citadels: CitadelData[] = [],
  river: RiverData | null = null
): District[] {
  const center0 = polyCentroid(wallInnerPoly);
  const b = polyBounds(wallInnerPoly);
  const usedNames = new Set<string>();
  const districts: District[] = [];

  const mainPlazaC = plazas[0]?.center ?? center0;
  const primaryCit = citadels[0] ?? null;

  // 1. Торговый квартал вокруг Главной площади
  districts.push(makeDistrict('dist_market', 'market', mainPlazaC, rng, usedNames));

  // 2. Знатный / Дворцовый квартал возле главного замка (или к северу-западу от центра)
  const nobleC = primaryCit
    ? lerp(primaryCit.center, mainPlazaC, 0.25)
    : { x: center0.x - b.w * 0.22, y: center0.y - b.h * 0.18 };
  districts.push(makeDistrict('dist_noble', 'noble', nobleC, rng, usedNames));

  // 3. Портовый район (если есть море!) — центр прямо на портовой набережной/доках
  if (sea && sea.coastLine.length >= 2) {
    const midCoast = sea.coastLine[Math.floor(sea.coastLine.length * 0.5)];
    const harborC = lerp(midCoast, center0, 0.12);
    districts.push(makeDistrict('dist_harbor', 'harbor', harborC, rng, usedNames));
  }

  // 4. Гарнизонный квартал (возле второго форта или у самых дальних сухопутных ворот)
  const secondCit = citadels[1] ?? null;
  let milC: Vec2;
  if (secondCit) {
    milC = secondCit.center;
  } else if (gates.length > 0) {
    const farGate = gates
      .slice()
      .sort((a, bG) => dist(bG.pos, nobleC) - dist(a.pos, nobleC))[0];
    milC = lerp(farGate.pos, center0, 0.28);
  } else {
    milC = { x: center0.x + b.w * 0.26, y: center0.y - b.h * 0.15 };
  }
  districts.push(makeDistrict('dist_military', 'military', milC, rng, usedNames));

  // 5. Ремесленный посад (ближе к реке, если она есть, иначе в восточной/южной части)
  let craftC: Vec2 = { x: center0.x + b.w * 0.24, y: center0.y + b.h * 0.18 };
  if (river && river.branches[0] && river.branches[0].centerline.length >= 4) {
    const cl = river.branches[0].centerline;
    const midR = cl[Math.floor(cl.length * 0.5)];
    const shift = sub(midR, nobleC);
    const len = Math.hypot(shift.x, shift.y) || 1;
    craftC = add(midR, scale({ x: shift.x / len, y: shift.y / len }, 8));
  }
  districts.push(makeDistrict('dist_craft', 'craft', craftC, rng, usedNames));

  // 6. Нижний квартал (трущобы на дальней окраине от знати и замка)
  if (config.scale !== 'village') {
    const awayFromNoble = sub(center0, nobleC);
    const len = Math.hypot(awayFromNoble.x, awayFromNoble.y) || 1;
    const slumC = {
      x: center0.x + (awayFromNoble.x / len) * b.w * 0.34,
      y: center0.y + (awayFromNoble.y / len) * b.h * 0.32,
    };
    districts.push(makeDistrict('dist_slums', 'slums', slumC, rng, usedNames));
  }

  // 7. Спокойный жилой квартал (для крупных городов)
  if (config.scale === 'large' || config.scale === 'huge') {
    const resC = {
      x: center0.x - b.w * 0.25,
      y: center0.y + b.h * 0.24,
    };
    districts.push(makeDistrict('dist_residential', 'residential', resC, rng, usedNames));
  }

  return districts;
}

/**
 * Определяет принадлежность квартала/точки к району с учётом природных и оборонительных границ:
 * - Всё внутри портовой зоны (`sea.harborZonePoly`) и в 18 кл. от набережной гавани -> Портовый район.
 * - Внутри внутреннего пояса стен (`innerWall`) отдаётся приоритет знати/торговле/гарнизону (не трущобам).
 * - Пересечение реки штрафует расстояние, поэтому разные берега реки естественно образуют разные районы!
 */
export function assignDistrict(
  pt: Vec2,
  districts: District[],
  sea: SeaData | null = null,
  innerWall: InnerWallData | null = null,
  river: RiverData | null = null
): District {
  if (districts.length === 0) {
    throw new Error('No districts generated');
  }

  if (sea) {
    const harborDist = districts.find((d) => d.type === 'harbor');
    if (harborDist) {
      if (
        (sea.harborZonePoly.length >= 3 && pointInPoly(pt, sea.harborZonePoly)) ||
        nearestOnPolyline(pt, sea.coastLine).dist < 17.5
      ) {
        return harborDist;
      }
    }
  }

  const insideInnerRing =
    innerWall && innerWall.innerPoly.length >= 3 ? pointInPoly(pt, innerWall.innerPoly) : false;

  let best = districts[0];
  let bestScore = Infinity;

  for (const d of districts) {
    if (d.type === 'harbor' && sea) {
      // Портовый район не расползается далеко вглубь сухопутного города
      if (nearestOnPolyline(pt, sea.coastLine).dist > 26) continue;
    }

    let score = dist(pt, d.center);

    // Внутренний укреплённый пояс города защищает от трущоб и притягивает знать/торговлю
    if (insideInnerRing) {
      if (d.type === 'slums') score += 32;
      if (d.type === 'noble' || d.type === 'market') score -= 8;
    } else if (innerWall && innerWall.outerPoly.length >= 3) {
      if (d.type === 'noble') score += 18;
    }

    // Река служит естественной границей между районами!
    if (river && river.waterPolys.length > 0) {
      let crossesRiver = false;
      for (let k = 1; k < 6; k++) {
        const probe = lerp(pt, d.center, k / 6);
        if (river.waterPolys.some((wp) => pointInPoly(probe, wp))) {
          crossesRiver = true;
          break;
        }
      }
      if (crossesRiver) score += 22;
    }

    if (score < bestScore) {
      bestScore = score;
      best = d;
    }
  }

  return best;
}

/**
 * Привязывает реальные кварталы (`blocks`) и здания (`buildings`) к районам и пересчитывает
 * фактический визуальный центр каждого района по его застройке (для подсветки при наведении мыши!).
 */
export function finalizeDistrictBounds(
  districts: District[],
  blocks: CityBlock[],
  buildings: Building[]
): void {
  const byId = new Map<string, District>(districts.map((d) => [d.id, d]));
  for (const d of districts) {
    d.blockIds = [];
    d.buildingIds = [];
  }

  for (const blk of blocks) {
    const d = byId.get(blk.districtId);
    if (d) d.blockIds.push(blk.id);
  }
  for (const b of buildings) {
    const d = byId.get(b.districtId);
    if (d) d.buildingIds.push(b.id);
  }

  for (const d of districts) {
    const myBlocks = blocks.filter((blk) => blk.districtId === d.id);
    if (myBlocks.length > 0) {
      let sx = 0;
      let sy = 0;
      for (const blk of myBlocks) {
        const c = polyCentroid(blk.polygon);
        sx += c.x;
        sy += c.y;
      }
      d.center = { x: sx / myBlocks.length, y: sy / myBlocks.length };
    } else {
      const myBuildings = buildings.filter((b) => b.districtId === d.id);
      if (myBuildings.length > 0) {
        let sx = 0;
        let sy = 0;
        for (const b of myBuildings) {
          const c = polyCentroid(b.footprint);
          sx += c.x;
          sy += c.y;
        }
        d.center = { x: sx / myBuildings.length, y: sy / myBuildings.length };
      }
    }
  }
}
