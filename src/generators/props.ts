import { RNG } from '../core/rng';
import {
  isPavedGreenSliver,
  offsetPoly,
  pointInPoly,
  pointInPolyWithHoles,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
} from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import {
  runBlockEventScript,
  runChaoticCulDeSacBazaarScript,
  runRhythmicStreetDecorScript,
  type DecorEnvCheckers,
} from './urban_scripts';
import {
  add,
  angleOf,
  dist,
  dot,
  lerp,
  mid,
  norm,
  perp,
  pointToSegmentDist,
  rotate,
  scale,
  sub,
} from '../core/vec';
import type {
  Bridge,
  Building,
  CitadelData,
  CityBlock,
  CityConfig,
  District,
  Door,
  FarmField,
  InnerWallData,
  OuterDefenseData,
  Plaza,
  Polygon,
  PolygonWithHoles,
  PropItem,
  PropKind,
  RiverData,
  Road,
  Room,
  SeaData,
  Tower,
  Vec2,
} from '../types';

const RUG_COLORS = ['#7c2d2d', '#2e4a6b', '#5d3d68', '#6e522d', '#345943', '#7a4532'];
const BED_COLORS = ['#7c3030', '#315273', '#436345', '#6c4f7a', '#8c6239', '#6e3a4b'];
const SLUM_BED_COLORS = ['#6e6250', '#595446', '#75634a'];
const STALL_COLORS = ['#a63b32', '#355f8f', '#b0862e', '#3c7349', '#7d4473'];

function effectiveFootprintDims(kind: PropKind, w: number, h: number): { ew: number; eh: number } {
  if (kind === 'table' || kind === 'feast_table') {
    return { ew: w + 0.14, eh: h + 0.54 };
  }
  if (kind === 'round_table') {
    return { ew: w + 0.42, eh: h + 0.42 };
  }
  if (kind === 'counter') {
    return { ew: w + 0.12, eh: h + 0.46 };
  }
  if (kind === 'hearth') {
    return { ew: w + 0.16, eh: h + 0.16 };
  }
  if (kind === 'arcane_circle' || kind === 'thermal_pool') {
    return { ew: w * 0.92, eh: h * 0.92 };
  }
  if (kind === 'roulette_table' || kind === 'gaming_table') {
    return { ew: w + 0.42, eh: h + 0.42 };
  }
  if (kind === 'quest_board' || kind === 'prison_bars' || kind === 'stage_curtain') {
    return { ew: w + 0.14, eh: h + 0.18 };
  }
  if (kind === 'gold_pile' || kind === 'training_dummy' || kind === 'cauldron') {
    return { ew: w + 0.22, eh: h + 0.22 };
  }
  return { ew: w + 0.08, eh: h + 0.08 };
}

function getObbCorners(pos: Vec2, w: number, h: number, angle: number): Vec2[] {
  const hw = w * 0.5;
  const hh = h * 0.5;
  return [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ].map((c) => add(pos, rotate(c, angle)));
}

function obbsOverlap(
  posA: Vec2,
  wA: number,
  hA: number,
  angA: number,
  posB: Vec2,
  wB: number,
  hB: number,
  angB: number
): boolean {
  const rA = Math.hypot(wA, hA) * 0.5;
  const rB = Math.hypot(wB, hB) * 0.5;
  if (dist(posA, posB) >= rA + rB) return false;

  const cornersA = getObbCorners(posA, wA, hA, angA);
  const cornersB = getObbCorners(posB, wB, hB, angB);

  const axes: Vec2[] = [
    { x: Math.cos(angA), y: Math.sin(angA) },
    { x: -Math.sin(angA), y: Math.cos(angA) },
    { x: Math.cos(angB), y: Math.sin(angB) },
    { x: -Math.sin(angB), y: Math.cos(angB) },
  ];

  for (const axis of axes) {
    let minA = Infinity;
    let maxA = -Infinity;
    for (const p of cornersA) {
      const proj = dot(p, axis);
      if (proj < minA) minA = proj;
      if (proj > maxA) maxA = proj;
    }

    let minB = Infinity;
    let maxB = -Infinity;
    for (const p of cornersB) {
      const proj = dot(p, axis);
      if (proj < minB) minB = proj;
      if (proj > maxB) maxB = proj;
    }

    if (maxA <= minB || maxB <= minA) return false;
  }

  return true;
}

function canPlaceInRoom(
  kind: PropKind,
  pos: Vec2,
  w: number,
  h: number,
  angle: number,
  safeRoomPoly: Polygon,
  doors: Door[],
  existing: PropItem[],
  allowOnRug = true
): boolean {
  const { ew, eh } = kind === 'rug' ? { ew: w, eh: h } : effectiveFootprintDims(kind, w, h);
  const corners = getObbCorners(pos, ew, eh, angle);

  if (!pointInPoly(pos, safeRoomPoly)) return false;
  for (let i = 0; i < 4; i++) {
    const c = corners[i];
    if (!pointInPoly(c, safeRoomPoly)) return false;
    if (!pointInPoly(mid(c, corners[(i + 1) % 4]), safeRoomPoly)) return false;
  }

  if (kind !== 'rug') {
    for (const d of doors) {
      const dMid = mid(d.a, d.b);
      const dLen = dist(d.a, d.b);
      const dAng = angleOf(sub(d.b, d.a));
      if (obbsOverlap(pos, ew, eh, angle, dMid, dLen + 0.2, 1.02, dAng)) {
        return false;
      }
    }
  }

  for (const other of existing) {
    if (kind === 'rug') {
      if (!allowOnRug && other.kind === 'rug') {
        if (obbsOverlap(pos, ew, eh, angle, other.pos, other.w, other.h, other.angle)) {
          return false;
        }
      }
      continue;
    }
    if (allowOnRug && other.kind === 'rug') continue;

    const od = effectiveFootprintDims(other.kind, other.w, other.h);
    if (obbsOverlap(pos, ew, eh, angle, other.pos, od.ew, od.eh, other.angle)) {
      return false;
    }
  }

  return true;
}

/**
 * Надёжное размещение пристенной мебели:
 * - Отступ от стены `eh * 0.5 + 0.26` строго БОЛЬШЕ `safePoly` inset (`0.16`) -> мебель ВСЕГДА
 *   проходит проверку границ комнаты!
 * - Проверяет направление нормали `inward` внутрь комнаты (работает даже при любом обходе вершин).
 * - Пробует детерминированные точки вдоль каждой стены + при необходимости слегка сжимает (0.85×)
 *   или поворачивает предмет на 90°, чтобы кровати, ванны, очаги и шкафы гарантированно ставились!
 */
function tryPlaceAlongWall(
  room: Room,
  safePoly: Polygon,
  doors: Door[],
  kind: PropKind,
  w: number,
  h: number,
  rng: RNG,
  color?: string,
  allowShrink = true,
  variant?: PropItem['variant']
): boolean {
  const scales = allowShrink ? [1.0, 0.86] : [1.0];
  const edges = rng.shuffle(polyEdges(room.polygon));
  const tSamples = [0.5, 0.28, 0.72, 0.18, 0.82, 0.38, 0.62];

  for (const sc of scales) {
    const tw = w * sc;
    const th = h * sc;
    const { eh } = effectiveFootprintDims(kind, tw, th);

    for (const [a, b] of edges) {
      const eLen = dist(a, b);
      if (eLen < tw + 0.26) continue;

      const dir = norm(sub(b, a));
      let inward = perp(dir);
      // Страховка: убеждаемся, что inward действительно указывает ВНУТРЬ комнаты!
      if (!pointInPoly(add(mid(a, b), scale(inward, 0.35)), room.polygon)) {
        inward = scale(inward, -1);
      }
      const angle = angleOf(dir);

      for (const baseT of tSamples) {
        const t = Math.min(0.88, Math.max(0.12, baseT + rng.range(-0.04, 0.04)));
        const wallPt = lerp(a, b, t);
        const pos = add(wallPt, scale(inward, eh * 0.5 + 0.26));

        if (canPlaceInRoom(kind, pos, tw, th, angle, safePoly, doors, room.props, true)) {
          room.props.push({ kind, pos, w: tw, h: th, angle, color, variant });
          return true;
        }
      }
    }
  }
  return false;
}

function tryPlaceCenter(
  room: Room,
  safePoly: Polygon,
  doors: Door[],
  kind: PropKind,
  w: number,
  h: number,
  angle: number,
  rng: RNG,
  color?: string,
  allowOnRug = true,
  allowShrink = true,
  variant?: PropItem['variant']
): boolean {
  const b = polyBounds(room.polygon);
  const scales = allowShrink && kind !== 'rug' ? [1.0, 0.86] : [1.0];

  const candidates: Vec2[] = [
    room.center,
    { x: room.center.x + rng.range(-0.7, 0.7), y: room.center.y + rng.range(-0.7, 0.7) },
  ];
  for (const fx of [0.3, 0.5, 0.7]) {
    for (const fy of [0.3, 0.5, 0.7]) {
      candidates.push({
        x: b.minX + b.w * fx,
        y: b.minY + b.h * fy,
      });
    }
  }
  for (let i = 0; i < 8; i++) {
    candidates.push({
      x: rng.range(b.minX + 0.45, b.maxX - 0.45),
      y: rng.range(b.minY + 0.45, b.maxY - 0.45),
    });
  }

  for (const sc of scales) {
    const tw = w * sc;
    const th = h * sc;
    for (const pos of candidates) {
      if (kind === 'rug' && room.props.some((p) => p.kind === 'rug')) return false;
      if (canPlaceInRoom(kind, pos, tw, th, angle, safePoly, doors, room.props, allowOnRug)) {
        room.props.push({ kind, pos, w: tw, h: th, angle, color, variant });
        return true;
      }
    }
  }
  return false;
}

/**
 * ДЕТАЛИЗИРОВАННАЯ ОСМЫСЛЕННАЯ ОБСТАНОВКА ДЛЯ КАЖДОГО КЛАССА И НАЗНАЧЕНИЯ КОМНАТЫ:
 * - Нищая лачуга (`slum`): «6 в 1» — печка-очаг, 1–2 узких лежака, тесный стол, сундук и бочка в одной комнате!
 * - Ванная комната (`bathroom`): деревянная/медная ванна (`bathtub`), умывальник, коврик, лавка и бочка с водой!
 * - Мастерская (`workshop`): столярный/ремесленный верстак (`workbench`), сундук, ящики, бочки, стеллаж!
 * - Гостиная (`living_room`): ковёр, камин-очаг, обеденный/гостевой стол со стульями и свечами, книжный шкаф, лавка, сундук!
 * - Спальня (`bedroom`): кровать (или 2), платяной шкаф (`wardrobe`), сундук (`chest`), ковёр и столик!
 * - Кухня (`kitchen`): каменная печь, разделочный стол с едой (`prep_table`), буфет, бочки и ящики!
 */
