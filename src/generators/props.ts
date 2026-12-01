import { RNG } from '../core/rng';
import {
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
} from '../core/poly';
import {
  add,
  angleOf,
  dist,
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
  Building,
  CityConfig,
  Door,
  Plaza,
  Polygon,
  PropItem,
  PropKind,
  Road,
  Room,
  Tower,
  Vec2,
} from '../types';

const RUG_COLORS = ['#7c2d2d', '#2e4a6b', '#5d3d68', '#6e522d', '#345943'];
const BED_COLORS = ['#7c3030', '#315273', '#436345', '#6c4f7a', '#8c6239'];
const STALL_COLORS = ['#9c3c34', '#385d8a', '#967632', '#3f6e4b'];

/** Проверяет, влезает ли прямоугольник мебели целиком в комнату без наезда на двери и другую мебель */
function canPlaceInRoom(
  pos: Vec2,
  w: number,
  h: number,
  angle: number,
  safeRoomPoly: Polygon,
  doors: Door[],
  existing: PropItem[],
  allowOnRug = false
): boolean {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const corners: Vec2[] = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
    { x: 0, y: 0 },
  ].map((c) => add(pos, rotate(c, angle)));

  for (const c of corners) {
    if (!pointInPoly(c, safeRoomPoly)) return false;
  }

  // Не перегораживаем дверные проёмы
  const doorClear = Math.max(hw, hh) + 0.75;
  for (const d of doors) {
    if (pointToSegmentDist(pos, d.a, d.b) < doorClear) return false;
  }

  // Не наслаиваемся на другую мебель (кроме ковров)
  for (const other of existing) {
    if (allowOnRug && other.kind === 'rug') continue;
    const minD = (Math.max(w, h) + Math.max(other.w, other.h)) * 0.44;
    if (dist(pos, other.pos) < minD) return false;
  }

  return true;
}

/** Пытается поставить предмет вдоль одной из стен комнаты */
function tryPlaceAlongWall(
  room: Room,
  safePoly: Polygon,
  doors: Door[],
  kind: PropKind,
  w: number,
  h: number,
  rng: RNG,
  color?: string
): boolean {
  const edges = rng.shuffle(polyEdges(room.polygon));
  for (const [a, b] of edges) {
    const eLen = dist(a, b);
    if (eLen < w + 0.6) continue;

    const dir = norm(sub(b, a));
    const inward = perp(dir); // положительный обход -> perp внутрь
    const angle = angleOf(dir);

    for (let attempt = 0; attempt < 3; attempt++) {
      const t = rng.range(0.25, 0.75);
      const wallPt = lerp(a, b, t);
      const pos = add(wallPt, scale(inward, h * 0.5 + 0.28));

      if (canPlaceInRoom(pos, w, h, angle, safePoly, doors, room.props, true)) {
        room.props.push({ kind, pos, w, h, angle, color });
        return true;
      }
    }
  }
  return false;
}

/** Пытается поставить предмет ближе к центру комнаты */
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
  allowOnRug = true
): boolean {
  const b = polyBounds(room.polygon);
  const candidates: Vec2[] = [
    room.center,
    { x: room.center.x + rng.range(-1.2, 1.2), y: room.center.y + rng.range(-1.2, 1.2) },
    { x: rng.range(b.minX + 1, b.maxX - 1), y: rng.range(b.minY + 1, b.maxY - 1) },
  ];

  for (const pos of candidates) {
    if (canPlaceInRoom(pos, w, h, angle, safePoly, doors, room.props, allowOnRug)) {
      room.props.push({ kind, pos, w, h, angle, color });
      return true;
    }
  }
  return false;
}

