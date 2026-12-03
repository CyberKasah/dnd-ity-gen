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
function buildKeepAndWingsInsideCitadel(
  innerPoly: Polygon,
  gatePos: Vec2,
  isPrimary: boolean,
  shape: Exclude<CitadelShape, 'mix'>
): {
  keepFootprint: Polygon;
  keepFrontEdge: Segment;
  keepRotation: number;
  keepRooms: AuthoredRoomSpec[];
  wings: CitadelWing[];
} {
  const safeInner = offsetPoly(innerPoly, 1.45);
  const container = safeInner.length >= 3 && polyArea(safeInner) > 40 ? safeInner : innerPoly;
  const cb = polyBounds(container);
  const c0 = polyCentroid(container);
  const awayDir = norm(sub(c0, gatePos));

  // Сначала находим максимальную чистую прямоугольную рамку в глубине двора
  let bestRect: Polygon | null = null;
  let bestScore = -Infinity;
  let bestDims = { x: c0.x - 4, y: c0.y - 3, w: 8, h: 6 };

  const stepX = Math.max(1.5, cb.w / 8);
  const stepY = Math.max(1.5, cb.h / 8);
  const minW = isPrimary ? 8 : 6;
  const minH = isPrimary ? 6 : 5;
  const maxW = Math.min(isPrimary ? 19 : 12, cb.w * 0.84);
  const maxH = Math.min(isPrimary ? 14 : 9.5, cb.h * 0.78);

  for (let w = Math.floor(maxW); w >= minW; w -= 1.5) {
    for (let h = Math.floor(maxH); h >= minH; h -= 1.5) {
      if (w * h < bestScore * 0.72) continue;
      for (let x = cb.minX; x <= cb.maxX - w; x += stepX) {
        for (let y = cb.minY; y <= cb.maxY - h; y += stepY) {
          const rx = Math.round(x * 2) / 2;
          const ry = Math.round(y * 2) / 2;
          const rw = Math.round(w * 2) / 2;
          const rh = Math.round(h * 2) / 2;
          const cand = ensurePositiveWinding(rectPoly(rx, ry, rw, rh));
          if (!isPolyStrictlyInside(cand, container)) continue;

          const rc: Vec2 = { x: rx + rw * 0.5, y: ry + rh * 0.5 };
          if (dist(rc, gatePos) < Math.min(rw, rh) * 0.52 + 2.8) continue;

          const backBonus = (rc.x - gatePos.x) * awayDir.x + (rc.y - gatePos.y) * awayDir.y;
          const aspectBonus =
            shape === 'elongated'
              ? Math.abs(rw - rh) * 3.5
              : shape === 'hexagon' || shape === 'pentagon'
                ? -Math.abs(rw - rh) * 2.5
                : 0;
          const score = rw * rh + backBonus * 1.6 + aspectBonus;
          if (score > bestScore) {
            bestScore = score;
            bestRect = cand;
            bestDims = { x: rx, y: ry, w: rw, h: rh };
          }
        }
      }
    }
  }

  if (!bestRect) {
    const rw = Math.max(5.5, Math.min(9.5, cb.w * 0.48));
    const rh = Math.max(5.0, Math.min(8.0, cb.h * 0.45));
    bestDims = {
      x: Math.round((c0.x - rw * 0.5) * 2) / 2,
      y: Math.round((c0.y - rh * 0.5) * 2) / 2,
      w: Math.round(rw * 2) / 2,
      h: Math.round(rh * 2) / 2,
    };
    bestRect = ensurePositiveWinding(rectPoly(bestDims.x, bestDims.y, bestDims.w, bestDims.h));
  }

  const { x: kx, y: ky, w: kw, h: kh } = bestDims;
  let keepFootprint: Polygon = bestRect;
  const keepRooms: AuthoredRoomSpec[] = [];

  if (!isPrimary) {
    // Малый форт: компактная многоугольная башня-цитадель или вытянутая казарма
    if ((shape === 'hexagon' || shape === 'pentagon') && Math.min(kw, kh) >= 6.0) {
      const ch = Math.min(kw, kh) * 0.24;
      const oct = ensurePositiveWinding([
        { x: kx + ch, y: ky },
        { x: kx + kw - ch, y: ky },
        { x: kx + kw, y: ky + ch },
        { x: kx + kw, y: ky + kh - ch },
        { x: kx + kw - ch, y: ky + kh },
        { x: kx + ch, y: ky + kh },
        { x: kx, y: ky + kh - ch },
        { x: kx, y: ky + ch },
      ]);
      if (isPolyStrictlyInside(oct, container)) {
        keepFootprint = oct;
        keepRooms.push({ role: 'barracks', polygon: oct, floorMaterial: 'stone_tile' });
      }
    }
    if (keepRooms.length === 0) {
      if (kw >= kh) {
        const hW = Math.round(kw * 0.58 * 2) / 2;
        keepRooms.push(
          { role: 'barracks', polygon: ensurePositiveWinding(rectPoly(kx, ky, hW, kh)), floorMaterial: 'wood_dark' },
          { role: 'armory', polygon: ensurePositiveWinding(rectPoly(kx + hW, ky, kw - hW, kh)), floorMaterial: 'stone_tile' }
        );
      } else {
        const hH = Math.round(kh * 0.58 * 2) / 2;
        keepRooms.push(
          { role: 'barracks', polygon: ensurePositiveWinding(rectPoly(kx, ky, kw, hH)), floorMaterial: 'wood_dark' },
          { role: 'armory', polygon: ensurePositiveWinding(rectPoly(kx, ky + hH, kw, kh - hH)), floorMaterial: 'stone_tile' }
        );
      }
    }
  } else if (shape === 'l_shape' && kw >= 9.5 && kh >= 8.0) {
    // --- 1. Г-ОБРАЗНЫЙ ЗАМОК-ДВОРЕЦ (два перпендикулярных крыла вокруг внутреннего угла!) ---
    const cutW = Math.round(kw * 0.44 * 2) / 2;
    const cutH = Math.round(kh * 0.44 * 2) / 2;
    const armW = kw - cutW;
    const armH = kh - cutH;

    // Вырезаем угол ближе к воротам цитадели, чтобы Г-замок «обнимал» парадный плац!
    const gateRight = gatePos.x >= kx + kw * 0.5;
    const gateBot = gatePos.y >= ky + kh * 0.5;
    let lPoly: Polygon;
    if (gateRight && gateBot) {
      lPoly = ensurePositiveWinding([
        { x: kx, y: ky },
        { x: kx + kw, y: ky },
        { x: kx + kw, y: ky + armH },
        { x: kx + armW, y: ky + armH },
        { x: kx + armW, y: ky + kh },
        { x: kx, y: ky + kh },
      ]);
      keepRooms.push(
        { role: 'throne', polygon: ensurePositiveWinding(rectPoly(kx, ky, armW, armH)), floorMaterial: 'stone_tile' },
        { role: 'kitchen', polygon: ensurePositiveWinding(rectPoly(kx + armW, ky, cutW, armH)), floorMaterial: 'warm_tile' },
        { role: 'bedroom', polygon: ensurePositiveWinding(rectPoly(kx, ky + armH, armW, cutH)), floorMaterial: 'wood_light' }
      );
    } else if (!gateRight && gateBot) {
      lPoly = ensurePositiveWinding([
        { x: kx, y: ky },
        { x: kx + kw, y: ky },
        { x: kx + kw, y: ky + kh },
        { x: kx + cutW, y: ky + kh },
        { x: kx + cutW, y: ky + armH },
        { x: kx, y: ky + armH },
      ]);
      keepRooms.push(
        { role: 'throne', polygon: ensurePositiveWinding(rectPoly(kx + cutW, ky, armW, armH)), floorMaterial: 'stone_tile' },
        { role: 'kitchen', polygon: ensurePositiveWinding(rectPoly(kx, ky, cutW, armH)), floorMaterial: 'warm_tile' },
        { role: 'bedroom', polygon: ensurePositiveWinding(rectPoly(kx + cutW, ky + armH, armW, cutH)), floorMaterial: 'wood_light' }
      );
    } else {
      lPoly = ensurePositiveWinding([
        { x: kx, y: ky },
        { x: kx + armW, y: ky },
        { x: kx + armW, y: ky + cutH },
        { x: kx + kw, y: ky + cutH },
        { x: kx + kw, y: ky + kh },
        { x: kx, y: ky + kh },
      ]);
      keepRooms.push(
        { role: 'throne', polygon: ensurePositiveWinding(rectPoly(kx, ky + cutH, armW, armH)), floorMaterial: 'stone_tile' },
        { role: 'bedroom', polygon: ensurePositiveWinding(rectPoly(kx, ky, armW, cutH)), floorMaterial: 'wood_light' },
        { role: 'kitchen', polygon: ensurePositiveWinding(rectPoly(kx + armW, ky + cutH, cutW, armH)), floorMaterial: 'warm_tile' }
      );
    }
    keepFootprint = lPoly;
  } else if ((shape === 'hexagon' || shape === 'pentagon') && kw >= 8.0 && kh >= 7.0) {
    // --- 2. ВОСЬМИГРАННЫЙ МОНОЛИТНЫЙ ДОНЖОН (со скошенными углами и центральным тронным залом!) ---
    const ch = Math.round(Math.min(kw, kh) * 0.24 * 2) / 2;
    const oct = ensurePositiveWinding([
      { x: kx + ch, y: ky },
      { x: kx + kw - ch, y: ky },
      { x: kx + kw, y: ky + ch },
      { x: kx + kw, y: ky + kh - ch },
      { x: kx + kw - ch, y: ky + kh },
      { x: kx + ch, y: ky + kh },
      { x: kx, y: ky + kh - ch },
      { x: kx, y: ky + ch },
    ]);
    keepFootprint = oct;
    const splitX = Math.round((kx + kw * 0.58) * 2) / 2;
    const splitY = Math.round((ky + kh * 0.5) * 2) / 2;
    const leftPieces = intersectPolys(oct, rectPoly(kx - 1, ky - 1, splitX - kx + 1, kh + 2));
    const topRight = intersectPolys(oct, rectPoly(splitX, ky - 1, kx + kw - splitX + 1, splitY - ky + 1));
    const botRight = intersectPolys(oct, rectPoly(splitX, splitY, kx + kw - splitX + 1, ky + kh - splitY + 1));
    if (leftPieces[0]) keepRooms.push({ role: 'throne', polygon: leftPieces[0], floorMaterial: 'stone_tile' });
    if (topRight[0]) keepRooms.push({ role: 'bedroom', polygon: topRight[0], floorMaterial: 'wood_light' });
    if (botRight[0]) keepRooms.push({ role: 'armory', polygon: botRight[0], floorMaterial: 'stone_tile' });
  } else if (shape === 'organic' && kw >= 9.5 && kh >= 8.0) {
    // --- 3. Т-ОБРАЗНЫЙ ХОЛМОВОЙ ДЕТИНЕЦ (выступающий парадный донжон + два боковых крыла!) ---
    const topH = Math.round(kh * 0.52 * 2) / 2;
    const stemPad = Math.round(kw * 0.24 * 2) / 2;
    const tPoly = ensurePositiveWinding([
      { x: kx, y: ky },
      { x: kx + kw, y: ky },
      { x: kx + kw, y: ky + topH },
      { x: kx + kw - stemPad, y: ky + topH },
      { x: kx + kw - stemPad, y: ky + kh },
      { x: kx + stemPad, y: ky + kh },
      { x: kx + stemPad, y: ky + topH },
      { x: kx, y: ky + topH },
    ]);
    keepFootprint = tPoly;
    keepRooms.push(
      { role: 'throne', polygon: ensurePositiveWinding(rectPoly(kx + stemPad, ky, kw - stemPad * 2, kh)), floorMaterial: 'stone_tile' },
      { role: 'kitchen', polygon: ensurePositiveWinding(rectPoly(kx, ky, stemPad, topH)), floorMaterial: 'warm_tile' },
      { role: 'bedroom', polygon: ensurePositiveWinding(rectPoly(kx + kw - stemPad, ky, stemPad, topH)), floorMaterial: 'wood_light' }
    );
  } else {
    // --- 4. ВЫТЯНУТЫЙ РЫЦАРСКИЙ ЗАЛ (`elongated`) ИЛИ КЛАССИЧЕСКИЙ ПРЯМОУГОЛЬНЫЙ ДОНЖОН (`rectangle`) ---
    if (kw >= kh) {
      const hallW = Math.round(kw * 0.52 * 2) / 2;
      const sideW = kw - hallW;
      const topH = Math.round(kh * 0.5 * 2) / 2;
      const botH = kh - topH;
      const leftW = Math.round(sideW * 0.5 * 2) / 2;

      keepRooms.push({
        role: 'throne',
        polygon: ensurePositiveWinding(rectPoly(kx, ky, hallW, kh)),
        floorMaterial: 'stone_tile',
      });
      if (sideW >= 2.8) {
        keepRooms.push({
          role: 'kitchen',
          polygon: ensurePositiveWinding(rectPoly(kx + hallW, ky, sideW, topH)),
          floorMaterial: 'warm_tile',
        });
        if (leftW >= 2.5 && sideW - leftW >= 2.5) {
          keepRooms.push(
            { role: 'armory', polygon: ensurePositiveWinding(rectPoly(kx + hallW, ky + topH, leftW, botH)), floorMaterial: 'stone_tile' },
            { role: 'bedroom', polygon: ensurePositiveWinding(rectPoly(kx + hallW + leftW, ky + topH, sideW - leftW, botH)), floorMaterial: 'wood_light' }
          );
        } else {
          keepRooms.push({
            role: 'armory',
            polygon: ensurePositiveWinding(rectPoly(kx + hallW, ky + topH, sideW, botH)),
            floorMaterial: 'stone_tile',
          });
        }
      }
    } else {
      const hallH = Math.round(kh * 0.55 * 2) / 2;
      const sideH = kh - hallH;
      const leftW = Math.round(kw * 0.5 * 2) / 2;
      keepRooms.push(
        { role: 'throne', polygon: ensurePositiveWinding(rectPoly(kx, ky, kw, hallH)), floorMaterial: 'stone_tile' },
        { role: 'kitchen', polygon: ensurePositiveWinding(rectPoly(kx, ky + hallH, leftW, sideH)), floorMaterial: 'warm_tile' },
        { role: 'armory', polygon: ensurePositiveWinding(rectPoly(kx + leftW, ky + hallH, kw - leftW, sideH)), floorMaterial: 'stone_tile' }
      );
    }
  }

  let keepFrontEdge: Segment = [keepFootprint[0], keepFootprint[1]];
  let bestKeepD = Infinity;
  for (const seg of polyEdges(keepFootprint)) {
    if (dist(seg[0], seg[1]) < 2.2) continue;
    const d = dist(mid(seg[0], seg[1]), gatePos);
    if (d < bestKeepD) {
      bestKeepD = d;
      keepFrontEdge = seg;
    }
  }

  // Ставим до 2 вспомогательных флигелей (казармы + арсенал/конюшня) на свободном пространстве двора цитадели!
  const wings: CitadelWing[] = [];
  if (isPrimary) {
    const occupiedPads: Polygon[] = [offsetPoly(keepFootprint, -1.35)];
    const desiredWings = shape === 'rectangle' || shape === 'elongated' ? 2 : 1;
    const wingTries: [number, number][] = [
      [7.5, 4.5],
      [4.5, 7.5],
      [6.5, 4.0],
      [4.0, 6.5],
      [5.5, 3.8],
    ];
    for (let wi = 0; wi < desiredWings; wi++) {
      let foundWing = false;
      for (const [ww, wh] of wingTries) {
        if (foundWing) break;
        for (let x = cb.minX; x <= cb.maxX - ww && !foundWing; x += 1.8) {
          for (let y = cb.minY; y <= cb.maxY - wh && !foundWing; y += 1.8) {
            const rx = Math.round(x * 2) / 2;
            const ry = Math.round(y * 2) / 2;
            const wPoly = ensurePositiveWinding(rectPoly(rx, ry, ww, wh));
            if (!isPolyStrictlyInside(wPoly, container)) continue;
            const wc = polyCentroid(wPoly);
            if (dist(wc, gatePos) < 4.5) continue;
            const hitsOcc = occupiedPads.some(
              (op) =>
                op.length >= 3 &&
                (wPoly.some((p) => pointInPoly(p, op)) ||
                  op.some((p) => pointInPoly(p, wPoly)) ||
                  intersectPolys(wPoly, op).length > 0)
            );
            if (hitsOcc) continue;

            let wFront: Segment = [wPoly[0], wPoly[1]];
            let bwd = Infinity;
            for (const seg of polyEdges(wPoly)) {
              const d = dist(mid(seg[0], seg[1]), gatePos);
              if (d < bwd) {
                bwd = d;
                wFront = seg;
              }
            }
            const role: CitadelWing['role'] = wi === 0 ? 'barracks' : 'great_hall';
            wings.push({
              footprint: wPoly,
              frontEdge: wFront,
              role,
              authoredRooms: [
                {
                  role: wi === 0 ? 'barracks' : 'armory',
                  polygon: wPoly,
                  floorMaterial: wi === 0 ? 'wood_dark' : 'stone_tile',
                },
              ],
            });
            occupiedPads.push(offsetPoly(wPoly, -1.2));
            foundWing = true;
          }
        }
      }
    }
  }

  return {
    keepFootprint,
    keepFrontEdge,
    keepRotation: 0,
    keepRooms,
    wings,
  };
}

