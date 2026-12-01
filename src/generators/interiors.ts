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
  townhall: ['Ратуша', 'Зал Совета', 'Магистрат'],
  temple: ['Храм Света', 'Собор Стражей', 'Святилище'],
  tavern: [
    'Таверна «Золотой сурок»',
    'Трактир «Пьяный вепрь»',
    'Постоялый двор «У ворот»',
    'Таверна «Три кружки»',
  ],
  shop: ['Лавка древностей', 'Торговый дом', 'Лавка пряностей', 'Портняжная', 'Аптекарь'],
  smithy: ['Кузница', 'Оружейная мастерская', 'Подковный двор'],
  stables: ['Конюшни', 'Почтовый двор', 'Конный ряд'],
  barracks: ['Казармы стражи', 'Караульный дом'],
  warehouse: ['Склад гильдии', 'Амбар', 'Товарный пакгауз'],
  manor: ['Особняк знати', 'Усадьба патриция', 'Дом советника'],
  house: ['Жилой дом'],
};

function bspSplit(
  box: RectBox,
  minRoomDim: number,
  maxRoomDim: number,
  keepMainHall: boolean,
  depth: number,
  rng: RNG,
  out: RectBox[]
): void {
  const canX = box.w >= minRoomDim * 2;
  const canY = box.h >= minRoomDim * 2;
  if (!canX && !canY) {
    out.push(box);
    return;
  }

  if (keepMainHall && depth === 0) {
    const splitX = box.w >= box.h;
    if (splitX && canX) {
      const hallW = Math.round(box.w * rng.range(0.56, 0.7) * 2) / 2;
      const sideW = box.w - hallW;
      if (sideW >= minRoomDim) {
        out.push({ x: box.x, y: box.y, w: hallW, h: box.h });
        bspSplit(
          { x: box.x + hallW, y: box.y, w: sideW, h: box.h },
          minRoomDim,
          maxRoomDim,
          false,
          depth + 1,
          rng,
          out
        );
        return;
      }
    } else if (!splitX && canY) {
      const hallH = Math.round(box.h * rng.range(0.56, 0.7) * 2) / 2;
      const sideH = box.h - hallH;
      if (sideH >= minRoomDim) {
        out.push({ x: box.x, y: box.y, w: box.w, h: hallH });
        bspSplit(
          { x: box.x, y: box.y + hallH, w: box.w, h: sideH },
          minRoomDim,
          maxRoomDim,
          false,
          depth + 1,
          rng,
          out
        );
        return;
      }
    }
  }

  const mustSplit = box.w > maxRoomDim || box.h > maxRoomDim;
  if (!mustSplit && depth >= 2 && rng.chance(0.45)) {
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
      rng,
      out
    );
    bspSplit(
      { x: box.x + cut, y: box.y, w: box.w - cut, h: box.h },
      minRoomDim,
      maxRoomDim,
      false,
      depth + 1,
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
      rng,
      out
    );
    bspSplit(
      { x: box.x, y: box.y + cut, w: box.w, h: box.h - cut },
      minRoomDim,
      maxRoomDim,
      false,
      depth + 1,
      rng,
      out
    );
  }
}

