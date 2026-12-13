import { RNG } from '../core/rng';
import { offsetPoly, pointInPoly, polyArea, polyBounds, polyCentroid, polyEdges } from '../core/poly';
import { add, angleOf, dist, mid, norm, perp, pointToSegmentDist, scale, sub } from '../core/vec';
import type {
  Building,
  BuildingType,
  CityConfig,
  Floor,
  FloorMaterial,
  PropItem,
  PropKind,
  Room,
  RoomRole,
  StaircaseSpec,
  Vec2,
} from '../types';

const LANDMARK_FLOOR_PLANS: Partial<Record<BuildingType, { upperFloors: number; hasCellar: boolean; spiralStairs: boolean }>> = {
  castle: { upperFloors: 3, hasCellar: true, spiralStairs: true },
  royal_palace: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  townhall: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  courthouse: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  guard_hq: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  barracks: { upperFloors: 1, hasCellar: true, spiralStairs: false },
  prison: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  manor: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  grand_estate: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  bank: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  trading_house: { upperFloors: 2, hasCellar: true, spiralStairs: false },
  auction_house: { upperFloors: 1, hasCellar: true, spiralStairs: true },
  grand_bazaar: { upperFloors: 1, hasCellar: true, spiralStairs: false },
  casino: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  tavern: { upperFloors: 2, hasCellar: true, spiralStairs: false },
  arena: { upperFloors: 0, hasCellar: false, spiralStairs: false },
  merchants_guild: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  mages_guild: { upperFloors: 3, hasCellar: true, spiralStairs: true },
  fighters_guild: { upperFloors: 2, hasCellar: true, spiralStairs: false },
  thieves_guild: { upperFloors: 1, hasCellar: true, spiralStairs: true },
  craftsmen_guild: { upperFloors: 1, hasCellar: true, spiralStairs: false },
  smithy: { upperFloors: 1, hasCellar: true, spiralStairs: false },
  stables: { upperFloors: 1, hasCellar: false, spiralStairs: false },
  temple: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  abbey: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  library: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  academy: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  alchemist_lab: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  hospital: { upperFloors: 1, hasCellar: true, spiralStairs: false },
  theater: { upperFloors: 2, hasCellar: true, spiralStairs: true },
  bathhouse: { upperFloors: 1, hasCellar: true, spiralStairs: true },
};

function getFloorPlanMeta(b: Building): { upperFloors: number; hasCellar: boolean; spiralStairs: boolean } {
  if (b.isLighthouse) {
    return { upperFloors: 3, hasCellar: false, spiralStairs: true };
  }
  const preset = LANDMARK_FLOOR_PLANS[b.type];
  if (preset) return preset;

  const area = polyArea(b.footprint);
  if (b.type === 'shop') {
    return { upperFloors: 1, hasCellar: true, spiralStairs: false };
  }
  if (b.type === 'warehouse') {
    return { upperFloors: area > 26 ? 1 : 0, hasCellar: true, spiralStairs: false };
  }
  if (b.type === 'house') {
    // По Справочнику (Ч.4 #2): мелкие лачуги бедняков — строго 1 этаж без подвала;
    // только крупные строения в рабочих слободах (area >= 28) — 2-этажные доходные дома рабочих (комнаты внаём)!
    if (b.residentialTier === 'slum') {
      if (area >= 28) {
        return { upperFloors: 1, hasCellar: false, spiralStairs: false };
      }
      return { upperFloors: 0, hasCellar: false, spiralStairs: false };
    }
    if (b.residentialTier === 'noble' || area > 54) {
      return { upperFloors: 2, hasCellar: true, spiralStairs: false };
    }
    if (b.residentialTier === 'merchant' || area > 30) {
      return { upperFloors: 1, hasCellar: true, spiralStairs: false };
    }
    if (area >= 19) {
      return { upperFloors: 1, hasCellar: true, spiralStairs: false };
    }
    if (area >= 13) {
      return { upperFloors: 0, hasCellar: true, spiralStairs: false };
    }
  }
  return { upperFloors: 0, hasCellar: false, spiralStairs: false };
}

function pickUpperFloorRole(b: Building, level: number, roomIdx: number, totalRooms: number, baseRole: RoomRole): RoomRole {
  const t = b.type;
  if (level < 0) {
    if (t === 'bank' || t === 'royal_palace' || t === 'castle' || t === 'thieves_guild' || t === 'casino') {
      return roomIdx === 0 ? 'vault' : 'cellar';
    }
    if (t === 'prison' || t === 'guard_hq' || t === 'courthouse') {
      return roomIdx === 0 ? 'guardroom' : 'cellar';
    }
    if (t === 'mages_guild' || t === 'alchemist_lab' || t === 'temple' || t === 'abbey' || t === 'library') {
      return roomIdx === 0 ? 'archive' : 'cellar';
    }
    return 'cellar';
  }

  if (b.isLighthouse) {
    return level >= 3 ? 'tower_room' : 'guardroom';
  }

  if (level === 1) {
    if (t === 'tavern') {
      return roomIdx === 0 && totalRooms >= 2 ? 'negotiation' : 'bedroom';
    }
    if (
      t === 'townhall' ||
      t === 'royal_palace' ||
      t === 'castle' ||
      t === 'merchants_guild' ||
      t === 'trading_house' ||
      t === 'bank' ||
      t === 'courthouse' ||
      t === 'fighters_guild' ||
      t === 'craftsmen_guild' ||
      t === 'auction_house'
    ) {
      if (roomIdx === 0) return 'negotiation';
      if (roomIdx === 1) return 'study';
      if (roomIdx === 2) return 'archive';
      return roomIdx === totalRooms - 1 ? 'balcony' : 'guardroom';
    }
    if (t === 'manor' || t === 'grand_estate') {
      if (roomIdx === 0) return 'negotiation';
      if (roomIdx === 1) return 'study';
      if (roomIdx === totalRooms - 1 && totalRooms >= 3) return 'balcony';
      return 'bedroom';
    }
    if (t === 'mages_guild' || t === 'academy' || t === 'library' || t === 'alchemist_lab') {
      if (roomIdx === 0) return 'archive';
      if (roomIdx === 1) return 'study';
      return 'tower_room';
    }
    if (t === 'casino' || t === 'theater' || t === 'bathhouse') {
      if (roomIdx === 0) return 'negotiation';
      if (roomIdx === 1) return 'balcony';
      return 'living_room';
    }
    if (t === 'temple' || t === 'abbey') {
      if (roomIdx === 0) return 'archive';
      return roomIdx === 1 ? 'study' : 'balcony';
    }
    if (t === 'guard_hq' || t === 'barracks' || t === 'prison') {
      return roomIdx === 0 ? 'negotiation' : 'guardroom';
    }
    if (t === 'house' || t === 'shop' || t === 'smithy') {
      if (totalRooms === 1) return 'bedroom';
      if (roomIdx === 0) return 'bedroom';
      if (roomIdx === 1) return 'study';
      return roomIdx === 2 ? 'living_room' : 'bedroom';
    }
    return baseRole === 'kitchen' || baseRole === 'shop' ? 'storage' : 'bedroom';
  }

  // 3-й этаж и выше
  if (t === 'mages_guild' || t === 'castle' || t === 'royal_palace') {
    if (roomIdx === 0) return 'tower_room';
    if (roomIdx === 1) return 'negotiation';
    return 'vault';
  }
  if (t === 'bank' || t === 'merchants_guild' || t === 'trading_house' || t === 'casino') {
    return roomIdx === 0 ? 'negotiation' : 'vault';
  }
  if (t === 'townhall' || t === 'courthouse' || t === 'academy' || t === 'library') {
    return roomIdx === 0 ? 'archive' : 'study';
  }
  if (t === 'tavern' || t === 'manor' || t === 'grand_estate') {
    return roomIdx === 0 ? 'bedroom' : 'balcony';
  }
  return roomIdx === 0 ? 'tower_room' : 'study';
}

