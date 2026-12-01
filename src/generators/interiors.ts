import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  intersectPolys,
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
  pointToSegmentDist,
  rotateAround,
  scale,
  sub,
} from '../core/vec';
import type {
  Building,
  BuildingType,
  CityConfig,
  Door,
  Floor,
  FloorMaterial,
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

/** BSP-разбиение прямоугольника дома на комнаты */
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

  // Для таверны/склада на первом шаге отрезаем большой главный зал и больше его не дробим
  if (keepMainHall && depth === 0) {
    const splitX = box.w >= box.h;
    if (splitX && canX) {
      const hallW = Math.round(box.w * rng.range(0.55, 0.68) * 2) / 2;
      const sideW = box.w - hallW;
      if (sideW >= minRoomDim) {
        if (rng.chance(0.5)) {
          out.push({ x: box.x, y: box.y, w: hallW, h: box.h });
          bspSplit({ x: box.x + hallW, y: box.y, w: sideW, h: box.h }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
        } else {
          out.push({ x: box.x + sideW, y: box.y, w: hallW, h: box.h });
          bspSplit({ x: box.x, y: box.y, w: sideW, h: box.h }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
        }
        return;
      }
    } else if (!splitX && canY) {
      const hallH = Math.round(box.h * rng.range(0.55, 0.68) * 2) / 2;
      const sideH = box.h - hallH;
      if (sideH >= minRoomDim) {
        if (rng.chance(0.5)) {
          out.push({ x: box.x, y: box.y, w: box.w, h: hallH });
          bspSplit({ x: box.x, y: box.y + hallH, w: box.w, h: sideH }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
        } else {
          out.push({ x: box.x, y: box.y + sideH, w: box.w, h: hallH });
          bspSplit({ x: box.x, y: box.y, w: box.w, h: sideH }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
        }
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
        : box.w > box.h * 1.15
          ? true
          : box.h > box.w * 1.15
            ? false
            : rng.chance(0.5);

  if (splitX) {
    const cut = Math.round(rng.range(minRoomDim, box.w - minRoomDim) * 2) / 2;
    bspSplit({ x: box.x, y: box.y, w: cut, h: box.h }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
    bspSplit({ x: box.x + cut, y: box.y, w: box.w - cut, h: box.h }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
  } else {
    const cut = Math.round(rng.range(minRoomDim, box.h - minRoomDim) * 2) / 2;
    bspSplit({ x: box.x, y: box.y, w: box.w, h: cut }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
    bspSplit({ x: box.x, y: box.y + cut, w: box.w, h: box.h - cut }, minRoomDim, maxRoomDim, false, depth + 1, rng, out);
  }
}

/** Находит общий перекрывающийся отрезок между двумя коллинеарными рёбрами */
function sharedEdgeSegment(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2, eps = 0.14): Segment | null {
  const dirA = norm(sub(a2, a1));
  const dirB = norm(sub(b2, b1));
  // Проверка параллельности
  if (Math.abs(dirA.x * dirB.y - dirA.y * dirB.x) > 0.08) return null;
  // Проверка коллинеарности (расстояние от b1 до прямой A)
  const rel = sub(b1, a1);
  const perpDist = Math.abs(rel.x * -dirA.y + rel.y * dirA.x);
  if (perpDist > eps) return null;

  const lenA = dist(a1, a2);
  const tB1 = dot(sub(b1, a1), dirA);
  const tB2 = dot(sub(b2, a1), dirA);
  const lo = Math.max(0, Math.min(tB1, tB2));
  const hi = Math.min(lenA, Math.max(tB1, tB2));

  if (hi - lo < 0.75) return null;
  return [add(a1, scale(dirA, lo)), add(a1, scale(dirA, hi))];
}

function findBestSharedWall(polyA: Polygon, polyB: Polygon): Segment | null {
  let best: Segment | null = null;
  let bestLen = 0;
  const edgesA = polyEdges(polyA);
  const edgesB = polyEdges(polyB);
  for (const [a1, a2] of edgesA) {
    for (const [b1, b2] of edgesB) {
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
  if (role === 'tavern_main') return rng.chance(0.6) ? 'wood_dark' : 'wood_light';
  if (role === 'kitchen') return rng.chance(0.55) ? 'warm_tile' : 'stone_tile';
  if (role === 'shop') return rng.chance(0.5) ? 'warm_tile' : 'wood_light';
  if (role === 'storage') return rng.chance(0.55) ? 'stone_tile' : 'dirt';
  if (role === 'barracks') return rng.chance(0.6) ? 'stone_tile' : 'wood_dark';
  if (role === 'bedroom') return rng.chance(0.75) ? 'wood_light' : 'wood_dark';
  if (type === 'warehouse') return 'dirt';
  return rng.pick(['wood_light', 'wood_dark', 'warm_tile']);
}

function assignRole(
  index: number,
  entranceRoomIdx: number,
  area: number,
  type: BuildingType,
  rng: RNG
): RoomRole {
  if (index === entranceRoomIdx) {
    if (type === 'tavern') return 'tavern_main';
    if (type === 'shop') return 'shop';
    if (type === 'barracks') return 'barracks';
    if (type === 'warehouse') return 'storage';
    return 'hall';
  }
  if (type === 'tavern') {
    return area > 14 ? rng.pick(['kitchen', 'bedroom']) : 'storage';
  }
  if (type === 'warehouse') return 'storage';
  if (type === 'barracks') return area > 14 ? 'barracks' : 'storage';
  if (type === 'shop') {
    return rng.pick(['storage', 'bedroom', 'kitchen']);
  }
  // Обычный жилой дом
  if (area < 10) return rng.chance(0.6) ? 'storage' : 'kitchen';
  return rng.pick(['bedroom', 'bedroom', 'kitchen', 'hall']);
}

export function generateBuildingInterior(
  id: string,
  lot: BuildingLot,
  config: CityConfig,
  rng: RNG
): Building {
  const origin = polyCentroid(lot.footprint);
  const rot = lot.rotation;

  const toLocal = (p: Vec2): Vec2 => (rot === 0 ? p : rotateAround(p, origin, -rot));
  const toWorld = (p: Vec2): Vec2 => (rot === 0 ? p : rotateAround(p, origin, rot));

  const localFootprint = ensurePositiveWinding(lot.footprint.map(toLocal));
  const b = polyBounds(localFootprint);

  // Для Метода А привязываем разбиение комнат к целым клеткам сетки D&D
  const snapX = rot === 0 ? Math.floor(b.minX) : b.minX;
  const snapY = rot === 0 ? Math.floor(b.minY) : b.minY;
  const snapW = rot === 0 ? Math.ceil(b.maxX) - snapX : b.w;
  const snapH = rot === 0 ? Math.ceil(b.maxY) - snapY : b.h;

  const minRoomDim = clamp(4.2 - config.roomSplitDetail * 1.4, 2.7, 4.5);
  const maxRoomDim = clamp(8.5 - config.roomSplitDetail * 3.0, 5.0, 9.0);
  const keepMainHall = lot.type === 'tavern' || lot.type === 'warehouse';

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

  // Обрезаем BSP-прямоугольники внешним полигоном дома
  let roomPolys: Polygon[] = [];
  for (const r of rawRects) {
    const pieces = intersectPolys(rectPoly(r.x, r.y, r.w, r.h), localFootprint);
    for (const p of pieces) {
      if (polyArea(p) > 0.8) roomPolys.push(p);
    }
  }

  // Сливаем мелкие «огрызки» (меньше 5.5 клеток) с соседними комнатами
  const minRoomArea = 5.5;
  let mergedAny = true;
  let guard = 0;
  while (mergedAny && roomPolys.length > 1 && guard < 20) {
    mergedAny = false;
    guard++;
    const smallIdx = roomPolys.findIndex((p) => polyArea(p) < minRoomArea);
    if (smallIdx === -1) break;

    let bestNeighbor = -1;
    let bestSharedLen = 0;
    for (let j = 0; j < roomPolys.length; j++) {
      if (j === smallIdx) continue;
      const shared = findBestSharedWall(roomPolys[smallIdx], roomPolys[j]);
      if (shared) {
        const l = dist(shared[0], shared[1]);
        if (l > bestSharedLen) {
          bestSharedLen = l;
          bestNeighbor = j;
        }
      }
    }

    if (bestNeighbor !== -1) {
      const merged = unionPolys([roomPolys[smallIdx], roomPolys[bestNeighbor]]);
      if (merged.length === 1) {
        const hi = Math.max(smallIdx, bestNeighbor);
        const lo = Math.min(smallIdx, bestNeighbor);
        roomPolys.splice(hi, 1);
        roomPolys.splice(lo, 1);
        roomPolys.push(merged[0]);
        mergedAny = true;
      }
    }
  }

  // Фолбэк, если всё схлопнулось
  if (roomPolys.length === 0) {
    roomPolys = [localFootprint];
  }

  // --- Граф смежности комнат и внутренние стены ---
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
        if (l >= 1.35) {
          links.push({ i, j, seg, len: l });
        }
      }
    }
  }

  // MST (остовное дерево), чтобы ВСЕ комнаты были гарантированно соединены дверьми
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
  const doorWidth = 1.05;
  const shuffledLinks = rng.shuffle(links).sort((a, b) => b.len - a.len);

  const addDoorOnSeg = (seg: Segment, width: number, isEntrance: boolean) => {
    const segLen = dist(seg[0], seg[1]);
    const w = Math.min(width, segLen * 0.65);
    const c = lerp(seg[0], seg[1], rng.range(0.38, 0.62));
    const d = norm(sub(seg[1], seg[0]));
    doorsLocal.push({
      a: add(c, scale(d, -w * 0.5)),
      b: add(c, scale(d, w * 0.5)),
      isEntrance,
    });
  };

  const usedLinkIdx = new Set<number>();
  for (let k = 0; k < shuffledLinks.length; k++) {
    const link = shuffledLinks[k];
    if (unite(link.i, link.j)) {
      addDoorOnSeg(link.seg, doorWidth, false);
      usedLinkIdx.add(k);
    }
  }

  // Кольцевые доп. двери для тактики D&D
  for (let k = 0; k < shuffledLinks.length; k++) {
    if (usedLinkIdx.has(k)) continue;
    if (rng.chance(config.extraDoorChance)) {
      addDoorOnSeg(shuffledLinks[k].seg, doorWidth, false);
    }
  }

  // --- Входная дверь (строго на стене, смотрящей к ближайшей дороге/площади) ---
  const localRoadTarget = toLocal(lot.nearestRoadPoint);
  const outerEdgesLocal = polyEdges(localFootprint);

  let bestEdgeIdx = -1;
  let bestEdgeDist = Infinity;
  for (let e = 0; e < outerEdgesLocal.length; e++) {
    const [p1, p2] = outerEdgesLocal[e];
    if (dist(p1, p2) < 1.7) continue;
    const m = mid(p1, p2);
    const d = dist(m, localRoadTarget);
    if (d < bestEdgeDist) {
      bestEdgeDist = d;
      bestEdgeIdx = e;
    }
  }

  let entranceRoomIdx = 0;
  let entranceMidLocal: Vec2 | null = null;

  if (bestEdgeIdx !== -1) {
    const [e1, e2] = outerEdgesLocal[bestEdgeIdx];
    const entW = lot.type === 'tavern' || lot.type === 'shop' ? 1.35 : 1.05;

    // Ставим вход в пределах той комнаты, которая выходит на это ребро
    let bestSegOnRoom: Segment = [e1, e2];
    let bestRoomScore = Infinity;

    for (let r = 0; r < roomPolys.length; r++) {
      for (const [r1, r2] of polyEdges(roomPolys[r])) {
        const shared = sharedEdgeSegment(e1, e2, r1, r2, 0.2);
        if (shared && dist(shared[0], shared[1]) >= entW + 0.45) {
          const score = dist(mid(shared[0], shared[1]), localRoadTarget);
          if (score < bestRoomScore) {
            bestRoomScore = score;
            bestSegOnRoom = shared;
            entranceRoomIdx = r;
          }
        }
      }
    }

    const segLen = dist(bestSegOnRoom[0], bestSegOnRoom[1]);
    const w = Math.min(entW, segLen * 0.6);
    const c = mid(bestSegOnRoom[0], bestSegOnRoom[1]);
    const d = norm(sub(bestSegOnRoom[1], bestSegOnRoom[0]));
    doorsLocal.push({
      a: add(c, scale(d, -w * 0.5)),
      b: add(c, scale(d, w * 0.5)),
      isEntrance: true,
    });
    entranceMidLocal = c;
  }

  // --- Окна на наружных стенах ---
  const windowsLocal: WindowOpening[] = [];
  for (const [e1, e2] of outerEdgesLocal) {
    const segLen = dist(e1, e2);
    if (segLen < 2.6) continue;
    const d = norm(sub(e2, e1));
    const count = segLen > 7.5 ? 2 : 1;

    for (let wIdx = 0; wIdx < count; wIdx++) {
      if (!rng.chance(0.7)) continue;
      const t = count === 1 ? 0.5 : wIdx === 0 ? 0.3 : 0.7;
      const c = lerp(e1, e2, t);
      if (entranceMidLocal && dist(c, entranceMidLocal) < 1.8) continue;

      // Не ставим окно прямо на стыке с внутренней перегородкой
      let hitsInner = false;
      for (const [i1, i2] of innerWallsLocal) {
        if (pointToSegmentDist(c, i1, i2) < 0.75) {
          hitsInner = true;
          break;
        }
      }
      if (hitsInner) continue;

      const winW = 1.05;
      windowsLocal.push({
        a: add(c, scale(d, -winW * 0.5)),
        b: add(c, scale(d, winW * 0.5)),
      });
    }
  }

  // --- Переводим всё в мировые координаты и собираем комнаты ---
  const rooms: Room[] = roomPolys.map((rp, idx) => {
    const worldPoly = ensurePositiveWinding(cleanPoly(rp.map(toWorld), 0.08));
    const area = polyArea(worldPoly);
    const role = assignRole(idx, entranceRoomIdx, area, lot.type, rng);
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
    rotation: lot.rotation,
    wallStyle: lot.wallStyle,
    floors: [floor0],
  };
}
