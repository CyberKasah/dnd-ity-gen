import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  rectPoly,
} from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
  dot,
  lerp,
  mid,
  norm,
  perp,
  pointToSegmentDist,
  rotate,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  AuthoredRoomSpec,
  CitadelData,
  CitadelEra,
  CitadelShape,
  CitadelWing,
  CityConfig,
  Gate,
  HeightMapData,
  InnerWallData,
  Plaza,
  Polygon,
  RiverData,
  Road,
  SeaData,
  Segment,
  Tower,
  Vec2,
} from '../types';
import { sampleElevation } from './terrain_height';

function isPolyStrictlyInside(inner: Polygon, outer: Polygon): boolean {
  if (inner.length < 3 || outer.length < 3) return false;
  if (!pointInPoly(polyCentroid(inner), outer)) return false;
  for (const p of inner) {
    if (!pointInPoly(p, outer)) return false;
  }
  const eIn = polyEdges(inner);
  const eOut = polyEdges(outer);
  for (const [a1, a2] of eIn) {
    if (!pointInPoly(mid(a1, a2), outer)) return false;
    for (const [b1, b2] of eOut) {
      if (segmentIntersection(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

/**
 * 100% строгая проверка против пересечения полигона замка с внутренней стеной:
 * проверяет ВСЕ рёбра, башни, бастионы и гарантирует, что замок лежит ЛИБО целиком внутри
 * `innerWall.innerPoly`, ЛИБО целиком снаружи `innerWall.outerPoly` (никогда не режется стеной!).
 */
function citadelConflictsWithInnerWall(
  outerCheck: Polygon,
  innerWall: InnerWallData | null
): boolean {
  if (!innerWall || innerWall.outline.length < 3) return false;

  const iwEdges = polyEdges(innerWall.outline);
  const cEdges = polyEdges(outerCheck);

  // 1. Ни одно ребро замка не должно пересекать контур внутренней стены
  for (const [c1, c2] of cEdges) {
    for (const [w1, w2] of iwEdges) {
      if (segmentIntersection(c1, c2, w1, w2)) return true;
    }
  }

  // 2. Все вершины и центр замка должны быть ПО ОДНУ СТОРОНУ от внутренней стены
  const centerIn = pointInPoly(polyCentroid(outerCheck), innerWall.outline);
  for (const p of outerCheck) {
    if (pointInPoly(p, innerWall.outline) !== centerIn) return true;
  }

  // 3. Минимальный безопасный зазор от всех сегментов, башен и бастионов внутренней стены
  const minWallClear = innerWall.thickness * 0.5 + 3.0;
  for (const p of outerCheck) {
    for (const [w1, w2] of iwEdges) {
      if (pointToSegmentDist(p, w1, w2) < minWallClear) return true;
    }
  }
  for (const wPt of innerWall.outline) {
    if (pointInPoly(wPt, outerCheck)) return true;
    for (const [c1, c2] of cEdges) {
      if (pointToSegmentDist(wPt, c1, c2) < minWallClear) return true;
    }
  }
  for (const t of innerWall.towers) {
    if (pointInPoly(t.center, outerCheck)) return true;
    for (const [c1, c2] of cEdges) {
      if (pointToSegmentDist(t.center, c1, c2) < t.radius + 2.2) return true;
    }
  }
  for (const bs of innerWall.bastions) {
    if (pointInPoly(bs.center, outerCheck)) return true;
    for (const bp of bs.polygon) {
      if (pointInPoly(bp, outerCheck)) return true;
    }
    for (const [c1, c2] of cEdges) {
      if (pointToSegmentDist(bs.center, c1, c2) < 4.5) return true;
    }
  }

  return false;
}

function buildCitadelOutlineByShape(
  shape: Exclude<CitadelShape, 'mix'>,
  center: Vec2,
  w: number,
  h: number,
  rotAngle: number,
  rng: RNG
): Polygon {
  const hw = w * 0.5;
  const hh = h * 0.5;
  let local: Vec2[];

  if (shape === 'rectangle') {
    local = [
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh },
    ];
  } else if (shape === 'elongated') {
    const ew = hw * 1.24;
    const eh = hh * 0.78;
    local = [
      { x: -ew * 0.88, y: -eh },
      { x: ew * 0.88, y: -eh },
      { x: ew, y: 0 },
      { x: ew * 0.88, y: eh },
      { x: -ew * 0.88, y: eh },
      { x: -ew, y: 0 },
    ];
  } else if (shape === 'l_shape') {
    const cutW = w * 0.42;
    const cutH = h * 0.42;
    local = [
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh - cutH },
      { x: hw - cutW, y: hh - cutH },
      { x: hw - cutW, y: hh },
      { x: -hw, y: hh },
    ];
  } else if (shape === 'pentagon') {
    local = [];
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI * 0.5 + (i / 5) * Math.PI * 2;
      local.push({ x: Math.cos(a) * hw * 1.08, y: Math.sin(a) * hh * 1.08 });
    }
  } else if (shape === 'hexagon') {
    local = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      local.push({ x: Math.cos(a) * hw * 1.1, y: Math.sin(a) * hh * 1.04 });
    }
  } else {
    const sides = rng.int(6, 7);
    local = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + rng.range(-0.14, 0.14);
      const rScale = rng.range(0.86, 1.12);
      local.push({ x: Math.cos(a) * hw * rScale, y: Math.sin(a) * hh * rScale });
    }
  }

  const world = local.map((p) => add(center, rotate(p, rotAngle)));
  return ensurePositiveWinding(cleanPoly(world, 0.4));
}

/**
 * Строит РАЗНООБРАЗНЫЕ внутренние донжоны и крылья замка, реально соответствующие форме цитадели:
 * - `l_shape`: настоящий Г-образный замок-дворец с двумя крыльями вокруг внутреннего парадного двора!
 * - `hexagon` / `pentagon`: массивный многоугольный (восьмигранный) центральный донжон со скошенными углами + флигель!
 * - `elongated`: вытянутый рыцарский зал-донжон вдоль оси крепости + пристенные казармы!
 * - `organic`: Т-образный холмовой детинец с боковыми пристройками!
 * - `rectangle`: классический замковый двор с центральным донжоном и двумя симметричными крыльями!
 */