function floorMaterialForRole(role: RoomRole, b: Building, level: number): FloorMaterial {
  if (level < 0) return role === 'vault' ? 'stone_tile' : 'dirt';
  if (role === 'vault' || role === 'guardroom' || role === 'tower_room') return 'stone_tile';
  if (b.residentialTier === 'slum') return 'wood_slum';
  if (b.residentialTier === 'noble' || b.type === 'manor' || b.type === 'grand_estate' || b.type === 'royal_palace') {
    return role === 'archive' || role === 'study' ? 'wood_dark' : 'wood_parquet';
  }
  if (role === 'negotiation' || role === 'balcony') {
    return b.wallStyle === 'stone' ? 'warm_tile' : 'wood_light';
  }
  if (role === 'archive' || role === 'study') return 'wood_dark';
  return b.residentialTier === 'common' ? 'wood_pine' : 'wood_light';
}

function getBuildingBudgetTier(b: Building): 0 | 1 | 2 | 3 | 4 {
  if (b.isLandmark || b.type === 'castle' || b.type === 'royal_palace' || b.type === 'grand_estate') return 4;
  if (b.residentialTier === 'noble' || b.type === 'manor') return 3;
  if (b.residentialTier === 'merchant' || b.type === 'tavern') return 2;
  if (b.residentialTier === 'slum') return 0;
  return 1;
}

/**
 * Архитектурно-корректное размещение лестниц (v68):
 * - Винтовые башенные лестницы ВСЕГДА помещаются целиком внутри комнаты с запасом от стен, дверей и башен замка,
 *   а их каменный входной проём разворачивается СТРОГО в центр комнаты!
 * - Маршевые лестницы (деревянные/каменные с площадкой) прижимаются вплотную к глухой внутренней стене
 *   с гарантированным проходом на входе и выходе — никогда не висят в воздухе!
 */