function sharedEdgeSegment(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2, eps = 0.16): Segment | null {
  const dirA = norm(sub(a2, a1));
  const dirB = norm(sub(b2, b1));
  if (Math.abs(dirA.x * dirB.y - dirA.y * dirB.x) > 0.09) return null;
  const rel = sub(b1, a1);
  if (Math.abs(rel.x * -dirA.y + rel.y * dirA.x) > eps) return null;

  const lenA = dist(a1, a2);
  const tB1 = dot(sub(b1, a1), dirA);
  const tB2 = dot(sub(b2, a1), dirA);
  const lo = Math.max(0, Math.min(tB1, tB2));
  const hi = Math.min(lenA, Math.max(tB1, tB2));

  if (hi - lo < 0.8) return null;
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

function pickFloorMaterial(role: RoomRole, type: BuildingType, rng: RNG): FloorMaterial {
  if (role === 'throne' || role === 'sanctuary' || role === 'council') return 'stone_tile';
  if (role === 'armory' || role === 'forge') return 'stone_tile';
  if (role === 'stall_bay') return 'dirt';
  if (type === 'castle') return rng.chance(0.7) ? 'stone_tile' : 'wood_dark';
  if (type === 'temple') return 'stone_tile';
  if (role === 'tavern_main') return rng.chance(0.55) ? 'wood_dark' : 'wood_light';
  if (role === 'kitchen') return rng.chance(0.6) ? 'warm_tile' : 'stone_tile';
  if (role === 'shop') return rng.chance(0.5) ? 'warm_tile' : 'wood_light';
  if (role === 'storage') return rng.chance(0.55) ? 'stone_tile' : 'dirt';
  if (role === 'barracks') return rng.chance(0.55) ? 'stone_tile' : 'wood_dark';
  if (role === 'bedroom') return rng.chance(0.75) ? 'wood_light' : 'wood_dark';
  if (type === 'manor') return rng.pick(['wood_light', 'warm_tile', 'stone_tile']);
  return rng.pick(['wood_light', 'wood_dark', 'warm_tile']);
}

function assignRole(
  index: number,
  entranceRoomIdx: number,
  largestRoomIdx: number,
  area: number,
  type: BuildingType,
  rng: RNG
): RoomRole {
  if (type === 'castle') {
    if (index === largestRoomIdx) return 'throne';
    if (index === entranceRoomIdx) return 'hall';
    return rng.pick(['armory', 'barracks', 'bedroom', 'kitchen', 'storage']);
  }
  if (type === 'temple') {
    if (index === largestRoomIdx || index === entranceRoomIdx) return 'sanctuary';
    return rng.pick(['hall', 'storage']);
  }
  if (index === entranceRoomIdx) {
    if (type === 'tavern') return 'tavern_main';
    if (type === 'shop') return 'shop';
    if (type === 'barracks') return 'barracks';
    if (type === 'warehouse') return 'storage';
    if (type === 'townhall') return 'council';
    if (type === 'smithy') return 'forge';
    if (type === 'stables') return 'stall_bay';
    return 'hall';
  }
  if (type === 'tavern') return area > 13 ? rng.pick(['kitchen', 'bedroom']) : 'storage';
  if (type === 'townhall') return index === largestRoomIdx ? 'council' : rng.pick(['hall', 'storage']);
  if (type === 'smithy') return rng.pick(['storage', 'bedroom', 'armory']);
  if (type === 'stables') return area > 11 ? 'stall_bay' : 'storage';
  if (type === 'warehouse') return 'storage';
  if (type === 'barracks') return area > 12 ? 'barracks' : 'armory';
  if (type === 'shop') return rng.pick(['storage', 'bedroom', 'kitchen']);
  if (type === 'manor') return rng.pick(['bedroom', 'hall', 'kitchen', 'bedroom']);

  if (area < 9.5) return rng.chance(0.55) ? 'storage' : 'kitchen';
  return rng.pick(['bedroom', 'bedroom', 'kitchen', 'hall']);
}

function buildLocationMeta(
  type: BuildingType,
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
  if (type === 'townhall' || type === 'temple' || (type === 'tavern' && rng.chance(0.6))) {
    category = 'popular';
  } else if (
    type === 'shop' ||
    type === 'smithy' ||
    type === 'stables' ||
    type === 'barracks' ||
    type === 'manor'
  ) {
    category = rng.chance(0.2) ? 'hidden' : 'common';
  } else if (type === 'warehouse' && rng.chance(0.45)) {
    category = 'hidden';
  } else if (type === 'tavern') {
    category = rng.chance(0.35) ? 'hidden' : 'common';
  }

  return {
    category,
    code: `${district.code}${locationNum}`,
    title: rng.pick(TITLES[type]),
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

  const toLocal = (p: Vec2): Vec2 => (rot === 0 ? p : rotateAround(p, origin, -rot));
  const toWorld = (p: Vec2): Vec2 => (rot === 0 ? p : rotateAround(p, origin, rot));

  const localFootprint = ensurePositiveWinding(lot.footprint.map(toLocal));
  const b = polyBounds(localFootprint);

  const snapX = rot === 0 ? Math.floor(b.minX) : b.minX;
  const snapY = rot === 0 ? Math.floor(b.minY) : b.minY;
  const snapW = rot === 0 ? Math.ceil(b.maxX) - snapX : b.w;
  const snapH = rot === 0 ? Math.ceil(b.maxY) - snapY : b.h;

  const minRoomDim =
    lot.type === 'castle'
      ? 3.8
      : clamp(4.0 - config.roomSplitDetail * 1.2, 2.7, 4.2);
  const maxRoomDim =
    lot.type === 'castle'
      ? 8.5
      : clamp(8.2 - config.roomSplitDetail * 2.8, 4.8, 8.6);
  const keepMainHall =
    lot.type === 'castle' ||
    lot.type === 'tavern' ||
    lot.type === 'warehouse' ||
    lot.type === 'townhall' ||
    lot.type === 'temple' ||
    lot.type === 'stables';

  const rawRects: RectBox[] = [];
  if (lot.type === 'stables' || (lot.type === 'temple' && polyArea(localFootprint) < 64)) {
    bspSplit(
      { x: snapX, y: snapY, w: snapW, h: snapH },
      minRoomDim * 1.25,
      maxRoomDim * 1.45,
      true,
      0,
      rng,
      rawRects
    );
  } else {
    bspSplit(
      { x: snapX, y: snapY, w: snapW, h: snapH },
      minRoomDim,
      maxRoomDim,
      keepMainHall,
      0,
      rng,
      rawRects
    );
  }

  let roomPolys: Polygon[] = [];
  for (const r of rawRects) {
    const pieces = intersectPolys(rectPoly(r.x, r.y, r.w, r.h), localFootprint);
    for (const p of pieces) {
      if (polyArea(p) > 0.8) roomPolys.push(p);
    }
  }

  const minRoomArea = lot.type === 'castle' ? 9.0 : 6.0;
  for (let guard = 0; guard < 20 && roomPolys.length > 1; guard++) {
    const smallIdx = roomPolys.findIndex((p) => polyArea(p) < minRoomArea);
    if (smallIdx === -1) break;

    let bestNeighbor = -1;
    let bestLen = 0;
    for (let j = 0; j < roomPolys.length; j++) {
      if (j === smallIdx) continue;
      const shared = findBestSharedWall(roomPolys[smallIdx], roomPolys[j]);
      if (shared && dist(shared[0], shared[1]) > bestLen) {
        bestLen = dist(shared[0], shared[1]);
        bestNeighbor = j;
      }
    }

    if (bestNeighbor === -1) break;
    const merged = unionPolys([roomPolys[smallIdx], roomPolys[bestNeighbor]]);
    if (merged.length !== 1) break;

    const hi = Math.max(smallIdx, bestNeighbor);
    const lo = Math.min(smallIdx, bestNeighbor);
    roomPolys.splice(hi, 1);
    roomPolys.splice(lo, 1);
    roomPolys.push(merged[0]);
  }

  if (roomPolys.length === 0) roomPolys = [localFootprint];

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
      const seg = findBestSharedWall(roomPolys[i], roomPolys[j]);
      if (seg) {
        const l = dist(seg[0], seg[1]);
        innerWallsLocal.push(seg);
        if (l >= 1.35) links.push({ i, j, seg, len: l });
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

  const doorsLocal: Door[] = [];
  const doorWidth = lot.type === 'castle' ? 1.25 : 1.05;
  const shuffledLinks = rng.shuffle(links).sort((a, b) => b.len - a.len);

  const addDoorOnSeg = (seg: Segment, width: number, isEntrance: boolean) => {
    const segLen = dist(seg[0], seg[1]);
    const w = Math.min(width, segLen * 0.65);
    const c = lerp(seg[0], seg[1], rng.range(0.4, 0.6));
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
    if (!used.has(k) && rng.chance(config.extraDoorChance)) {
      addDoorOnSeg(shuffledLinks[k].seg, doorWidth, false);
    }
  }

  // Входная дверь на фасадном ребре lot.frontEdge
  const frontA = toLocal(lot.frontEdge[0]);
  const frontB = toLocal(lot.frontEdge[1]);
  const entW =
    lot.type === 'castle' ||
    lot.type === 'townhall' ||
    lot.type === 'temple' ||
    lot.type === 'tavern' ||
    lot.type === 'stables'
      ? 1.65
      : 1.05;

  let entranceRoomIdx = 0;
  let bestFrontSeg: Segment = [frontA, frontB];
  let bestFrontLen = 0;

  for (let r = 0; r < roomPolys.length; r++) {
    for (const [r1, r2] of polyEdges(roomPolys[r])) {
      const shared = sharedEdgeSegment(frontA, frontB, r1, r2, 0.25);
      if (shared && dist(shared[0], shared[1]) > bestFrontLen) {
        bestFrontLen = dist(shared[0], shared[1]);
        bestFrontSeg = shared;
        entranceRoomIdx = r;
      }
    }
  }

  const entMidLocal = mid(bestFrontSeg[0], bestFrontSeg[1]);
  const entDir = norm(sub(bestFrontSeg[1], bestFrontSeg[0]));
  const finalEntW = Math.min(entW, dist(bestFrontSeg[0], bestFrontSeg[1]) * 0.65);
  doorsLocal.push({
    a: add(entMidLocal, scale(entDir, -finalEntW * 0.5)),
    b: add(entMidLocal, scale(entDir, finalEntW * 0.5)),
    isEntrance: true,
  });

  // Окна (для замка — узкие бойницы, для остальных — обычные окна на открытых стенах)
  const outerEdgesLocal = polyEdges(localFootprint);
  const windowsLocal: WindowOpening[] = [];

  for (const [e1, e2] of outerEdgesLocal) {
    const segLen = dist(e1, e2);
    if (segLen < 2.6) continue;
    const d = norm(sub(e2, e1));
    const outwardLocal = scale(perp(d), -1);

    const probeWorld = toWorld(add(mid(e1, e2), scale(outwardLocal, 1.0)));
    const blockedByNeighbor = neighborFootprints.some((nf) => pointInPoly(probeWorld, nf));
    if (blockedByNeighbor) continue;

    const count = segLen > 7.5 ? 2 : 1;
    for (let wi = 0; wi < count; wi++) {
      if (!rng.chance(0.75)) continue;
      const t = count === 1 ? 0.5 : wi === 0 ? 0.28 : 0.72;
      const c = lerp(e1, e2, t);
      if (dist(c, entMidLocal) < 1.95) continue;

      let hitsInner = false;
      for (const [i1, i2] of innerWallsLocal) {
        if (pointToSegmentDist(c, i1, i2) < 0.75) {
          hitsInner = true;
          break;
        }
      }
      if (hitsInner) continue;

      const winW = lot.type === 'castle' ? 0.72 : 1.05;
      windowsLocal.push({
        a: add(c, scale(d, -winW * 0.5)),
        b: add(c, scale(d, winW * 0.5)),
      });
    }
  }

  let largestRoomIdx = 0;
  let largestArea = -1;
  roomPolys.forEach((rp, idx) => {
    const a = polyArea(rp);
    if (a > largestArea) {
      largestArea = a;
      largestRoomIdx = idx;
    }
  });

  const rooms: Room[] = roomPolys.map((rp, idx) => {
    const worldPoly = ensurePositiveWinding(cleanPoly(rp.map(toWorld), 0.08));
    const area = polyArea(worldPoly);
    const role = assignRole(idx, entranceRoomIdx, largestRoomIdx, area, lot.type, rng);
    return {
      id: `${id}_r${idx}`,
      role,
      polygon: worldPoly,
      center: polyCentroid(worldPoly),
      floorMaterial: pickFloorMaterial(role, lot.type, rng),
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
    footprint: lot.footprint,
    frontEdge: lot.frontEdge,
    rotation: lot.rotation,
    wallStyle: lot.wallStyle,
    districtId: lot.districtId,
    location: buildLocationMeta(lot.type, district, locationNum, rng),
    floors: [floor0],
  };
}
