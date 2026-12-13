import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  intersectPolys,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  polyPerimeter,
  rectPoly,
  unionPolys,
} from '../core/poly';
import {
  add,
  clamp,
  dist,
  dot,
  lerp,
  mid,
  norm,
  perp,
  pointToSegmentDist,
  rotateAround,
  scale,
  sub,
} from '../core/vec';
import type {
  Building,
  BuildingType,
  CityConfig,
  District,
  Door,
  Floor,
  FloorMaterial,
  LocationCategory,
  LocationMeta,
  Polygon,
  ResidentialTier,
  Room,
  RoomRole,
  Segment,
  Vec2,
  WindowOpening,
} from '../types';
import type { BuildingLot } from './lots';

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const TITLES: Record<BuildingType, string[]> = {
  castle: ['Донжон правителя', 'Замок Цитадели', 'Княжеский чертог'],
  townhall: ['Городская ратуша', 'Зал Совета', 'Магистрат'],
  royal_palace: ['Королевский дворец', 'Дворец наместника', 'Резиденция короны'],
  guard_hq: ['Штаб городской гвардии', 'Цитадель стражи', 'Управление капитана стражи'],
  barracks: ['Казармы стражи', 'Караульный дом', 'Гарнизонный двор'],
  prison: ['Городская тюрьма', 'Темница Долговой башни', 'Острог'],
  manor: ['Поместье знати', 'Усадьба патриция', 'Особняк советника', 'Вилла лорда'],
  grand_estate: ['Великое поместье герцога', 'Дворцовая усадьба', 'Резиденция великого дома'],
  courthouse: ['Дворец правосудия', 'Высший суд города', 'Палата магистратов'],
  bank: ['Королевский банк', 'Золотое хранилище', 'Монетный дом'],
  trading_house: ['Великий торговый дом', 'Купеческая фактория', 'Контора Ост-торга'],
  auction_house: ['Аукционный дом', 'Товарная биржа', 'Палата торгов'],
  grand_bazaar: ['Крытый Большой базар', 'Торговый пассаж', 'Гостиный двор'],
  casino: ['Игорный дом «Золотая кость»', 'Казино «Алый туз»', 'Дом фортуны'],
  tavern: [
    'Таверна «Золотой сурок»',
    'Трактир «Пьяный вепрь»',
    'Постоялый двор «У ворот»',
    'Таверна «Три кружки»',
    'Портовый трактир «Солёный якорь»',
  ],
  arena: ['Гладиаторская арена', 'Арена Чемпионов', 'Бойцовский круг'],
  merchants_guild: ['Гильдия купцов', 'Зал торговых старшин', 'Ганзейский дом'],
  mages_guild: ['Гильдия магов', 'Арканум-коллегия', 'Башня чародеев'],
  fighters_guild: ['Гильдия приключенцев «Золотой грифон»', 'Гильдия искателей приключений', 'Зал Гильдии героев'],
  thieves_guild: ['Гильдия воров «Теневой двор»', 'Притон скупщиков', 'Ночной дом'],
  craftsmen_guild: ['Гильдия ремесленников', 'Палата мастеров', 'Цеховой дом'],
  smithy: ['Большая кузница', 'Оружейная мастерская', 'Подковный двор'],
  stables: ['Конюшни', 'Почтовый двор', 'Конный ряд'],
  temple: ['Собор Света', 'Храм Стражей', 'Кафедральный собор'],
  abbey: ['Монастырь тишины', 'Аббатство Святого ордена', 'Обитель писцов'],
  library: ['Великая библиотека', 'Архив хроник', 'Книжная палата'],
  academy: ['Городская академия', 'Университет искусств', 'Коллегия мудрецов'],
  alchemist_lab: ['Алхимическая лаборатория', 'Дом зельеваров', 'Аптекарская коллегия'],
  hospital: ['Городская лечебница', 'Госпиталь целителей', 'Дом милосердия'],
  theater: ['Королевский театр', 'Амфитеатр муз', 'Дом представлений'],
  bathhouse: ['Городские термы', 'Мраморные бани', 'Купальни знати'],
  shop: ['Лавка древностей', 'Торговая лавка', 'Лавка пряностей', 'Портняжная', 'Аптекарь'],
  warehouse: ['Портовый склад', 'Склад гильдии', 'Амбар', 'Товарный пакгауз'],
  house: ['Жилой дом'],
};