export function populateBuildingProps(
  building: Building,
  config: CityConfig,
  rng: RNG
): void {
  const density = config.furnitureDensity;
  if (density <= 0.02) return;

  const floor = building.floors[0];
  if (!floor) return;

  const frontDir = norm(sub(building.frontEdge[1], building.frontEdge[0]));
  const frontInward = perp(frontDir);
  const frontMid = mid(building.frontEdge[0], building.frontEdge[1]);
  const frontAng = angleOf(frontDir);
  const baseAngle = building.rotation;
  const tier = building.residentialTier ?? 'common';
  // Единый бюджет достатка/значимости дома (0 = беднота, 1 = горожане, 2 = зажиточные, 3 = знать, 4 = знаковые/дворцы)
  const budgetTier: 0 | 1 | 2 | 3 | 4 =
    building.isLandmark || building.type === 'castle' || building.type === 'royal_palace' || building.type === 'grand_estate'
      ? 4
      : tier === 'noble' || building.type === 'manor'
        ? 3
        : tier === 'merchant' || building.type === 'tavern'
          ? 2
          : tier === 'slum'
            ? 0
            : 1;
  const tableVariant: PropItem['variant'] =
    budgetTier === 0 ? 'poor' : budgetTier >= 3 ? 'noble' : 'common';
  const chestVariant: PropItem['variant'] =
    budgetTier >= 3 || building.type === 'bank' || building.type === 'guard_hq' || building.type === 'castle'
      ? 'iron'
      : undefined;

  let tavernHallIdx = 0;

  for (const room of floor.rooms) {
    const area = polyArea(room.polygon);
    if (area < 3.2) continue;

    const safePoly = offsetPoly(room.polygon, 0.16);
    const checkPoly = safePoly.length >= 3 ? safePoly : room.polygon;

    // === УНИКАЛЬНАЯ АВТОРСКАЯ ОБСТАНОВКА ДЛЯ ВСЕХ 30 ЗНАКОВЫХ ЗДАНИЙ (v59)! ===
    const rc = room.center;
    const rBox = polyBounds(room.polygon);
    const rw = rBox.w;
    const rh = rBox.h;
    const bType = building.type;

    const putCustom = (kind: PropKind, pos: Vec2, w: number, h: number, ang: number, color?: string): boolean => {
      if (!canPlaceInRoom(kind, pos, w, h, ang, checkPoly, floor.doors, room.props, true)) return false;
      room.props.push({ kind, pos, w, h, angle: ang, color });
      return true;
    };

    // 1. БАШНЯ МАГОВ / КОЛЛЕГИЯ (`mages_guild`, по Справочнику Ч.6 #17):
    //    Стойка приёма заказов у входа + кольцо библиотек гримуаров + алхимические верстаки + витрины артефактов + кафедра + фиолетовая печать!
    if (bType === 'mages_guild' && room.role === 'rotunda') {
      const minD = Math.min(rw, rh);
      const circSz = Math.min(4.3, Math.max(2.8, minD * 0.33));
      room.props.push({ kind: 'arcane_circle', pos: rc, w: circSz, h: circSz, angle: baseAngle });

      // Определяем угол входа, чтобы стойка приёма заказов стояла напротив входа, а мебель шла по свободному периметру!
      const entDoor = floor.doors.find((d) => d.isEntrance) ?? floor.doors[0];
      const entAng = entDoor ? angleOf(sub(mid(entDoor.a, entDoor.b), rc)) : baseAngle - Math.PI * 0.5;
      // Сектор круговой лестницы расположен в [baseAngle + 0.65π .. baseAngle + 1.25π] — обходим его стороной!
      const wallRingR = minD * 0.39;
      const midRingR = minD * 0.29;

      // 1a. Стойка приёма заказов / регистратора магов чуть правее входа
      const recAng = entAng + 0.42;
      putCustom('counter', { x: rc.x + Math.cos(recAng) * midRingR, y: rc.y + Math.sin(recAng) * midRingR }, 2.15, 0.68, recAng + Math.PI * 0.5);

      // 1b. Кольцо из 10 слотов вдоль круглой стены (библиотеки гримуаров, витрины артефактов, верстаки, стол архимага, очаг!)
      const slots: { offset: number; kind: PropKind; w: number; h: number; rMult?: number }[] = [
        { offset: -0.58, kind: 'bookshelf', w: 1.75, h: 0.52 },
        { offset: -1.05, kind: 'display_case', w: 1.45, h: 0.58 },
        { offset: -1.52, kind: 'bookshelf', w: 1.75, h: 0.52 },
        { offset: -2.02, kind: 'workbench', w: 1.65, h: 0.74 },
        { offset: 0.92, kind: 'alembic', w: 1.35, h: 0.95, rMult: 0.92 },
        { offset: 1.38, kind: 'desk', w: 1.55, h: 0.88, rMult: 0.90 },
        { offset: 1.86, kind: 'bookshelf', w: 1.75, h: 0.52 },
        { offset: 2.34, kind: 'telescope', w: 1.15, h: 1.15, rMult: 0.90 },
        { offset: 2.82, kind: 'globe', w: 0.78, h: 0.78, rMult: 0.86 },
        { offset: -2.52, kind: 'filing_cabinet', w: 1.55, h: 0.54 },
      ];
      for (const sl of slots) {
        const a = entAng + sl.offset;
        const rr = wallRingR * (sl.rMult ?? 1.0);
        const pos: Vec2 = { x: rc.x + Math.cos(a) * rr, y: rc.y + Math.sin(a) * rr };
        putCustom(sl.kind, pos, sl.w, sl.h, a + Math.PI * 0.5);
      }

      // 1c. 4 канделябра / эфирных светильника вокруг арканной печати + железный сундук с реагентами
      const candR = circSz * 0.58 + 0.35;
      for (let k = 0; k < 4; k++) {
        const a = entAng + Math.PI * 0.25 + (k / 4) * Math.PI * 2;
        const cp: Vec2 = { x: rc.x + Math.cos(a) * candR, y: rc.y + Math.sin(a) * candR };
        if (canPlaceInRoom('candelabra', cp, 0.45, 0.45, 0, checkPoly, floor.doors, room.props, true)) {
          room.props.push({ kind: 'candelabra', pos: cp, w: 0.46, h: 0.46, angle: 0 });
        }
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.02, 0.62, rng, undefined, true, 'iron');
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.6, 0.52, rng);
      continue;
    }

    // 2. ГЛАДИАТОРСКАЯ АРЕНА (`arena`): тренировочные манекены, стойки оружия и факелы по периметру ринга!
    if (bType === 'arena' && room.role === 'rotunda') {
      const ringR = Math.min(rw, rh) * 0.22;
      for (let k = 0; k < 4; k++) {
        const a = baseAngle + (k / 4) * Math.PI * 2 + Math.PI * 0.25;
        const p: Vec2 = { x: rc.x + Math.cos(a) * ringR, y: rc.y + Math.sin(a) * ringR };
        if (k % 2 === 0) putCustom('training_dummy', p, 0.85, 0.85, a);
        else putCustom('weapon_rack', p, 1.6, 0.5, a + Math.PI * 0.5);
      }
      for (let k = 0; k < 4; k++) {
        const a = baseAngle + (k / 4) * Math.PI * 2;
        const lp: Vec2 = { x: rc.x + Math.cos(a) * (ringR * 1.32), y: rc.y + Math.sin(a) * (ringR * 1.32) };
        room.props.push({ kind: 'lamp', pos: lp, w: 0.48, h: 0.48, angle: 0 });
      }
      continue;
    }

    // 3. ГОРОДСКИЕ ТЕРМЫ / БАНИ (`bathhouse`, Справочник Ч.3 #30): ступенчатый мраморный бассейн + ширмы + канапе + растения + канделябры + печь!
    if (bType === 'bathhouse' && room.role === 'rotunda') {
      const poolW = Math.min(rw * 0.56, 5.2);
      const poolH = Math.min(rh * 0.52, 4.0);
      room.props.push({ kind: 'thermal_pool', pos: rc, w: Math.max(3.4, poolW), h: Math.max(2.6, poolH), angle: baseAngle });
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'sofa', 1.75, 0.72, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.75, 0.52, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'folding_screen', 1.65, 0.52, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'washstand', 0.95, 0.68, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'tiled_stove', 1.1, 1.1, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.66, 0.66, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.66, 0.66, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'candelabra', 0.5, 0.5, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'candelabra', 0.5, 0.5, rng);
      continue;
    }

    // 4. ИГОРНЫЙ ДОМ / КАЗИНО (`casino`): золотая рулетка + зелёные карточные столы + барная стойка!
    if (bType === 'casino' && (room.role === 'tavern_main' || room.role === 'tavern_lounge')) {
      room.props.push({ kind: 'roulette_table', pos: rc, w: 2.35, h: 1.55, angle: baseAngle });
      const dU: Vec2 = { x: Math.cos(baseAngle), y: Math.sin(baseAngle) };
      const dV: Vec2 = { x: -dU.y, y: dU.x };
      for (const sgn of [-1, 1]) {
        putCustom('gaming_table', add(rc, scale(dV, sgn * 2.2)), 1.9, 1.25, baseAngle);
        putCustom('gaming_table', add(rc, scale(dU, sgn * 2.4)), 1.85, 1.2, baseAngle + Math.PI * 0.5);
      }
      room.props.push({ kind: 'chandelier', pos: rc, w: 1.35, h: 1.35, angle: 0, variant: 'crystal' });
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.5, 0.72, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'sofa', 1.75, 0.72, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'clock', 0.85, 0.72, rng);
      continue;
    }

    // 5. ГИЛЬДИЯ ПРИКЛЮЧЕНЦЕВ (`fighters_guild`): дубовая доска квестов + стойка + банкетный стол + очаг!
    if (bType === 'fighters_guild' && room.role === 'tavern_main') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'quest_board', 2.45, 0.55, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.6, 0.72, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.7, 1.0, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', Math.min(3.8, rw * 0.55), Math.min(2.6, rh * 0.45), baseAngle, rng, '#7d2a24', false);
      tryPlaceCenter(room, checkPoly, floor.doors, 'feast_table', Math.min(3.4, rw * 0.48), 1.45, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.75, 0.55, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.74, 0.74, rng);
      continue;
    }

    // 6. КОРОЛЕВСКИЙ БАНК (`bank`): аккуратное золотое хранилище (стальные сейфы + 1 центральный сундук сокровищ!)
    if (bType === 'bank' && (room.role === 'armory' || room.role === 'storage')) {
      tryPlaceCenter(room, checkPoly, floor.doors, 'gold_pile', 1.85, 1.45, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'safe_vault', 1.35, 0.8, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.08, 0.68, rng, undefined, true, 'iron');
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.08, 0.68, rng, undefined, true, 'iron');
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.52, rng);
      continue;
    }
    if (bType === 'bank' && room.role === 'council') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.9, 0.72, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.5, 0.72, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', Math.min(3.6, rw * 0.5), Math.min(2.4, rh * 0.42), baseAngle, rng, '#7d2d2d', false);
      tryPlaceCenter(room, checkPoly, floor.doors, 'table', 2.2, 1.15, baseAngle, rng);
      continue;
    }

    // 7. КОРОЛЕВСКИЙ ТЕАТР (`theater`): алый занавес сцены + ряды зрительских скамей!
    if (bType === 'theater' && room.role === 'hall') {
      room.props.push({ kind: 'stage_curtain', pos: rc, w: Math.min(rw * 0.78, 7.2), h: Math.min(rh * 0.55, 2.2), angle: baseAngle });
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'wardrobe', 1.3, 0.6, rng);
      continue;
    }
    if (bType === 'theater' && room.role === 'sanctuary') {
      const dV: Vec2 = { x: -Math.sin(baseAngle), y: Math.cos(baseAngle) };
      for (const rowOff of [-1.8, -0.4, 1.0, 2.4]) {
        putCustom('pew', add(rc, scale(dV, rowOff)), Math.min(rw * 0.56, 4.4), 0.58, baseAngle);
      }
      continue;
    }

    // 8. АЛХИМИЧЕСКАЯ ЛАБОРАТОРИЯ (`alchemist_lab`, Справочник Ч.3 #27: сланцевый верстак, медный алембик, аптечный шкаф!)
    if (bType === 'alchemist_lab' && room.role === 'workshop') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'alembic', 1.6, 1.15, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'workbench', 1.95, 0.82, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'filing_cabinet', 1.75, 0.56, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'display_case', 1.45, 0.62, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.7, 0.54, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'cast_iron_stove', 0.95, 0.95, rng);
      continue;
    }

    // 9. ТЮРЬМА (`prison`): железные решётки камер + койки заключённых!
    if (bType === 'prison' && room.role === 'barracks') {
      const dU: Vec2 = { x: Math.cos(baseAngle), y: Math.sin(baseAngle) };
      const dV: Vec2 = { x: -dU.y, y: dU.x };
      for (const sideSgn of [-1, 1]) {
        putCustom('prison_bars', add(rc, scale(dV, sideSgn * 1.15)), Math.min(rw * 0.72, 4.6), 0.34, baseAngle);
        for (const uOff of [-1.5, 1.5]) {
          putCustom('bed', add(add(rc, scale(dU, uOff)), scale(dV, sideSgn * 2.15)), 1.05, 1.55, baseAngle, '#666057');
        }
      }
      continue;
    }

    // 10. ГОРОДСКАЯ ЛЕЧЕБНИЦА / ГОСПИТАЛЬ (`hospital`, по Справочнику Ч.6 #28):
    //     Палата: железные койки ИЗГОЛОВЬЕМ СТРОГО К СТЕНАМ с тумбочками между ними, широкий центральный проход, печь и стол дежурного!
    if (bType === 'hospital' && room.role === 'barracks') {
      const bedW = 1.18;
      const bedH = 1.82;
      const edges = polyEdges(room.polygon);
      // Находим две самые длинные противоположные стены палаты и плотно расставляем вдоль них койки изголовьем к стене!
      const longEdges = [...edges].sort((a, c) => dist(c[0], c[1]) - dist(a[0], a[1])).slice(0, 2);
      for (const [e1, e2] of longEdges) {
        const eLen = dist(e1, e2);
        if (eLen < 3.4) continue;
        const dir = norm(sub(e2, e1));
        let inward = perp(dir);
        if (!pointInPoly(add(mid(e1, e2), scale(inward, 0.4)), room.polygon)) inward = scale(inward, -1);
        const bedAng = angleOf(dir);
        const count = Math.min(4, Math.max(2, Math.floor((eLen - 1.4) / 2.05)));
        for (let bi = 0; bi < count; bi++) {
          const frac = (bi + 0.5) / count;
          const anchor = lerp(e1, e2, 0.12 + frac * 0.76);
          const pos = add(anchor, scale(inward, bedH * 0.5 + 0.24));
          if (canPlaceInRoom('bed', pos, bedW, bedH, bedAng, checkPoly, floor.doors, room.props, true)) {
            room.props.push({ kind: 'bed', pos, w: bedW, h: bedH, angle: bedAng, color: '#dce6e2', variant: 'hospital' });
            // Прикроватная тумбочка с микстурами и свечой рядом с каждой койкой!
            const nsPos = add(add(anchor, scale(dir, bedW * 0.5 + 0.36)), scale(inward, 0.42));
            if (canPlaceInRoom('nightstand', nsPos, 0.52, 0.48, bedAng, checkPoly, floor.doors, room.props, true)) {
              room.props.push({ kind: 'nightstand', pos: nsPos, w: 0.52, h: 0.48, angle: bedAng });
            }
          }
        }
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'tiled_stove', 1.08, 1.08, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'desk', 1.45, 0.84, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'filing_cabinet', 1.65, 0.54, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'washstand', 0.95, 0.68, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'folding_screen', 1.65, 0.54, rng);
      continue;
    }

    // 10b. ГОСПИТАЛЬ — Операционная и Аптека (`hospital` + `workshop`, Справочник Ч.3 #28 & Ч.4 #28/#42/#60):
    if (bType === 'hospital' && room.role === 'workshop') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'surgical_table', 2.05, 1.08, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'shop_counter', 2.15, 0.68, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'filing_cabinet', 1.7, 0.54, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'washstand', 0.95, 0.68, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'folding_screen', 1.55, 0.52, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.52, rng);
      continue;
    }

    // 11. ВЕЛИКАЯ БИБЛИОТЕКА и АКАДЕМИЯ (`library` / `academy`)
    if ((bType === 'library' || bType === 'academy') && room.role === 'council') {
      const dU: Vec2 = { x: Math.cos(baseAngle), y: Math.sin(baseAngle) };
      const dV: Vec2 = { x: -dU.y, y: dU.x };
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', Math.min(4.2, rw * 0.56), Math.min(3.0, rh * 0.46), baseAngle, rng, '#2d4b6b', false);
      tryPlaceCenter(room, checkPoly, floor.doors, 'feast_table', Math.min(3.5, rw * 0.45), 1.35, baseAngle, rng);
      for (const sgn of [-1, 1]) {
        putCustom('bookshelf', add(rc, scale(dV, sgn * 2.3)), 2.2, 0.55, baseAngle);
        putCustom('bookshelf', add(rc, scale(dU, sgn * 2.6)), 2.1, 0.55, baseAngle + Math.PI * 0.5);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 2.1, 0.55, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'filing_cabinet', 1.75, 0.54, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'globe', 0.82, 0.82, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'lectern', 0.86, 0.86, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'clock', 0.84, 0.72, rng);
      if (bType === 'academy') {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'telescope', 1.1, 1.1, rng);
      }
      continue;
    }

    // 12. КРЫТЫЙ БОЛЬШОЙ БАЗАР (`grand_bazaar`): крытые рыночные лотки + центральный фонтан!
    if (bType === 'grand_bazaar' && room.role === 'shop') {
      const dU: Vec2 = { x: Math.cos(baseAngle), y: Math.sin(baseAngle) };
      const dV: Vec2 = { x: -dU.y, y: dU.x };
      for (const vSgn of [-1, 1]) {
        for (const uOff of [-2.4, 0, 2.4]) {
          putCustom('stall', add(add(rc, scale(dU, uOff)), scale(dV, vSgn * 2.15)), 2.0, 1.05, baseAngle, rng.pick(STALL_COLORS));
        }
      }
      room.props.push({ kind: 'fountain', pos: rc, w: 1.85, h: 1.85, angle: 0 });
      // Периметр торгового пассажа: аккуратные ящики с товаром, бочки, лавки и растения по стенам!
      for (let k = 0; k < 3; k++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.84, 0.84, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.72, 0.72, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.65, 0.52, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.65, 0.52, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.68, 0.68, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.68, 0.68, rng);
      continue;
    }

    // 13. ГИЛЬДИЯ ВОРОВ (`thieves_guild`): тайник с золотом и оружием!
    if (bType === 'thieves_guild' && room.role === 'storage') {
      room.props.push({ kind: 'gold_pile', pos: rc, w: 1.75, h: 1.4, angle: baseAngle });
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.05, 0.62, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.5, 0.5, rng);
      continue;
    }

    // --- 0. ОДНОКОМНАТНЫЙ ЖИЛОЙ ДОМ: нищая лачуга «6 в 1» ИЛИ компактная студия горожанина ---
    if (building.type === 'house' && floor.rooms.length === 1) {
      const isSlum = tier === 'slum';
      if (!isSlum && area > 10) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 2.2, 1.5, baseAngle, rng, rng.pick(RUG_COLORS), false);
      }
      const bedCol = isSlum ? rng.pick(SLUM_BED_COLORS) : rng.pick(BED_COLORS);
      // 1. Кровать вдоль стены (или запасной вариант по центру/углу, чтобы никогда не было дома без кровати!)
      if (!tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', isSlum ? 1.05 : 1.22, isSlum ? 1.75 : 1.9, rng, bedCol)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'bed', 1.05, 1.7, baseAngle, rng, bedCol);
      }
      // 2. Печка-очаг
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', isSlum ? 1.3 : 1.48, 0.76, rng);
      // 3. Вторая кровать, если лачуга чуть просторнее
      if (area > 18) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', 1.0, 1.68, rng, bedCol);
      }
      // 4. Обеденный стол
      tryPlaceCenter(room, checkPoly, floor.doors, 'table', isSlum ? 1.4 : 1.65, 0.84, baseAngle, rng);
      // 5. Шкаф / сундук / припасы
      if (!isSlum) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wardrobe', 1.35, 0.58, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.0, 0.55, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.68, 0.68, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.72, 0.72, rng);
      continue;
    }

    // --- 1. ВНУТРЕННЯЯ ВАННАЯ КОМНАТА (гарантированная ванна + умывальник + лавка + коврик!) ---
    if (room.role === 'bathroom') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 1.5, 1.05, baseAngle, rng, '#39627a', false);
      if (!tryPlaceAlongWall(room, checkPoly, floor.doors, 'bathtub', 1.72, 0.96, rng)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'bathtub', 1.55, 0.86, baseAngle, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'washstand', 0.94, 0.66, rng);
      if (budgetTier >= 2) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'toilet', 0.80, 0.84, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.12, 0.45, rng);
      continue;
    }

    // --- 2. РЕМЕСЛЕННАЯ МАСТЕРСКАЯ ---
    if (room.role === 'workshop') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'workbench', 2.2, 0.85, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'workbench', 1.85, 0.82, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.56, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.05, 0.58, rng);
      for (let k = 0; k < Math.round(4 * density); k++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          k % 2 === 0 ? 'crate' : 'barrel',
          0.78,
          0.78,
          rng
        );
      }
      continue;
    }

    // --- 3. ГОСТИНАЯ / ПАРАДНЫЙ ЗАЛ ЖИЛОГО ДОМА (строго по бюджету budgetTier 0..4!) ---
    if (room.role === 'living_room') {
      // Сначала ставим главный стол по центру — а ковёр кладём РОВНО ПОД НИМ, чтобы никогда не разъезжались!
      const tblW = budgetTier >= 3 && area > 18 ? 2.85 : budgetTier === 0 ? 1.55 : 2.0;
      const tblH = budgetTier >= 3 ? 1.18 : budgetTier === 0 ? 0.92 : 1.04;
      const prevLen = room.props.length;
      const placedTable = tryPlaceCenter(
        room,
        checkPoly,
        floor.doors,
        budgetTier >= 3 && area > 22 ? 'feast_table' : 'table',
        tblW,
        tblH,
        baseAngle,
        rng,
        undefined,
        true,
        true,
        tableVariant
      );
      if (placedTable && budgetTier >= 2 && area > 9) {
        const tblProp = room.props[prevLen];
        const rugW = Math.min(Math.sqrt(area) * 0.64, tblProp.w + 1.35);
        const rugH = Math.min(Math.sqrt(area) * 0.50, tblProp.h + 1.15);
        // Вставляем ковёр ПЕРЕД столом, строго в его координатах и угле!
        room.props.splice(prevLen, 0, {
          kind: 'rug',
          pos: { ...tblProp.pos },
          w: rugW,
          h: rugH,
          angle: tblProp.angle,
          color: budgetTier >= 3 ? '#7c2432' : rng.pick(RUG_COLORS),
        });
      }

      // Отопление строго по Матрице Достатка (Ч.1 & Ч.4): буржуйка (0) -> изразцовая печь (1-2) -> мраморный камин (3-4)!
      if (budgetTier === 0) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'cast_iron_stove', 0.92, 0.92, rng);
      } else if (budgetTier <= 2) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'tiled_stove', 1.08, 1.08, rng);
      } else {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.8, 0.86, rng);
      }

      if (budgetTier === 0) {
        // Рабочий / Нижний город (Справочник Ч.4 #2): печка, стол, лавка, окованный сундук, ящик и бочка!
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.35, 0.48, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 0.96, 0.56, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.7, 0.7, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.76, 0.76, rng);
      } else if (budgetTier === 1) {
        // Ремесленник / Горожанин (Справочник Ч.4 #3): буфет/шкаф, сундук, лавка, тумба, полка с книгами и масляная лампа!
        if (area > 11 && placedTable) {
          const tblProp = room.props[prevLen];
          if (tblProp) {
            room.props.splice(prevLen, 0, {
              kind: 'rug',
              pos: { ...tblProp.pos },
              w: Math.min(Math.sqrt(area) * 0.56, tblProp.w + 0.95),
              h: Math.min(Math.sqrt(area) * 0.46, tblProp.h + 0.85),
              angle: tblProp.angle,
              color: rng.pick(RUG_COLORS),
            });
          }
        }
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wardrobe', 1.35, 0.56, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.48, 0.5, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.02, 0.6, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.4, 0.5, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.68, 0.68, rng);
      } else if (budgetTier === 2) {
        // Купцы / зажиточные: диван, книжный шкаф, сундук, канделябр, растение
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'sofa', 1.65, 0.7, rng, '#693f38');
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.65, 0.54, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.08, 0.64, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'candelabra', 0.48, 0.48, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.62, 0.62, rng);
      } else {
        // Знать / Поместья / Знаковые: полный роскошный салон!
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'sofa', 1.8, 0.74, rng, '#7a2f34');
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.75, 0.56, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.65, 0.56, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wine_rack', 1.45, 0.54, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.12, 0.66, rng, undefined, true, 'iron');
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'clock', 0.86, 0.72, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'display_case', 1.45, 0.62, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'globe', 0.78, 0.78, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.64, 0.64, rng);
        if (placedTable && area > 14) {
          room.props.push({ kind: 'chandelier', pos: { ...room.center }, w: 1.35, h: 1.35, angle: 0, variant: 'crystal' });
        }
      }
      continue;
    }

    // --- 4. ХРАМ / СОБОР (авто-замер ширины нефа -> 100% ровные ряды скамей слева и справа от прохода + алтарь!) ---
    if (room.role === 'sanctuary') {
      const b = polyBounds(room.polygon);
      const depthSpan = Math.max(b.w, b.h);

      // Измеряем реальную полуширину нефа влево и вправо от продольной оси храма!
      const probeOrigin = add(frontMid, scale(frontInward, depthSpan * 0.36));
      let halfLeft = 0.5;
      let halfRight = 0.5;
      for (let d = 0.4; d <= 9.0; d += 0.25) {
        if (pointInPoly(add(probeOrigin, scale(frontDir, -d)), checkPoly)) halfLeft = d;
        else break;
      }
      for (let d = 0.4; d <= 9.0; d += 0.25) {
        if (pointInPoly(add(probeOrigin, scale(frontDir, d)), checkPoly)) halfRight = d;
        else break;
      }
      const naveHalfW = Math.min(halfLeft, halfRight);

      // 1. Церемониальная ковровая дорожка строго по оси нефа (ширина не растягивается!)
      const runnerLen = Math.min(9.2, depthSpan * 0.54);
      const runnerW = Math.min(1.45, Math.max(0.95, naveHalfW * 0.44));
      const runnerCenter = add(frontMid, scale(frontInward, runnerLen * 0.5 + 1.15));
      if (pointInPoly(runnerCenter, checkPoly)) {
        room.props.push({
          kind: 'rug',
          pos: runnerCenter,
          w: runnerLen,
          h: runnerW,
          angle: angleOf(frontInward),
          color: '#7a2632',
        });
      }

      // 2. Главный алтарь в апсиде + 2 симметричных канделябра
      const altarDist = Math.min(depthSpan * 0.78, runnerLen + 2.0);
      const altarPos = add(frontMid, scale(frontInward, altarDist));
      const altarW = Math.min(2.2, Math.max(1.3, naveHalfW * 0.72));
      if (pointInPoly(altarPos, checkPoly)) {
        room.props.push({
          kind: 'altar',
          pos: altarPos,
          w: altarW,
          h: 0.98,
          angle: frontAng,
        });
        const candOff = Math.min(altarW * 0.5 + 0.52, naveHalfW - 0.5);
        for (const side of [-1, 1]) {
          const cp = add(altarPos, scale(frontDir, side * candOff));
          if (pointInPoly(cp, checkPoly)) {
            room.props.push({ kind: 'candelabra', pos: cp, w: 0.48, h: 0.48, angle: 0 });
          }
        }
      } else {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'altar', 1.85, 0.95, rng);
      }

      // 2b. Резная кафедра-аналой у алтаря, исповедальня у боковой стены и люстра-колесо (Справочник Ч.4 #34/#54/#69!)
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'confessional', 1.85, 0.95, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'lectern', 0.88, 0.88, rng);
      if (pointInPoly(runnerCenter, checkPoly)) {
        room.props.push({ kind: 'chandelier', pos: runnerCenter, w: 1.55, h: 1.55, angle: 0, variant: 'wheel' });
      }

      // 3. Гарантированные симметричные ряды церковных скамей слева и справа от красной ковровой дорожки!
      const sideClearW = Math.max(0, naveHalfW - runnerW * 0.5 - 0.35);
      if (sideClearW >= 0.65) {
        const pewW = Math.min(1.9, Math.max(0.85, sideClearW * 0.78));
        const sideCenterOff = runnerW * 0.5 + 0.22 + pewW * 0.5;
        const rows = Math.max(3, Math.min(5, Math.floor((runnerLen - 0.4) / 1.28)));
        for (let r = 0; r < rows; r++) {
          const dAlong = 1.7 + r * 1.26;
          for (const side of [-1, 1]) {
            const pewPos = add(add(frontMid, scale(frontInward, dAlong)), scale(frontDir, side * sideCenterOff));
            if (pointInPoly(pewPos, room.polygon)) {
              room.props.push({ kind: 'pew', pos: pewPos, w: pewW, h: 0.54, angle: frontAng });
            }
          }
        }
      }
      continue;
    }

    if (room.role === 'vestry') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', 1.25, 1.95, rng, '#7c3030');
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.55, 0.58, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.05, 0.58, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.76, 0.76, rng);
      continue;
    }

    if (room.role === 'washroom') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, budgetTier >= 2 ? 'toilet' : 'washstand', 0.80, 0.84, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'washstand', 0.92, 0.64, rng);
      continue;
    }

    if (room.role === 'rotunda') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 2.6, 2.6, frontAng, rng, '#8c282e', false);
      tryPlaceCenter(room, checkPoly, floor.doors, 'round_table', 1.5, 1.5, frontAng, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.45, 0.54, rng);
      continue;
    }

    if (room.role === 'tavern_main') {
      const isTopPart = tavernHallIdx++ === 0;
      if (isTopPart) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 4.4, 0.9, rng);
        tryPlaceCenter(room, checkPoly, floor.doors, 'hearth', 1.7, 1.7, frontAng, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 2.0, 0.56, rng);
        for (let t = 0; t < Math.max(2, Math.round(4 * density)); t++) {
          const isRound = t % 2 === 1;
          tryPlaceCenter(
            room,
            checkPoly,
            floor.doors,
            isRound ? 'round_table' : 'table',
            isRound ? 1.25 : 2.1,
            isRound ? 1.25 : 1.0,
            frontAng + (isRound ? 0 : Math.PI * 0.5),
            rng
          );
        }
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wine_rack', 1.65, 0.56, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.65, 0.52, rng);
        room.props.push({ kind: 'chandelier', pos: rc, w: 1.45, h: 1.45, angle: 0, variant: 'wheel' });
      } else {
        tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 1.6, 3.6, frontAng, rng, '#4f6956', false);
        for (let t = 0; t < Math.max(3, Math.round(5 * density)); t++) {
          tryPlaceCenter(
            room,
            checkPoly,
            floor.doors,
            t < 2 ? 'feast_table' : 'table',
            t < 2 ? 2.6 : 1.9,
            1.02,
            frontAng + (t % 2 === 0 ? Math.PI * 0.5 : 0),
            rng
          );
        }
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'sofa', 1.7, 0.72, rng);
      }
      continue;
    }

    if (room.role === 'tavern_lounge') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 2.5, 3.4, frontAng, rng, '#4c6655', false);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 3.6, 0.88, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'wine_rack', 1.6, 0.55, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'sofa', 1.65, 0.7, rng);
      for (let t = 0; t < 3; t++) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'round_table', 1.22, 1.22, frontAng, rng);
      }
      continue;
    }

    if (room.role === 'kitchen') {
      if (!tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.85, 0.9, rng)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.45, 0.78, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.0, 0.7, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'prep_table', 1.85, 0.88, baseAngle, rng);
      if (area > 18) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'prep_table', 1.9, 0.88, frontAng, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'wardrobe', 1.35, 0.56, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.8, 0.8, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.74, 0.74, rng);
      continue;
    }

    if (room.role === 'stall_bay') {
      const fl = dist(building.frontEdge[0], building.frontEdge[1]);
      if (fl >= 6.0) {
        const stallCount = 5;
        for (let i = 0; i < stallCount; i++) {
          const u = ((i + 0.5) / stallCount) * fl;
          const stallPos = add(
            add(building.frontEdge[0], scale(frontDir, u)),
            scale(frontInward, 3.4)
          );
          const hw = Math.min(1.5, fl / stallCount - 0.55);
          if (canPlaceInRoom('hay', stallPos, hw, 1.2, frontAng, checkPoly, floor.doors, room.props, true)) {
            room.props.push({ kind: 'hay', pos: stallPos, w: hw, h: 1.2, angle: frontAng });
          }
        }
      } else {
        for (let k = 0; k < 4; k++) {
          tryPlaceAlongWall(room, checkPoly, floor.doors, 'hay', 1.4, 0.95, rng);
        }
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'water_trough', 1.65, 0.65, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.8, 0.8, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.84, 0.84, rng);
      continue;
    }

    if (room.role === 'forge') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 2.1, 1.05, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'anvil', 1.2, 0.78, frontAng, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'water_trough', 1.4, 0.65, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'coal_pile', 1.3, 1.15, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.7, 0.56, rng);
      continue;
    }

    if (room.role === 'shop') {
      if (area > 8) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 2.6, 1.4, frontAng, rng, '#7c342e', false);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.7, 0.82, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 1.85, 0.75, rng);
      if (area > 16) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'handcart', 1.8, 1.0, frontAng + 0.15, rng);
      }
      for (let k = 0; k < Math.max(2, Math.round(3.5 * density)); k++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.65, 0.58, rng);
      }
      for (let k = 0; k < Math.round(4.5 * density); k++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          rng.chance(0.35) ? 'barrel' : 'crate',
          0.78,
          0.78,
          rng
        );
      }
      continue;
    }

    if (room.role === 'throne') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 4.2, 2.4, baseAngle, rng, '#7c2128', false);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'throne', 1.9, 1.45, rng, '#8a232b');
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 2.1, 0.96, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'feast_table', 3.8, 1.2, baseAngle, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'feast_table', 3.6, 1.2, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.75, 0.56, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.75, 0.56, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.75, 0.6, rng);
      continue;
    }

    if (room.role === 'barracks') {
      if (area > 18) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'rug', 1.35, 4.2, baseAngle, rng, '#822026', false);
      }
      const beds = Math.max(4, Math.round(Math.min(10, area / 5.2) * density));
      for (let i = 0; i < beds; i++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          'bed',
          1.12,
          1.9,
          rng,
          i % 2 === 0 ? '#4d6b44' : '#525b66'
        );
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.6, 0.52, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.6, 0.52, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'feast_table', 2.4, 1.02, baseAngle, rng);
      continue;
    }

    const wantsRug =
      room.role === 'council' ||
      room.role === 'bedroom' ||
      room.role === 'hall' ||
      building.type === 'manor';

    const rugProb =
      room.role === 'council' ? 0.95 : building.type === 'manor' ? 0.92 : 0.62;

    if (wantsRug && area > 8.5 && rng.chance(rugProb * density)) {
      const rw = Math.min(4.0, Math.sqrt(area) * 0.56);
      const rh = Math.min(2.6, Math.sqrt(area) * 0.4);
      const rugCol =
        room.role === 'council'
          ? building.type === 'manor'
            ? '#7c2432'
            : '#2a466b'
          : rng.pick(RUG_COLORS);
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', rw, rh, baseAngle, rng, rugCol, false);
    }

    if (room.role === 'armory') {
      const racks = Math.max(3, Math.round(5 * density));
      for (let i = 0; i < racks; i++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.6, 0.54, rng);
      }
      tryPlaceCenter(room, checkPoly, floor.doors, 'table', 1.9, 0.95, baseAngle, rng);
      for (let i = 0; i < Math.round(4 * density); i++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          rng.chance(0.5) ? 'crate' : 'barrel',
          0.82,
          0.82,
          rng
        );
      }
    } else if (room.role === 'council') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'negotiation_table', 3.3, 1.35, frontAng, rng);
      room.props.push({ kind: 'chandelier', pos: rc, w: 1.4, h: 1.4, angle: 0, variant: 'crystal' });
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.85, 0.88, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'filing_cabinet', 1.75, 0.54, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'lectern', 0.86, 0.86, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'clock', 0.84, 0.72, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'globe', 0.8, 0.8, rng);
      for (let i = 0; i < Math.max(1, Math.round(2 * density)); i++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.65, 0.54, rng);
      }
    } else if (room.role === 'bedroom') {
      const bedCol = budgetTier === 0 ? rng.pick(SLUM_BED_COLORS) : rng.pick(BED_COLORS);
      const bedW = budgetTier >= 3 ? 1.55 : budgetTier === 0 ? 1.12 : 1.32;
      const bedH = budgetTier >= 3 ? 2.05 : budgetTier === 0 ? 1.75 : 1.88;
      const bedVar: PropItem['variant'] =
        budgetTier === 0 ? 'slum' : budgetTier >= 3 ? 'canopy' : 'common';
      // Кровать ВСЕГДА ставится изголовьем к стене (никогда не переворачивается боком!)
      const placedBed =
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', bedW, bedH, rng, bedCol, true, bedVar) ||
        tryPlaceCenter(room, checkPoly, floor.doors, 'bed', bedW, bedH, baseAngle, rng, bedCol, true, true, bedVar);

      if (placedBed && area > 16 && budgetTier <= 2 && rng.chance(0.45 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', 1.22, 1.82, rng, rng.pick(BED_COLORS));
      }

      if (budgetTier === 0) {
        // Рабочий: кровать + окованный сундук + ящик + табурет/лавка
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 0.92, 0.54, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.74, 0.74, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.15, 0.45, rng);
      } else if (budgetTier === 1) {
        // Горожанин: кровать + платяной шкаф + сундук + прикроватная тумбочка + коврик!
        if (area > 10) {
          tryPlaceCenter(room, checkPoly, floor.doors, 'rug', Math.min(2.2, Math.sqrt(area) * 0.46), Math.min(1.6, Math.sqrt(area) * 0.36), baseAngle, rng, rng.pick(RUG_COLORS), false);
        }
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wardrobe', 1.35, 0.56, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.0, 0.58, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'nightstand', 0.6, 0.52, rng);
      } else if (budgetTier === 2) {
        // Купцы: + коврик + шкаф + письменный стол + сундук
        if (area > 9) {
          tryPlaceCenter(room, checkPoly, floor.doors, 'rug', Math.min(2.6, Math.sqrt(area) * 0.52), Math.min(1.85, Math.sqrt(area) * 0.4), baseAngle, rng, rng.pick(RUG_COLORS), false);
        }
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wardrobe', 1.45, 0.6, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.06, 0.6, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'desk', 1.35, 0.76, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'nightstand', 0.6, 0.54, rng);
      } else {
        // Знать / Поместья / Замки: королевские покои (ковёр + шкаф + стол + книжный шкаф + сундук + канделябр + цветок)
        if (area > 10) {
          tryPlaceCenter(room, checkPoly, floor.doors, 'rug', Math.min(3.1, Math.sqrt(area) * 0.56), Math.min(2.15, Math.sqrt(area) * 0.44), baseAngle, rng, rng.pick(RUG_COLORS), false);
        }
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wardrobe', 1.5, 0.62, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'desk', 1.45, 0.82, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.45, 0.54, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.1, 0.64, rng, undefined, true, chestVariant);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'washstand', 0.92, 0.66, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'folding_screen', 1.55, 0.5, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'clock', 0.82, 0.7, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.58, 0.58, rng);
      }
    } else if (room.role === 'storage') {
      // Склад / кладовая: все ящики, бочки и винные стойки плотно расставлены ПО СТЕНАМ (0 ящиков, болтающихся по центру!)
      const items = Math.max(3, Math.round(Math.min(12, area / 3.2) * density));
      if (budgetTier >= 2 && area > 10) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'wine_rack', 1.65, 0.58, rng);
      }
      for (let k = 0; k < items; k++) {
        const isBarrel = rng.chance(0.48);
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          isBarrel ? 'barrel' : 'crate',
          isBarrel ? 0.78 : 0.86,
          isBarrel ? 0.78 : 0.86,
          rng
        );
      }
      if (budgetTier >= 2) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.02, 0.6, rng, undefined, true, chestVariant);
      }
    } else {
      // Общий зал / прихожая — строго по бюджету дома!
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', budgetTier >= 3 ? 1.65 : 1.4, 0.8, rng);
      const prevL = room.props.length;
      const placedT = tryPlaceCenter(
        room,
        checkPoly,
        floor.doors,
        'table',
        budgetTier === 0 ? 1.45 : budgetTier >= 3 ? 2.2 : 1.8,
        budgetTier === 0 ? 0.88 : 1.0,
        baseAngle,
        rng,
        undefined,
        true,
        true,
        tableVariant
      );
      if (placedT && budgetTier >= 2 && area > 10) {
        const tp = room.props[prevL];
        room.props.splice(prevL, 0, {
          kind: 'rug',
          pos: { ...tp.pos },
          w: tp.w + 1.15,
          h: tp.h + 1.0,
          angle: tp.angle,
          color: rng.pick(RUG_COLORS),
        });
      }
      if (budgetTier >= 1) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'chest', 1.02, 0.58, rng, undefined, true, chestVariant);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.48, 0.5, rng);
      }
      if (budgetTier >= 2) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.54, rng);
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'potted_plant', 0.58, 0.58, rng);
      }
      if (budgetTier >= 3) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'sofa', 1.65, 0.7, rng, '#6e3a3a');
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'candelabra', 0.48, 0.48, rng);
      }
    }
  }
}