function findSynchronizedStairSpecs(b: Building, floor0: Floor, spiral: boolean): StaircaseSpec[] {
  const specs: StaircaseSpec[] = [];
  const isStone = b.wallStyle === 'stone' || b.type === 'castle' || b.type === 'temple' || Boolean(b.isLighthouse);

  // 1. КРУГЛЫЕ / ВОСЬМИУГОЛЬНЫЕ БАШНИ (Башня Магов, Большой Маяк):
  //    Изогнутая каменная лестница ВДОЛЬ ВНУТРЕННЕЙ КРУГЛОЙ СТЕНЫ башни (1-в-1 как на референсе!)
  if (b.type === 'mages_guild' || b.isLighthouse) {
    const c = polyCentroid(b.footprint);
    let minR = Infinity;
    for (const [e1, e2] of polyEdges(b.footprint)) {
      const d = pointToSegmentDist(c, e1, e2);
      if (d < minR) minR = d;
    }
    const entDoor = floor0.doors.find((d) => d.isEntrance) ?? floor0.doors[0];
    const entAng = entDoor ? angleOf(sub(mid(entDoor.a, entDoor.b), c)) : b.rotation - Math.PI * 0.5;
    // Широкая рельефная каменная круговая лестница вдоль внутренней стены башни, строго в обход входной двери и центральной печати!
    const outerR = Math.max(2.6, minR - 0.34);
    const stairW = Math.min(1.28, Math.max(0.98, outerR * 0.22));
    specs.push({
      pos: c,
      kind: 'curved_wall',
      radius: outerR,
      innerRadius: outerR - stairW,
      arcStart: entAng + Math.PI * 0.62,
      arcSpan: Math.PI * 0.52,
      width: stairW,
      length: outerR * Math.PI * 0.52,
      angle: entAng,
      direction: 'both',
      material: 'stone',
      label: 'Круговая лестница башни',
    });
    return specs;
  }

  const roomsByArea = [...floor0.rooms].sort((a, c) => polyArea(c.polygon) - polyArea(a.polygon));
  if (roomsByArea.length === 0) return specs;

  // 2. ПРИСТРОЕННАЯ КРУГЛАЯ БАШЕНКА С КРУГОВОЙ ЛЕСТНИЦЕЙ (`turret_spiral`)
  //    Для особняков, поместий, дворцов, замков, ратуш, академий и библиотек!
  const wantsAttachedTurret =
    spiral &&
    b.type !== 'temple' &&
    (b.type === 'castle' ||
      b.type === 'royal_palace' ||
      b.type === 'manor' ||
      b.type === 'grand_estate' ||
      b.type === 'townhall' ||
      b.type === 'library' ||
      b.type === 'academy' ||
      b.type === 'courthouse' ||
      b.type === 'guard_hq');

  if (wantsAttachedTurret) {
    const turretR = b.type === 'castle' ? 0.96 : b.type === 'royal_palace' ? 1.14 : 1.04;
    for (const candRoom of roomsByArea) {
      if (polyArea(candRoom.polygon) < 16) continue;
      // Строгий внутренний отступ `turretR + 0.28`, чтобы круговая лестница НИКОГДА не врезалась в стену или угловой пилон!
      const safe = offsetPoly(candRoom.polygon, turretR + 0.28);
      if (safe.length < 3) continue;

      let bestPt: Vec2 | null = null;
      let bestScore = -Infinity;
      for (const v of safe) {
        if (!pointInPoly(v, candRoom.polygon)) continue;
        let touchesWall = false;
        for (const [we1, we2] of polyEdges(candRoom.polygon)) {
          if (pointToSegmentDist(v, we1, we2) < turretR + 0.18) {
            touchesWall = true;
            break;
          }
        }
        if (touchesWall) continue;
        let minDoorD = Infinity;
        for (const dr of floor0.doors) {
          const dd = dist(v, mid(dr.a, dr.b));
          if (dd < minDoorD) minDoorD = dd;
        }
        if (minDoorD < turretR + 0.75) continue;
        const score = Math.min(minDoorD, 5.2);
        if (score > bestScore) {
          bestScore = score;
          bestPt = v;
        }
      }

      if (bestPt) {
        const faceAng = angleOf(sub(candRoom.center, bestPt));
        specs.push({
          pos: bestPt,
          kind: 'turret_spiral',
          radius: turretR,
          innerRadius: turretR * 0.34,
          arcStart: faceAng + 0.45,
          arcSpan: Math.PI * 1.45,
          width: turretR * 2,
          length: turretR * 2,
          angle: faceAng,
          direction: 'both',
          material: 'stone',
          label: 'Башня с круговой лестницей',
        });
        return specs;
      }
    }
  }

  // 3. ВСТРОЕННАЯ КАПИТАЛЬНАЯ ЛЕСТНИЧНАЯ КЛЕТКА ВДОЛЬ СТЕНЫ (`recessed_l` — стиль The Salty Wanderer Inn!)
  const stairRooms =
    b.type === 'temple'
      ? roomsByArea.filter((r) => r.role !== 'sanctuary')
      : roomsByArea;
  for (const candRoom of stairRooms) {
    const edges = polyEdges(candRoom.polygon);
    let bestCand: { pos: Vec2; len: number; wid: number; ang: number; score: number } | null = null;

    for (const [e1, e2] of edges) {
      const l = dist(e1, e2);
      if (l < 2.2) continue;
      const dir = norm(sub(e2, e1));
      let inward = perp(dir);
      const m = mid(e1, e2);
      if (!pointInPoly(add(m, scale(inward, 0.35)), candRoom.polygon)) {
        inward = scale(inward, -1);
      }

      const stairLen = Math.min(2.35, Math.max(1.75, l * 0.46));
      const stairW = 0.96;

      for (const frac of [0.34, 0.66, 0.5]) {
        const wallAnchor = add(e1, scale(dir, l * frac));
        if (dist(wallAnchor, e1) < stairLen * 0.5 + 0.32) continue;
        if (dist(wallAnchor, e2) < stairLen * 0.5 + 0.32) continue;
        const cPos = add(wallAnchor, scale(inward, stairW * 0.5 + 0.14));
        if (!pointInPoly(cPos, candRoom.polygon)) continue;

        const endA = add(cPos, scale(dir, -stairLen * 0.48));
        const endB = add(cPos, scale(dir, stairLen * 0.48));
        if (!pointInPoly(endA, candRoom.polygon) || !pointInPoly(endB, candRoom.polygon)) continue;

        let minDoorD = Infinity;
        for (const dr of floor0.doors) {
          const dd = Math.min(
            pointToSegmentDist(cPos, dr.a, dr.b),
            pointToSegmentDist(endA, dr.a, dr.b),
            pointToSegmentDist(endB, dr.a, dr.b)
          );
          if (dd < minDoorD) minDoorD = dd;
        }
        if (minDoorD < 1.15) continue;

        const hitsWindow = floor0.windows.some((w) => pointToSegmentDist(wallAnchor, w.a, w.b) < stairLen * 0.42);
        const score = Math.min(minDoorD, 4.5) + (hitsWindow ? -2.2 : 1.5);
        if (!bestCand || score > bestCand.score) {
          bestCand = { pos: cPos, len: stairLen, wid: stairW, ang: angleOf(dir), score };
        }
      }
    }

    if (bestCand) {
      specs.push({
        pos: bestCand.pos,
        kind: 'recessed_l',
        radius: bestCand.len * 0.5,
        width: bestCand.wid,
        length: bestCand.len,
        angle: bestCand.ang,
        direction: 'both',
        material: isStone ? 'stone' : 'wood',
        label: isStone ? 'Каменная лестница' : 'Деревянная лестница',
      });
      return specs;
    }
  }

  return specs;
}