function houseTitleByTier(tier: ResidentialTier, districtType: District['type'], rng: RNG): string {
  if (tier === 'slum') return rng.pick(['Лачуга бедняка', 'Тесная изба', 'Хижина', 'Бедный дом']);
  if (tier === 'noble') return rng.pick(['Дом дворянина', 'Богатый дом', 'Городская усадьба']);
  if (tier === 'merchant') return rng.pick(['Дом купца', 'Зажиточный дом', 'Дом гильдейца']);
  if (districtType === 'craft') return rng.pick(['Дом ремесленника', 'Мастерская с жильём', 'Дом мастера']);
  if (districtType === 'harbor') return rng.pick(['Дом моряка', 'Дом лоцмана', 'Дом плотника']);
  return rng.pick(['Дом горожанина', 'Жилой дом', 'Семейный дом']);
}

function bspSplit(
  box: RectBox,
  minRoomDim: number,
  maxRoomDim: number,
  keepMainHall: boolean,
  depth: number,
  maxDepth: number,
  rng: RNG,
  out: RectBox[]
): void {
  const canX = box.w >= minRoomDim * 2;
  const canY = box.h >= minRoomDim * 2;
  if ((!canX && !canY) || depth >= maxDepth) {
    out.push(box);
    return;
  }

  if (keepMainHall && depth === 0) {
    const splitX = box.w >= box.h;
    if (splitX && canX) {
      const hallW = Math.round(box.w * rng.range(0.55, 0.68) * 2) / 2;
      const sideW = box.w - hallW;
      if (sideW >= minRoomDim) {
        out.push({ x: box.x, y: box.y, w: hallW, h: box.h });
        bspSplit(
          { x: box.x + hallW, y: box.y, w: sideW, h: box.h },
          minRoomDim,
          maxRoomDim,
          false,
          depth + 1,
          maxDepth,
          rng,
          out
        );
        return;
      }
    } else if (!splitX && canY) {
      const hallH = Math.round(box.h * rng.range(0.55, 0.68) * 2) / 2;
      const sideH = box.h - hallH;
      if (sideH >= minRoomDim) {
        out.push({ x: box.x, y: box.y, w: box.w, h: hallH });
        bspSplit(
          { x: box.x, y: box.y + hallH, w: box.w, h: sideH },
          minRoomDim,
          maxRoomDim,
          false,
          depth + 1,
          maxDepth,
          rng,
          out
        );
        return;
      }
    }
  }

  const mustSplit = box.w > maxRoomDim || box.h > maxRoomDim;
  if (!mustSplit && depth >= 2 && rng.chance(0.4)) {
    out.push(box);
    return;
  }

  const splitX =
    canX && !canY
      ? true
      : canY && !canX
        ? false
        : box.w > box.h * 1.12
          ? true
          : box.h > box.w * 1.12
            ? false
            : rng.chance(0.5);

  if (splitX) {
    const cut = Math.round(rng.range(minRoomDim, box.w - minRoomDim) * 2) / 2;
    bspSplit(
      { x: box.x, y: box.y, w: cut, h: box.h },
      minRoomDim,
      maxRoomDim,
      false,
      depth + 1,
      maxDepth,
      rng,
      out
    );
    bspSplit(
      { x: box.x + cut, y: box.y, w: box.w - cut, h: box.h },
      minRoomDim,
      maxRoomDim,
      false,
      depth + 1,
      maxDepth,
      rng,
      out
    );
  } else {
    const cut = Math.round(rng.range(minRoomDim, box.h - minRoomDim) * 2) / 2;
    bspSplit(
      { x: box.x, y: box.y, w: box.w, h: cut },
      minRoomDim,
      maxRoomDim,
      false,
      depth + 1,
      maxDepth,
      rng,
      out
    );
    bspSplit(
      { x: box.x, y: box.y + cut, w: box.w, h: box.h - cut },
      minRoomDim,
      maxRoomDim,
      false,
      depth + 1,
      maxDepth,
      rng,
      out
    );
  }
}