/**
 * Генерирует 0, 1 или 2 замка разных форм:
 * - НИ ОДИН замок (ни 1-й, ни 2-й!) никогда не пересекается с внутренней стеной `innerWall`!
 * - При наличии 2 замков главный стоит в лучшем секторе (внутри `innerWall`), а второй малый
 *   форт размещается в противоположной части города (либо тоже строго внутри `innerWall`, если
 *   там просторно, либо строго в чистом поясе между стенами — без малейшего касания стены!).
 */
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

    // Главный замок стремится внутрь внутреннего пояса стен; второй ищет чистое место по всему городу
    const hostPoly =
      isPrimary && innerWall && polyArea(innerWall.innerPoly) > 1050
        ? innerWall.innerPoly
        : wallInnerPoly;

    const hostArea = polyArea(hostPoly);
    const hb = polyBounds(hostPoly);
    const minDim = Math.min(hb.w, hb.h);
    if (minDim < 32 || hostArea < 850) continue;

    const sizeMults = isPrimary ? [1.0, 0.84] : [0.64, 0.54, 0.46];
    const chosenShape: Exclude<CitadelShape, 'mix'> =
      config.citadelShape === 'mix'
        ? rng.pick(
            isPrimary ? allShapes : ['pentagon', 'hexagon', 'elongated', 'organic', 'rectangle']
          )
        : config.citadelShape;

    let bestOutline: Polygon | null = null;
    let bestCenter: Vec2 | null = null;
    let bestScore = -Infinity;
    let finalCitW = 16;
    let finalCitH = 14;

    for (const sizeMult of sizeMults) {
      if (bestOutline) break;
      const maxByArea = Math.sqrt(hostArea * (innerWall && isPrimary ? 0.19 : 0.135));
      const citW = clamp(
        Math.min(minDim * 0.4, maxByArea * 1.15) * config.citadelScale * sizeMult,
        isPrimary ? 17.5 : 11.5,
        isPrimary ? 34 : 20.5
      );
      const citH = clamp(
        Math.min(minDim * 0.34, maxByArea * 0.94) * config.citadelScale * sizeMult,
        isPrimary ? 15 : 10.5,
        isPrimary ? 28 : 17.5
      );
      finalCitW = citW;
      finalCitH = citH;

      const candidates: { center: Vec2; rot: number }[] = [];
      const rotChoices =
        chosenShape === 'rectangle' || chosenShape === 'l_shape'
          ? [0, Math.PI * 0.5]
          : [0, 0.35, -0.35, Math.PI * 0.5];

      const stepX = Math.max(4.8, hb.w / 12);
      const stepY = Math.max(4.8, hb.h / 12);
      for (let x = hb.minX + citW * 0.42; x <= hb.maxX - citW * 0.42; x += stepX) {
        for (let y = hb.minY + citH * 0.42; y <= hb.maxY - citH * 0.42; y += stepY) {
          const pt: Vec2 = { x, y };
          if (!pointInPoly(pt, hostPoly)) continue;
          candidates.push({ center: pt, rot: rng.pick(rotChoices) });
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

      const outerCheck = offsetPoly(outline, -2.5);
      if (outerCheck.length < 4) continue;
      if (!isPolyStrictlyInside(outerCheck, hostPoly)) continue;

      // КРИТИЧЕСКИЙ ФИКС v6: строгая проверка, что внутренняя стена НЕ режет ни 1-й, ни 2-й замок!
      if (citadelConflictsWithInnerWall(outerCheck, innerWall)) continue;

      // Не наезжаем на уже поставленные замки
      if (
        citadels.some((ex) => {
          if (dist(ex.center, cand.center) < Math.max(citW, citH) + 18) return true;
          return outerCheck.some((p) => pointInPoly(p, ex.outerPoly));
        })
      ) {
        continue;
      }

      // Не наезжаем на площади
      let hitsPlaza = false;
      for (const pl of plazas) {
        const minC = pl.radius + 3.2;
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

      // Не перекрываем ворота и въездные коридоры
      if (gates.some((g) => dist(cand.center, g.pos) < Math.max(citW, citH) * 0.55 + 8.5)) {
        continue;
      }
      let blocksCorridor = false;
      for (const [cA, cB] of gateCorridors) {
        const cMid = lerp(cA, cB, isPrimary ? 0.68 : 0.52);
        if (
          polyEdges(outerCheck).some(([e1, e2]) => segmentIntersection(cA, cMid, e1, e2) !== null)
        ) {
          blocksCorridor = true;
          break;
        }
      }
      if (blocksCorridor) continue;

      // Проверка против моря и береговой зоны
      if (sea) {
        if (
          outerCheck.some((p) => pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly))
        ) {
          continue;
        }
      }

      // Проверка против реки (ни один угол или сторона замка не заходит в воду или берег)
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

      // ПРОВЕРКА ПРОТИВ ДОРОГ (пайплайн v12: дороги уже проложены!):
      // 1) Главные магистрали (`tier === 'main'`) перекрывать ЗАПРЕЩЕНО (замок стоит в чистом квартале между ними!).
      // 2) Пересечение мелкой второстепенной улочки штрафуется, чтобы замок предпочитал полностью свободный квартал!
      let blocksMainRoad = false;
      let minorRoadHits = 0;
      if (roads.length > 0) {
        const checkPts = [...outerCheck, cand.center];
        const checkEdges = polyEdges(outerCheck);
        for (const r of roads) {
          if (r.tier === 'dirt' || r.points.length < 2) continue;
          const isMain = r.tier === 'main';
          const clearDist = r.width * 0.5 + (isMain ? 1.85 : 0.9);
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
              blocksMainRoad = true;
              break;
            } else {
              minorRoadHits++;
            }
          }
        }
      }
      if (blocksMainRoad) continue;

      const elev = sampleElevation(heightMap, cand.center);
      const dHub = dist(cand.center, hubPt);
      const roadPenalty = minorRoadHits * 26;

      let score: number;
      if (isPrimary) {
        const idealD = Math.abs(dHub - (citW * 0.65 + 14));
        score = elev * 42 - idealD * 0.55 + Math.min(minRivD, 18) * 0.4 - roadPenalty;
      } else {
        const dFirst = citadels[0] ? dist(cand.center, citadels[0].center) : 40;
        let acrossRiver = 0;
        if (river && citadels[0]) {
          for (let k = 1; k < 10; k++) {
            const mp = lerp(citadels[0].center, cand.center, k / 10);
            if (river.waterPolys.some((wp) => pointInPoly(mp, wp))) {
              acrossRiver = 32;
              break;
            }
          }
        }
        score = dFirst * 0.8 + acrossRiver + elev * 20 - roadPenalty;
      }

      if (score > bestScore) {
        bestScore = score;
        bestOutline = outline;
        bestCenter = cand.center;
      }
    }

    }

    if (!bestOutline || !bestCenter) continue;
    const citW = finalCitW;
    const citH = finalCitH;

    const wallT = isPrimary ? 1.75 : 1.45;
    const halfT = wallT * 0.5;
    const innerPoly = offsetPoly(bestOutline, halfT);
    const outerPoly = offsetPoly(bestOutline, -halfT);

    const towerR = clamp(Math.min(citW, citH) * 0.092, isPrimary ? 2.0 : 1.6, 2.6);
    const towers: Tower[] = bestOutline.map((pt) => ({
      center: pt,
      radius: towerR,
      shape: 'round',
      angle: 0,
      isGatehouse: false,
    }));

    const edges = polyEdges(bestOutline);
    let bestEdgeIdx = 0;
    let bestEdgeDist = Infinity;
    for (let i = 0; i < edges.length; i++) {
      if (dist(edges[i][0], edges[i][1]) < 6.2) continue;
      const em = mid(edges[i][0], edges[i][1]);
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
      if (d < bestEdgeDist) {
        bestEdgeDist = d;
        bestEdgeIdx = i;
      }
    }

    const [gA, gB] = edges[bestEdgeIdx];
    const gDir = norm(sub(gB, gA));
    const gOut = scale(perp(gDir), -1);
    const gPos = lerp(gA, gB, 0.5);
    const gWidth = isPrimary ? 3.4 : 2.8;
    const gtOffset = gWidth * 0.5 + 1.25;

    const leftTower: Tower = {
      center: add(gPos, scale(gDir, -gtOffset)),
      radius: isPrimary ? 1.7 : 1.45,
      shape: 'square',
      angle: angleOf(gDir),
      isGatehouse: true,
    };
    const rightTower: Tower = {
      center: add(gPos, scale(gDir, gtOffset)),
      radius: isPrimary ? 1.7 : 1.45,
      shape: 'square',
      angle: angleOf(gDir),
      isGatehouse: true,
    };
    towers.push(leftTower, rightTower);

    const gate: Gate = {
      pos: gPos,
      normal: gOut,
      angle: angleOf(gOut),
      width: gWidth,
      leftTower,
      rightTower,
    };

    const safeIn = innerPoly.length >= 3 ? innerPoly : bestOutline;
    const interior = buildKeepAndWingsInsideCitadel(safeIn, gPos, isPrimary, chosenShape);

    citadels.push({
      id: isPrimary ? 'citadel_main' : `citadel_fort_${cIdx}`,
      isPrimary,
      shape: chosenShape,
      center: bestCenter,
      wallOutline: bestOutline,
      innerPoly: safeIn,
      outerPoly: outerPoly.length >= 3 ? outerPoly : bestOutline,
      towers,
      gate,
      keepFootprint: interior.keepFootprint,
      keepFrontEdge: interior.keepFrontEdge,
      keepRotation: interior.keepRotation,
      keepRooms: interior.keepRooms,
      wings: interior.wings,
    });
  }

  return citadels;
}