/**
 * Строит АРХИТЕКТУРНО РАЗЛИЧИМЫЕ замки и дворцы в СОБСТВЕННОЙ повёрнутой системе координат
 * цитадели (`dirU`, `dirV`) — v27:
 * - Работает для ЛЮБОЙ формы и поворота (включая вытянутую `elongated`!): эпохи больше НИКОГДА
 *   не скатываются в одинаковый скучный прямоугольник!
 * - `late_medieval` (Шато): ВСЕГДА симметричный П-образный дворец вокруг парадного курдонёра,
 *   открытого строго к воротам!
 * - `gothic` (Готика): ВСЕГДА крестообразный соборно-замковый дворец с выступающими трансептами,
 *   часовней-апсидой и угловыми башенками!
 * - `romanesque` (Романский): мощный монолитный башенный донжон (55–70% ширины двора) +
 *   примыкающий каменный рыцарский зал-казарма, без гигантской пустой площади вокруг!
 * - `medieval` (Средневековый): плотный Г-образный донжон + 1–2 флигеля вокруг компактного двора!
 */
function buildKeepAndWingsInsideCitadel(
  innerPoly: Polygon,
  gatePos: Vec2,
  isPrimary: boolean,
  shape: Exclude<CitadelShape, 'mix'>,
  era: Exclude<CitadelEra, 'mix'>,
  hasWalls: boolean,
  citRot: number
): {
  keepFootprint: Polygon;
  keepFrontEdge: Segment;
  keepRotation: number;
  keepRooms: AuthoredRoomSpec[];
  wings: CitadelWing[];
} {
  const insetPad = hasWalls ? 2.15 : 0.6;
  const safeInner = offsetPoly(innerPoly, insetPad);
  const container = safeInner.length >= 3 && polyArea(safeInner) > 32 ? safeInner : innerPoly;
  const c0 = polyCentroid(container);

  // Локальная ортогональная система координат замка:
  // `dirV` направлена ОТ ворот вглубь двора (или вдоль оси цитадели), `dirU` — перпендикулярно ей!
  const gateAxis = norm(sub(c0, gatePos));
  const rawU: Vec2 = { x: Math.cos(citRot), y: Math.sin(citRot) };
  const rawV: Vec2 = { x: -Math.sin(citRot), y: Math.cos(citRot) };

  // Выбираем ось `dirV`, максимально сонаправленную с направлением от ворот вглубь двора
  let dirV: Vec2;
  let dirU: Vec2;
  const dotU = rawU.x * gateAxis.x + rawU.y * gateAxis.y;
  const dotV = rawV.x * gateAxis.x + rawV.y * gateAxis.y;
  if (Math.abs(dotV) >= Math.abs(dotU)) {
    dirV = dotV >= 0 ? rawV : scale(rawV, -1);
    dirU = perp(dirV);
  } else {
    dirV = dotU >= 0 ? rawU : scale(rawU, -1);
    dirU = perp(dirV);
  }

  const toWorld = (u: number, v: number): Vec2 => add(add(c0, scale(dirU, u)), scale(dirV, v));
  const toUV = (p: Vec2): { u: number; v: number } => {
    const d = sub(p, c0);
    return { u: d.x * dirU.x + d.y * dirU.y, v: d.x * dirV.x + d.y * dirV.y };
  };
  const uvRectWorld = (u0: number, v0: number, u1: number, v1: number): Polygon =>
    ensurePositiveWinding([
      toWorld(u0, v0),
      toWorld(u1, v0),
      toWorld(u1, v1),
      toWorld(u0, v1),
    ]);

  // Границы `container` в локальной (u, v) системе замка
  let cUMin = Infinity;
  let cUMax = -Infinity;
  let cVMin = Infinity;
  let cVMax = -Infinity;
  for (const p of container) {
    const uv = toUV(p);
    if (uv.u < cUMin) cUMin = uv.u;
    if (uv.u > cUMax) cUMax = uv.u;
    if (uv.v < cVMin) cVMin = uv.v;
    if (uv.v > cVMax) cVMax = uv.v;
  }
  const spanU = cUMax - cUMin;
  const spanV = cVMax - cVMin;
  const gateUV = toUV(gatePos);

  // Ищем максимальную чистую ориентированную рамку `(u0..u1, v0..v1)` внутри двора
  let bestBox = { u0: -4, v0: -3, u1: 4, v1: 3 };
  let bestScore = -Infinity;

  const minW = isPrimary ? 7.0 : 5.2;
  const minH = isPrimary ? 5.6 : 4.6;
  const maxW = Math.min(isPrimary ? 21.0 : 13.5, spanU * (hasWalls ? 0.92 : 0.96));
  const maxH = Math.min(isPrimary ? 16.5 : 11.0, spanV * (hasWalls ? 0.88 : 0.94));
  const stepU = Math.max(1.1, spanU / 11);
  const stepV = Math.max(1.1, spanV / 11);

  for (let w = maxW; w >= minW; w -= 1.2) {
    for (let h = maxH; h >= minH; h -= 1.2) {
      if (w * h < bestScore * 0.62) continue;
      for (let u0 = cUMin + 0.1; u0 <= cUMax - w - 0.1; u0 += stepU) {
        for (let v0 = cVMin + 0.1; v0 <= cVMax - h - 0.1; v0 += stepV) {
          const u1 = u0 + w;
          const v1 = v0 + h;
          const cand = uvRectWorld(u0, v0, u1, v1);
          if (!isPolyStrictlyInside(cand, container)) continue;

          const uc = (u0 + u1) * 0.5;
          const vc = (v0 + v1) * 0.5;
          // Оставляем компактный проезд перед воротами (если есть внешние стены)
          if (hasWalls && v0 - gateUV.v < 2.2 && Math.abs(uc - gateUV.u) < w * 0.45 + 1.5) continue;

          const backBonus = (vc - gateUV.v) * (hasWalls ? 1.5 : 0.35);
          const centerBonus = -Math.abs(uc) * 0.4;
          const score = w * h * 1.45 + backBonus + centerBonus;
          if (score > bestScore) {
            bestScore = score;
            bestBox = { u0, v0, u1, v1 };
          }
        }
      }
    }
  }

  let { u0, v0, u1, v1 } = bestBox;
  let W = u1 - u0;
  let H = v1 - v0;
  if (bestScore === -Infinity) {
    W = Math.max(6.2, spanU * 0.62);
    H = Math.max(5.2, spanV * 0.58);
    u0 = -W * 0.5;
    u1 = W * 0.5;
    v0 = -H * 0.4;
    v1 = H * 0.6;
  }

  let keepFootprint: Polygon = uvRectWorld(u0, v0, u1, v1);
  let keepRooms: AuthoredRoomSpec[] = [];
  const wings: CitadelWing[] = [];

  // Ворота всегда со стороны `v0` (меньшие значения `v`), глубина двора — в сторону `v1`!
  if (era === 'late_medieval') {
    // === ПОЗДНЕЕ СРЕДНЕВЕКОВЬЕ / ШАТО: ВСЕГДА парадный П-образный дворец (курдонёр открыт к `v0`!) ===
    const wingW = clamp(W * 0.3, 2.2, 4.8);
    const bodyDepth = clamp(H * 0.46, 2.6, 5.6);
    const vSplit = v1 - bodyDepth;
    keepFootprint = ensurePositiveWinding(
      cleanPoly(
        [
          toWorld(u0, v0),
          toWorld(u0 + wingW, v0),
          toWorld(u0 + wingW, vSplit),
          toWorld(u1 - wingW, vSplit),
          toWorld(u1 - wingW, v0),
          toWorld(u1, v0),
          toWorld(u1, v1),
          toWorld(u0, v1),
        ],
        0.08
      )
    );
    keepRooms = [
      { role: 'throne', polygon: uvRectWorld(u0 + wingW, vSplit, u1 - wingW, v1), floorMaterial: 'warm_tile' },
      { role: 'hall', polygon: uvRectWorld(u0, vSplit, u0 + wingW, v1), floorMaterial: 'wood_light' },
      { role: 'council', polygon: uvRectWorld(u1 - wingW, vSplit, u1, v1), floorMaterial: 'wood_light' },
      { role: 'living_room', polygon: uvRectWorld(u0, v0, u0 + wingW, vSplit), floorMaterial: 'wood_light' },
      { role: 'bedroom', polygon: uvRectWorld(u1 - wingW, v0, u1, vSplit), floorMaterial: 'wood_dark' },
    ];
  } else if (era === 'gothic') {
    // === ГОТИЧЕСКИЙ ЗАМОК: ВСЕГДА выразительный крестообразный соборно-дворцовый план! ===
    const cutU = clamp(W * 0.24, 1.6, 4.2);
    const cutV = clamp(H * 0.24, 1.3, 3.4);
    keepFootprint = ensurePositiveWinding(
      cleanPoly(
        [
          toWorld(u0 + cutU, v0),
          toWorld(u1 - cutU, v0),
          toWorld(u1 - cutU, v0 + cutV),
          toWorld(u1, v0 + cutV),
          toWorld(u1, v1 - cutV),
          toWorld(u1 - cutU, v1 - cutV),
          toWorld(u1 - cutU, v1),
          toWorld(u0 + cutU, v1),
          toWorld(u0 + cutU, v1 - cutV),
          toWorld(u0, v1 - cutV),
          toWorld(u0, v0 + cutV),
          toWorld(u0 + cutU, v0 + cutV),
        ],
        0.08
      )
    );
    keepRooms = [
      { role: 'throne', polygon: uvRectWorld(u0 + cutU, v0 + cutV, u1 - cutU, v1 - cutV), floorMaterial: 'stone_tile' },
      { role: 'sanctuary', polygon: uvRectWorld(u0 + cutU, v1 - cutV, u1 - cutU, v1), floorMaterial: 'warm_tile' },
      { role: 'hall', polygon: uvRectWorld(u0 + cutU, v0, u1 - cutU, v0 + cutV), floorMaterial: 'stone_tile' },
      { role: 'council', polygon: uvRectWorld(u0, v0 + cutV, u0 + cutU, v1 - cutV), floorMaterial: 'wood_dark' },
      { role: 'armory', polygon: uvRectWorld(u1 - cutU, v0 + cutV, u1, v1 - cutV), floorMaterial: 'stone_tile' },
    ];
  } else if (era === 'romanesque') {
    // === РОМАНСКИЙ ЗАМОК: Мощный монолитный башенный донжон (крупный, НЕ карлик!) + контрфорсные углы ===
    const side = Math.max(Math.min(W, H), Math.min(W * 0.56, H * 1.0));
    const su0 = u0 + (W - side) * 0.5;
    const sv0 = v1 - side;
    const ch = clamp(side * 0.13, 0.7, 1.35);
    keepFootprint = ensurePositiveWinding(
      cleanPoly(
        [
          toWorld(su0 + ch, sv0),
          toWorld(su0 + side - ch, sv0),
          toWorld(su0 + side, sv0 + ch),
          toWorld(su0 + side, sv0 + side - ch),
          toWorld(su0 + side - ch, sv0 + side),
          toWorld(su0 + ch, sv0 + side),
          toWorld(su0, sv0 + side - ch),
          toWorld(su0, sv0 + ch),
        ],
        0.08
      )
    );
    const um = su0 + side * 0.52;
    const vm = sv0 + side * 0.5;
    keepRooms = [
      { role: 'throne', polygon: uvRectWorld(su0 + ch * 0.4, sv0 + ch * 0.4, um, sv0 + side - ch * 0.4), floorMaterial: 'stone_tile' },
      { role: 'armory', polygon: uvRectWorld(um, sv0 + ch * 0.4, su0 + side - ch * 0.4, vm), floorMaterial: 'stone_tile' },
      { role: 'barracks', polygon: uvRectWorld(um, vm, su0 + side - ch * 0.4, sv0 + side - ch * 0.4), floorMaterial: 'wood_dark' },
    ];
    // Обновляем рабочую зону под крылья вокруг романского донжона
    u0 = su0;
    u1 = su0 + side;
    v0 = sv0;
    v1 = sv0 + side;
  } else {
    // === КЛАССИЧЕСКИЙ СРЕДНЕВЕКОВЫЙ ЗАМОК: Г-образный донжон (работает на любых пропорциях!) ===
    const armU = clamp(W * 0.46, 3.4, 7.6);
    const bodyV = clamp(H * 0.5, 3.0, 6.6);
    const vSplit = v1 - bodyV;
    keepFootprint = ensurePositiveWinding(
      cleanPoly(
        [
          toWorld(u0, v0),
          toWorld(u0 + armU, v0),
          toWorld(u0 + armU, vSplit),
          toWorld(u1, vSplit),
          toWorld(u1, v1),
          toWorld(u0, v1),
        ],
        0.08
      )
    );
    keepRooms = [
      { role: 'throne', polygon: uvRectWorld(u0, vSplit, u0 + armU, v1), floorMaterial: 'warm_tile' },
      { role: 'council', polygon: uvRectWorld(u0 + armU, vSplit, u1, v1), floorMaterial: 'wood_dark' },
      { role: 'barracks', polygon: uvRectWorld(u0, v0, u0 + armU, vSplit), floorMaterial: 'stone_tile' },
    ];
  }

  // ПЛОТНЫЕ ПРИСТЕННЫЕ ФЛИГЕЛИ В ЛОКАЛЬНОЙ СИСТЕМЕ `(dirU, dirV)` ЗАМКА:
  // Работают даже в повёрнутых и вытянутых цитаделях — никаких пустых гигантских площадей!
  const kPad = offsetPoly(keepFootprint, -1.05);
  const wingCands: {
    wu0: number;
    wv0: number;
    wu1: number;
    wv1: number;
    role: 'barracks' | 'armory' | 'storage';
  }[] = [
    { wu0: cUMin + 0.35, wv0: cVMin + 0.5, wu1: u0 - 1.25, wv1: cVMax - 0.5, role: 'barracks' },
    { wu0: u1 + 1.25, wv0: cVMin + 0.5, wu1: cUMax - 0.35, wv1: cVMax - 0.5, role: 'armory' },
    { wu0: u0, wv0: cVMin + 0.4, wu1: u1, wv1: v0 - 1.4, role: 'storage' },
  ];

  const maxWings = isPrimary ? 2 : 1;
  for (const wc of wingCands) {
    if (wings.length >= maxWings) break;
    const availW = wc.wu1 - wc.wu0;
    const availH = wc.wv1 - wc.wv0;
    if (availW < 3.2 || availH < 3.4) continue;

    // Пробуем вписать флигель по убыванию размера, пока он строго внутри повёрнутого двора!
    let placedWing: Polygon | null = null;
    for (const frac of [0.92, 0.78, 0.64]) {
      const fw = Math.min(availW * frac, isPrimary ? 8.5 : 6.2);
      const fh = Math.min(availH * frac, isPrimary ? 7.5 : 5.4);
      if (fw < 3.0 || fh < 3.0) continue;
      const mu = (wc.wu0 + wc.wu1) * 0.5;
      const mv = (wc.wv0 + wc.wv1) * 0.5;
      const wp = uvRectWorld(mu - fw * 0.5, mv - fh * 0.5, mu + fw * 0.5, mv + fh * 0.5);
      if (!isPolyStrictlyInside(wp, container)) continue;
      if (hasWalls && dist(polyCentroid(wp), gatePos) < Math.max(fw, fh) * 0.42 + 2.4) continue;
      if (kPad.length >= 3 && intersectPolys(wp, kPad).some((o) => polyArea(o) > 0.25)) continue;
      if (wings.some((ex) => intersectPolys(wp, ex.footprint).some((o) => polyArea(o) > 0.25))) continue;
      placedWing = wp;
      break;
    }

    if (placedWing) {
      const wEdges = polyEdges(placedWing);
      let bestFE = wEdges[0];
      let bestFD = Infinity;
      for (const e of wEdges) {
        const d = dist(mid(e[0], e[1]), c0);
        if (d < bestFD) {
          bestFD = d;
          bestFE = e;
        }
      }
      const wingRole: CitadelWing['role'] =
        wc.role === 'storage' ? 'kitchen' : wc.role === 'armory' ? 'great_hall' : 'barracks';
      wings.push({
        footprint: placedWing,
        frontEdge: bestFE,
        role: wingRole,
        authoredRooms: [
          {
            role: wc.role,
            polygon: placedWing,
            floorMaterial: wc.role === 'storage' ? 'wood_dark' : 'stone_tile',
          },
        ],
      });
    }
  }

  // Фасадная стена донжона смотрит строго к единственному входу (воротам)
  const keepEdges = polyEdges(keepFootprint);
  let keepFrontEdge: Segment = keepEdges[0] ?? [toWorld(u0, v0), toWorld(u1, v0)];
  let bestFE = Infinity;
  for (const edge of keepEdges) {
    if (dist(edge[0], edge[1]) < 2.0) continue;
    const d = dist(mid(edge[0], edge[1]), gatePos);
    if (d < bestFE) {
      bestFE = d;
      keepFrontEdge = edge;
    }
  }

  return {
    keepFootprint,
    keepFrontEdge,
    keepRotation: angleOf(sub(keepFrontEdge[1], keepFrontEdge[0])),
    keepRooms,
    wings,
  };
}