function sharedEdgeSegment(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2, eps = 0.22): Segment | null {
  const dirA = norm(sub(a2, a1));
  const dirB = norm(sub(b2, b1));
  if (Math.abs(dirA.x * dirB.y - dirA.y * dirB.x) > 0.12) return null;
  const rel = sub(b1, a1);
  if (Math.abs(rel.x * -dirA.y + rel.y * dirA.x) > eps) return null;

  const lenA = dist(a1, a2);
  const tB1 = dot(sub(b1, a1), dirA);
  const tB2 = dot(sub(b2, a1), dirA);
  const lo = Math.max(0, Math.min(tB1, tB2));
  const hi = Math.min(lenA, Math.max(tB1, tB2));

  if (hi - lo < 0.72) return null;
  return [add(a1, scale(dirA, lo)), add(a1, scale(dirA, hi))];
}

function findBestSharedWall(polyA: Polygon, polyB: Polygon): Segment | null {
  let best: Segment | null = null;
  let bestLen = 0;
  for (const [a1, a2] of polyEdges(polyA)) {
    for (const [b1, b2] of polyEdges(polyB)) {
      const seg = sharedEdgeSegment(a1, a2, b1, b2);
      if (seg) {
        const l = dist(seg[0], seg[1]);
        if (l > bestLen) {
          bestLen = l;
          best = seg;
        }
      }
    }
  }
  return best;
}

function pickFloorMaterial(
  role: RoomRole,
  type: BuildingType,
  tier: ResidentialTier,
  rng: RNG
): FloorMaterial {
  if (role === 'forge' || role === 'stall_bay') return 'dirt';
  if (role === 'kitchen' || role === 'bathroom' || role === 'washroom' || role === 'storage' || role === 'armory') {
    return tier === 'slum' ? 'dirt' : 'stone_tile';
  }
  if (role === 'throne' || role === 'sanctuary' || role === 'council') {
    return 'warm_tile';
  }
  if (type === 'castle' || type === 'temple' || type === 'prison' || type === 'guard_hq' || type === 'bank') {
    return role === 'bedroom' ? 'wood_dark' : 'stone_tile';
  }
  // 5 разных деревянных полов строго по достатку (Справочник Ч.1, v77)!
  if (tier === 'slum') {
    return rng.chance(0.32) ? 'dirt' : 'wood_slum';
  }
  if (tier === 'noble' || type === 'manor' || type === 'grand_estate' || type === 'royal_palace') {
    return rng.chance(0.68) ? 'wood_parquet' : 'wood_dark';
  }
  if (tier === 'merchant' || type === 'tavern' || type === 'merchants_guild' || type === 'trading_house') {
    return rng.chance(0.55) ? 'wood_light' : 'wood_dark';
  }
  return rng.pick<FloorMaterial>(['wood_pine', 'wood_pine', 'wood_light', 'wood_dark']);
}

