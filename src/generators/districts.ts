import { RNG } from '../core/rng';
import {
  diffPolys,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
} from '../core/poly';
import { add, dist, dot, lerp, perp, scale, sub } from '../core/vec';
import type {
  Building,
  CitadelData,
  CityBlock,
  CityConfig,
  District,
  DistrictType,
  Gate,
  InnerWallData,
  MoatType,
  Plaza,
  Polygon,
  PolygonWithHoles,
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

  // 3. ЗОНИРОВАННЫЙ ПОРТ (v33): 3 независимых кликабельных подрайона строго снаружи стен/рва!
  //    - [ВФ] Верфи и стапели (если верфь включена и есть сухие доки)
  //    - [ДК] Торговые доки и склады (центральная грузовая гавань и пирсы)
  //    - [МС] Матросская слобода (жилой фланг моряков, таверна и Большой Маяк)
  if (sea && sea.coastLine.length >= 4) {
    const coast = sea.coastLine;
    const midCoast = coast[Math.floor(coast.length * 0.5)];
    const dryDocks = sea.dryDocks ?? [];
    const beacons = sea.harborBeacons ?? [];
    const cargoPiers = sea.piers.filter((p) => p.style === 'wood');

    // Центр зоны Верфей
    if (config.hasShipyard !== false && dryDocks.length > 0) {
      let sx = 0;
      let sy = 0;
      for (const dd of dryDocks) {
        sx += dd.pos.x;
        sy += dd.pos.y;
      }
      const shipC: Vec2 = { x: sx / dryDocks.length, y: sy / dryDocks.length };
      districts.push({
        id: 'dist_harbor_shipyard',
        code: 'ВФ',
        name: 'Верфи и стапели',
        type: 'harbor',
        harborSubZone: 'shipyard',
        wealth: 0.54,
        center: shipC,
        color: 'rgba(214, 138, 62, 0.25)',
        strokeColor: '#f0a654',
        description:
          'Сухие доки со строящимися кораблями, тяжёлые верфевые краны, корабельные мастерские и склады леса.',
        blockIds: [],
        buildingIds: [],
        zonePolys: [],
      });
    }

    // Центр Торговых доков и складов
    let docksC = midCoast;
    if (cargoPiers.length > 0) {
      let dx = 0;
      let dy = 0;
      for (const pr of cargoPiers) {
        dx += pr.start.x;
        dy += pr.start.y;
      }
      docksC = { x: dx / cargoPiers.length, y: dy / cargoPiers.length };
    }
    districts.push({
      id: 'dist_harbor_docks',
      code: 'ДК',
      name: 'Торговые доки и склады',
      type: 'harbor',
      harborSubZone: 'docks',
      wealth: 0.62,
      center: docksC,
      color: 'rgba(58, 162, 214, 0.24)',
      strokeColor: '#5cc4f2',
      description:
        'Глубоководные грузовые пирсы, таможня, каменные купеческие склады, штабеля грузов и торговые ряды.',
      blockIds: [],
      buildingIds: [],
      zonePolys: [],
    });

    // Центр Матросской слободы (фланг Маяка / противоположный верфям)
    let sailorsC = coast[Math.floor(coast.length * 0.8)];
    if (beacons.length > 0) {
      sailorsC = lerp(beacons[0].center, coast[Math.floor(coast.length * 0.78)], 0.6);
    } else if (dryDocks.length > 0) {
      const ddAvgX = dryDocks.reduce((acc, dd) => acc + dd.pos.x, 0) / dryDocks.length;
      const ddAvgY = dryDocks.reduce((acc, dd) => acc + dd.pos.y, 0) / dryDocks.length;
      const pLeft = coast[Math.floor(coast.length * 0.2)];
      const pRight = coast[Math.floor(coast.length * 0.8)];
      sailorsC =
        dist(pLeft, { x: ddAvgX, y: ddAvgY }) > dist(pRight, { x: ddAvgX, y: ddAvgY })
          ? pLeft
          : pRight;
    }
    districts.push({
      id: 'dist_harbor_sailors',
      code: 'МС',
      name: 'Матросская слобода',
      type: 'harbor',
      harborSubZone: 'sailors',
      wealth: 0.36,
      center: sailorsC,
      color: 'rgba(68, 186, 160, 0.24)',
      strokeColor: '#62e0c4',
      description:
        'Прибрежный квартал моряков, портовая таверна, лавки снастей и подступы к Большому Маяку.',
      blockIds: [],
      buildingIds: [],
      zonePolys: [],
    });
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
 * Нарезает каменную платформу порта (`sea.quayPoly`) на 2–3 ЧИСТЫЕ НЕПЕРЕСЕКАЮЩИЕСЯ ЗОНЫ
 * СТРОГО СНАРУЖИ ГОРОДСКИХ СТЕН И РВА (v33) — порт больше НИКОГДА не перекрывает городские районы!
 */
export function computeHarborSubDistrictZones(
  districts: District[],
  sea: SeaData | null,
  river: RiverData | null,
  wallOuterPoly: Polygon,
  moatPoly: PolygonWithHoles[],
  effectiveMoatType: MoatType,
  config: CityConfig
): void {
  const harborDists = districts.filter((d) => d.type === 'harbor');
  if (!sea || sea.quayPoly.length < 3 || harborDists.length === 0) return;

  // 1. Вырезаем из портовой платформы город (стены), ров и речное русло -> остаётся СТРОГО чистая территория порта!
  const clips: Polygon[] = [];
  if (wallOuterPoly.length >= 3) clips.push(wallOuterPoly);
  if (effectiveMoatType !== 'none') {
    for (const mp of moatPoly) {
      if (mp.outer.length >= 3) clips.push(mp.outer);
    }
  }
  if (river) {
    for (const wp of river.waterPolys) {
      if (wp.length >= 3) clips.push(wp);
    }
  }

  const dryQuayPieces = (
    clips.length > 0 ? diffPolys([sea.quayPoly], clips) : [sea.quayPoly]
  ).filter((p) => p.length >= 3 && polyArea(p) >= 6.0);

  if (dryQuayPieces.length === 0) return;

  // Ось вдоль побережья (для вертикального/горизонтального разбиения порта на 2–3 чистых сектора!)
  const seaOut: Vec2 =
    sea.side === 'south'
      ? { x: 0, y: 1 }
      : sea.side === 'north'
        ? { x: 0, y: -1 }
        : sea.side === 'east'
          ? { x: 1, y: 0 }
          : { x: -1, y: 0 };
  const alongAxis = perp(seaOut);

  // Сортируем портовые подрайоны вдоль береговой оси (`proj = dot(d.center, alongAxis)`)
  const sortedHarbor = harborDists
    .slice()
    .sort((a, b) => dot(a.center, alongAxis) - dot(b.center, alongAxis));

  const W = config.gridWidth;
  const H = config.gridHeight;
  const bigSpan = Math.hypot(W, H) * 2.0;

  // Границы полос (середины между центрами соседних портовых подрайонов)
  const projCenters = sortedHarbor.map((d) => dot(d.center, alongAxis));
  const cuts: number[] = [-bigSpan];
  for (let i = 0; i < projCenters.length - 1; i++) {
    cuts.push((projCenters[i] + projCenters[i + 1]) * 0.5);
  }
  cuts.push(bigSpan);

  const origin: Vec2 = { x: 0, y: 0 };

  for (let i = 0; i < sortedHarbor.length; i++) {
    const d = sortedHarbor[i];
    const u0 = cuts[i];
    const u1 = cuts[i + 1];
    // Строим бесконечную полосу между `u0` и `u1` вдоль береговой оси
    const bandPoly = ensurePositiveWinding([
      add(add(origin, scale(alongAxis, u0)), scale(seaOut, -bigSpan)),
      add(add(origin, scale(alongAxis, u1)), scale(seaOut, -bigSpan)),
      add(add(origin, scale(alongAxis, u1)), scale(seaOut, bigSpan)),
      add(add(origin, scale(alongAxis, u0)), scale(seaOut, bigSpan)),
    ]);

    const zonePolys: Polygon[] = [];
    for (const piece of dryQuayPieces) {
      const clipped = intersectPolys(piece, bandPoly);
      for (const cp of clipped) {
        if (cp.length >= 3 && polyArea(cp) >= 6.0) {
          zonePolys.push(cp);
        }
      }
    }
    d.zonePolys = zonePolys;

    // Обновляем реальный визуальный центр подрайона строго в центре его сухой портовой зоны
    if (zonePolys.length > 0) {
      let bestP = zonePolys[0];
      let bestA = polyArea(bestP);
      for (const zp of zonePolys) {
        const a = polyArea(zp);
        if (a > bestA) {
          bestA = a;
          bestP = zp;
        }
      }
      d.center = polyCentroid(bestP);
    }
  }

  // Также обновляем `sea.harborZonePoly` на реальную границу платформы без залезания в город,
  // если вдруг где-то остались ссылки на неё
  const safeClip = offsetPoly(wallOuterPoly, -0.2);
  void safeClip;
}

/**
 * Находит точный портовый подрайон для точки на территории гавани (Верфи / Доки / Матросская слобода).
 */
export function findHarborSubDistrict(pt: Vec2, districts: District[]): District | null {
  const harborDists = districts.filter((d) => d.type === 'harbor');
  if (harborDists.length === 0) return null;

  for (const d of harborDists) {
    if (d.zonePolys && d.zonePolys.some((zp) => pointInPoly(pt, zp))) {
      return d;
    }
  }
  return harborDists.slice().sort((a, b) => dist(pt, a.center) - dist(pt, b.center))[0];
}

/**
 * Определяет принадлежность квартала/точки к району с учётом природных и оборонительных границ (v33):
 * - Портовые подрайоны (`type === 'harbor'`) присваиваются ТОЛЬКО точкам внутри их обрезанных `zonePolys`
 *   (СТРОГО снаружи городских стен и рва — 0 перекрытия городских районов!).
 * - Внутри стен работают городские районы (Знатный, Торговый, Ремесленный, Гарнизонный, Жилой, Нижний).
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
    for (const d of districts) {
      if (d.type === 'harbor' && d.zonePolys && d.zonePolys.some((zp) => pointInPoly(pt, zp))) {
        return d;
      }
    }
  }

  const insideInnerRing =
    innerWall && innerWall.innerPoly.length >= 3 ? pointInPoly(pt, innerWall.innerPoly) : false;

  const urbanDistricts = districts.filter((d) => d.type !== 'harbor');
  const pool = urbanDistricts.length > 0 ? urbanDistricts : districts;

  let best = pool[0];
  let bestScore = Infinity;

  for (const d of pool) {
    let score = dist(pt, d.center);

    if (insideInnerRing) {
      if (d.type === 'slums') score += 32;
      if (d.type === 'noble' || d.type === 'market') score -= 8;
    } else if (innerWall && innerWall.outerPoly.length >= 3) {
      if (d.type === 'noble') score += 18;
    }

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
    if (d.type === 'harbor' && d.zonePolys && d.zonePolys.length > 0) continue;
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