export function generateStreetProps(
  config: CityConfig,
  wallOuterPoly: Polygon,
  towers: Tower[],
  innerWall: InnerWallData | null,
  outerDefense: OuterDefenseData | null,
  plazas: Plaza[],
  roads: Road[],
  suburbRoads: Road[],
  pavedSurface: PolygonWithHoles[],
  unifiedWater: PolygonWithHoles[],
  moatPoly: PolygonWithHoles[],
  river: RiverData | null,
  sea: SeaData | null,
  bridges: Bridge[],
  citadels: CitadelData[],
  districts: District[],
  fields: FarmField[],
  blocks: CityBlock[],
  buildings: Building[],
  rng: RNG
): PropItem[] {
  const props: PropItem[] = [];
  const streetD = config.streetPropsDensity;
  const greenD = config.greeneryDensity;
  const districtById = new Map<string, District>(districts.map((d) => [d.id, d]));

  // 100% СИНХРОНИЗАЦИЯ С РЕНДЕРОМ (v52): отфильтровываем из дыр `pavedSurface` ровно те же
  // обрезки, что замащивает `terrain.ts` (`isPavedGreenSliver`) ->
  // НИ ОДНО дерево, куст, живая изгородь или клумба НИКОГДА не прорастут сквозь брусчатку!
  const effectivePavedSurface = pavedSurface.map((pwh) => ({
    outer: pwh.outer,
    holes: pwh.holes.filter((h) => !isPavedGreenSliver(h, Boolean(config.urbanizedPaving))),
  }));

  const isOnAnyRoad = (pt: Vec2, extraPad = 0.2): boolean => {
    const checkPts: Vec2[] =
      extraPad > 0.08
        ? [
            pt,
            { x: pt.x + extraPad, y: pt.y },
            { x: pt.x - extraPad, y: pt.y },
            { x: pt.x, y: pt.y + extraPad },
            { x: pt.x, y: pt.y - extraPad },
          ]
        : [pt];

    for (const cp of checkPts) {
      if (effectivePavedSurface.some((pwh) => pointInPolyWithHoles(cp, pwh))) return true;
    }
    for (const sr of suburbRoads) {
      if (nearestOnPolyline(pt, sr.points).dist < sr.width * 0.5 + extraPad) return true;
    }
    return false;
  };

  const allGardenBeds: Polygon[] = blocks.flatMap((blk) => blk.gardenBeds);
  const isNearAnyGardenBed = (pt: Vec2, pad = 0.85): boolean => {
    for (const bed of allGardenBeds) {
      if (bed.length < 3) continue;
      if (pointInPoly(pt, bed)) return true;
      for (const [b1, b2] of polyEdges(bed)) {
        if (pointToSegmentDist(pt, b1, b2) < pad) return true;
      }
    }
    return false;
  };

  const isInWaterOrMoat = (pt: Vec2): boolean => {
    if (sea && (pointInPoly(pt, sea.waterPoly) || pointInPoly(pt, sea.beachPoly))) return true;
    if (unifiedWater.some((w) => pointInPolyWithHoles(pt, w))) return true;
    if (moatPoly.some((m) => pointInPolyWithHoles(pt, m))) return true;
    return false;
  };

  const isOnRiverBank = (pt: Vec2): boolean =>
    river ? river.bankPolys.some((bp) => pointInPoly(pt, bp)) : false;

  const bridgeExclusionPolys: Polygon[] = bridges.map((br) => {
    const bDir: Vec2 = { x: Math.cos(br.angle), y: Math.sin(br.angle) };
    const bSide: Vec2 = { x: -bDir.y, y: bDir.x };
    const hl = br.length * 0.5 + 4.8;
    const hw = br.width * 0.5 + 1.8;
    return [
      add(add(br.center, scale(bDir, -hl)), scale(bSide, -hw)),
      add(add(br.center, scale(bDir, hl)), scale(bSide, -hw)),
      add(add(br.center, scale(bDir, hl)), scale(bSide, hw)),
      add(add(br.center, scale(bDir, -hl)), scale(bSide, hw)),
    ];
  });

  const isOnBridge = (pt: Vec2): boolean =>
    bridges.some((br) => pointInPoly(pt, br.polygon)) ||
    bridgeExclusionPolys.some((bp) => pointInPoly(pt, bp));

  const isOnInnerOrOuterFort = (pt: Vec2, pad = 1.2): boolean => {
    if (innerWall) {
      for (const [e1, e2] of polyEdges(innerWall.outline)) {
        if (pointToSegmentDist(pt, e1, e2) < innerWall.thickness * 0.5 + pad) return true;
      }
      if (innerWall.towers.some((t) => dist(pt, t.center) < t.radius + pad)) return true;
      if (innerWall.bastions.some((bs) => pointInPoly(pt, bs.polygon))) return true;
    }
    if (outerDefense) {
      if (outerDefense.palisadeOutline.length >= 3) {
        for (const [e1, e2] of polyEdges(outerDefense.palisadeOutline)) {
          if (pointToSegmentDist(pt, e1, e2) < pad + 0.9) return true;
        }
      }
      if (outerDefense.watchtowers.some((t) => dist(pt, t.center) < t.radius + pad)) return true;
      if (outerDefense.ravelins.some((r) => pointInPoly(pt, r.glacisPoly ?? r.polygon))) return true;
    }
    return false;
  };

  const buildingBoxes = buildings.map((b) => ({
    b,
    box: polyBounds(b.footprint),
    yardBox: b.yardPoly ? polyBounds(b.yardPoly) : null,
  }));

  const isClearOfAllBuildings = (pt: Vec2, radius = 0, ignoreYards = false): boolean => {
    const margin = radius + 0.55;
    for (const item of buildingBoxes) {
      const { b, box, yardBox } = item;
      if (
        pt.x >= box.minX - margin &&
        pt.x <= box.maxX + margin &&
        pt.y >= box.minY - margin &&
        pt.y <= box.maxY + margin
      ) {
        if (pointInPoly(pt, b.footprint)) return false;
        for (const [e1, e2] of polyEdges(b.footprint)) {
          if (pointToSegmentDist(pt, e1, e2) < margin) return false;
        }
      }
      if (!ignoreYards && b.yardPoly && yardBox) {
        if (
          pt.x >= yardBox.minX - radius &&
          pt.x <= yardBox.maxX + radius &&
          pt.y >= yardBox.minY - radius &&
          pt.y <= yardBox.maxY + radius
        ) {
          if (pointInPoly(pt, b.yardPoly)) return false;
        }
      }
    }
    return true;
  };

  // --- 0. Декор в собственных дворах знаковых зданий ---
  for (const b of buildings) {
    if (!b.yardPoly || b.yardPoly.length < 3) continue;
    const safeYard = offsetPoly(b.yardPoly, 0.55);
    const zone = safeYard.length >= 3 ? safeYard : b.yardPoly;
    const yc = polyCentroid(zone);
    const yb = polyBounds(zone);
    const frontAng = angleOf(sub(b.frontEdge[1], b.frontEdge[0]));

    const yardProps: PropItem[] = [];
    const placeInYard = (kind: PropKind, w: number, h: number, angle: number, color?: string) => {
      const { ew, eh } = effectiveFootprintDims(kind, w, h);
      for (let att = 0; att < 22; att++) {
        const pt: Vec2 =
          att === 0
            ? yc
            : { x: rng.range(yb.minX + 0.4, yb.maxX - 0.4), y: rng.range(yb.minY + 0.4, yb.maxY - 0.4) };
        const corners = getObbCorners(pt, ew, eh, angle);
        if (!pointInPoly(pt, zone) || !corners.every((c) => pointInPoly(c, zone))) continue;
        if (!isClearOfAllBuildings(pt, Math.max(ew, eh) * 0.45, true)) continue;
        if (
          yardProps.some((pr) => {
            const od = effectiveFootprintDims(pr.kind, pr.w, pr.h);
            return obbsOverlap(pt, ew, eh, angle, pr.pos, od.ew, od.eh, pr.angle);
          })
        ) {
          continue;
        }
        const item: PropItem = { kind, pos: pt, w, h, angle, color };
        yardProps.push(item);
        props.push(item);
        return;
      }
    };

    if (b.yardKind === 'paddock') {
      placeInYard('water_trough', 1.8, 0.7, frontAng);
      placeInYard('hay', 1.6, 1.1, frontAng + 0.1);
      placeInYard('hay', 1.45, 1.0, frontAng - 0.15);
      placeInYard('hitching_post', 2.1, 0.34, frontAng);
    } else if (b.yardKind === 'forge_yard') {
      placeInYard('coal_pile', 1.5, 1.3, frontAng);
      placeInYard('water_trough', 1.4, 0.65, frontAng);
      placeInYard('anvil', 1.1, 0.72, frontAng);
      placeInYard('barrel', 0.8, 0.8, 0);
    } else if (b.yardKind === 'patio') {
      if (b.type === 'fighters_guild' || b.type === 'guard_hq') {
      placeInYard('training_dummy', 0.9, 0.9, frontAng);
      placeInYard('training_dummy', 0.9, 0.9, frontAng + 0.35);
      placeInYard('weapon_rack', 1.6, 0.55, frontAng);
      placeInYard('bench', 1.5, 0.5, frontAng);
    } else if (b.type === 'royal_palace' || b.type === 'grand_estate' || b.type === 'abbey') {
      placeInYard('fountain', 2.4, 2.4, 0);
      placeInYard('flowerbed', 2.1, 1.0, frontAng);
      placeInYard('flowerbed', 2.1, 1.0, frontAng);
      placeInYard('bench', 1.6, 0.5, frontAng);
      placeInYard('bench', 1.6, 0.5, frontAng + Math.PI * 0.5);
    } else if (b.type === 'alchemist_lab' || b.type === 'hospital') {
      placeInYard('flowerbed', 2.1, 1.0, frontAng);
      placeInYard('flowerbed', 2.1, 1.0, frontAng);
      placeInYard('bench', 1.5, 0.5, frontAng);
    } else if (b.type === 'tavern') {
        placeInYard('round_table', 1.35, 1.35, 0);
        placeInYard('round_table', 1.35, 1.35, 0);
        placeInYard('water_trough', 1.55, 0.62, frontAng);
        placeInYard('hitching_post', 1.9, 0.34, frontAng);
        placeInYard('barrel', 0.8, 0.8, 0);
      } else if (b.type === 'townhall') {
        placeInYard('statue', 1.8, 1.8, 0);
        placeInYard('bench', 1.6, 0.5, frontAng);
      } else {
        placeInYard('weapon_rack', 1.6, 0.56, frontAng);
        placeInYard('crate', 0.88, 0.88, frontAng);
        placeInYard('barrel', 0.8, 0.8, 0);
      }
    } else if (b.yardKind === 'garden') {
      placeInYard('fountain', 2.0, 2.0, 0);
      placeInYard('flowerbed', 2.2, 1.1, frontAng);
      placeInYard('flowerbed', 2.0, 1.0, frontAng);
      placeInYard('bench', 1.55, 0.5, frontAng);
      placeInYard('bush', 1.2, 1.2, 0);
      placeInYard('bush', 1.1, 1.1, 0);
      placeInYard('tree', 2.1, 2.1, 0);
    }
  }

  // --- 0.5. БОЛЬШОЙ ПОРТ v8: строящиеся корпуса внутри сухих доков, лес, краны и грузы на настилах/пирсах! ---
  if (sea) {
    const dryDocks = sea.dryDocks ?? [];
    if (dryDocks.length > 0) {
      for (let dIdx = 0; dIdx < dryDocks.length; dIdx++) {
        const dd = dryDocks[dIdx];
        const dockDir: Vec2 = { x: Math.cos(dd.angle), y: Math.sin(dd.angle) };
        const dockSide = perp(dockDir);

        // Строящийся остов корабля лежит СТРОГО ВНУТРИ углублённого сухого дока!
        if (dd.hasHull) {
          props.push({
            kind: 'shipyard_hull',
            pos: add(dd.pos, scale(dockDir, 0.25)),
            w: dd.length * 0.82,
            h: dd.width * 0.66,
            angle: dd.angle,
          });
        }

        // Штабеля корабельного леса и бочки смолы на боковых помостах сухого дока
        const timberSide = dIdx % 2 === 0 ? -1 : 1;
        props.push({
          kind: 'timber_pile',
          pos: add(
            add(dd.pos, scale(dockDir, -0.4)),
            scale(dockSide, timberSide * (dd.width * 0.5 + 2.35))
          ),
          w: 2.6,
          h: 1.15,
          angle: dd.angle + rng.range(-0.08, 0.08),
        });
        props.push({
          kind: 'barrel',
          pos: add(
            add(dd.pos, scale(dockDir, -dd.length * 0.5 - 0.7)),
            scale(dockSide, -timberSide * (dd.width * 0.3))
          ),
          w: 0.74,
          h: 0.74,
          angle: 0,
        });
        props.push({
          kind: 'crate',
          pos: add(
            add(dd.pos, scale(dockDir, -dd.length * 0.5 - 0.75)),
            scale(dockSide, -timberSide * (dd.width * 0.3) + 0.95)
          ),
          w: 0.78,
          h: 0.78,
          angle: dd.angle,
        });
      }
    } else {
      for (const slot of sea.shipyardSlots) {
        props.push({
          kind: 'shipyard_hull',
          pos: slot.pos,
          w: slot.length,
          h: slot.width,
          angle: slot.angle,
        });
        const sideN = perp({ x: Math.cos(slot.angle), y: Math.sin(slot.angle) });
        props.push({
          kind: 'timber_pile',
          pos: add(slot.pos, scale(sideN, slot.width * 0.5 + 1.6)),
          w: 2.6,
          h: 1.2,
          angle: slot.angle + 0.08,
        });
      }
    }

    for (const cr of sea.craneSpots) {
      props.push({
        kind: 'crane',
        pos: cr.pos,
        w: 2.6,
        h: 1.4,
        angle: cr.angle,
      });
    }

    // Ящики и бочки вдоль ступенчатых деревянных причалов-настилов
    // --- 0.6. ЖИВЫЕ ПОРТОВЫЕ ГРУЗЫ НА КАМЕННОЙ ПЛАТФОРМЕ (v33):
    // Вместо пустых одиноких повозок — плотные штабеля ящиков, бочек, корабельного леса и торговые лотки
    // у оснований пирсов, верфей и перед портовыми складами!
    if (streetD > 0.1 && sea.quayPoly.length >= 3) {
      const seaOutV: Vec2 =
        sea.side === 'south'
          ? { x: 0, y: 1 }
          : sea.side === 'north'
            ? { x: 0, y: -1 }
            : sea.side === 'east'
              ? { x: 1, y: 0 }
              : { x: -1, y: 0 };
      const seaInV = scale(seaOutV, -1);
      const alongV = perp(seaOutV);
      const quayAng = angleOf(alongV);
      const safeQuay = offsetPoly(sea.quayPoly, 1.0);

      const canPlaceHarborCargo = (pt: Vec2, rad: number): boolean => {
        if (safeQuay.length >= 3 && !pointInPoly(pt, safeQuay)) return false;
        if (pointInPoly(pt, wallOuterPoly)) return false;
        if (isInWaterOrMoat(pt) || isOnBridge(pt) || isOnInnerOrOuterFort(pt, 0.9)) return false;
        if (!isClearOfAllBuildings(pt, rad + 0.55)) return false;
        if ((sea.dryDocks ?? []).some((dd) => pointInPoly(pt, dd.basinPoly) || pointInPoly(pt, dd.wallPoly))) {
          return false;
        }
        if (props.some((pr) => dist(pt, pr.pos) < (pr.w + rad * 2) * 0.45)) return false;
        return true;
      };

      const spawnCargoCluster = (centerPt: Vec2, kindMode: 'crates' | 'timber' | 'market') => {
        if (kindMode === 'timber') {
          if (canPlaceHarborCargo(centerPt, 1.35)) {
            props.push({
              kind: 'timber_pile',
              pos: centerPt,
              w: 2.7,
              h: 1.2,
              angle: quayAng + rng.range(-0.08, 0.08),
            });
          }
          for (const off of [
            { u: 1.9, v: 0.35 },
            { u: -1.8, v: -0.25 },
            { u: 1.4, v: -0.65 },
          ]) {
            const p = add(add(centerPt, scale(alongV, off.u)), scale(seaInV, off.v));
            if (canPlaceHarborCargo(p, 0.45)) {
              props.push({
                kind: rng.chance(0.5) ? 'barrel' : 'crate',
                pos: p,
                w: 0.78,
                h: 0.78,
                angle: quayAng + rng.range(-0.15, 0.15),
              });
            }
          }
          return;
        }

        if (kindMode === 'market') {
          if (canPlaceHarborCargo(centerPt, 1.15)) {
            props.push({
              kind: 'stall',
              pos: centerPt,
              w: 2.2,
              h: 1.15,
              angle: quayAng,
              color: rng.pick(STALL_COLORS),
            });
          }
          const bPt = add(centerPt, scale(alongV, 1.7));
          if (canPlaceHarborCargo(bPt, 0.45)) {
            props.push({ kind: 'barrel', pos: bPt, w: 0.76, h: 0.76, angle: 0 });
          }
          return;
        }

        // Плотный грузовой штабель из 4–6 ящиков и бочек!
        const offsets = [
          { u: -0.85, v: -0.45 },
          { u: 0.05, v: -0.45 },
          { u: 0.95, v: -0.42 },
          { u: -0.5, v: 0.48 },
          { u: 0.45, v: 0.5 },
          { u: 1.35, v: 0.35 },
        ];
        for (const off of offsets) {
          if (!rng.chance(0.84)) continue;
          const p = add(add(centerPt, scale(alongV, off.u)), scale(seaInV, off.v));
          if (!canPlaceHarborCargo(p, 0.42)) continue;
          const isBarrel = rng.chance(0.42);
          props.push({
            kind: isBarrel ? 'barrel' : 'crate',
            pos: p,
            w: isBarrel ? 0.76 : 0.82,
            h: isBarrel ? 0.76 : 0.82,
            angle: quayAng + rng.range(-0.18, 0.18),
          });
        }
      };

      // 1) Грузовые штабеля по обе стороны основания каждого грузового пирса
      for (const pr of sea.piers) {
        if (pr.style !== 'wood') continue;
        for (const sgn of [-1, 1]) {
          const base = add(add(pr.start, scale(seaInV, 3.6)), scale(alongV, sgn * (pr.width * 0.5 + 3.2)));
          spawnCargoCluster(base, rng.chance(0.75) ? 'crates' : 'market');
        }
      }

      // 2) Штабеля корабельного леса и бочек смолы рядом с каждой верфью
      for (const dd of sea.dryDocks ?? []) {
        for (const sgn of [-1, 1]) {
          const base = add(add(dd.pos, scale(seaInV, dd.length * 0.35)), scale(alongV, sgn * (dd.width * 0.5 + 4.4)));
          spawnCargoCluster(base, 'timber');
        }
      }

      // 3) Товарные ящики, бочки, тележки и рыночные лотки перед фасадами портовых зданий
      for (const b of buildings) {
        const bc = polyCentroid(b.footprint);
        if (!pointInPoly(bc, sea.quayPoly) || b.isLighthouse) continue;
        const fm = mid(b.frontEdge[0], b.frontEdge[1]);
        const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
        let fOut = perp(fDir);
        if (dot(fOut, sub(fm, bc)) < 0) fOut = scale(fOut, -1);
        const clusterPt = add(fm, scale(fOut, 1.8));
        if (b.type === 'warehouse') {
          spawnCargoCluster(clusterPt, 'crates');
        } else if (b.type === 'shop') {
          spawnCargoCluster(clusterPt, rng.chance(0.65) ? 'market' : 'crates');
        } else if (b.type === 'tavern') {
          spawnCargoCluster(clusterPt, 'crates');
          const benchPt = add(add(fm, scale(fOut, 1.25)), scale(fDir, -2.2));
          if (canPlaceHarborCargo(benchPt, 0.65)) {
            props.push({ kind: 'bench', pos: benchPt, w: 1.65, h: 0.52, angle: angleOf(fDir) });
          }
        } else if (b.type === 'smithy') {
          spawnCargoCluster(clusterPt, 'timber');
        } else if (rng.chance(0.55)) {
          spawnCargoCluster(clusterPt, 'crates');
        }
      }

      // 4) Оживлённый причальный променад вдоль всей набережной (грузы, шатры, тележки и фонари — v45)
      if (sea.coastLine.length >= 6) {
        const qS = Math.floor(sea.coastLine.length * 0.11);
        const qE = Math.ceil(sea.coastLine.length * 0.89);
        for (let ci = qS; ci <= qE; ci += 2) {
          const cp = sea.coastLine[ci];
          const promPt = add(cp, scale(seaInV, 3.0));
          const mode = ci % 6 === 0 ? 'market' : ci % 4 === 0 ? 'timber' : 'crates';
          spawnCargoCluster(promPt, mode);

          // Тележка грузчиков на променаде
          if (ci % 4 === 1) {
            const cartPt = add(cp, scale(seaInV, 4.6));
            if (canPlaceHarborCargo(cartPt, 1.15)) {
              props.push({
                kind: 'handcart',
                pos: cartPt,
                w: 1.9,
                h: 1.0,
                angle: quayAng + rng.range(-0.22, 0.22),
              });
            }
          }

          // Портовые фонари вдоль набережной и проспекта
          if (ci % 3 === 0) {
            const lampPt = add(cp, scale(seaInV, 1.45));
            if (canPlaceHarborCargo(lampPt, 0.35) && !props.some((pr) => pr.kind === 'lamp' && dist(pr.pos, lampPt) < 6.5)) {
              props.push({ kind: 'lamp', pos: lampPt, w: 0.45, h: 0.45, angle: 0 });
            }
          }
        }
      }
    }

    if (streetD > 0.1) {
      for (const bw of sea.boardwalks ?? []) {
        const bc = polyCentroid(bw.polygon);
        const bDir: Vec2 = { x: Math.cos(bw.angle), y: Math.sin(bw.angle) };
        for (const off of [-1.8, 1.8]) {
          if (!rng.chance(0.72 * streetD)) continue;
          const p = add(bc, scale(bDir, off));
          if (!pointInPoly(p, bw.polygon)) continue;
          props.push({
            kind: rng.chance(0.55) ? 'crate' : 'barrel',
            pos: p,
            w: 0.72,
            h: 0.72,
            angle: bw.angle + rng.range(-0.18, 0.18),
          });
        }
      }
    }

    if (streetD > 0.1) {
      for (const pier of sea.piers) {
        const pDir = norm(sub(pier.end, pier.start));
        const pPerp = perp(pDir);
        const len = dist(pier.start, pier.end);
        for (let d = 2.6; d < len - 2.4; d += 3.4) {
          if (!rng.chance(0.7 * streetD)) continue;
          const side = rng.chance(0.5) ? 1 : -1;
          const pos = add(
            add(pier.start, scale(pDir, d)),
            scale(pPerp, side * (pier.width * 0.24))
          );
          props.push({
            kind: rng.chance(0.55) ? 'crate' : 'barrel',
            pos,
            w: 0.72,
            h: 0.72,
            angle: pier.angle + rng.range(-0.2, 0.2),
          });
        }
      }
    }
  }

  // --- 1. Площади ---
  if (streetD > 0.02) {
    for (const pl of plazas) {
      if (pl.centerpiece === 'fountain') {
        props.push({
          kind: 'fountain',
          pos: pl.center,
          w: Math.min(4.0, pl.radius * 0.52),
          h: Math.min(4.0, pl.radius * 0.52),
          angle: 0,
        });
      } else if (pl.centerpiece === 'statue') {
        props.push({
          kind: 'statue',
          pos: pl.center,
          w: Math.min(2.8, pl.radius * 0.42),
          h: Math.min(2.8, pl.radius * 0.42),
          angle: 0,
        });
      } else if (pl.centerpiece === 'execution') {
        // Лобное место / Площадь казни (эшафот с виселицей, плахой и позорным столбом!)
        props.push({
          kind: 'scaffold',
          pos: pl.center,
          w: Math.min(4.6, Math.max(3.4, pl.radius * 0.56)),
          h: Math.min(4.6, Math.max(3.4, pl.radius * 0.56)),
          angle: 0,
        });
      } else if (pl.centerpiece === 'herald') {
        // Площадь глашатая (трибуна оглашения указов с колоколом и доской объявлений!)
        props.push({
          kind: 'herald_podium',
          pos: pl.center,
          w: Math.min(3.4, Math.max(2.6, pl.radius * 0.44)),
          h: Math.min(3.4, Math.max(2.6, pl.radius * 0.44)),
          angle: 0,
        });
      } else if (pl.centerpiece === 'well') {
        props.push({ kind: 'well', pos: pl.center, w: 1.9, h: 1.9, angle: 0 });
      }

      const benchCount = Math.round(4 * streetD);
      const benchR = Math.min(pl.radius * 0.62, 3.8);
      for (let i = 0; i < benchCount; i++) {
        const a = (i / Math.max(1, benchCount)) * Math.PI * 2 + 0.4;
        const pos = {
          x: pl.center.x + Math.cos(a) * benchR,
          y: pl.center.y + Math.sin(a) * benchR,
        };
        if (pointInPoly(pos, pl.polygon) && isClearOfAllBuildings(pos, 0.85)) {
          props.push({ kind: 'bench', pos, w: 1.5, h: 0.5, angle: a + Math.PI * 0.5 });
        }
      }

      if (pl.centerpiece === 'market' || rng.chance(0.65 * streetD)) {
        const stallTarget = Math.round((pl.centerpiece === 'market' ? 6 : 3) * streetD);
        const edges = rng.shuffle(polyEdges(pl.polygon));
        let placed = 0;
        for (const [a, b] of edges) {
          if (placed >= stallTarget) break;
          if (dist(a, b) < 2.6) continue;
          const dir = norm(sub(b, a));
          const inward = perp(dir);
          const pos = add(mid(a, b), scale(inward, 1.4));
          if (
            dist(pos, pl.center) > 2.8 &&
            isClearOfAllBuildings(pos, 1.15) &&
            !props.some((pr) => dist(pos, pr.pos) < 2.3)
          ) {
            props.push({
              kind: 'stall',
              pos,
              w: 2.1,
              h: 1.1,
              angle: angleOf(dir),
              color: rng.pick(STALL_COLORS),
            });
            placed++;
          }
        }
      }
    }

    // 2. ФОРМАЛИЗОВАННЫЙ СКРИПТ РИТМИЧНОЙ УЛИЧНОЙ МЕБЕЛИ, БУЛЬВАРОВ И БАЗАРНЫХ ТУПИКОВ (v58)!
    const urbanPavedRoads = roads.filter((r) => r.tier !== 'dirt' && !r.id.startsWith('r_port_') && r.points.length >= 2);
    const isInDrivingLane = (pt: Vec2, pad = 0.0): boolean => {
      for (const r of urbanPavedRoads) {
        if (nearestOnPolyline(pt, r.points).dist < r.width * 0.44 + pad) return true;
      }
      return false;
    };
    const isNearDoorway = (pt: Vec2, rad = 1.35): boolean => {
      for (const b of buildings) {
        const fl = b.floors[0];
        if (!fl) continue;
        for (const d of fl.doors) {
          if (d.isEntrance && dist(pt, mid(d.a, d.b)) < rad) return true;
        }
      }
      return false;
    };
    const isNearIntersection = (pt: Vec2, roadId: string, pad = 1.8): boolean => {
      for (const r of urbanPavedRoads) {
        if (r.id === roadId) continue;
        if (nearestOnPolyline(pt, r.points).dist < r.width * 0.5 + pad) return true;
      }
      return false;
    };

    const streetCheckers: DecorEnvCheckers = {
      isInDrivingLane,
      isOnAnyRoad,
      isInWaterOrMoat,
      isOnBridge,
      isOnRiverBank,
      isOnInnerOrOuterFort,
      isNearAnyGardenBed,
      isClearOfAllBuildings,
      isNearDoorway,
      isNearIntersection,
    };

    runRhythmicStreetDecorScript(
      config,
      roads,
      plazas,
      buildings,
      river,
      sea,
      wallOuterPoly,
      streetCheckers,
      props,
      rng
    );
    runChaoticCulDeSacBazaarScript(config, roads, streetCheckers, props, rng);
  }

  // --- 2.5. Общественные многоместные уборные (`public_latrine`) у таверн, казарм, базаров и арены (v77)! ---
  if (streetD > 0.05) {
    for (const b of buildings) {
      if (b.type !== 'tavern' && b.type !== 'barracks' && b.type !== 'grand_bazaar' && b.type !== 'arena') {
        continue;
      }
      if (b.footprint.length < 3) continue;
      const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
      let backOut = perp(fDir);
      const bCen = polyCentroid(b.footprint);
      const bb = polyBounds(b.footprint);
      if (dot(backOut, sub(bCen, mid(b.frontEdge[0], b.frontEdge[1]))) < 0) backOut = scale(backOut, -1);

      for (const angOff of [0, Math.PI * 0.5, -Math.PI * 0.5]) {
        const dirTry =
          angOff === 0
            ? backOut
            : {
                x: backOut.x * Math.cos(angOff) - backOut.y * Math.sin(angOff),
                y: backOut.x * Math.sin(angOff) + backOut.y * Math.cos(angOff),
              };
        const latPt = add(bCen, scale(dirTry, Math.max(bb.w, bb.h) * 0.5 + 1.55));
        if (
          pointInPoly(latPt, wallOuterPoly) &&
          isClearOfAllBuildings(latPt, 1.25) &&
          !isOnAnyRoad(latPt, 1.0) &&
          !isInWaterOrMoat(latPt) &&
          !isOnBridge(latPt) &&
          !props.some((pr) => dist(pr.pos, latPt) < 2.2)
        ) {
          props.push({
            kind: 'public_latrine',
            pos: latPt,
            w: 2.35,
            h: 1.32,
            angle: angleOf(fDir),
          });
          break;
        }
      }
    }
  }

  // --- 3. Декор во дворах ВСЕХ цитаделей ---
  for (const cit of citadels) {
    const citSafe = offsetPoly(cit.innerPoly, 1.5);
    const zone = citSafe.length >= 3 ? citSafe : cit.innerPoly;
    const cb = polyBounds(zone);
    let hasCitWell = false;
    let hasCitCart = false;

    for (let attempt = 0; attempt < 36; attempt++) {
      const pt: Vec2 = { x: rng.range(cb.minX, cb.maxX), y: rng.range(cb.minY, cb.maxY) };
      if (!pointInPoly(pt, zone)) continue;
      if (dist(pt, cit.gate.pos) < 3.6) continue;
      if (cit.towers.some((t) => dist(pt, t.center) < t.radius + 1.3)) continue;
      if (!isClearOfAllBuildings(pt, hasCitWell ? 0.9 : 1.15)) continue;
      if (props.some((pr) => dist(pt, pr.pos) < 2.4)) continue;

      if (!hasCitWell) {
        props.push({ kind: 'well', pos: pt, w: 1.55, h: 1.55, angle: 0 });
        hasCitWell = true;
      } else if (!hasCitCart && cit.isPrimary) {
        props.push({ kind: 'cart', pos: pt, w: 2.3, h: 1.15, angle: rng.range(0, Math.PI) });
        hasCitCart = true;
      } else {
        const isCrate = rng.chance(0.6);
        props.push({
          kind: isCrate ? 'crate' : 'barrel',
          pos: pt,
          w: 0.82,
          h: 0.82,
          angle: rng.range(0, Math.PI),
        });
      }
    }
  }

  // --- 4. Речные острова ---
  if (river && greenD > 0.1) {
    for (const isl of river.islandPolys) {
      const safeIsl = offsetPoly(isl, 1.1);
      const zone = safeIsl.length >= 3 ? safeIsl : isl;
      const ib = polyBounds(zone);
      const target = Math.max(2, Math.round((polyArea(zone) / 13) * greenD));
      for (let k = 0; k < target * 4; k++) {
        const pt: Vec2 = { x: rng.range(ib.minX, ib.maxX), y: rng.range(ib.minY, ib.maxY) };
        if (!pointInPoly(pt, zone) || isOnAnyRoad(pt, 0.3) || isInWaterOrMoat(pt)) continue;
        const isTree = rng.chance(0.48);
        const sz = isTree ? rng.range(1.8, 2.9) : rng.range(0.9, 1.5);
        if (!isClearOfAllBuildings(pt, sz * 0.5)) continue;
        if (props.some((pr) => dist(pt, pr.pos) < (pr.w + sz) * 0.52)) continue;
        props.push({ kind: isTree ? 'tree' : 'bush', pos: pt, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
      }
    }
  }

  // --- 5. Внутренние дворы, ГОРОДСКИЕ ПАРКИ и СТИХИЙНЫЕ РЫНКИ НА ПЛИТКЕ (v57)! ---
  for (const blk of blocks) {
    if (blk.courtyardPoly.length < 3) continue;
    const courtArea = polyArea(blk.courtyardPoly);
    if (courtArea < 12) continue;

    const blkDist = districtById.get(blk.districtId);
    const isRichBlock = blkDist?.type === 'noble' || blkDist?.type === 'market';

    const safeCourt = offsetPoly(blk.courtyardPoly, 1.0);
    const zone = safeCourt.length >= 3 ? safeCourt : blk.courtyardPoly;
    const cb = polyBounds(zone);
    const courtCenter = polyCentroid(zone);

    // 5A-5C. ФОРМАЛИЗОВАННЫЕ СКРИПТЫ: ГОРОДСКИЕ ПАРКИ, СТИХИЙНЫЕ РЫНКИ/ОБОЗЫ/ЯРМАРКИ И ЛИЧНЫЕ САДЫ (v58)!
    const blkCheckers: DecorEnvCheckers = {
      isInDrivingLane: (pt, pad = 0) =>
        roads.some((r) => r.tier !== 'dirt' && r.points.length >= 2 && nearestOnPolyline(pt, r.points).dist < r.width * 0.44 + pad),
      isOnAnyRoad,
      isInWaterOrMoat,
      isOnBridge,
      isOnRiverBank,
      isOnInnerOrOuterFort,
      isNearAnyGardenBed,
      isClearOfAllBuildings,
      isNearDoorway: () => false,
      isNearIntersection: () => false,
    };
    if (runBlockEventScript(blk, blkDist, config, citadels, blkCheckers, props, rng)) {
      continue;
    }

    if (streetD > 0.25 && courtArea > 36 && rng.chance(0.42 * streetD)) {
      // Ищем чистое место под колодец (сначала центр, если там огород — аккуратно сдвигаем рядом с ним!)
      const wellCands: Vec2[] = [
        courtCenter,
        { x: courtCenter.x + 2.6, y: courtCenter.y },
        { x: courtCenter.x - 2.6, y: courtCenter.y },
        { x: courtCenter.x, y: courtCenter.y + 2.4 },
        { x: courtCenter.x, y: courtCenter.y - 2.4 },
      ];
      for (const wc of wellCands) {
        if (
          pointInPoly(wc, zone) &&
          !isOnAnyRoad(wc, 0.85) &&
          !isInWaterOrMoat(wc) &&
          !isOnInnerOrOuterFort(wc, 1.2) &&
          !isNearAnyGardenBed(wc, 1.15) &&
          isClearOfAllBuildings(wc, 1.35) &&
          !citadels.some((c) => pointInPoly(wc, c.outerPoly)) &&
          !props.some((pr) => dist(wc, pr.pos) < (pr.w + 1.55) * 0.65)
        ) {
          const isNobleGarden = blkDist?.type === 'noble' && courtArea > 50;
          props.push({
            kind: isNobleGarden ? 'fountain' : 'well',
            pos: wc,
            w: isNobleGarden ? 2.1 : 1.55,
            h: isNobleGarden ? 2.1 : 1.55,
            angle: 0,
          });
          break;
        }
      }
    }

    // УХОЖЕННЫЕ ДЕКОРАТИВНЫЕ САДЫ (клумбы и скамейки) во дворах Знатного, Торгового и Жилого районов (v36)!
    if (
      greenD > 0.15 &&
      courtArea > 32 &&
      (isRichBlock || (blkDist?.type === 'residential' && blk.gardenBeds.length === 0))
    ) {
      const flowerTarget = isRichBlock ? 2 : 1;
      let flowersPlaced = 0;
      for (let att = 0; att < 14 && flowersPlaced < flowerTarget; att++) {
        const pt: Vec2 = { x: rng.range(cb.minX + 0.8, cb.maxX - 0.8), y: rng.range(cb.minY + 0.8, cb.maxY - 0.8) };
        if (!pointInPoly(pt, zone) || isOnAnyRoad(pt, 1.25) || isInWaterOrMoat(pt)) continue;
        if (isNearAnyGardenBed(pt, 1.1) || !isClearOfAllBuildings(pt, 1.3)) continue;
        if (props.some((pr) => dist(pt, pr.pos) < (pr.w + 2.1) * 0.6)) continue;
        props.push({
          kind: 'flowerbed',
          pos: pt,
          w: 2.1,
          h: 1.05,
          angle: rng.pick([0, Math.PI * 0.5]),
        });
        flowersPlaced++;
      }
      if (isRichBlock && rng.chance(0.7)) {
        for (let att = 0; att < 10; att++) {
          const pt: Vec2 = { x: rng.range(cb.minX + 0.8, cb.maxX - 0.8), y: rng.range(cb.minY + 0.8, cb.maxY - 0.8) };
          if (!pointInPoly(pt, zone) || isOnAnyRoad(pt, 0.85) || isInWaterOrMoat(pt)) continue;
          if (!isClearOfAllBuildings(pt, 1.1) || props.some((pr) => dist(pt, pr.pos) < 1.9)) continue;
          props.push({ kind: 'bench', pos: pt, w: 1.55, h: 0.5, angle: rng.pick([0, Math.PI * 0.5]) });
          break;
        }
      }
    }

    // Уличные деревянные сортиры (outhouse) ТОЛЬКО внутри просторных закрытых дворов (courtArea >= 32, не у мостов и улиц!)
    if (!isRichBlock && streetD > 0.2 && courtArea >= 32 && rng.chance(blkDist?.type === 'slums' ? 0.78 : 0.44)) {
      for (let att = 0; att < 12; att++) {
        const pt: Vec2 = { x: rng.range(cb.minX, cb.maxX), y: rng.range(cb.minY, cb.maxY) };
        if (!pointInPoly(pt, zone) || isOnAnyRoad(pt, 0.75) || isInWaterOrMoat(pt) || isOnBridge(pt)) continue;
        if (blk.paths.some(([pa, pb]) => pointToSegmentDist(pt, pa, pb) < 1.1)) continue;
        if (isNearAnyGardenBed(pt, 0.95)) continue;
        if (!isClearOfAllBuildings(pt, 0.85)) continue;
        if (props.some((pr) => dist(pt, pr.pos) < 1.8)) continue;
        props.push({
          kind: 'outhouse',
          pos: pt,
          w: 1.05,
          h: 1.05,
          angle: rng.pick([0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5]),
        });
        break;
      }
    }

    if (greenD > 0.2) {
      for (const [f1, f2] of blk.fences) {
        const flen = dist(f1, f2);
        if (flen < 2.0 || !rng.chance(0.62 * greenD)) continue;
        const dir = norm(sub(f2, f1));
        const inward = perp(dir);
        const pos = add(mid(f1, f2), scale(inward, 0.5));
        const hwLen = Math.min(flen * 0.82, 3.2);
        const hEndA = add(pos, scale(dir, -hwLen * 0.48));
        const hEndB = add(pos, scale(dir, hwLen * 0.48));
        const hedgeClear =
          pointInPoly(pos, blk.courtyardPoly) &&
          pointInPoly(hEndA, blk.courtyardPoly) &&
          pointInPoly(hEndB, blk.courtyardPoly) &&
          !isOnAnyRoad(pos, 0.85) &&
          !isOnAnyRoad(hEndA, 0.75) &&
          !isOnAnyRoad(hEndB, 0.75) &&
          !isInWaterOrMoat(pos) &&
          isClearOfAllBuildings(pos, 0.55);
        if (hedgeClear) {
          props.push({
            kind: 'hedge',
            pos,
            w: hwLen,
            h: 0.72,
            angle: angleOf(dir),
          });
        }
      }
    }

    if (greenD > 0.05) {
      const greenItems = Math.max(2, Math.round((courtArea / 12) * greenD));
      for (let g = 0; g < greenItems * 4; g++) {
        const cand: Vec2 = {
          x: rng.range(cb.minX, cb.maxX),
          y: rng.range(cb.minY, cb.maxY),
        };
        const isTree = courtArea > 26 && rng.chance(0.36);
        const size = isTree ? rng.range(1.75, 2.85) : rng.range(0.85, 1.55);
        if (!pointInPoly(cand, zone) || isInWaterOrMoat(cand) || isOnAnyRoad(cand, Math.max(0.85, size * 0.58))) continue;
        if (isOnInnerOrOuterFort(cand, 1.0)) continue;
        if (blk.paths.some(([pa, pb]) => pointToSegmentDist(cand, pa, pb) < 0.95)) continue;
        if (isNearAnyGardenBed(cand, Math.max(0.7, size * 0.52))) continue;
        if (!isClearOfAllBuildings(cand, size * 0.52)) continue;
        if (props.some((pr) => dist(cand, pr.pos) < (pr.w + size) * 0.5)) continue;

        props.push({
          kind: isTree ? 'tree' : 'bush',
          pos: cand,
          w: size,
          h: size,
          angle: rng.range(0, Math.PI * 2),
        });
        if (props.length > 3600) break;
      }
    }
  }

  // --- 6. Плодовые деревья в садах ---
  if (greenD > 0.1) {
    for (const f of fields) {
      if (f.crop !== 'orchard') continue;
      const safeF = offsetPoly(f.polygon, 1.2);
      if (safeF.length < 3) continue;
      const fb = polyBounds(safeF);
      for (let y = fb.minY + 1.0; y < fb.maxY - 0.8; y += 3.2) {
        for (let x = fb.minX + 1.0; x < fb.maxX - 0.8; x += 3.2) {
          const pt: Vec2 = { x: x + rng.range(-0.35, 0.35), y: y + rng.range(-0.35, 0.35) };
          if (!pointInPoly(pt, safeF)) continue;
          if (!isClearOfAllBuildings(pt, 1.3)) continue;
          const size = rng.range(1.85, 2.5);
          props.push({ kind: 'tree', pos: pt, w: size, h: size, angle: rng.range(0, Math.PI * 2) });
        }
      }
    }
  }

  // --- 7. Леса, кусты и живая зелень за стенами (обходит портовую набережную, поля, дороги и гласисы) ---
  if (greenD > 0.05) {
    const W = config.gridWidth;
    const H = config.gridHeight;
    const targetOutside = Math.round(((W * H) / 56) * greenD);

    let placedOut = 0;
    for (let attempt = 0; attempt < targetOutside * 6 && placedOut < targetOutside; attempt++) {
      const pos: Vec2 = { x: rng.range(1.0, W - 1.0), y: rng.range(1.0, H - 1.0) };
      if (config.hasWalls && config.wallType !== 'none' && pointInPoly(pos, wallOuterPoly)) continue;
      if (sea) {
        if (pointInPoly(pos, sea.quayPoly)) continue;
        if ((sea.dryDocks ?? []).some((dd) => pointInPoly(pos, dd.basinPoly) || pointInPoly(pos, dd.wallPoly))) {
          continue;
        }
        if ((sea.boardwalks ?? []).some((bw) => pointInPoly(pos, bw.polygon))) continue;
      }
      if (
        isOnAnyRoad(pos, 0.8) ||
        isInWaterOrMoat(pos) ||
        isOnBridge(pos) ||
        isOnRiverBank(pos) ||
        isOnInnerOrOuterFort(pos, 1.5)
      ) {
        continue;
      }
      if (fields.some((f) => pointInPoly(pos, f.polygon))) continue;
      if (!isClearOfAllBuildings(pos, 1.6)) continue;

      if (config.hasWalls && config.wallType !== 'none') {
        let tooCloseWall = false;
        for (const [e1, e2] of polyEdges(wallOuterPoly)) {
          if (pointToSegmentDist(pos, e1, e2) < 1.6) {
            tooCloseWall = true;
            break;
          }
        }
        if (tooCloseWall) continue;
        if (towers.some((t) => dist(pos, t.center) < t.radius + 1.6)) continue;
      }

      const isTree = rng.chance(0.6);
      const size = isTree ? rng.range(2.2, 4.0) : rng.range(0.9, 1.7);
      if (props.some((pr) => dist(pos, pr.pos) < (pr.w + size) * 0.45)) continue;

      props.push({
        kind: isTree ? 'tree' : 'bush',
        pos,
        w: size,
        h: size,
        angle: rng.range(0, Math.PI * 2),
      });
      placedOut++;
    }
  }

  return props;
}