function assignCoherentRoles(
  roomPolys: Polygon[],
  entranceIdx: number,
  type: BuildingType,
  tier: ResidentialTier,
  district: District,
  rng: RNG
): RoomRole[] {
  const n = roomPolys.length;
  const roles: RoomRole[] = new Array(n).fill('bedroom');
  const areas = roomPolys.map((p) => polyArea(p));

  const nonEntranceSortedSmall = areas
    .map((a, idx) => ({ a, idx }))
    .filter((x) => x.idx !== entranceIdx)
    .sort((a, b) => a.a - b.a);

  const nonEntranceSortedBig = nonEntranceSortedSmall.slice().reverse();

  if (type === 'warehouse') {
    for (let i = 0; i < n; i++) roles[i] = 'storage';
    return roles;
  }

  if (type === 'shop') {
    roles[entranceIdx] = 'shop';
    if (nonEntranceSortedSmall.length === 1) {
      roles[nonEntranceSortedSmall[0].idx] = 'storage';
    } else if (nonEntranceSortedSmall.length >= 2) {
      // В магазине: зал лавки спереди + склад + жилая комната/кухня торговца сзади
      roles[nonEntranceSortedSmall[0].idx] = 'storage';
      roles[nonEntranceSortedBig[0].idx] = 'bedroom';
      for (const rem of nonEntranceSortedSmall.slice(1)) {
        if (rem.idx !== nonEntranceSortedBig[0].idx) {
          roles[rem.idx] = 'kitchen';
        }
      }
    }
    return roles;
  }

  if (type === 'house') {
    // 1-комнатный дом: лачуга «6 в 1» (для бедняков) или уютная студия (для горожан)
    if (tier === 'slum' || n === 1) {
      for (let i = 0; i < n; i++) roles[i] = i === entranceIdx ? 'hall' : 'bedroom';
      return roles;
    }

    // Входная комната: гостиная (или мастерская в ремесленном районе)
    roles[entranceIdx] =
      district.type === 'craft' && tier === 'common' && rng.chance(0.55)
        ? 'workshop'
        : 'living_room';

    // Сортируем оставшиеся комнаты от самой маленькой к самой большой
    const pool = nonEntranceSortedSmall.map((x) => x.idx);

    // ЖЁСТКАЯ ИЕРАРХИЯ ЖИЛЬЯ: СПАЛЬНЯ ВСЕГДА ПЕРВЕЕ ВАННОЙ!
    // 1. Самую большую не-входную комнату ВСЕГДА отдаём под главную спальню!
    if (pool.length >= 1) {
      const masterBedIdx = pool.pop()!;
      roles[masterBedIdx] = 'bedroom';
    }

    // 2. Если осталась 1+ комната -> полноценная КУХНЯ!
    if (pool.length >= 1) {
      const kitchenIdx = pool.length === 1 ? pool.pop()! : pool.shift()!;
      roles[kitchenIdx] = 'kitchen';
    }

    // 3. Если комнат >= 4 (в пуле ещё есть место) и дом богатый/купеческий -> отдельная ВНУТРЕННЯЯ ВАННАЯ!
    if (pool.length >= 1 && (tier === 'noble' || tier === 'merchant')) {
      const bathIdx = pool.shift()!;
      roles[bathIdx] = 'bathroom';
    }

    // 4. Все оставшиеся комнаты -> дополнительные спальни (или 1 кладовая, если комнат >= 5)
    for (let i = 0; i < pool.length; i++) {
      if (i === pool.length - 1 && pool.length >= 2 && tier !== 'noble') {
        roles[pool[i]] = 'storage';
      } else {
        roles[pool[i]] = 'bedroom';
      }
    }
    return roles;
  }

  // Прочие не-авторские здания (фолбэк)
  roles[entranceIdx] =
    type === 'tavern'
      ? 'tavern_main'
      : type === 'barracks'
        ? 'barracks'
        : type === 'smithy'
          ? 'forge'
          : type === 'stables'
            ? 'stall_bay'
            : type === 'temple'
              ? 'sanctuary'
              : type === 'townhall'
                ? 'council'
                : 'living_room';

  for (const { idx } of nonEntranceSortedSmall) {
    if (type === 'barracks') roles[idx] = 'armory';
    else if (type === 'smithy') roles[idx] = 'storage';
    else if (type === 'townhall') roles[idx] = 'storage';
    else roles[idx] = 'bedroom';
  }

  return roles;
}

function buildLocationMeta(
  type: BuildingType,
  tier: ResidentialTier,
  district: District,
  locationNum: number,
  rng: RNG
): LocationMeta {
  if (type === 'castle') {
    return {
      category: 'popular',
      code: 'ЦТ1',
      title: rng.pick(TITLES.castle),
      districtId: district.id,
    };
  }

  let category: LocationCategory = 'residential';
  if (
    type === 'townhall' ||
    type === 'royal_palace' ||
    type === 'temple' ||
    type === 'bank' ||
    type === 'grand_bazaar' ||
    type === 'arena' ||
    type === 'casino' ||
    type === 'theater' ||
    type === 'grand_estate' ||
    type === 'academy' ||
    type === 'library' ||
    (type === 'tavern' && rng.chance(0.7))
  ) {
    category = 'popular';
  } else if (type === 'thieves_guild' || type === 'prison' || type === 'alchemist_lab') {
    category = 'hidden';
  } else if (type !== 'house') {
    category = rng.chance(0.18) ? 'hidden' : 'common';
  }

  const title =
    type === 'house'
      ? houseTitleByTier(tier, district.type, rng)
      : rng.pick(TITLES[type]);

  return {
    category,
    code: `${district.code}${locationNum}`,
    title,
    districtId: district.id,
  };
}