export function populateBuildingProps(
  building: Building,
  config: CityConfig,
  rng: RNG
): void {
  const density = config.furnitureDensity;
  if (density <= 0.02) return;

  const floor = building.floors[0];
  if (!floor) return;

  for (const room of floor.rooms) {
    const area = polyArea(room.polygon);
    if (area < 5) continue;

    const safePoly = offsetPoly(room.polygon, 0.22);
    const checkPoly = safePoly.length >= 3 ? safePoly : room.polygon;
    const baseAngle = building.rotation;

    // Ковёр в жилых комнатах, холлах и лавках (кладём первым, чтобы мебель могла встать поверх)
    if (
      (room.role === 'bedroom' || room.role === 'hall' || room.role === 'shop') &&
      area > 11 &&
      rng.chance(0.55 * density)
    ) {
      const rw = Math.min(3.2, Math.sqrt(area) * 0.55);
      const rh = Math.min(2.4, Math.sqrt(area) * 0.42);
      tryPlaceCenter(
        room,
        checkPoly,
        floor.doors,
        'rug',
        rw,
        rh,
        baseAngle,
        rng,
        rng.pick(RUG_COLORS),
        false
      );
    }

    if (room.role === 'tavern_main') {
      // Барная стойка, очаг, столы и бочки
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 3.2, 0.9, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.6, 0.85, rng);

      const tableCount = Math.round(Math.min(5, area / 11) * density);
      for (let t = 0; t < tableCount; t++) {
        const isRound = rng.chance(0.45);
        tryPlaceCenter(
          room,
          checkPoly,
          floor.doors,
          isRound ? 'round_table' : 'table',
          isRound ? 1.4 : 2.1,
          isRound ? 1.4 : 1.1,
          baseAngle + (rng.chance(0.5) ? 0 : Math.PI * 0.5),
          rng
        );
      }
      const barrels = Math.round(3 * density);
      for (let k = 0; k < barrels; k++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.85, 0.85, rng);
      }
    } else if (room.role === 'bedroom') {
      if (rng.chance(0.92 * density + 0.08)) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          'bed',
          1.35,
          2.0,
          rng,
          rng.pick(BED_COLORS)
        );
      }
      if (rng.chance(0.6 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.65, rng);
      }
      if (rng.chance(0.5 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.85, 0.85, rng);
      }
    } else if (room.role === 'kitchen') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.5, 0.85, rng);
      if (rng.chance(0.8 * density)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'table', 1.8, 1.0, baseAngle, rng);
      }
      if (rng.chance(0.75 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.8, 0.8, rng);
      }
      if (rng.chance(0.65 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.85, 0.85, rng);
      }
    } else if (room.role === 'shop') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.4, 0.8, rng);
      if (rng.chance(0.8 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.7, 0.65, rng);
      }
      const crates = Math.round(2.5 * density);
      for (let k = 0; k < crates; k++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.85, 0.85, rng);
      }
    } else if (room.role === 'barracks') {
      const beds = Math.max(1, Math.round(Math.min(4, area / 9) * density));
      for (let bIdx = 0; bIdx < beds; bIdx++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', 1.15, 1.9, rng, '#525b66');
      }
      if (rng.chance(0.6 * density)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'table', 2.0, 1.0, baseAngle, rng);
      }
    } else if (room.role === 'storage') {
      const items = Math.max(1, Math.round(Math.min(6, area / 5) * density));
      for (let k = 0; k < items; k++) {
        const isBarrel = rng.chance(0.5);
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          isBarrel ? 'barrel' : 'crate',
          isBarrel ? 0.85 : 0.95,
          isBarrel ? 0.85 : 0.95,
          rng
        );
      }
    } else {
      // hall
      if (rng.chance(0.75 * density)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'table', 1.9, 1.05, baseAngle, rng);
      }
      if (rng.chance(0.55 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.4, 0.8, rng);
      }
      if (rng.chance(0.55 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.6, 0.55, rng);
      }
    }
  }
}

