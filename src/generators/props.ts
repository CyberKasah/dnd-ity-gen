import { RNG } from '../core/rng';
import {
  offsetPoly,
  pointInPoly,
  pointInPolyWithHoles,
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
  Bridge,
  Building,
  CitadelData,
  CityBlock,
  CityConfig,
  Door,
  FarmField,
  Plaza,
  Polygon,
  PolygonWithHoles,
  PropItem,
  PropKind,
  RiverData,
  Road,
  Room,
  Tower,
  Vec2,
} from '../types';

const RUG_COLORS = ['#7c2d2d', '#2e4a6b', '#5d3d68', '#6e522d', '#345943', '#7a4532'];
const BED_COLORS = ['#7c3030', '#315273', '#436345', '#6c4f7a', '#8c6239', '#6e3a4b'];
const STALL_COLORS = ['#9c3c34', '#385d8a', '#967632', '#3f6e4b', '#7a456e'];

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

  const doorClear = Math.max(hw, hh) + 0.62;
  for (const d of doors) {
    if (pointToSegmentDist(pos, d.a, d.b) < doorClear) return false;
  }

  for (const other of existing) {
    if (allowOnRug && other.kind === 'rug') continue;
    const minD = (Math.max(w, h) + Math.max(other.w, other.h)) * 0.42;
    if (dist(pos, other.pos) < minD) return false;
  }

  return true;
}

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
    if (eLen < w + 0.48) continue;

    const dir = norm(sub(b, a));
    const inward = perp(dir);
    const angle = angleOf(dir);

    for (let attempt = 0; attempt < 4; attempt++) {
      const t = rng.range(0.22, 0.78);
      const wallPt = lerp(a, b, t);
      const pos = add(wallPt, scale(inward, h * 0.5 + 0.24));

      if (canPlaceInRoom(pos, w, h, angle, safePoly, doors, room.props, true)) {
        room.props.push({ kind, pos, w, h, angle, color });
        return true;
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
  allowOnRug = true
): boolean {
  const b = polyBounds(room.polygon);
  const candidates: Vec2[] = [
    room.center,
    { x: room.center.x + rng.range(-1.1, 1.1), y: room.center.y + rng.range(-1.1, 1.1) },
    { x: rng.range(b.minX + 0.9, b.maxX - 0.9), y: rng.range(b.minY + 0.9, b.maxY - 0.9) },
    { x: rng.range(b.minX + 0.9, b.maxX - 0.9), y: rng.range(b.minY + 0.9, b.maxY - 0.9) },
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

  const baseAngle = building.rotation;

  for (const room of floor.rooms) {
    const area = polyArea(room.polygon);
    if (area < 4.5) continue;

    const safePoly = offsetPoly(room.polygon, 0.18);
    const checkPoly = safePoly.length >= 3 ? safePoly : room.polygon;

    const wantsRug =
      room.role === 'throne' ||
      room.role === 'sanctuary' ||
      room.role === 'council' ||
      room.role === 'bedroom' ||
      room.role === 'hall' ||
      room.role === 'shop' ||
      building.type === 'manor';

    const rugProb =
      room.role === 'throne' || room.role === 'sanctuary' || room.role === 'council'
        ? 0.95
        : building.type === 'manor'
          ? 0.85
          : 0.6;

    if (wantsRug && area > 9 && rng.chance(rugProb * density)) {
      const rw = Math.min(4.2, Math.sqrt(area) * 0.62);
      const rh = Math.min(2.8, Math.sqrt(area) * 0.44);
      const rugCol =
        room.role === 'throne'
          ? '#7c2128'
          : room.role === 'sanctuary'
            ? '#2d4b73'
            : rng.pick(RUG_COLORS);
      tryPlaceCenter(room, checkPoly, floor.doors, 'rug', rw, rh, baseAngle, rng, rugCol, false);
    }

    if (room.role === 'throne') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'throne', 1.65, 1.35, rng, '#8a232b');
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 2.0, 0.95, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'table', 2.8, 1.2, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.7, 0.55, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.7, 0.55, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.7, 0.62, rng);
    } else if (room.role === 'armory') {
      const racks = Math.max(2, Math.round(4 * density));
      for (let i = 0; i < racks; i++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.6, 0.55, rng);
      }
      tryPlaceCenter(room, checkPoly, floor.doors, 'table', 1.8, 0.95, baseAngle, rng);
      for (let i = 0; i < Math.round(3 * density); i++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          rng.chance(0.5) ? 'crate' : 'barrel',
          0.85,
          0.85,
          rng
        );
      }
    } else if (room.role === 'sanctuary') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'altar', 2.4, 1.15, rng);
      const rows = Math.max(2, Math.round(Math.min(6, area / 8.5) * density));
      for (let i = 0; i < rows; i++) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'bench', 2.3, 0.55, baseAngle, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.6, rng);
    } else if (room.role === 'council') {
      tryPlaceCenter(room, checkPoly, floor.doors, 'table', 3.0, 1.3, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.7, 0.85, rng);
      for (let i = 0; i < Math.max(1, Math.round(3 * density)); i++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.6, 0.6, rng);
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.9, 0.55, rng);
    } else if (room.role === 'forge') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 2.0, 1.0, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'anvil', 1.15, 0.72, baseAngle, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.6, 0.55, rng);
      for (let i = 0; i < Math.max(2, Math.round(4 * density)); i++) {
        const isBarrel = rng.chance(0.55);
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          isBarrel ? 'barrel' : 'crate',
          isBarrel ? 0.82 : 0.9,
          isBarrel ? 0.82 : 0.9,
          rng
        );
      }
    } else if (room.role === 'stall_bay') {
      const bays = Math.max(2, Math.round(Math.min(6, area / 6.5) * density));
      for (let i = 0; i < bays; i++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          i % 2 === 0 ? 'hay' : 'bench',
          1.6,
          0.95,
          rng
        );
      }
      for (let i = 0; i < Math.round(3 * density); i++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          rng.chance(0.5) ? 'barrel' : 'crate',
          0.82,
          0.82,
          rng
        );
      }
    } else if (room.role === 'tavern_main') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 3.4, 0.9, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.7, 0.85, rng);
      const tableCount = Math.max(2, Math.round(Math.min(6, area / 9.5) * density));
      for (let t = 0; t < tableCount; t++) {
        const isRound = rng.chance(0.45);
        tryPlaceCenter(
          room,
          checkPoly,
          floor.doors,
          isRound ? 'round_table' : 'table',
          isRound ? 1.35 : 2.0,
          isRound ? 1.35 : 1.05,
          baseAngle + (rng.chance(0.5) ? 0 : Math.PI * 0.5),
          rng
        );
      }
      for (let k = 0; k < Math.round(4 * density); k++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'barrel', 0.8, 0.8, rng);
      }
    } else if (room.role === 'bedroom') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', 1.35, 2.0, rng, rng.pick(BED_COLORS));
      if (area > 15 && rng.chance(0.45 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', 1.25, 1.9, rng, rng.pick(BED_COLORS));
      }
      if (rng.chance(0.75 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.6, rng);
      }
      if (rng.chance(0.65 * density)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'round_table', 1.05, 1.05, baseAngle, rng);
      }
      if (rng.chance(0.65 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.82, 0.82, rng);
      }
    } else if (room.role === 'kitchen') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.55, 0.85, rng);
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 1.9, 0.72, rng);
      if (rng.chance(0.85 * density)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'table', 1.75, 0.95, baseAngle, rng);
      }
      for (let k = 0; k < Math.round(3 * density); k++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          rng.chance(0.55) ? 'barrel' : 'crate',
          0.78,
          0.78,
          rng
        );
      }
    } else if (room.role === 'shop') {
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'counter', 2.5, 0.8, rng);
      for (let k = 0; k < Math.round(2.5 * density); k++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.65, 0.6, rng);
      }
      for (let k = 0; k < Math.round(3.5 * density); k++) {
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          rng.chance(0.4) ? 'barrel' : 'crate',
          0.82,
          0.82,
          rng
        );
      }
    } else if (room.role === 'barracks') {
      const beds = Math.max(2, Math.round(Math.min(5, area / 7.5) * density));
      for (let i = 0; i < beds; i++) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bed', 1.15, 1.9, rng, '#525b66');
      }
      tryPlaceAlongWall(room, checkPoly, floor.doors, 'weapon_rack', 1.5, 0.52, rng);
      tryPlaceCenter(room, checkPoly, floor.doors, 'table', 2.0, 1.0, baseAngle, rng);
    } else if (room.role === 'storage') {
      const items = Math.max(2, Math.round(Math.min(8, area / 4.2) * density));
      for (let k = 0; k < items; k++) {
        const isBarrel = rng.chance(0.5);
        tryPlaceAlongWall(
          room,
          checkPoly,
          floor.doors,
          isBarrel ? 'barrel' : 'crate',
          isBarrel ? 0.82 : 0.92,
          isBarrel ? 0.82 : 0.92,
          rng
        );
      }
      if (area > 14 && rng.chance(0.6 * density)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'crate', 1.0, 1.0, baseAngle, rng);
      }
    } else {
      if (rng.chance(0.85 * density)) {
        tryPlaceCenter(room, checkPoly, floor.doors, 'table', 1.9, 1.05, baseAngle, rng);
      }
      if (rng.chance(0.7 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'hearth', 1.45, 0.8, rng);
      }
      if (rng.chance(0.7 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bookshelf', 1.5, 0.6, rng);
      }
      if (rng.chance(0.7 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'bench', 1.6, 0.55, rng);
      }
      if (rng.chance(0.55 * density)) {
        tryPlaceAlongWall(room, checkPoly, floor.doors, 'crate', 0.8, 0.8, rng);
      }
    }
  }
}