export function generateBuildingInterior(
  id: string,
  lot: BuildingLot,
  neighborFootprints: Polygon[],
  district: District,
  locationNum: number,
  config: CityConfig,
  rng: RNG
): Building {
  const origin = polyCentroid(lot.footprint);
  const rot = lot.rotation;
  const footprintArea = polyArea(lot.footprint);
  let tier: ResidentialTier =
    lot.residentialTier ??
    (district.type === 'slums'
      ? 'slum'
      : district.type === 'noble'
        ? 'noble'
        : district.type === 'market'
          ? 'merchant'
          : 'common');
  // Маленький домик (< 23 кл.) даже в знатном районе — это флигель/дом слуг, а не «Богатый дом» на 1 комнату!
  if (lot.type === 'house' && footprintArea < 23 && (tier === 'noble' || tier === 'merchant')) {
    tier = 'common';
  }

  const toLocal = (p: Vec2): Vec2 => (rot === 0 ? p : rotateAround(p, origin, -rot));
  const toWorld = (p: Vec2): Vec2 => (rot === 0 ? p : rotateAround(p, origin, rot));

  const localFootprint = ensurePositiveWinding(lot.footprint.map(toLocal));
  const b = polyBounds(localFootprint);

  let roomPolys: Polygon[] = [];
  let authoredRoles: RoomRole[] | null = null;
  let authoredMaterials: FloorMaterial[] | null = null;

  if (lot.authoredRooms && lot.authoredRooms.length > 0) {
    authoredRoles = [];
    authoredMaterials = [];
    for (const ar of lot.authoredRooms) {
      const lp = ensurePositiveWinding(cleanPoly(ar.polygon.map(toLocal), 0.06));
      if (lp.length >= 3 && polyArea(lp) > 0.8) {
        roomPolys.push(lp);
        authoredRoles.push(ar.role);
        authoredMaterials.push(ar.floorMaterial);
      }
    }
  } else if (lot.type === 'house' && tier === 'slum' && polyArea(localFootprint) < 34) {
    // Нищая лачуга: оставляем ОДНУ общую комнату «6 в 1» без лишних перегородок!
    roomPolys = [localFootprint];
  } else {
    const snapX = rot === 0 ? Math.floor(b.minX) : b.minX;
    const snapY = rot === 0 ? Math.floor(b.minY) : b.minY;
    const snapW = rot === 0 ? Math.ceil(b.maxX) - snapX : b.w;
    const snapH = rot === 0 ? Math.ceil(b.maxY) - snapY : b.h;

    // Богатые и купеческие дома дробятся сильнее (чтобы гарантированно были гостиная, кухня, ванная и спальни!)
    const richBonus = tier === 'noble' ? 0.72 : tier === 'merchant' ? 0.42 : 0.1;
    const minRoomDim = clamp(3.7 - config.roomSplitDetail * 1.1 - richBonus, 2.15, 3.8);
    const maxRoomDim = clamp(7.2 - config.roomSplitDetail * 2.4 - richBonus * 1.6, 3.8, 7.6);
    const maxDepth = tier === 'noble' ? 4 : tier === 'slum' ? 1 : 3;
    const keepMainHall =
      lot.type === 'shop' ||
      lot.type === 'warehouse' ||
      lot.type === 'tavern' ||
      (lot.type === 'house' && (tier === 'noble' || tier === 'merchant'));

    const rawRects: RectBox[] = [];
    bspSplit(
      { x: snapX, y: snapY, w: snapW, h: snapH },
      minRoomDim,
      maxRoomDim,
      keepMainHall,
      0,
      maxDepth,
      rng,
      rawRects
    );

    for (const r of rawRects) {
      const pieces = intersectPolys(rectPoly(r.x, r.y, r.w, r.h), localFootprint);
      for (const p of pieces) {
        if (polyArea(p) > 0.8) roomPolys.push(p);
      }
    }

    // Склеиваем как слишком маленькие комнаты, так и узкие треугольные обрезки
    // (актуально для трапециевидных и скошенных OBB-домов в стиле Watabou!)
    const minRoomArea = tier === 'noble' ? 4.4 : tier === 'merchant' ? 4.8 : 5.4;
    const isSliverOrTiny = (p: Polygon): boolean => {
      const a = polyArea(p);
      if (a < minRoomArea) return true;
      const perim = polyPerimeter(p);
      // Гидравлический радиус (2 * area / perimeter) < 0.78 => слишком узкий коридор-щепка (< 1.56 кл.)
      if (perim > 0.1 && (2 * a) / perim < 0.78) return true;
      const pb = polyBounds(p);
      if (Math.min(pb.w, pb.h) < 1.85) return true;
      return false;
    };

    const unmergeable = new Set<number>();
    for (let guard = 0; guard < 28 && roomPolys.length > 1; guard++) {
      let targetIdx = -1;
      let smallestScore = Infinity;
      for (let i = 0; i < roomPolys.length; i++) {
        if (unmergeable.has(i)) continue;
        if (!isSliverOrTiny(roomPolys[i])) continue;
        const a = polyArea(roomPolys[i]);
        if (a < smallestScore) {
          smallestScore = a;
          targetIdx = i;
        }
      }
      if (targetIdx === -1) break;

      // Перебираем соседей по убыванию длины общей стены (не бросаем цикл при одном неудачном union!)
      const candidates: { j: number; len: number }[] = [];
      for (let j = 0; j < roomPolys.length; j++) {
        if (j === targetIdx) continue;
        const shared = findBestSharedWall(roomPolys[targetIdx], roomPolys[j]);
        if (shared) {
          candidates.push({ j, len: dist(shared[0], shared[1]) });
        }
      }
      candidates.sort((a, b) => b.len - a.len);

      let didMerge = false;
      for (const cand of candidates) {
        const merged = unionPolys([roomPolys[targetIdx], roomPolys[cand.j]]);
        if (merged.length === 1 && polyArea(merged[0]) > 1.0) {
          const hi = Math.max(targetIdx, cand.j);
          const lo = Math.min(targetIdx, cand.j);
          roomPolys.splice(hi, 1);
          roomPolys.splice(lo, 1);
          roomPolys.push(merged[0]);
          unmergeable.clear();
          didMerge = true;
          break;
        }
      }
      if (!didMerge) {
        unmergeable.add(targetIdx);
      }
    }
  }

  if (roomPolys.length === 0) {
    roomPolys = [localFootprint];
    authoredRoles = null;
    authoredMaterials = null;
  }

  interface SharedLink {
    i: number;
    j: number;
    seg: Segment;
    len: number;
  }
  const links: SharedLink[] = [];
  const innerWallsLocal: Segment[] = [];

  for (let i = 0; i < roomPolys.length; i++) {
    for (let j = i + 1; j < roomPolys.length; j++) {
      if (
        authoredRoles &&
        authoredRoles[i] === 'tavern_main' &&
        authoredRoles[j] === 'tavern_main'
      ) {
        continue;
      }
      const seg = findBestSharedWall(roomPolys[i], roomPolys[j]);
      if (seg) {
        const l = dist(seg[0], seg[1]);
        innerWallsLocal.push(seg);
        if (l >= 0.92) links.push({ i, j, seg, len: l });
      }
    }
  }

  const parent = roomPolys.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const unite = (a: number, b: number): boolean => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return false;
    parent[ra] = rb;
    return true;
  };

  if (authoredRoles) {
    for (let i = 0; i < authoredRoles.length; i++) {
      for (let j = i + 1; j < authoredRoles.length; j++) {
        if (authoredRoles[i] === 'tavern_main' && authoredRoles[j] === 'tavern_main') {
          unite(i, j);
        }
      }
    }
  }

  const doorsLocal: Door[] = [];
  const doorWidth = lot.isLandmark || lot.type === 'castle' ? 1.32 : 1.02;
  const shuffledLinks = rng.shuffle(links).sort((a, b) => b.len - a.len);

  const addDoorOnSeg = (seg: Segment, width: number, isEntrance: boolean) => {
    const segLen = dist(seg[0], seg[1]);
    const w = Math.min(width, segLen * 0.65);
    const c = lerp(seg[0], seg[1], rng.range(0.42, 0.58));
    const d = norm(sub(seg[1], seg[0]));
    doorsLocal.push({
      a: add(c, scale(d, -w * 0.5)),
      b: add(c, scale(d, w * 0.5)),
      isEntrance,
    });
  };

  const used = new Set<number>();
  for (let k = 0; k < shuffledLinks.length; k++) {
    if (unite(shuffledLinks[k].i, shuffledLinks[k].j)) {
      addDoorOnSeg(shuffledLinks[k].seg, doorWidth, false);
      used.add(k);
    }
  }
  for (let k = 0; k < shuffledLinks.length; k++) {
    if (!used.has(k) && rng.chance(Math.max(0.32, config.extraDoorChance))) {
      addDoorOnSeg(shuffledLinks[k].seg, doorWidth, false);
    }
  }

  const frontA = toLocal(lot.frontEdge[0]);
  const frontB = toLocal(lot.frontEdge[1]);
  const entW =
    lot.type === 'castle' ||
    lot.type === 'townhall' ||
    lot.type === 'temple' ||
    lot.type === 'tavern' ||
    lot.type === 'manor' ||
    lot.type === 'stables'
      ? 1.9
      : 1.1;

  const isEdgeBlockedByNeighbor = (e1Local: Vec2, e2Local: Vec2): boolean => {
    if (neighborFootprints.length === 0) return false;
    const d = norm(sub(e2Local, e1Local));
    let outN = scale(perp(d), -1);
    const m = mid(e1Local, e2Local);
    if (pointInPoly(add(m, scale(outN, 0.25)), localFootprint)) {
      outN = scale(outN, -1);
    }
    const probeW = toWorld(add(m, scale(outN, 0.72)));
    return neighborFootprints.some((nf) => pointInPoly(probeW, nf));
  };

  let entranceRoomIdx = 0;
  let bestFrontSeg: Segment = [frontA, frontB];
  let bestFrontLen = 0;

  const frontBlocked = isEdgeBlockedByNeighbor(frontA, frontB);
  const frontMidRef = mid(frontA, frontB);

  if (!frontBlocked) {
    for (let r = 0; r < roomPolys.length; r++) {
      if (authoredRoles && (authoredRoles[r] === 'kitchen' || authoredRoles[r] === 'bathroom')) {
        continue;
      }
      for (const [r1, r2] of polyEdges(roomPolys[r])) {
        const shared = sharedEdgeSegment(frontA, frontB, r1, r2, 0.35);
        if (shared && dist(shared[0], shared[1]) > bestFrontLen) {
          bestFrontLen = dist(shared[0], shared[1]);
          bestFrontSeg = shared;
          entranceRoomIdx = r;
        }
      }
    }
  }

  // Если исходный фасад перекрыт соседним домом в плотной OBB-застройке (или не совпал со стеной комнаты),
  // выбираем лучшую ОТКРЫТУЮ наружную стену дома, выходящую на переулок, улицу или двор!
  if (bestFrontLen < 0.9) {
    const outerLocal = polyEdges(localFootprint);
    let bestScore = -Infinity;
    for (const [o1, o2] of outerLocal) {
      if (dist(o1, o2) < 1.2) continue;
      const blocked = isEdgeBlockedByNeighbor(o1, o2);
      for (let r = 0; r < roomPolys.length; r++) {
        if (authoredRoles && (authoredRoles[r] === 'kitchen' || authoredRoles[r] === 'bathroom')) {
          continue;
        }
        for (const [r1, r2] of polyEdges(roomPolys[r])) {
          const shared = sharedEdgeSegment(o1, o2, r1, r2, 0.32);
          if (!shared) continue;
          const sl = dist(shared[0], shared[1]);
          if (sl < 0.95) continue;
          const proximity = -dist(mid(shared[0], shared[1]), frontMidRef) * 0.25;
          const score = (blocked ? -50 : 20) + Math.min(sl, 5.5) * 1.4 + proximity;
          if (score > bestScore) {
            bestScore = score;
            bestFrontLen = sl;
            bestFrontSeg = shared;
            entranceRoomIdx = r;
          }
        }
      }
    }
  }

  const entMidLocal = mid(bestFrontSeg[0], bestFrontSeg[1]);
  const entDir = norm(sub(bestFrontSeg[1], bestFrontSeg[0]));
  const finalEntW = Math.min(entW, Math.max(0.7, dist(bestFrontSeg[0], bestFrontSeg[1]) * 0.62));
  doorsLocal.push({
    a: add(entMidLocal, scale(entDir, -finalEntW * 0.5)),
    b: add(entMidLocal, scale(entDir, finalEntW * 0.5)),
    isEntrance: true,
  });

  if (lot.yardPoly && lot.yardPoly.length >= 3) {
    const localYard = lot.yardPoly.map(toLocal);
    let yardDoorSeg: Segment | null = null;
    let bestYLen = 0;
    for (const [e1, e2] of polyEdges(localFootprint)) {
      for (const [y1, y2] of polyEdges(localYard)) {
        const sh = sharedEdgeSegment(e1, e2, y1, y2, 0.38);
        if (sh && dist(sh[0], sh[1]) > bestYLen) {
          bestYLen = dist(sh[0], sh[1]);
          yardDoorSeg = sh;
        }
      }
    }
    if (yardDoorSeg && bestYLen >= 1.6) {
      const yc = mid(yardDoorSeg[0], yardDoorSeg[1]);
      const yd = norm(sub(yardDoorSeg[1], yardDoorSeg[0]));
      const yw = Math.min(lot.type === 'stables' ? 1.9 : 1.35, bestYLen * 0.5);
      doorsLocal.push({
        a: add(yc, scale(yd, -yw * 0.5)),
        b: add(yc, scale(yd, yw * 0.5)),
        isEntrance: false,
      });
    }
  }

  const outerEdgesLocal = polyEdges(localFootprint);
  const windowsLocal: WindowOpening[] = [];

  for (const [e1, e2] of outerEdgesLocal) {
    const segLen = dist(e1, e2);
    if (segLen < 2.4) continue;
    const d = norm(sub(e2, e1));
    const outwardLocal = scale(perp(d), -1);

    const probeWorld = toWorld(add(mid(e1, e2), scale(outwardLocal, 1.0)));
    const blockedByNeighbor = neighborFootprints.some((nf) => pointInPoly(probeWorld, nf));
    if (blockedByNeighbor) continue;

    const count = segLen > 9.5 ? 3 : segLen > 5.8 ? 2 : 1;
    for (let wi = 0; wi < count; wi++) {
      if (!rng.chance(lot.type === 'temple' || lot.type === 'manor' ? 0.92 : 0.74)) continue;
      const t = (wi + 0.5) / count;
      const c = lerp(e1, e2, t);
      if (doorsLocal.some((dr) => pointToSegmentDist(c, dr.a, dr.b) < 1.3)) continue;

      let hitsInner = false;
      for (const [i1, i2] of innerWallsLocal) {
        if (pointToSegmentDist(c, i1, i2) < 0.7) {
          hitsInner = true;
          break;
        }
      }
      if (hitsInner) continue;

      const winW = lot.type === 'castle' ? 0.75 : lot.type === 'temple' ? 1.35 : 1.1;
      windowsLocal.push({
        a: add(c, scale(d, -winW * 0.5)),
        b: add(c, scale(d, winW * 0.5)),
      });
    }
  }

  const computedRoles = authoredRoles
    ? authoredRoles
    : assignCoherentRoles(roomPolys, entranceRoomIdx, lot.type, tier, district, rng);

  const rooms: Room[] = roomPolys.map((rp, idx) => {
    const worldPoly = ensurePositiveWinding(cleanPoly(rp.map(toWorld), 0.08));
    const role = computedRoles[idx];
    const mat = authoredMaterials
      ? authoredMaterials[idx]
      : pickFloorMaterial(role, lot.type, tier, rng);
    return {
      id: `${id}_r${idx}`,
      role,
      polygon: worldPoly,
      center: polyCentroid(worldPoly),
      floorMaterial: mat,
      props: [],
    };
  });

  const floor0: Floor = {
    level: 0,
    rooms,
    outerWalls: outerEdgesLocal.map(([a, b]) => [toWorld(a), toWorld(b)]),
    innerWalls: innerWallsLocal.map(([a, b]) => [toWorld(a), toWorld(b)]),
    doors: doorsLocal.map((d) => ({
      a: toWorld(d.a),
      b: toWorld(d.b),
      isEntrance: d.isEntrance,
    })),
    windows: windowsLocal.map((w) => ({
      a: toWorld(w.a),
      b: toWorld(w.b),
    })),
  };

  return {
    id,
    type: lot.type,
    residentialTier: tier,
    footprint: lot.footprint,
    frontEdge: lot.frontEdge,
    rotation: lot.rotation,
    wallStyle: lot.wallStyle,
    roofColor: lot.roofColor,
    churchRoofStyle: lot.churchRoofStyle,
    manorStyle: lot.manorStyle,
    rotundaCenter: lot.rotundaCenter,
    rotundaRadius: lot.rotundaRadius,
    districtId: lot.districtId,
    location: buildLocationMeta(lot.type, lot.type === 'house' && roomPolys.length <= 1 && tier === 'noble' ? 'common' : tier, district, locationNum, rng),
    floors: [floor0],
    isLandmark: lot.isLandmark,
    yardPoly: lot.yardPoly,
    yardKind: lot.yardKind,
    awningEdge: lot.awningEdge,
    awningColor: lot.awningColor,
    columns: lot.columns,
    stepsEdge: lot.stepsEdge,
    stallDividers: lot.stallDividers,
    buttresses: lot.buttresses,
    floorPattern: lot.floorPattern,
    authoredRooms: lot.authoredRooms,
  };
}