/** Расстановка уличного декора: фонтаны, колодцы, рыночные лавки, повозки, деревья и ящики */
export function generateStreetProps(
  config: CityConfig,
  wallOuterPoly: Polygon,
  towers: Tower[],
  plazas: Plaza[],
  roads: Road[],
  buildings: Building[],
  rng: RNG
): PropItem[] {
  const props: PropItem[] = [];
  const density = config.streetPropsDensity;
  if (density <= 0.02) return props;

  // 1. Центры площадей (фонтан, колодец, рынок)
  for (const pl of plazas) {
    if (pl.centerpiece === 'fountain') {
      props.push({
        kind: 'fountain',
        pos: pl.center,
        w: Math.min(4.2, pl.radius * 0.55),
        h: Math.min(4.2, pl.radius * 0.55),
        angle: 0,
      });
    } else if (pl.centerpiece === 'well') {
      props.push({ kind: 'well', pos: pl.center, w: 1.8, h: 1.8, angle: 0 });
    } else if (pl.centerpiece === 'statue') {
      props.push({ kind: 'fountain', pos: pl.center, w: 2.6, h: 2.6, angle: 0 });
    }

    // Рыночные прилавки по краям площади
    if (pl.centerpiece === 'market' || rng.chance(0.55 * density)) {
      const stallCount = Math.round((pl.centerpiece === 'market' ? 6 : 3) * density);
      const edges = rng.shuffle(polyEdges(pl.polygon));
      for (let i = 0; i < Math.min(stallCount, edges.length); i++) {
        const [a, b] = edges[i];
        if (dist(a, b) < 3.0) continue;
        const dir = norm(sub(b, a));
        const inward = perp(dir);
        const pos = add(mid(a, b), scale(inward, 1.3));
        if (dist(pos, pl.center) > 2.6) {
          props.push({
            kind: 'stall',
            pos,
            w: 2.2,
            h: 1.15,
            angle: angleOf(dir),
            color: rng.pick(STALL_COLORS),
          });
        }
      }
    }
  }

  // 2. Повозки (телеги) вдоль широких главных дорог
  const mainRoads = roads.filter((r) => r.tier === 'main');
  const desiredCarts = Math.round(4 * density);
  let placedCarts = 0;
  for (let attempt = 0; attempt < desiredCarts * 8 && placedCarts < desiredCarts; attempt++) {
    const r = rng.pick(mainRoads);
    if (!r || r.points.length < 6) continue;
    const idx = rng.int(2, r.points.length - 3);
    const p = r.points[idx];
    const tangent = norm(sub(r.points[idx + 1], r.points[idx - 1]));
    const side = rng.chance(0.5) ? 1 : -1;
    const pos = add(p, scale(perp(tangent), side * (r.width * 0.24)));

    if (plazas.some((pl) => dist(pos, pl.center) < pl.radius + 1.5)) continue;
    if (props.some((pr) => dist(pos, pr.pos) < 4.5)) continue;
    if (buildings.some((b) => pointInPoly(pos, b.footprint))) continue;

    props.push({
      kind: 'cart',
      pos,
      w: 2.6,
      h: 1.3,
      angle: angleOf(tangent) + rng.range(-0.1, 0.1),
    });
    placedCarts++;
  }

  // 3. Бочки и ящики снаружи возле домов
  const crateClusters = Math.round(buildings.length * 0.3 * density);
  for (let i = 0; i < crateClusters; i++) {
    const b = rng.pick(buildings);
    if (!b) continue;
    const edges = polyEdges(b.footprint);
    const [e1, e2] = rng.pick(edges);
    const dir = norm(sub(e2, e1));
    const outward = scale(perp(dir), -1);
    const pos = add(lerp(e1, e2, rng.range(0.25, 0.75)), scale(outward, 0.65));

    if (buildings.some((ob) => pointInPoly(pos, ob.footprint))) continue;
    if (roads.some((r) => pointInPoly(pos, r.polygon))) continue;

    props.push({
      kind: rng.chance(0.55) ? 'barrel' : 'crate',
      pos,
      w: 0.75,
      h: 0.75,
      angle: rng.range(0, Math.PI),
    });
  }

  // 4. Деревья: снаружи городских стен и в свободных дворах внутри
  const W = config.gridWidth;
  const H = config.gridHeight;
  const targetTrees = Math.round(((W * H) / 140) * density);

  const isFreeForTree = (pos: Vec2, radius: number): boolean => {
    if (pos.x < 1.5 || pos.x > W - 1.5 || pos.y < 1.5 || pos.y > H - 1.5) return false;
    for (const r of roads) {
      if (pointInPoly(pos, r.polygon)) return false;
      for (const rp of r.points) {
        if (dist(pos, rp) < r.width * 0.5 + radius * 0.7) return false;
      }
    }
    for (const pl of plazas) {
      if (dist(pos, pl.center) < pl.radius + radius) return false;
    }
    for (const t of towers) {
      if (dist(pos, t.center) < t.radius + radius + 0.8) return false;
    }
    for (const b of buildings) {
      const bc = polyCentroid(b.footprint);
      if (dist(pos, bc) < 12 && pointInPoly(pos, b.footprint)) return false;
      for (const [e1, e2] of polyEdges(b.footprint)) {
        if (pointToSegmentDist(pos, e1, e2) < radius * 0.85) return false;
      }
    }
    for (const pr of props) {
      if (pr.kind === 'tree' && dist(pos, pr.pos) < (pr.w + radius) * 0.75) return false;
    }
    return true;
  };

  for (let attempt = 0; attempt < targetTrees * 8; attempt++) {
    if (props.filter((p) => p.kind === 'tree').length >= targetTrees) break;
    const pos: Vec2 = { x: rng.range(1.5, W - 1.5), y: rng.range(1.5, H - 1.5) };
    const outsideWall = config.hasWalls && !pointInPoly(pos, wallOuterPoly);

    // Снаружи стен деревья встречаются чаще, внутри — только в свободных двориках
    if (!outsideWall && rng.chance(0.55)) continue;

    // Не сажаем прямо на городскую стену
    if (config.hasWalls) {
      let onWall = false;
      for (const [e1, e2] of polyEdges(wallOuterPoly)) {
        if (pointToSegmentDist(pos, e1, e2) < config.wallThickness + 1.2) {
          onWall = true;
          break;
        }
      }
      if (onWall) continue;
    }

    const size = outsideWall ? rng.range(2.2, 3.8) : rng.range(1.5, 2.5);
    if (isFreeForTree(pos, size * 0.5)) {
      props.push({
        kind: 'tree',
        pos,
        w: size,
        h: size,
        angle: rng.range(0, Math.PI * 2),
      });
    }
  }

  return props;
}
