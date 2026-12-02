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
  temple: ['Собор Света', 'Храм Стражей', 'Церковь Серой Девы'],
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
  manor: ['Поместье знати', 'Усадьба патриция', 'Особняк советника', 'Вилла лорда'],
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
      const hallW = Math.round(box.w * rng.range(0.58, 0.72) * 2) / 2;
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
      const hallH = Math.round(box.h * rng.range(0.58, 0.72) * 2) / 2;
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

function pickFloorMaterial(role: RoomRole, type: BuildingType, rng: RNG): FloorMaterial {
  if (role === 'throne' || role === 'sanctuary' || role === 'council') return 'stone_tile';
  if (role === 'armory' || role === 'forge' || role === 'washroom') return 'stone_tile';
  if (role === 'stall_bay') return 'dirt';
  if (role === 'rotunda') return 'warm_tile';
  if (type === 'castle') return rng.chance(0.7) ? 'stone_tile' : 'wood_dark';
  if (type === 'temple' || type === 'townhall') return 'stone_tile';
  if (role === 'tavern_main') return 'wood_dark';
  if (role === 'tavern_lounge') return 'wood_light';
  if (role === 'kitchen') return 'warm_tile';
  if (role === 'shop') return rng.chance(0.6) ? 'wood_light' : 'warm_tile';
  if (role === 'storage') return rng.chance(0.6) ? 'stone_tile' : 'dirt';
  if (role === 'barracks') return 'wood_dark';
  if (role === 'bedroom' || role === 'vestry') return rng.chance(0.75) ? 'wood_light' : 'wood_dark';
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
  if (type === 'temple') return 'sanctuary';
  if (type === 'stables') return 'stall_bay';
  if (type === 'smithy') return index === entranceRoomIdx ? 'forge' : 'storage';
  if (type === 'townhall') {
    if (index === largestRoomIdx || index === entranceRoomIdx) return 'council';
    return rng.pick(['hall', 'storage']);
  }
  if (index === entranceRoomIdx) {
    if (type === 'tavern') return 'tavern_main';
    if (type === 'shop') return 'shop';
    if (type === 'barracks') return 'barracks';
    if (type === 'warehouse') return 'storage';
    return 'hall';
  }
  if (type === 'tavern') return area > 13 ? rng.pick(['kitchen', 'bedroom']) : 'storage';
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
  if (type === 'townhall' || type === 'temple' || (type === 'tavern' && rng.chance(0.65))) {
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
  } else {
    const snapX = rot === 0 ? Math.floor(b.minX) : b.minX;
    const snapY = rot === 0 ? Math.floor(b.minY) : b.minY;
    const snapW = rot === 0 ? Math.ceil(b.maxX) - snapX : b.w;
    const snapH = rot === 0 ? Math.ceil(b.maxY) - snapY : b.h;

    const minRoomDim = clamp(4.0 - config.roomSplitDetail * 1.2, 2.7, 4.2);
    const maxRoomDim = clamp(8.2 - config.roomSplitDetail * 2.8, 4.8, 8.6);
    const keepMainHall = lot.type === 'shop' || lot.type === 'warehouse' || lot.type === 'tavern';

    const rawRects: RectBox[] = [];
    bspSplit(
      { x: snapX, y: snapY, w: snapW, h: snapH },
      minRoomDim,
      maxRoomDim,
      keepMainHall,
      0,
      rng,
      rawRects
    );

    for (const r of rawRects) {
      const pieces = intersectPolys(rectPoly(r.x, r.y, r.w, r.h), localFootprint);
      for (const p of pieces) {
        if (polyArea(p) > 0.8) roomPolys.push(p);
      }
    }

    const minRoomArea = 6.0;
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
        if (l >= 1.25) links.push({ i, j, seg, len: l });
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
  const doorWidth = lot.type === 'castle' || lot.type === 'townhall' ? 1.35 : 1.1;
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
    if (!used.has(k) && rng.chance(Math.max(0.35, config.extraDoorChance))) {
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

  let entranceRoomIdx = 0;
  let bestFrontSeg: Segment = [frontA, frontB];
  let bestFrontLen = 0;

  for (let r = 0; r < roomPolys.length; r++) {
    if (authoredRoles && authoredRoles[r] === 'kitchen') continue;
    for (const [r1, r2] of polyEdges(roomPolys[r])) {
      const shared = sharedEdgeSegment(frontA, frontB, r1, r2, 0.3);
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
    const role = authoredRoles
      ? authoredRoles[idx]
      : assignRole(idx, entranceRoomIdx, largestRoomIdx, area, lot.type, rng);
    const mat = authoredMaterials
      ? authoredMaterials[idx]
      : pickFloorMaterial(role, lot.type, rng);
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
    location: buildLocationMeta(lot.type, district, locationNum, rng),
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