function canPlacePropSafe(
  pos: Vec2,
  radius: number,
  poly: Vec2[],
  doors: Floor['doors'],
  stairs: StaircaseSpec[],
  existing: PropItem[]
): boolean {
  if (!pointInPoly(pos, poly)) return false;
  for (const [a, b] of polyEdges(poly)) {
    if (pointToSegmentDist(pos, a, b) < Math.max(0.28, radius * 0.65)) return false;
  }
  for (const d of doors) {
    if (pointToSegmentDist(pos, d.a, d.b) < radius + 0.78) return false;
  }
  for (const st of stairs) {
    if (st.kind === 'curved_wall') {
      const dC = dist(pos, st.pos);
      const inR = st.innerRadius ?? st.radius - 1.1;
      if (dC + radius > inR - 0.15) {
        const aP = Math.atan2(pos.y - st.pos.y, pos.x - st.pos.x);
        const a0 = st.arcStart ?? 0;
        const span = st.arcSpan ?? Math.PI * 0.6;
        const diffA = (((aP - a0) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        if (diffA <= span + 0.25 || diffA >= Math.PI * 2 - 0.2) return false;
      }
      continue;
    }
    const stR = st.kind === 'spiral' || st.kind === 'turret_spiral' ? st.radius : Math.max(st.width, st.length) * 0.56;
    if (dist(pos, st.pos) < radius + stR + 0.55) return false;
  }
  for (const ex of existing) {
    if (ex.kind === 'rug' || ex.kind === 'chandelier' || ex.kind === 'arcane_circle') continue;
    // Учитываем полный визуальный радиус со стульями (0 наслоений мебели друг на друга!)
    const chairExtra =
      ex.kind === 'table' || ex.kind === 'feast_table' || ex.kind === 'negotiation_table' || ex.kind === 'round_table' || ex.kind === 'counter'
        ? 0.22
        : 0.06;
    const exR = Math.hypot(ex.w * 0.5, ex.h * 0.5) * 0.88 + chairExtra;
    if (dist(pos, ex.pos) < radius + exR + 0.24) return false;
  }
  return true;
}

function tryPlaceAlongWalls(
  room: Room,
  doors: Floor['doors'],
  stairs: StaircaseSpec[],
  kind: PropKind,
  w: number,
  h: number,
  rng: RNG,
  color?: string
): boolean {
  const edges = polyEdges(room.polygon);
  if (edges.length === 0) return false;
  const startIdx = rng.int(0, edges.length - 1);

  for (let ei = 0; ei < edges.length; ei++) {
    const [e1, e2] = edges[(startIdx + ei) % edges.length];
    const len = dist(e1, e2);
    if (len < w + 0.45) continue;
    const d = norm(sub(e2, e1));
    let n = perp(d);
    const midPt = mid(e1, e2);
    if (!pointInPoly(add(midPt, scale(n, 0.3)), room.polygon)) n = scale(n, -1);

    // Пробуем 3 позиции вдоль стены (центр, левее, правее), чтобы плотно и логично заполнять стены!
    for (const frac of [0.5, 0.28, 0.72]) {
      const anchor = add(e1, scale(d, len * frac));
      if (dist(anchor, e1) < w * 0.5 + 0.18 || dist(anchor, e2) < w * 0.5 + 0.18) continue;
      const pos = add(anchor, scale(n, h * 0.5 + 0.22));
      if (canPlacePropSafe(pos, Math.min(w, h) * 0.46, room.polygon, doors, stairs, room.props)) {
        room.props.push({ kind, pos, w, h, angle: angleOf(d), color });
        return true;
      }
    }
  }
  return false;
}

function tryPlaceInCorner(
  room: Room,
  doors: Floor['doors'],
  stairs: StaircaseSpec[],
  kind: PropKind,
  w: number,
  h: number,
  rng: RNG,
  color?: string
): boolean {
  const inset = offsetPoly(room.polygon, Math.max(w, h) * 0.55 + 0.18);
  const pts = inset.length >= 3 ? inset : room.polygon;
  const start = rng.int(0, Math.max(0, pts.length - 1));
  for (let i = 0; i < pts.length; i++) {
    const p = pts[(start + i) % pts.length];
    if (canPlacePropSafe(p, Math.max(w, h) * 0.46, room.polygon, doors, stairs, room.props)) {
      room.props.push({ kind, pos: p, w, h, angle: rng.range(0, Math.PI * 2), color });
      return true;
    }
  }
  return false;
}

function tryPlaceNearCenter(
  room: Room,
  doors: Floor['doors'],
  stairs: StaircaseSpec[],
  kind: PropKind,
  w: number,
  h: number,
  angle: number,
  color?: string
): Vec2 | null {
  const rc = room.center;
  const offsets: Vec2[] = [
    { x: 0, y: 0 },
    { x: 0.65, y: 0 },
    { x: -0.65, y: 0 },
    { x: 0, y: 0.65 },
    { x: 0, y: -0.65 },
    { x: 0.6, y: 0.6 },
    { x: -0.6, y: -0.6 },
  ];
  for (const off of offsets) {
    const p = { x: rc.x + off.x, y: rc.y + off.y };
    if (canPlacePropSafe(p, Math.max(w, h) * 0.44, room.polygon, doors, stairs, room.props)) {
      room.props.push({ kind, pos: p, w, h, angle, color });
      return p;
    }
  }
  return null;
}

/**
 * Богатая, обжитая многозонная обстановка комнат (TacticalMap-уровень, 0 пустых комнат "стол + ковёр"!).
 */
function populateRichRoomProps(
  room: Room,
  b: Building,
  doors: Floor['doors'],
  stairs: StaircaseSpec[],
  rng: RNG
): void {
  const area = polyArea(room.polygon);
  if (area < 2.6) return;

  const bb = polyBounds(room.polygon);
  const rot = b.rotation;
  const minDim = Math.min(bb.w, bb.h);
  const maxDim = Math.max(bb.w, bb.h);
  const props = room.props;
  const mutedRugCols = ['#7b433c', '#45596e', '#4c664a', '#7c6244', '#63485c'];

  const wall = (kind: PropKind, w: number, h: number, color?: string) =>
    tryPlaceAlongWalls(room, doors, stairs, kind, w, h, rng, color);
  const corner = (kind: PropKind, w: number, h: number, color?: string) =>
    tryPlaceInCorner(room, doors, stairs, kind, w, h, rng, color);

  if (room.role === 'negotiation') {
    if (minDim > 2.5) {
      props.push({
        kind: 'rug',
        pos: room.center,
        w: Math.min(bb.w * 0.68, 4.8),
        h: Math.min(bb.h * 0.64, 3.6),
        angle: rot,
        color: rng.pick(mutedRugCols),
      });
    }
    const tblW = Math.min(maxDim * 0.46, 3.2);
    const tblH = Math.min(minDim * 0.34, 1.75);
    const placedAt = tryPlaceNearCenter(room, doors, stairs, 'negotiation_table', Math.max(1.7, tblW), Math.max(1.1, tblH), rot);
    if (placedAt) {
      props.push({ kind: 'chandelier', pos: placedAt, w: 1.0, h: 1.0, angle: 0 });
    }
    wall('hearth', 1.45, 0.82);
    wall('bookshelf', 1.7, 0.5);
    wall('bookshelf', 1.45, 0.5);
    wall('sofa', 1.65, 0.68, '#6e3a3c');
    wall('wine_rack', 1.35, 0.52);
    wall('banner', 1.15, 0.32, '#7d3330');
    corner('potted_plant', 0.62, 0.62);
    corner('candelabra', 0.46, 0.46);
    corner('chest', 0.85, 0.52);
    return;
  }

  if (room.role === 'study') {
    // Полноценный живой кабинет: ковёр + письменный стол + 2 книжных шкафа + диван/кресло + тумба + сундук + растение + свеча + камин!
    if (minDim > 2.2) {
      props.push({
        kind: 'rug',
        pos: room.center,
        w: Math.min(bb.w * 0.58, 3.2),
        h: Math.min(bb.h * 0.54, 2.5),
        angle: rot,
        color: rng.pick(['#45596e', '#7b433c', '#5b6344']),
      });
    }
    tryPlaceNearCenter(room, doors, stairs, 'desk', 1.55, 0.9, rot);
    wall('bookshelf', 1.7, 0.5);
    wall('filing_cabinet', 1.55, 0.52);
    wall('sofa', 1.55, 0.68, '#5c4334');
    wall('tiled_stove', 1.05, 1.05);
    corner('globe', 0.78, 0.78);
    corner('clock', 0.82, 0.7);
    wall('nightstand', 0.62, 0.56);
    wall('chest', 0.9, 0.54);
    corner('potted_plant', 0.58, 0.58);
    corner('candelabra', 0.45, 0.45);
    corner('barrel', 0.58, 0.58);
    return;
  }

  if (room.role === 'archive') {
    if (minDim > 2.4) {
      props.push({
        kind: 'rug',
        pos: room.center,
        w: Math.min(bb.w * 0.52, 2.8),
        h: Math.min(bb.h * 0.48, 2.2),
        angle: rot,
        color: '#4f485e',
      });
    }
    tryPlaceNearCenter(room, doors, stairs, 'map_table', 1.95, 1.18, rot);
    wall('bookshelf', 1.9, 0.52);
    wall('bookshelf', 1.85, 0.52);
    wall('bookshelf', 1.65, 0.52);
    wall('display_case', 1.35, 0.58);
    wall('desk', 1.3, 0.75);
    corner('crate', 0.72, 0.72);
    corner('candelabra', 0.46, 0.46);
    corner('potted_plant', 0.56, 0.56);
    return;
  }

  if (room.role === 'vault') {
    tryPlaceNearCenter(room, doors, stairs, 'gold_pile', 1.45, 1.15, rot);
    wall('safe_vault', 1.35, 0.82);
    if (wall('chest', 1.05, 0.64)) room.props[room.props.length - 1].variant = 'iron';
    if (wall('chest', 1.05, 0.64)) room.props[room.props.length - 1].variant = 'iron';
    wall('display_case', 1.35, 0.58);
    wall('weapon_rack', 1.45, 0.46);
    corner('barrel', 0.64, 0.64);
    corner('crate', 0.76, 0.76);
    return;
  }

  if (room.role === 'tower_room') {
    if (b.type === 'mages_guild' || b.type === 'academy') {
      props.push({ kind: 'arcane_circle', pos: room.center, w: Math.min(minDim * 0.36, 3.6), h: Math.min(minDim * 0.36, 3.6), angle: rot });
      wall('bookshelf', 1.65, 0.5);
      wall('alembic', 1.35, 0.95);
      wall('desk', 1.4, 0.82);
      wall('display_case', 1.35, 0.58);
      corner('telescope', 1.05, 1.05);
      corner('globe', 0.78, 0.78);
      corner('candelabra', 0.48, 0.48);
    } else {
      tryPlaceNearCenter(room, doors, stairs, 'map_table', 1.85, 1.15, rot);
      wall('weapon_rack', 1.5, 0.46);
      wall('bookshelf', 1.4, 0.48);
      wall('banner', 1.15, 0.32, '#3b5378');
      wall('chest', 0.92, 0.56);
      corner('candelabra', 0.48, 0.48);
      corner('barrel', 0.62, 0.62);
    }
    return;
  }

  if (room.role === 'balcony') {
    if (minDim > 2.2) {
      props.push({ kind: 'rug', pos: room.center, w: Math.min(bb.w * 0.48, 2.4), h: Math.min(bb.h * 0.45, 2.0), angle: rot, color: '#6b5e44' });
    }
    tryPlaceNearCenter(room, doors, stairs, 'round_table', 1.1, 1.1, 0);
    wall('sofa', 1.55, 0.66, '#6e563e');
    wall('bench', 1.45, 0.48);
    wall('flowerbed', 1.35, 0.52);
    corner('potted_plant', 0.6, 0.6);
    corner('potted_plant', 0.56, 0.56);
    corner('candelabra', 0.46, 0.46);
    return;
  }

  if (room.role === 'guardroom') {
    tryPlaceNearCenter(room, doors, stairs, 'map_table', 1.7, 1.05, rot);
    wall('weapon_rack', 1.55, 0.46);
    wall('bed', 1.65, 0.95);
    wall('bench', 1.35, 0.46);
    wall('chest', 0.9, 0.55);
    corner('barrel', 0.64, 0.64);
    corner('crate', 0.72, 0.72);
    return;
  }

  if (room.role === 'cellar') {
    wall('wine_rack', 1.7, 0.56);
    wall('wine_rack', 1.5, 0.56);
    wall('workbench', 1.45, 0.68);
    wall('crate', 0.82, 0.82);
    wall('crate', 0.78, 0.78);
    wall('chest', 0.9, 0.56);
    corner('barrel', 0.68, 0.68);
    corner('barrel', 0.64, 0.64);
    corner('barrel', 0.66, 0.66);
    tryPlaceNearCenter(room, doors, stairs, 'crate', 0.85, 0.85, rot + 0.16);
    return;
  }

  if (room.role === 'living_room' || room.role === 'hall') {
    if (minDim > 2.2) {
      props.push({
        kind: 'rug',
        pos: room.center,
        w: Math.min(bb.w * 0.58, 3.2),
        h: Math.min(bb.h * 0.52, 2.4),
        angle: rot,
        color: rng.pick(mutedRugCols),
      });
    }
    tryPlaceNearCenter(room, doors, stairs, area > 14 ? 'table' : 'round_table', area > 14 ? 1.85 : 1.15, area > 14 ? 1.05 : 1.15, rot);
    wall('hearth', 1.35, 0.76);
    wall('sofa', 1.55, 0.66, '#6e423b');
    wall('bookshelf', 1.45, 0.48);
    wall('chest', 0.9, 0.54);
    corner('potted_plant', 0.58, 0.58);
    corner('candelabra', 0.44, 0.44);
    return;
  }

  // Полноценная уютная спальня (bedroom): кровать + 2 тумбы + шкаф + письменный стол + ковёр + сундук + цветок + свеча!
  if (minDim > 2.0) {
    props.push({
      kind: 'rug',
      pos: room.center,
      w: Math.min(bb.w * 0.54, 2.7),
      h: Math.min(bb.h * 0.50, 2.2),
      angle: rot,
      color: rng.pick(mutedRugCols),
    });
  }
  const upperBedVar: PropItem['variant'] =
    getBuildingBudgetTier(b) >= 3 ? 'canopy' : getBuildingBudgetTier(b) === 0 ? 'slum' : 'common';
  if (wall('bed', 1.65, 1.08)) room.props[room.props.length - 1].variant = upperBedVar;
  if (area > 18 && wall('bed', 1.55, 1.0)) room.props[room.props.length - 1].variant = upperBedVar;
  wall('wardrobe', 1.35, 0.56);
  wall('washstand', 0.92, 0.66);
  wall('desk', 1.25, 0.72);
  wall('nightstand', 0.58, 0.52);
  if (getBuildingBudgetTier(b) >= 2) wall('folding_screen', 1.45, 0.48);
  wall('chest', 0.88, 0.52);
  corner('potted_plant', 0.55, 0.55);
  corner('candelabra', 0.44, 0.44);
}

/**
 * Доукомплектовывает 1-й этаж живыми деталями (тумбы, растения, диваны, шкафы, сундуки, свечи),
 * чтобы НИ ОДНА комната на 1-м этаже не оставалась пустой коробкой с одним ковром!
 */
/**
 * Бюджетное доукомплектование 1-го этажа (v68):
 * - Беднота (Tier 0): остаётся строго на базовом минимуме (никаких ковров, диванов, растений и лишних столов!).
 * - Горожане (Tier 1): только практичный минимум (сундук/тумба/бочка), без лишней роскоши.
 * - Купцы / Знать / Знаковые (Tier 2..4): постепенно добавляются уютные акценты и аккуратные зоны в просторных залах!
 */
function enrichFloor0Clutter(
  floor0: Floor,
  b: Building,
  stairs: StaircaseSpec[],
  rng: RNG
): void {
  const budget = getBuildingBudgetTier(b);
  if (budget === 0) return; // Бедные дома строго сохраняют базовый минимум!

  const tableVar: PropItem['variant'] = budget >= 3 ? 'noble' : 'common';
  const chestVar: PropItem['variant'] = budget >= 3 || b.type === 'bank' || b.type === 'castle' ? 'iron' : undefined;

  for (let i = 0; i < floor0.rooms.length; i++) {
    const room = floor0.rooms[i];
    const area = polyArea(room.polygon);
    if (area < 5.5) continue;
    if (room.role === 'stall_bay' || room.role === 'forge' || room.role === 'bathroom' || room.role === 'washroom') {
      continue;
    }
    // На складах и в хранилищах банка — никаких случайных столов или растений!
    if (room.role === 'storage' || (b.type === 'bank' && room.role === 'armory')) {
      continue;
    }

    const rRng = rng.fork(900 + i * 37);
    const solidCount = room.props.filter((p) => p.kind !== 'rug' && p.kind !== 'arcane_circle').length;

    // Для БОЛЬШИХ парадных залов знати/таверн/ратуш (Tier >= 3, area > 34) — аккуратная симметричная доукомплектовка!
    if (
      budget >= 3 &&
      area > 34 &&
      (room.role === 'tavern_main' || room.role === 'hall' || room.role === 'living_room' || room.role === 'council' || room.role === 'throne')
    ) {
      const dU: Vec2 = { x: Math.cos(b.rotation), y: Math.sin(b.rotation) };
      const dV: Vec2 = { x: -dU.y, y: dU.x };
      const bb = polyBounds(room.polygon);
      const uSpan = Math.min(bb.w, bb.h) * 0.24;
      for (const [su, sv] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [number, number][]) {
        const qp = add(add(room.center, scale(dU, su * uSpan)), scale(dV, sv * uSpan));
        if (canPlacePropSafe(qp, 1.05, room.polygon, floor0.doors, stairs, room.props)) {
          room.props.push({
            kind: room.role === 'tavern_main' ? 'round_table' : 'table',
            pos: qp,
            w: room.role === 'tavern_main' ? 1.15 : 1.85,
            h: room.role === 'tavern_main' ? 1.15 : 1.05,
            angle: b.rotation,
            variant: tableVar,
          });
        }
      }
      tryPlaceAlongWalls(room, floor0.doors, stairs, 'bookshelf', 1.65, 0.52, rRng);
      tryPlaceAlongWalls(room, floor0.doors, stairs, 'sofa', 1.65, 0.7, rRng, '#73383b');
      tryPlaceInCorner(room, floor0.doors, stairs, 'potted_plant', 0.62, 0.62, rRng);
      tryPlaceInCorner(room, floor0.doors, stairs, 'candelabra', 0.48, 0.48, rRng);
      continue;
    }

    const targetMin = budget === 1 ? (area > 14 ? 5 : 4) : budget === 2 ? (area > 16 ? 6 : 5) : (area > 18 ? 7 : 5);
    if (solidCount >= targetMin) {
      if (budget >= 2 && room.role !== 'kitchen') {
        tryPlaceInCorner(room, floor0.doors, stairs, 'potted_plant', 0.56, 0.56, rRng);
      }
      continue;
    }

    if (room.role === 'bedroom') {
      tryPlaceAlongWalls(room, floor0.doors, stairs, 'nightstand', 0.58, 0.52, rRng);
      if (budget >= 2) {
        tryPlaceAlongWalls(room, floor0.doors, stairs, 'wardrobe', 1.35, 0.56, rRng);
        tryPlaceAlongWalls(room, floor0.doors, stairs, 'desk', 1.25, 0.72, rRng);
      }
      if (budget >= 3) {
        tryPlaceInCorner(room, floor0.doors, stairs, 'potted_plant', 0.56, 0.56, rRng);
        tryPlaceInCorner(room, floor0.doors, stairs, 'candelabra', 0.46, 0.46, rRng);
      }
    } else if (room.role === 'kitchen') {
      tryPlaceAlongWalls(room, floor0.doors, stairs, 'crate', 0.8, 0.8, rRng);
      if (budget >= 2) {
        tryPlaceAlongWalls(room, floor0.doors, stairs, 'wine_rack', 1.4, 0.54, rRng);
      }
    } else if (budget >= 2) {
      tryPlaceAlongWalls(room, floor0.doors, stairs, 'bookshelf', 1.45, 0.5, rRng);
      tryPlaceAlongWalls(room, floor0.doors, stairs, 'chest', 0.95, 0.58, rRng, undefined);
      if (chestVar && room.props.length > 0 && room.props[room.props.length - 1].kind === 'chest') {
        room.props[room.props.length - 1].variant = chestVar;
      }
      if (budget >= 3) {
        tryPlaceAlongWalls(room, floor0.doors, stairs, 'sofa', 1.55, 0.68, rRng, '#6e3d3a');
        tryPlaceInCorner(room, floor0.doors, stairs, 'potted_plant', 0.58, 0.58, rRng);
        tryPlaceInCorner(room, floor0.doors, stairs, 'candelabra', 0.46, 0.46, rRng);
      }
    }
  }
}

/**
 * ГАРАНТИЯ ОТСУТСТВИЯ ПЕРЕКРЫТИЯ КОВРА ЛЕСТНИЦЕЙ (v74):
 * Проверяет каждый ковёр на этаже: если лестница заезжает на ковёр — аккуратно сдвигает/ужимает ковёр
 * в свободную зону комнаты или убирает его, если комната слишком тесная для обоих!
 */
function fixRugStairOverlaps(floor: Floor): void {
  const stairs = floor.stairs ?? [];
  if (stairs.length === 0) return;

  for (const room of floor.rooms) {
    const keptProps: PropItem[] = [];
    for (const pr of room.props) {
      if (pr.kind !== 'rug') {
        keptProps.push(pr);
        continue;
      }
      // Проверяем, есть ли стол, привязанный прямо поверх этого ковра (его не трогаем без необходимости)
      let hitsStair = false;
      for (const st of stairs) {
        if (st.kind === 'curved_wall') continue;
        const stHalf = Math.max(st.radius, Math.hypot(st.length * 0.5, st.width * 0.5)) + 0.16;
        const rugHalf = Math.hypot(pr.w * 0.5, pr.h * 0.5) * 0.85;
        if (dist(pr.pos, st.pos) < stHalf + rugHalf) {
          hitsStair = true;
          // Пробуем аккуратно сдвинуть и чуть ужать ковёр в сторону от лестницы!
          const pushDir = dist(pr.pos, st.pos) > 0.05 ? norm(sub(pr.pos, st.pos)) : { x: 1, y: 0 };
          const shiftD = (stHalf + rugHalf * 0.72) - dist(pr.pos, st.pos) + 0.15;
          const candPos = add(pr.pos, scale(pushDir, Math.max(0.25, shiftD)));
          const candW = pr.w * 0.78;
          const candH = pr.h * 0.78;
          if (
            candW >= 1.1 &&
            candH >= 0.85 &&
            pointInPoly(candPos, room.polygon) &&
            dist(candPos, st.pos) >= stHalf + Math.hypot(candW * 0.5, candH * 0.5) * 0.78
          ) {
            // Проверяем, что сдвинутый ковёр не вылез из стен комнаты
            const wallClear = polyEdges(room.polygon).every(
              ([e1, e2]) => pointToSegmentDist(candPos, e1, e2) >= Math.min(candW, candH) * 0.48
            );
            if (wallClear) {
              pr.pos = candPos;
              pr.w = candW;
              pr.h = candH;
              hitsStair = false;
            }
          }
          break;
        }
      }
      if (!hitsStair) {
        keptProps.push(pr);
      }
    }
    room.props = keptProps;
  }
}

export function enrichBuildingMultiFloors(
  b: Building,
  _config: CityConfig,
  rng: RNG
): void {
  const floor0 = b.floors[0];
  if (!floor0 || floor0.rooms.length === 0) return;

  const meta = getFloorPlanMeta(b);
  floor0.floorLabel = '1 этаж (Главный)';

  if (
    b.isLandmark &&
    (b.type === 'castle' || b.type === 'royal_palace' || b.type === 'mages_guild' || b.type === 'temple')
  ) {
    b.towerCorners = b.footprint.slice();
  }

  if (meta.upperFloors === 0 && !meta.hasCellar) {
    enrichFloor0Clutter(floor0, b, [], rng.fork(77));
    b.floorCount = 1;
    return;
  }

  const baseStairs = findSynchronizedStairSpecs(b, floor0, meta.spiralStairs);

  // Удаляем любую мебель на 1-м этаже, пересекающуюся с лестницей (учитывая полный габарит стола/кровати!)
  for (const room of floor0.rooms) {
    room.props = room.props.filter((pr) => {
      if (pr.kind === 'rug' || pr.kind === 'arcane_circle' || pr.kind === 'thermal_pool') return true;
      const prR = Math.max(pr.w, pr.h) * 0.48;
      return !baseStairs.some((st) => {
        if (st.kind === 'curved_wall') {
          const dC = dist(pr.pos, st.pos);
          const inR = st.innerRadius ?? st.radius - 1.1;
          if (dC + prR > inR - 0.1) {
            const aP = Math.atan2(pr.pos.y - st.pos.y, pr.pos.x - st.pos.x);
            const a0 = st.arcStart ?? 0;
            const span = st.arcSpan ?? Math.PI * 0.6;
            const diffA = (((aP - a0) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
            return diffA <= span + 0.25 || diffA >= Math.PI * 2 - 0.2;
          }
          return false;
        }
        const stR = st.kind === 'spiral' || st.kind === 'turret_spiral' ? st.radius : Math.max(st.width, st.length) * 0.52;
        return dist(pr.pos, st.pos) < prR + stR + 0.35;
      });
    });
  }

  // Удаляем случайные взаимные наслоения мебели 1-го этажа (например, кучи золота или лишние бочки поверх столов!)
  for (const room of floor0.rooms) {
    const kept: PropItem[] = [];
    for (const pr of room.props) {
      if (pr.kind === 'rug' || pr.kind === 'chandelier' || pr.kind === 'arcane_circle' || pr.kind === 'thermal_pool') {
        kept.push(pr);
        continue;
      }
      const rPr = Math.hypot(pr.w * 0.5, pr.h * 0.5) * 0.78;
      const clashes = kept.some((ex) => {
        if (ex.kind === 'rug' || ex.kind === 'chandelier' || ex.kind === 'arcane_circle' || ex.kind === 'thermal_pool') return false;
        const rEx = Math.hypot(ex.w * 0.5, ex.h * 0.5) * 0.78;
        return dist(pr.pos, ex.pos) < rPr + rEx + 0.08;
      });
      if (!clashes) kept.push(pr);
    }
    room.props = kept;
  }

  // Наполняем 1-й этаж обжитыми деталями строго в обход лестниц и дверей!
  enrichFloor0Clutter(floor0, b, baseStairs, rng.fork(88));

  floor0.stairs = baseStairs.map((st) => ({
    ...st,
    direction: meta.hasCellar && meta.upperFloors > 0 ? 'both' : meta.upperFloors > 0 ? 'up' : 'down',
  }));

  const floors: Floor[] = [];

  if (meta.hasCellar) {
    const cellarDoors = floor0.doors.filter((d) => !d.isEntrance).map((d) => ({ ...d }));
    const cellarStairs = baseStairs.map((st) => ({ ...st, direction: 'up' as const }));
    const cellarRooms: Room[] = floor0.rooms.map((r0, idx) => {
      const role = pickUpperFloorRole(b, -1, idx, floor0.rooms.length, r0.role);
      const room: Room = {
        id: `${b.id}_f-1_r${idx}`,
        role,
        polygon: r0.polygon.map((p) => ({ ...p })),
        center: { ...r0.center },
        floorMaterial: floorMaterialForRole(role, b, -1),
        props: [],
      };
      populateRichRoomProps(room, b, cellarDoors, cellarStairs, rng.fork(100 + idx * 17));
      return room;
    });

    floors.push({
      level: -1,
      floorLabel: 'Подвал / Хранилище',
      rooms: cellarRooms,
      outerWalls: floor0.outerWalls.map(([a, c]) => [{ ...a }, { ...c }]),
      innerWalls: floor0.innerWalls.map(([a, c]) => [{ ...a }, { ...c }]),
      doors: cellarDoors,
      windows: [],
      stairs: cellarStairs,
    });
  }

  floors.push(floor0);

  for (let lvl = 1; lvl <= meta.upperFloors; lvl++) {
    const isTop = lvl === meta.upperFloors;
    const upperDoors = floor0.doors.filter((d) => !d.isEntrance).map((d) => ({ ...d }));
    const upperStairs = baseStairs.map((st) => ({
      ...st,
      arcStart: st.kind === 'curved_wall' && st.arcStart !== undefined ? st.arcStart + lvl * (Math.PI * 0.52) : st.arcStart,
      direction: isTop ? ('down' as const) : ('both' as const),
    }));

    const upperRooms: Room[] = floor0.rooms.map((r0, idx) => {
      const role = pickUpperFloorRole(b, lvl, idx, floor0.rooms.length, r0.role);
      const room: Room = {
        id: `${b.id}_f${lvl}_r${idx}`,
        role,
        polygon: r0.polygon.map((p) => ({ ...p })),
        center: { ...r0.center },
        floorMaterial: floorMaterialForRole(role, b, lvl),
        props: [],
      };
      populateRichRoomProps(room, b, upperDoors, upperStairs, rng.fork(lvl * 300 + idx * 23));
      return room;
    });

    const labelMap: Record<number, string> = {
      1: b.residentialTier === 'slum' ? '2 этаж (Доходный дом — комнаты рабочих)' : '2 этаж (Переговоры и покои)',
      2: '3 этаж (Башня и архив)',
      3: '4 этаж (Верхний ярус)',
    };

    floors.push({
      level: lvl,
      floorLabel: labelMap[lvl] ?? `${lvl + 1} этаж`,
      rooms: upperRooms,
      outerWalls: floor0.outerWalls.map(([a, c]) => [{ ...a }, { ...c }]),
      innerWalls: floor0.innerWalls.map(([a, c]) => [{ ...a }, { ...c }]),
      doors: upperDoors,
      windows: floor0.windows.map((w) => ({ a: { ...w.a }, b: { ...w.b } })),
      stairs: upperStairs,
    });
  }

  for (const fl of floors) {
    fixRugStairOverlaps(fl);
  }

  b.floors = floors;
  b.floorCount = floors.length;
}