export function generateStreetProps(
  config: CityConfig,
  wallOuterPoly: Polygon,
  towers: Tower[],
  plazas: Plaza[],
  roads: Road[],
  pavedSurface: PolygonWithHoles[],
  moatPoly: PolygonWithHoles[],
  river: RiverData | null,
  bridges: Bridge[],
  citadel: CitadelData | null,
  fields: FarmField[],
  blocks: CityBlock[],
  buildings: Building[],
  rng: RNG
): PropItem[] {
  const props: PropItem[] = [];
  const streetD = config.streetPropsDensity;
  const greenD = config.greeneryDensity;

  const isOnPaved = (pt: Vec2): boolean =>
    pavedSurface.some((pwh) => pointInPolyWithHoles(pt, pwh));

  const isInWaterOrMoat = (pt: Vec2): boolean => {
    if (river && river.waterPolys.some((wp) => pointInPoly(pt, wp))) return true;
    if (moatPoly.some((m) => pointInPolyWithHoles(pt, m))) return true;
    return false;
  };

  const isOnRiverBank = (pt: Vec2): boolean =>
    river ? river.bankPolys.some((bp) => pointInPoly(pt, bp)) : false;

  const isOnBridge = (pt: Vec2): boolean =>
    bridges.some((br) => pointInPoly(pt, br.polygon));

  // 1. Площади
  if (streetD > 0.02) {
    for (const pl of plazas) {
      if (pl.centerpiece === 'fountain') {
        props.push({
          kind: 'fountain',
          pos: pl.center,
          w: Math.min(3.8, pl.radius * 0.52),
          h: Math.min(3.8, pl.radius * 0.52),
          angle: 0,
        });
      } else if (pl.centerpiece === 'statue') {
        props.push({
          kind: 'statue',
          pos: pl.center,
          w: Math.min(2.6, pl.radius * 0.42),
          h: Math.min(2.6, pl.radius * 0.42),
          angle: 0,
        });
      } else if (pl.centerpiece === 'well') {
        props.push({ kind: 'well', pos: pl.center, w: 1.8, h: 1.8, angle: 0 });
      }

      const benchCount = Math.round(4 * streetD);
      const benchR = Math.min(pl.radius * 0.62, 3.6);
      for (let i = 0; i < benchCount; i++) {
        const a = (i / Math.max(1, benchCount)) * Math.PI * 2 + 0.4;
        const pos = {
          x: pl.center.x + Math.cos(a) * benchR,
          y: pl.center.y + Math.sin(a) * benchR,
        };
        if (pointInPoly(pos, pl.polygon)) {
          props.push({ kind: 'bench', pos, w: 1.45, h: 0.48, angle: a + Math.PI * 0.5 });
        }
      }

      if (pl.centerpiece === 'market' || rng.chance(0.65 * streetD)) {
        const stallTarget = Math.round((pl.centerpiece === 'market' ? 6 : 3) * streetD);
        const edges = rng.shuffle(polyEdges(pl.polygon));
        let placed = 0;
        for (const [a, b] of edges) {
          if (placed >= stallTarget) break;
          if (dist(a, b) < 2.5) continue;
          const dir = norm(sub(b, a));
          const inward = perp(dir);
          const pos = add(mid(a, b), scale(inward, 1.3));
          if (
            dist(pos, pl.center) > 2.6 &&
            !props.some((pr) => dist(pos, pr.pos) < 2.2)
          ) {
            props.push({
              kind: 'stall',
              pos,
              w: 2.0,
              h: 1.05,
              angle: angleOf(dir),
              color: rng.pick(STALL_COLORS),
            });
            placed++;
          }
        }
      }
    }

    // 2. Повозки и фонари вдоль дорог
    const mainRoads = roads.filter((r) => r.tier === 'main');
    const desiredCarts = Math.round(5 * streetD);
    let placedCarts = 0;

    for (let attempt = 0; attempt < desiredCarts * 12 && placedCarts < desiredCarts; attempt++) {
      const r = rng.pick(mainRoads);
      if (!r || r.points.length < 5) continue;
      const idx = rng.int(2, r.points.length - 3);
      const p = r.points[idx];
      const tangent = norm(sub(r.points[idx + 1], r.points[idx - 1]));
      const side = rng.chance(0.5) ? 1 : -1;
      const pos = add(p, scale(perp(tangent), side * (r.width * 0.22)));

      if (isInWaterOrMoat(pos) || isOnBridge(pos)) continue;
      if (plazas.some((pl) => dist(pos, pl.center) < pl.radius + 1.5)) continue;
      if (props.some((pr) => dist(pos, pr.pos) < 4.5)) continue;
      if (buildings.some((b) => pointInPoly(pos, b.footprint))) continue;

      props.push({
        kind: 'cart',
        pos,
        w: 2.35,
        h: 1.15,
        angle: angleOf(tangent) + rng.range(-0.08, 0.08),
      });
      placedCarts++;
    }

    for (const r of roads) {
      if (r.tier === 'alley' || r.points.length < 4) continue;
      const stride = r.tier === 'main' ? 7 : 10;
      for (let i = 3; i < r.points.length - 3; i += stride) {
        if (!rng.chance(0.6 * streetD)) continue;
        const p = r.points[i];
        const tangent = norm(sub(r.points[i + 1], r.points[i - 1]));
        const side = i % 2 === 0 ? 1 : -1;
        const pos = add(p, scale(perp(tangent), side * (r.width * 0.5 + 0.35)));

        if (isOnPaved(pos) || isInWaterOrMoat(pos) || isOnBridge(pos)) continue;
        if (buildings.some((b) => pointInPoly(pos, b.footprint))) continue;
        if (props.some((pr) => pr.kind === 'lamp' && dist(pos, pr.pos) < 5.5)) continue;

        props.push({ kind: 'lamp', pos, w: 0.45, h: 0.45, angle: 0 });
      }
    }

    // Бочки и ящики снаружи возле домов
    const crateCount = Math.round(buildings.length * 0.42 * streetD);
    for (let i = 0; i < crateCount; i++) {
      const b = rng.pick(buildings);
      if (!b) continue;
      const [e1, e2] = rng.pick(polyEdges(b.footprint));
      const dir = norm(sub(e2, e1));
      const outward = scale(perp(dir), -1);
      const pos = add(lerp(e1, e2, rng.range(0.25, 0.75)), scale(outward, 0.52));
      if (isOnPaved(pos) || isInWaterOrMoat(pos)) continue;
      if (buildings.some((ob) => pointInPoly(pos, ob.footprint))) continue;
      props.push({
        kind: rng.chance(0.55) ? 'barrel' : 'crate',
        pos,
        w: 0.72,
        h: 0.72,
        angle: rng.range(0, Math.PI),
      });
    }
  }

  // 3. Декор во дворе цитадели
  if (citadel) {
    const citSafe = offsetPoly(citadel.innerPoly, 1.3);
    const keepGuard = offsetPoly(citadel.keepFootprint, -1.1);
    const cb = polyBounds(citSafe.length >= 3 ? citSafe : citadel.innerPoly);
    for (let attempt = 0; attempt < 24; attempt++) {
      const pt: Vec2 = { x: rng.range(cb.minX, cb.maxX), y: rng.range(cb.minY, cb.maxY) };
      if (!pointInPoly(pt, citSafe.length >= 3 ? citSafe : citadel.innerPoly)) continue;
      if (keepGuard.length >= 3 && pointInPoly(pt, keepGuard)) continue;
      if (dist(pt, citadel.gate.pos) < 3.2) continue;
      if (props.some((pr) => dist(pt, pr.pos) < 2.2)) continue;

      if (!props.some((pr) => pr.kind === 'well' && dist(pr.pos, citadel.center) < 12)) {
        props.push({ kind: 'well', pos: pt, w: 1.45, h: 1.45, angle: 0 });
      } else {
        props.push({
          kind: rng.chance(0.5) ? 'bush' : 'crate',
          pos: pt,
          w: rng.chance(0.5) ? 1.1 : 0.82,
          h: rng.chance(0.5) ? 1.1 : 0.82,
          angle: rng.range(0, Math.PI),
        });
      }
    }
  }

  // 4. Деревья и кусты на речных островах (живой зелёный островок)
  if (river && greenD > 0.1) {
    for (const isl of river.islandPolys) {
      const safeIsl = offsetPoly(isl, 1.0);
      const zone = safeIsl.length >= 3 ? safeIsl : isl;
      const ib = polyBounds(zone);
      const target = Math.max(2, Math.round((polyArea(zone) / 14) * greenD));
      for (let k = 0; k < target * 4; k++) {
        const pt: Vec2 = { x: rng.range(ib.minX, ib.maxX), y: rng.range(ib.minY, ib.maxY) };
        if (!pointInPoly(pt, zone) || isOnPaved(pt) || isInWaterOrMoat(pt)) continue;
        if (buildings.some((b) => pointInPoly(pt, b.footprint))) continue;
        if (props.some((pr) => dist(pt, pr.pos) < 1.8)) continue;
        const isTree = rng.chance(0.45);
        const sz = isTree ? rng.range(1.7, 2.8) : rng.range(0.85, 1.5);
        props.push({ kind: isTree ? 'tree' : 'bush', pos: pt, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
      }
    }
  }

  // 5. Внутренние дворы кварталов
  for (const blk of blocks) {
    if (blk.courtyardPoly.length < 3) continue;
    const courtArea = polyArea(blk.courtyardPoly);
    if (courtArea < 10) continue;

    const safeCourt = offsetPoly(blk.courtyardPoly, 0.85);
    const zone = safeCourt.length >= 3 ? safeCourt : blk.courtyardPoly;
    const cb = polyBounds(zone);
    const courtCenter = polyCentroid(zone);

    if (
      streetD > 0.25 &&
      courtArea > 28 &&
      rng.chance(0.42 * streetD) &&
      pointInPoly(courtCenter, zone)
    ) {
      props.push({ kind: 'well', pos: courtCenter, w: 1.55, h: 1.55, angle: 0 });
    }

    if (greenD > 0.25) {
      for (const [f1, f2] of blk.fences) {
        const flen = dist(f1, f2);
        if (flen < 2.0 || !rng.chance(0.55 * greenD)) continue;
        const dir = norm(sub(f2, f1));
        const inward = perp(dir);
        const pos = add(mid(f1, f2), scale(inward, 0.45));
        if (pointInPoly(pos, blk.courtyardPoly)) {
          props.push({
            kind: 'hedge',
            pos,
            w: Math.min(flen * 0.82, 3.2),
            h: 0.7,
            angle: angleOf(dir),
          });
        }
      }
    }

    if (greenD > 0.05) {
      const greenItems = Math.max(1, Math.round((courtArea / 14) * greenD));
      for (let g = 0; g < greenItems * 3; g++) {
        const cand: Vec2 = {
          x: rng.range(cb.minX, cb.maxX),
          y: rng.range(cb.minY, cb.maxY),
        };
        if (!pointInPoly(cand, zone) || isInWaterOrMoat(cand)) continue;
        if (blk.paths.some(([pa, pb]) => pointToSegmentDist(cand, pa, pb) < 1.0)) continue;
        if (blk.gardenBeds.some((bed) => pointInPoly(cand, bed))) continue;
        if (props.some((pr) => dist(cand, pr.pos) < 1.7)) continue;

        const isTree = courtArea > 22 && rng.chance(0.32);
        const size = isTree ? rng.range(1.7, 2.7) : rng.range(0.75, 1.45);
        props.push({
          kind: isTree ? 'tree' : 'bush',
          pos: cand,
          w: size,
          h: size,
          angle: rng.range(0, Math.PI * 2),
        });
        if (props.length > 2600) break;
      }
    }
  }

  // 6. Плодовые деревья в садовых полях ('orchard')
  if (greenD > 0.1) {
    for (const f of fields) {
      if (f.crop !== 'orchard') continue;
      const safeF = offsetPoly(f.polygon, 1.2);
      if (safeF.length < 3) continue;
      const fb = polyBounds(safeF);
      for (let y = fb.minY + 1.0; y < fb.maxY - 0.8; y += 3.1) {
        for (let x = fb.minX + 1.0; x < fb.maxX - 0.8; x += 3.1) {
          const pt: Vec2 = { x: x + rng.range(-0.35, 0.35), y: y + rng.range(-0.35, 0.35) };
          if (!pointInPoly(pt, safeF)) continue;
          const size = rng.range(1.75, 2.35);
          props.push({ kind: 'tree', pos: pt, w: size, h: size, angle: rng.range(0, Math.PI * 2) });
        }
      }
    }
  }

  // 7. Зелень за стенами (обходит поля, воду, ров, берега и дороги)
  if (greenD > 0.05) {
    const W = config.gridWidth;
    const H = config.gridHeight;
    const targetOutside = Math.round(((W * H) / 65) * greenD);

    let placedOut = 0;
    for (let attempt = 0; attempt < targetOutside * 6 && placedOut < targetOutside; attempt++) {
      const pos: Vec2 = { x: rng.range(1.0, W - 1.0), y: rng.range(1.0, H - 1.0) };
      if (config.hasWalls && config.wallType !== 'none' && pointInPoly(pos, wallOuterPoly)) continue;
      if (isOnPaved(pos) || isInWaterOrMoat(pos) || isOnBridge(pos) || isOnRiverBank(pos)) continue;
      if (fields.some((f) => pointInPoly(pos, f.polygon))) continue;

      if (config.hasWalls && config.wallType !== 'none') {
        let tooCloseWall = false;
        for (const [e1, e2] of polyEdges(wallOuterPoly)) {
          if (pointToSegmentDist(pos, e1, e2) < 1.4) {
            tooCloseWall = true;
            break;
          }
        }
        if (tooCloseWall) continue;
        if (towers.some((t) => dist(pos, t.center) < t.radius + 1.5)) continue;
      } else {
        if (buildings.some((b) => pointInPoly(pos, b.footprint))) continue;
      }

      const isTree = rng.chance(0.55);
      const size = isTree ? rng.range(2.0, 3.6) : rng.range(0.85, 1.6);
      if (props.some((pr) => dist(pos, pr.pos) < (pr.w + size) * 0.46)) continue;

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