export function generateCitadels(
  config: CityConfig,
  wallInnerPoly: Polygon,
  gates: Gate[],
  innerWall: InnerWallData | null,
  plazas: Plaza[],
  river: RiverData | null,
  sea: SeaData | null,
  heightMap: HeightMapData,
  rng: RNG,
  roads: Road[] = []
): CitadelData[] {
  const desiredCount =
    !config.hasCitadel || !config.enabledBuildings.castle
      ? 0
      : clamp(Math.round(config.citadelCount), 0, 2);

  if (desiredCount === 0) return [];

  const mainPlaza = plazas[0];
  const hubPt = mainPlaza?.center ?? polyCentroid(wallInnerPoly);
  const gateCorridors: Segment[] = gates.map((g) => [g.pos, hubPt]);

  const allShapes: Exclude<CitadelShape, 'mix'>[] = [
    'elongated',
    'l_shape',
    'pentagon',
    'hexagon',
    'organic',
    'rectangle',
  ];

  const citadels: CitadelData[] = [];

  for (let cIdx = 0; cIdx < desiredCount; cIdx++) {
    const isPrimary = cIdx === 0;

    // Главный замок сначала ищет место внутри внутреннего пояса стен; если там тесно —
    // автоматически расширяет поиск на весь город (`wallInnerPoly`), чтобы в средних городах замок спавнился 100%!
    const hostPolysToTry: Polygon[] =
      isPrimary && innerWall && polyArea(innerWall.innerPoly) > 950
        ? [innerWall.innerPoly, wallInnerPoly]
        : [wallInnerPoly];

    const allEras: Exclude<CitadelEra, 'mix'>[] = [
      'romanesque',
      'medieval',
      'gothic',
      'late_medieval',
    ];
    const chosenEra: Exclude<CitadelEra, 'mix'> =
      !config.citadelEra || config.citadelEra === 'mix'
        ? rng.pick(allEras)
        : config.citadelEra;

    const wallMode = config.citadelWalls ?? 'auto';
    const citHasWalls: boolean =
      wallMode === 'walled'
        ? true
        : wallMode === 'unwalled'
          ? false
          : chosenEra === 'late_medieval'
            ? false
            : chosenEra === 'gothic'
              ? rng.chance(0.45)
              : chosenEra === 'romanesque'
                ? rng.chance(0.62)
                : true;

    const chosenShape: Exclude<CitadelShape, 'mix'> =
      config.citadelShape === 'mix'
        ? chosenEra === 'late_medieval'
          ? rng.pick(['rectangle', 'l_shape'])
          : chosenEra === 'romanesque'
            ? rng.pick(['rectangle', 'pentagon'])
            : chosenEra === 'gothic'
              ? rng.pick(['hexagon', 'elongated', 'pentagon'])
              : rng.pick(isPrimary ? allShapes : ['pentagon', 'hexagon', 'elongated', 'organic', 'rectangle'])
        : config.citadelShape;

    let bestOutline: Polygon | null = null;
    let bestCenter: Vec2 | null = null;
    let bestRot = 0;
    let bestScore = -Infinity;
    let finalCitW = 16;
    let finalCitH = 14;

    const isCompactCity =
      config.scale === 'small' || Math.min(config.gridWidth, config.gridHeight) <= 135;

    interface CitadelPass {
      sizeMult: number;
      outerPad: number;
      minW: number;
      minH: number;
      gateMargin: number;
      relaxCorridor: boolean;
      relaxMainRoad: boolean;
    }

    const passes: CitadelPass[] = isPrimary
      ? isCompactCity
        ? [
            { sizeMult: 0.92, outerPad: 2.0, minW: 15.0, minH: 13.0, gateMargin: 6.5, relaxCorridor: false, relaxMainRoad: false },
            { sizeMult: 0.78, outerPad: 1.6, minW: 13.5, minH: 11.8, gateMargin: 5.2, relaxCorridor: false, relaxMainRoad: false },
            { sizeMult: 0.66, outerPad: 1.3, minW: 12.2, minH: 10.8, gateMargin: 4.0, relaxCorridor: true, relaxMainRoad: false },
            { sizeMult: 0.56, outerPad: 1.0, minW: 11.2, minH: 10.0, gateMargin: 3.2, relaxCorridor: true, relaxMainRoad: true },
          ]
        : [
            { sizeMult: 1.0, outerPad: 2.4, minW: 17.0, minH: 14.5, gateMargin: 8.0, relaxCorridor: false, relaxMainRoad: false },
            { sizeMult: 0.84, outerPad: 2.0, minW: 15.0, minH: 13.0, gateMargin: 6.5, relaxCorridor: false, relaxMainRoad: false },
            { sizeMult: 0.7, outerPad: 1.5, minW: 13.0, minH: 11.5, gateMargin: 4.8, relaxCorridor: true, relaxMainRoad: false },
            { sizeMult: 0.58, outerPad: 1.1, minW: 11.5, minH: 10.2, gateMargin: 3.5, relaxCorridor: true, relaxMainRoad: true },
          ]
      : [
          { sizeMult: 0.64, outerPad: 2.0, minW: 11.5, minH: 10.5, gateMargin: 6.0, relaxCorridor: false, relaxMainRoad: false },
          { sizeMult: 0.54, outerPad: 1.5, minW: 10.5, minH: 9.5, gateMargin: 4.5, relaxCorridor: true, relaxMainRoad: false },
          { sizeMult: 0.46, outerPad: 1.1, minW: 9.8, minH: 8.8, gateMargin: 3.5, relaxCorridor: true, relaxMainRoad: true },
        ];

    for (const hostPoly of hostPolysToTry) {
      if (bestOutline) break;
      const hostArea = polyArea(hostPoly);
      const hb = polyBounds(hostPoly);
      const minDim = Math.min(hb.w, hb.h);
      if (minDim < 24 || hostArea < 600) continue;

      for (const pass of passes) {
        if (bestOutline) break;
        const eraCompact = citHasWalls ? 0.88 : 0.78;
        const maxByArea = Math.sqrt(hostArea * (innerWall && isPrimary ? 0.16 : 0.11));
        const citW = clamp(
          Math.min(minDim * 0.36, maxByArea * 1.12) * config.citadelScale * pass.sizeMult * eraCompact,
          pass.minW * 0.88,
          isPrimary ? (citHasWalls ? 27.5 : 23.0) : 17.5
        );
        const citH = clamp(
          Math.min(minDim * 0.31, maxByArea * 0.92) * config.citadelScale * pass.sizeMult * eraCompact,
          pass.minH * 0.88,
          isPrimary ? (citHasWalls ? 23.0 : 19.5) : 15.0
        );
        finalCitW = citW;
        finalCitH = citH;

        const candidates: { center: Vec2; rot: number }[] = [];
        const rotChoices =
          chosenEra === 'romanesque' ||
          chosenEra === 'late_medieval' ||
          chosenShape === 'rectangle' ||
          chosenShape === 'l_shape'
            ? [0, Math.PI * 0.5]
            : [0, Math.PI * 0.5, 0.26, -0.26];

        const stepX = Math.max(3.8, hb.w / 14);
        const stepY = Math.max(3.8, hb.h / 14);
        for (let x = hb.minX + citW * 0.38; x <= hb.maxX - citW * 0.38; x += stepX) {
          for (let y = hb.minY + citH * 0.38; y <= hb.maxY - citH * 0.38; y += stepY) {
            const pt: Vec2 = { x, y };
            if (!pointInPoly(pt, hostPoly)) continue;
            // Определяем направление ближайшей городской улицы, чтобы замок поворачивался
            // и ложился своей гранью ровно вдоль улицы (v42)!
            let nearestAng: number | null = null;
            let nearestD = 28.0;
            for (const rd of roads) {
              if (rd.tier === 'dirt' || rd.id.startsWith('r_port_') || rd.points.length < 2) continue;
              const h = nearestOnPolyline(pt, rd.points);
              if (h.dist < nearestD) {
                nearestD = h.dist;
                nearestAng = angleOf(h.tangent);
              }
            }
            if (nearestAng !== null) {
              candidates.push({ center: pt, rot: nearestAng });
              candidates.push({ center: pt, rot: nearestAng + Math.PI * 0.5 });
            } else {
              candidates.push({ center: pt, rot: rng.pick(rotChoices) });
            }
          }
        }

        for (const cand of candidates) {
          const outline = buildCitadelOutlineByShape(
            chosenShape,
            cand.center,
            citW,
            citH,
            cand.rot,
            rng.fork(cIdx * 31 + Math.round(cand.center.x * 7 + cand.center.y * 13))
          );
          if (outline.length < 4) continue;

          const outerCheck = offsetPoly(outline, -pass.outerPad);
          if (outerCheck.length < 4) continue;
          if (!isPolyStrictlyInside(outerCheck, hostPoly)) continue;

          if (citadelConflictsWithInnerWall(outerCheck, innerWall)) continue;

          if (
            citadels.some((ex) => {
              if (dist(ex.center, cand.center) < Math.max(citW, citH) + 15) return true;
              return outerCheck.some((p) => pointInPoly(p, ex.outerPoly));
            })
          ) {
            continue;
          }

          let hitsPlaza = false;
          for (const pl of plazas) {
            const minC = pl.radius + (pass.relaxCorridor ? 2.0 : 3.0);
            if (pointInPoly(pl.center, outerCheck)) {
              hitsPlaza = true;
              break;
            }
            if (polyEdges(outerCheck).some(([a, b]) => pointToSegmentDist(pl.center, a, b) < minC)) {
              hitsPlaza = true;
              break;
            }
          }
          if (hitsPlaza) continue;

          if (gates.some((g) => dist(cand.center, g.pos) < Math.max(citW, citH) * 0.52 + pass.gateMargin)) {
            continue;
          }
          if (!pass.relaxCorridor) {
            let blocksCorridor = false;
            for (const [cA, cB] of gateCorridors) {
              const cMid = lerp(cA, cB, isPrimary ? 0.62 : 0.48);
              if (
                polyEdges(outerCheck).some(([e1, e2]) => segmentIntersection(cA, cMid, e1, e2) !== null)
              ) {
                blocksCorridor = true;
                break;
              }
            }
            if (blocksCorridor) continue;
          }

          if (sea) {
            if (
              outerCheck.some((p) => pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly))
            ) {
              continue;
            }
          }

          let minRivD = 35;
          if (river) {
            let wet = false;
            const ptsCheck = [...outerCheck, cand.center];
            for (const [a, b] of polyEdges(outerCheck)) ptsCheck.push(mid(a, b));
            for (const p of ptsCheck) {
              if (
                river.waterPolys.some((wp) => pointInPoly(p, wp)) ||
                river.bankPolys.some((bp) => pointInPoly(p, bp))
              ) {
                wet = true;
                break;
              }
            }
            if (wet) continue;
            for (const br of river.branches) {
              const hit = nearestOnPolyline(cand.center, br.centerline);
              if (hit.dist < minRivD) minRivD = hit.dist;
            }
          }

          let blocksMainRoad = false;
          let mainRoadHits = 0;
          let minorRoadHits = 0;
          if (roads.length > 0) {
            const checkPts = [...outerCheck, cand.center];
            const checkEdges = polyEdges(outerCheck);
            for (const r of roads) {
              if (r.tier === 'dirt' || r.points.length < 2) continue;
              const isMain = r.tier === 'main';
              const clearDist = r.width * 0.5 + (isMain ? (pass.relaxMainRoad ? 0.7 : 1.65) : 0.8);
              let hitThisRoad = false;

              for (const p of checkPts) {
                if (nearestOnPolyline(p, r.points).dist < clearDist) {
                  hitThisRoad = true;
                  break;
                }
              }
              if (!hitThisRoad) {
                for (let ri = 0; ri < r.points.length - 1; ri++) {
                  const rpA = r.points[ri];
                  const rpB = r.points[ri + 1];
                  if (pointInPoly(rpA, outerCheck) || pointInPoly(rpB, outerCheck)) {
                    hitThisRoad = true;
                    break;
                  }
                  if (checkEdges.some(([e1, e2]) => segmentIntersection(rpA, rpB, e1, e2) !== null)) {
                    hitThisRoad = true;
                    break;
                  }
                }
              }

              if (hitThisRoad) {
                if (isMain) {
                  if (!pass.relaxMainRoad) {
                    blocksMainRoad = true;
                    break;
                  }
                  mainRoadHits++;
                } else {
                  minorRoadHits++;
                }
              }
            }
          }
          if (blocksMainRoad) continue;

          const elev = sampleElevation(heightMap, cand.center);
          const dHub = dist(cand.center, hubPt);
          const roadPenalty = mainRoadHits * 65 + minorRoadHits * 24;

          // Близость к Главной площади и главным трактам (замок должен быть органично связан с главной осью/площадью,
          // а не висеть случайно в глухом углу!)
          let minMainRoadD = dHub;
          for (const r of roads) {
            if (r.tier !== 'main' || r.id.startsWith('r_port_') || r.points.length < 2) continue;
            const hd = nearestOnPolyline(cand.center, r.points).dist;
            if (hd < minMainRoadD) minMainRoadD = hd;
          }
          const hubReachBonus = Math.max(0, 48 - dHub) * 0.72;
          const mainRoadBonus = Math.max(0, 26 - minMainRoadD) * 0.85;
          // Бонус за плотное примыкание гранью замка к ближайшей городской улице!
          let edgeFlushBonus = 0;
          for (const [ea, eb] of polyEdges(outerCheck)) {
            const em = mid(ea, eb);
            const eDir = norm(sub(eb, ea));
            for (const rd of roads) {
              if (rd.tier === 'dirt' || rd.id.startsWith('r_port_') || rd.points.length < 2) continue;
              const h = nearestOnPolyline(em, rd.points);
              const gap = h.dist - rd.width * 0.5;
              if (gap >= 0.3 && gap <= 4.5 && Math.abs(dot(eDir, h.tangent)) > 0.88) {
                edgeFlushBonus = Math.max(edgeFlushBonus, (5.0 - gap) * 4.5);
              }
            }
          }

          let score: number;
          if (isPrimary) {
            const idealD = Math.abs(dHub - (citW * 0.6 + 11));
            score = elev * 34 - idealD * 0.65 + hubReachBonus + mainRoadBonus + edgeFlushBonus + Math.min(minRivD, 16) * 0.25 - roadPenalty;
          } else {
            const dFirst = citadels[0] ? dist(cand.center, citadels[0].center) : 40;
            let acrossRiver = 0;
            if (river && citadels[0]) {
              for (let k = 1; k < 10; k++) {
                const mp = lerp(citadels[0].center, cand.center, k / 10);
                if (river.waterPolys.some((wp) => pointInPoly(mp, wp))) {
                  acrossRiver = 28;
                  break;
                }
              }
            }
            score = dFirst * 0.65 + acrossRiver + mainRoadBonus * 0.9 + elev * 18 - roadPenalty;
          }

          if (score > bestScore) {
            bestScore = score;
            bestOutline = outline;
            bestCenter = cand.center;
            bestRot = cand.rot;
          }
        }
      }
    }

    if (!bestOutline || !bestCenter) continue;
    const citW = finalCitW;
    const citH = finalCitH;

    const wallT = citHasWalls ? (chosenEra === 'romanesque' ? 2.05 : isPrimary ? 1.7 : 1.4) : 0.5;
    const halfT = wallT * 0.5;
    const innerPoly = citHasWalls ? offsetPoly(bestOutline, halfT) : bestOutline.slice();
    const outerPoly = citHasWalls ? offsetPoly(bestOutline, -halfT) : bestOutline.slice();

    const towerR = clamp(Math.min(citW, citH) * 0.068, isPrimary ? 1.35 : 1.15, 1.92);
    const towerShapeForEra: 'round' | 'square' = chosenEra === 'romanesque' ? 'square' : 'round';
    const towers: Tower[] = citHasWalls
      ? bestOutline.map((pt, idx) => {
          const prev = bestOutline[(idx - 1 + bestOutline.length) % bestOutline.length];
          const next = bestOutline[(idx + 1) % bestOutline.length];
          return {
            center: pt,
            radius: towerR,
            shape: towerShapeForEra,
            angle: angleOf(sub(next, prev)),
            isGatehouse: false,
          };
        })
      : [];

    const distToWallEdges = (pt: Vec2): number => {
      let best = Infinity;
      for (const [a, b] of polyEdges(wallInnerPoly)) {
        const d = pointToSegmentDist(pt, a, b);
        if (d < best) best = d;
      }
      return best;
    };
    const edges = polyEdges(bestOutline);
    const gWidth = isPrimary ? 3.3 : 2.7;
    const gateTowerR = isPrimary ? 1.30 : 1.15;
    const minGateEdgeLen = gWidth + (gateTowerR + towerR) * 2 + 1.6;

    let bestEdgeIdx = -1;
    let bestEdgeScore = Infinity;
    for (let i = 0; i < edges.length; i++) {
      const eLen = dist(edges[i][0], edges[i][1]);
      if (eLen < minGateEdgeLen) continue;
      const em = mid(edges[i][0], edges[i][1]);
      if (distToWallEdges(em) < 4.8) continue;
      let d = dist(em, hubPt);
      if (roads.length > 0) {
        let minRd = Infinity;
        for (const r of roads) {
          if (r.tier === 'dirt') continue;
          const hd = nearestOnPolyline(em, r.points).dist;
          if (hd < minRd) minRd = hd;
        }
        if (minRd < Infinity) d = minRd * 1.4 + dist(em, hubPt) * 0.15;
      }
      if (d < bestEdgeScore) {
        bestEdgeScore = d;
        bestEdgeIdx = i;
      }
    }
    if (bestEdgeIdx === -1) {
      let maxL = -1;
      for (let i = 0; i < edges.length; i++) {
        const eLen = dist(edges[i][0], edges[i][1]);
        const em = mid(edges[i][0], edges[i][1]);
        const wallPen = distToWallEdges(em) < 4.2 ? -10 : 0;
        if (eLen + wallPen > maxL) {
          maxL = eLen + wallPen;
          bestEdgeIdx = i;
        }
      }
      if (bestEdgeIdx < 0) bestEdgeIdx = 0;
    }

    const [gA, gB] = edges[bestEdgeIdx];
    const gEdgeLen = dist(gA, gB);
    const gDir = norm(sub(gB, gA));
    const gOut = scale(perp(gDir), -1);
    const gPos = lerp(gA, gB, 0.5);
    const effGateTowerR = Math.min(gateTowerR, Math.max(1.05, (gEdgeLen - gWidth) * 0.19));
    const gtOffset = gWidth * 0.5 + effGateTowerR * 0.88;

    const leftTower: Tower = {
      center: add(gPos, scale(gDir, -gtOffset)),
      radius: effGateTowerR,
      shape: 'square',
      angle: angleOf(gDir),
      isGatehouse: true,
    };
    const rightTower: Tower = {
      center: add(gPos, scale(gDir, gtOffset)),
      radius: effGateTowerR,
      shape: 'square',
      angle: angleOf(gDir),
      isGatehouse: true,
    };
    if (citHasWalls) {
      const cleanedCitTowers = towers.filter(
        (t) =>
          dist(t.center, leftTower.center) >= t.radius + leftTower.radius + 0.55 &&
          dist(t.center, rightTower.center) >= t.radius + rightTower.radius + 0.55 &&
          dist(t.center, gPos) >= gWidth * 0.5 + t.radius + 0.85
      );
      towers.length = 0;
      towers.push(...cleanedCitTowers, leftTower, rightTower);
    }

    const gate: Gate = {
      pos: gPos,
      normal: gOut,
      angle: angleOf(gOut),
      width: gWidth,
      leftTower,
      rightTower,
    };

    const safeIn = innerPoly.length >= 3 ? innerPoly : bestOutline;
    const interior = buildKeepAndWingsInsideCitadel(
      safeIn,
      gPos,
      isPrimary,
      chosenShape,
      chosenEra,
      citHasWalls,
      bestRot
    );

    // Если замок БЕЗ крепостной стены — НЕ оставляем гигантскую пустую 6-угольную плиту вокруг корпуса!
    // Строим аккуратную компактную террасу/курдонёр строго по габариту самого замка + 2.2 кл.
    // и ставим единственный парадный вход прямо напротив главного фасада!
    let finalInnerPoly = safeIn;
    let finalOuterPoly = outerPoly.length >= 3 ? outerPoly : bestOutline;
    let finalGate = gate;

    if (!citHasWalls && interior.keepFootprint.length >= 4) {
      const kf = interior.keepFootprint;
      const turR = chosenEra === 'romanesque' ? 1.35 : chosenEra === 'gothic' ? 1.12 : 1.22;
      const turShape: 'round' | 'square' = chosenEra === 'romanesque' ? 'square' : 'round';
      const kCen = polyCentroid(kf);

      // Сначала вычисляем строгий ориентированный каркас корпуса + флигелей по оси `bestRot`!
      const allPts: Vec2[] = [...kf, ...interior.wings.flatMap((w) => w.footprint)];
      const axU: Vec2 = { x: Math.cos(bestRot), y: Math.sin(bestRot) };
      const axV: Vec2 = { x: -Math.sin(bestRot), y: Math.cos(bestRot) };
      let uMin = Infinity;
      let uMax = -Infinity;
      let vMin = Infinity;
      let vMax = -Infinity;
      for (const p of allPts) {
        const d = sub(p, kCen);
        const u = d.x * axU.x + d.y * axU.y;
        const v = d.x * axV.x + d.y * axV.y;
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }

      if (chosenEra === 'romanesque') {
        // Для романского донжона ставим 4 СТРОГО СИММЕТРИЧНЫЕ квадратные башни по 4 углам донжона
        // с ЕДИНЫМ углом `bestRot` (0 случайных 45°-разворотов на скосах!)
        let kuMin = Infinity;
        let kuMax = -Infinity;
        let kvMin = Infinity;
        let kvMax = -Infinity;
        for (const p of kf) {
          const d = sub(p, kCen);
          const u = d.x * axU.x + d.y * axU.y;
          const v = d.x * axV.x + d.y * axV.y;
          if (u < kuMin) kuMin = u;
          if (u > kuMax) kuMax = u;
          if (v < kvMin) kvMin = v;
          if (v > kvMax) kvMax = v;
        }
        const insetC = 0.25;
        const fourCorners: Vec2[] = [
          add(add(kCen, scale(axU, kuMin + insetC)), scale(axV, kvMin + insetC)),
          add(add(kCen, scale(axU, kuMax - insetC)), scale(axV, kvMin + insetC)),
          add(add(kCen, scale(axU, kuMax - insetC)), scale(axV, kvMax - insetC)),
          add(add(kCen, scale(axU, kuMin + insetC)), scale(axV, kvMax - insetC)),
        ];
        for (const cornerPt of fourCorners) {
          towers.push({
            center: cornerPt,
            radius: turR,
            shape: 'square',
            angle: bestRot,
            isGatehouse: false,
          });
        }
      } else {
        for (let i = 0; i < kf.length; i++) {
          const prev = kf[(i - 1 + kf.length) % kf.length];
          const curr = kf[i];
          const next = kf[(i + 1) % kf.length];
          const e1 = sub(curr, prev);
          const e2 = sub(next, curr);
          const cross = e1.x * e2.y - e1.y * e2.x;
          if (cross <= 0.05) continue;
          if (dist(curr, kCen) < 3.0) continue;
          if (towers.some((ex) => dist(ex.center, curr) < turR * 2.1)) continue;
          towers.push({
            center: curr,
            radius: turR,
            shape: turShape,
            angle: bestRot,
            isGatehouse: false,
          });
        }
      }
      const padT = chosenEra === 'late_medieval' ? 1.15 : 0.85;
      const tightTerrace = ensurePositiveWinding([
        add(add(kCen, scale(axU, uMin - padT)), scale(axV, vMin - padT)),
        add(add(kCen, scale(axU, uMax + padT)), scale(axV, vMin - padT)),
        add(add(kCen, scale(axU, uMax + padT)), scale(axV, vMax + padT)),
        add(add(kCen, scale(axU, uMin - padT)), scale(axV, vMax + padT)),
      ]);
      finalInnerPoly = tightTerrace;
      finalOuterPoly = tightTerrace;

      // Единственный парадный вход ровно перед фасадом дворца на границе его террасы!
      const frontMid = mid(interior.keepFrontEdge[0], interior.keepFrontEdge[1]);
      const fDir = norm(sub(interior.keepFrontEdge[1], interior.keepFrontEdge[0]));
      let outDir = scale(perp(fDir), -1);
      if (outDir.x * (frontMid.x - kCen.x) + outDir.y * (frontMid.y - kCen.y) < 0) {
        outDir = scale(outDir, -1);
      }
      const terraceGatePos = add(frontMid, scale(outDir, padT + 0.25));
      finalGate = {
        ...gate,
        pos: terraceGatePos,
        normal: outDir,
        angle: angleOf(outDir),
      };
    }

    citadels.push({
      id: isPrimary ? 'citadel_main' : `citadel_fort_${cIdx}`,
      isPrimary,
      shape: chosenShape,
      era: chosenEra,
      hasWalls: citHasWalls,
      center: polyCentroid(finalInnerPoly),
      wallOutline: citHasWalls ? bestOutline : [],
      innerPoly: finalInnerPoly,
      outerPoly: finalOuterPoly,
      towers,
      gate: finalGate,
      keepFootprint: interior.keepFootprint,
      keepFrontEdge: interior.keepFrontEdge,
      keepRotation: interior.keepRotation,
      keepRooms: interior.keepRooms,
      wings: interior.wings,
    });
  }

  return citadels;
}
