import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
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
 * Генерирует 6 РАЗНЫХ исторических силуэтов замка (не только скучный квадрат!):
 * - `rectangle`: классический прямоугольный замок
 * - `elongated`: вытянутый вдоль холма/реки замок (пропорции ~1.75 : 1)
 * - `l_shape`: Г-образный замок с двумя крыльями и защищённым угловым двором
 * - `pentagon`: пятиугольная каменная крепость с 5 угловыми башнями
 * - `hexagon`: шестиугольная цитадель-звезда
 * - `organic`: неправильный 6–7-угольный холмовой замок-детинец
 */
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
    // Слегка скошенные торцы (как длинный речной/горный замок)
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
    // organic: живой асимметричный 6-7-угольник по рельефу холма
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
 * Находит крупнейший чистый вписанный прямоугольник внутри ЛЮБОЙ формы цитадели
 * (5-угольной, 6-угольной, Г-образной, вытянутой или органической!) и делит его
 * на авторские помещения замка (Тронный зал, Кухня, Оружейная, Покои).
 */
function buildKeepAndWingsInsideCitadel(
  innerPoly: Polygon,
  gatePos: Vec2,
  isPrimary: boolean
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

  // Определяем сторону, противоположную воротам цитадели (донжон всегда в глубине двора!)
  const awayDir = norm(sub(c0, gatePos));

  let bestKeep: Polygon | null = null;
  let bestScore = -Infinity;
  let bestDims: { x: number; y: number; w: number; h: number } = {
    x: c0.x - 4,
    y: c0.y - 3,
    w: 8,
    h: 6,
  };

  // Пробуем сетку выровненных прямоугольников в глубине двора и выбираем крупнейший, строго вписанный внутрь!
  const stepX = Math.max(1.5, cb.w / 8);
  const stepY = Math.max(1.5, cb.h / 8);
  const minW = isPrimary ? 8 : 6;
  const minH = isPrimary ? 6 : 5;
  const maxW = Math.min(isPrimary ? 18 : 12, cb.w * 0.82);
  const maxH = Math.min(isPrimary ? 13 : 9.5, cb.h * 0.72);

  for (let w = Math.floor(maxW); w >= minW; w -= 1.5) {
    for (let h = Math.floor(maxH); h >= minH; h -= 1.5) {
      if (w * h < bestScore * 0.75) continue;
      for (let x = cb.minX; x <= cb.maxX - w; x += stepX) {
        for (let y = cb.minY; y <= cb.maxY - h; y += stepY) {
          const rx = Math.round(x * 2) / 2;
          const ry = Math.round(y * 2) / 2;
          const rw = Math.round(w * 2) / 2;
          const rh = Math.round(h * 2) / 2;
          const cand = ensurePositiveWinding(rectPoly(rx, ry, rw, rh));
          if (!isPolyStrictlyInside(cand, container)) continue;

          // Оставляем место перед воротами для парадного плаца
          const rc: Vec2 = { x: rx + rw * 0.5, y: ry + rh * 0.5 };
          if (dist(rc, gatePos) < Math.min(rw, rh) * 0.55 + 3.2) continue;

          const backBonus = (rc.x - gatePos.x) * awayDir.x + (rc.y - gatePos.y) * awayDir.y;
          const score = rw * rh + backBonus * 1.8;
          if (score > bestScore) {
            bestScore = score;
            bestKeep = cand;
            bestDims = { x: rx, y: ry, w: rw, h: rh };
          }
        }
      }
    }
  }

  // Фолбэк: компактный донжон по центру цитадели
  if (!bestKeep) {
    const rw = Math.max(5.5, Math.min(9, cb.w * 0.45));
    const rh = Math.max(5.0, Math.min(7.5, cb.h * 0.42));
    bestDims = {
      x: Math.round((c0.x - rw * 0.5) * 2) / 2,
      y: Math.round((c0.y - rh * 0.5) * 2) / 2,
      w: Math.round(rw * 2) / 2,
      h: Math.round(rh * 2) / 2,
    };
    bestKeep = ensurePositiveWinding(
      rectPoly(bestDims.x, bestDims.y, bestDims.w, bestDims.h)
    );
  }

  // Авторское зонирование главного донжона
  const { x: kx, y: ky, w: kw, h: kh } = bestDims;
  const keepRooms: AuthoredRoomSpec[] = [];

  if (!isPrimary) {
    // Малый форт / речная цитадель: Караульный зал + Оружейная + Казарма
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
  } else if (kw >= kh) {
    const hallW = Math.round(kw * 0.54 * 2) / 2;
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
      if (leftW >= 2.6 && sideW - leftW >= 2.6) {
        keepRooms.push(
          { role: 'armory', polygon: ensurePositiveWinding(rectPoly(kx + hallW, ky + topH, leftW, botH)), floorMaterial: 'stone_tile' },
          { role: 'bedroom', polygon: ensurePositiveWinding(rectPoly(kx + hallW + leftW, ky + topH, sideW - leftW, botH)), floorMaterial: 'wood_dark' }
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

  let keepFrontEdge: Segment = [bestKeep[0], bestKeep[1]];
  let bestKeepD = Infinity;
  for (const seg of polyEdges(bestKeep)) {
    const d = dist(mid(seg[0], seg[1]), gatePos);
    if (d < bestKeepD) {
      bestKeepD = d;
      keepFrontEdge = seg;
    }
  }

  // Пробуем вписать отдельное боковое крыло казарм в свободный угол двора (для главного замка)
  const wings: CitadelWing[] = [];
  if (isPrimary) {
    const keepPad = offsetPoly(bestKeep, -1.3);
    const wingTries: [number, number][] = [
      [7.0, 4.5],
      [4.5, 7.0],
      [6.0, 4.0],
      [4.0, 6.0],
    ];
    outerWing: for (const [ww, wh] of wingTries) {
      for (let x = cb.minX; x <= cb.maxX - ww; x += 2.0) {
        for (let y = cb.minY; y <= cb.maxY - wh; y += 2.0) {
          const rx = Math.round(x * 2) / 2;
          const ry = Math.round(y * 2) / 2;
          const wPoly = ensurePositiveWinding(rectPoly(rx, ry, ww, wh));
          if (!isPolyStrictlyInside(wPoly, container)) continue;
          const wc = polyCentroid(wPoly);
          if (dist(wc, gatePos) < 4.5) continue;
          if (wPoly.some((p) => pointInPoly(p, keepPad))) continue;
          if (keepPad.some((p) => pointInPoly(p, wPoly))) continue;

          let wFront: Segment = [wPoly[0], wPoly[1]];
          let bwd = Infinity;
          for (const seg of polyEdges(wPoly)) {
            const d = dist(mid(seg[0], seg[1]), gatePos);
            if (d < bwd) {
              bwd = d;
              wFront = seg;
            }
          }
          wings.push({
            footprint: wPoly,
            frontEdge: wFront,
            role: 'barracks',
            authoredRooms: [{ role: 'barracks', polygon: wPoly, floorMaterial: 'wood_dark' }],
          });
          break outerWing;
        }
      }
    }
  }

  return {
    keepFootprint: bestKeep,
    keepFrontEdge,
    keepRotation: 0,
    keepRooms,
    wings,
  };
}

/**
 * Генерирует 0, 1 или 2 замка/цитадели РАЗНЫХ ФОРМ:
 * - НИКОГДА не перекрывает прямую линию въезда от городских ворот к главной площади!
 * - Замок №1 (главный, крупный) — ставится в лучшем секторе рядом с главной площадью и холмом
 *   (строго внутри внутреннего пояса стен, если он включён).
 * - Замок №2 (малый форт / речная крепость) — ставится в противоположной части города
 *   (часто на другом берегу реки или прикрывая порт/второй район).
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
  rng: RNG
): CitadelData[] {
  const desiredCount =
    !config.hasCitadel ||
    !config.enabledBuildings.castle ||
    !config.hasWalls ||
    config.wallType === 'none'
      ? 0
      : clamp(Math.round(config.citadelCount), 0, 2);

  if (desiredCount === 0) return [];

  const mainPlaza = plazas[0];
  const hubPt = mainPlaza?.center ?? polyCentroid(wallInnerPoly);

  // Коридоры главных въездов от ворот к главной площади — замки обязаны их не перекрывать!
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

    // Главный замок — внутри внутреннего пояса стен (если есть); второй форт — в любом секторе города!
    const hostPoly =
      isPrimary && innerWall && polyArea(innerWall.innerPoly) > 1050
        ? innerWall.innerPoly
        : wallInnerPoly;

    const hostArea = polyArea(hostPoly);
    const hb = polyBounds(hostPoly);
    const minDim = Math.min(hb.w, hb.h);
    if (minDim < 32 || hostArea < 850) continue;

    const sizeMult = isPrimary ? 1.0 : 0.68;
    const maxByArea = Math.sqrt(hostArea * (innerWall && isPrimary ? 0.19 : 0.135));
    const citW = clamp(
      Math.min(minDim * 0.4, maxByArea * 1.15) * config.citadelScale * sizeMult,
      isPrimary ? 19 : 13.5,
      isPrimary ? 34 : 22
    );
    const citH = clamp(
      Math.min(minDim * 0.34, maxByArea * 0.94) * config.citadelScale * sizeMult,
      isPrimary ? 16 : 12,
      isPrimary ? 28 : 19
    );

    const chosenShape: Exclude<CitadelShape, 'mix'> =
      config.citadelShape === 'mix'
        ? rng.pick(isPrimary ? allShapes : ['pentagon', 'hexagon', 'elongated', 'organic', 'rectangle'])
        : config.citadelShape;

    // Генерируем сетку кандидатов по всему домену
    const candidates: { center: Vec2; rot: number }[] = [];
    const rotChoices =
      chosenShape === 'rectangle' || chosenShape === 'l_shape'
        ? [0, Math.PI * 0.5]
        : [0, 0.35, -0.35, Math.PI * 0.5];

    const stepX = Math.max(5.5, hb.w / 10);
    const stepY = Math.max(5.5, hb.h / 10);
    for (let x = hb.minX + citW * 0.45; x <= hb.maxX - citW * 0.45; x += stepX) {
      for (let y = hb.minY + citH * 0.45; y <= hb.maxY - citH * 0.45; y += stepY) {
        const pt: Vec2 = { x, y };
        if (!pointInPoly(pt, hostPoly)) continue;
        candidates.push({ center: pt, rot: rng.pick(rotChoices) });
      }
    }

    let bestOutline: Polygon | null = null;
    let bestCenter: Vec2 | null = null;
    let bestScore = -Infinity;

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

      const outerCheck = offsetPoly(outline, -2.4);
      if (outerCheck.length < 4) continue;
      if (!isPolyStrictlyInside(outerCheck, hostPoly)) continue;

      // Не перекрываем внутреннюю стену (для второго форта, если он ставится снаружи/внутри неё)
      if (innerWall && !isPrimary) {
        const touchesInner = outerCheck.some((p) =>
          polyEdges(innerWall.outline).some(([a, b]) => pointToSegmentDist(p, a, b) < 2.8)
        );
        if (touchesInner) continue;
      }

      // Не наезжаем на уже поставленные замки
      if (
        citadels.some((ex) => {
          if (dist(ex.center, cand.center) < Math.max(citW, citH) + 18) return true;
          return outerCheck.some((p) => pointInPoly(p, ex.outerPoly));
        })
      ) {
        continue;
      }

      // Не наезжаем ни на одну площадь!
      let hitsPlaza = false;
      for (const pl of plazas) {
        const minC = pl.radius + 3.0;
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

      // КРИТИЧНО: НЕ стоим прямо перед воротами и НЕ перерезаем главные въездные коридоры!
      if (gates.some((g) => dist(cand.center, g.pos) < Math.max(citW, citH) * 0.55 + 8.5)) {
        continue;
      }
      let blocksCorridor = false;
      for (const [cA, cB] of gateCorridors) {
        // Проверяем ближнюю к воротам часть (первые 70% пути к площади), чтобы ворота никогда не утыкались в стену замка
        const cMid = lerp(cA, cB, 0.72);
        if (
          polyEdges(outerCheck).some(([e1, e2]) => segmentIntersection(cA, cMid, e1, e2) !== null)
        ) {
          blocksCorridor = true;
          break;
        }
      }
      if (blocksCorridor) continue;

      // Проверка против моря
      if (sea) {
        if (outerCheck.some((p) => pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly))) {
          continue;
        }
      }

      // Проверка против реки (ни одна вершина/середина стены замка не заходит в воду или на берег!)
      let minRivD = 35;
      if (river) {
        let wet = false;
        for (const p of [...outerCheck, cand.center]) {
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

      const elev = sampleElevation(heightMap, cand.center);
      const dHub = dist(cand.center, hubPt);

      let score: number;
      if (isPrimary) {
        // Главный замок любит возвышенность рядом с главной площадью (18–45 кл. от центра площади)
        const idealD = Math.abs(dHub - (citW * 0.65 + 14));
        score = elev * 42 - idealD * 0.55 + Math.min(minRivD, 18) * 0.4;
      } else {
        // Второй малый форт любит ПРОТИВОПОЛОЖНУЮ сторону города от главного замка (желательно за рекой!)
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
        score = dFirst * 0.8 + acrossRiver + elev * 20;
      }

      if (score > bestScore) {
        bestScore = score;
        bestOutline = outline;
        bestCenter = cand.center;
      }
    }

    if (!bestOutline || !bestCenter) continue;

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

    // Ворота замка смотрят на главную площадь!
    const edges = polyEdges(bestOutline);
    let bestEdgeIdx = 0;
    let bestEdgeDist = Infinity;
    for (let i = 0; i < edges.length; i++) {
      if (dist(edges[i][0], edges[i][1]) < 6.5) continue;
      const d = dist(mid(edges[i][0], edges[i][1]), hubPt);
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
    const interior = buildKeepAndWingsInsideCitadel(safeIn, gPos, isPrimary);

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
