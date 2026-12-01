import { RNG } from '../core/rng';
import {
  circlePoly,
  cleanPoly,
  diffPolys,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  rectPoly,
} from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import { angleOf, clamp, dist, rotateAround, sub } from '../core/vec';
import type { BuildingType, CityConfig, Gate, Plaza, Polygon, Road, Tower, Vec2 } from '../types';

export interface BuildingLot {
  footprint: Polygon;
  rotation: number; // 0 = Метод А (ортогональная сетка + скошенный фасад), != 0 = Метод Б (повёрнутый дом)
  type: BuildingType;
  wallStyle: 'stone' | 'timber';
  nearestRoadPoint: Vec2;
  nearestRoadDist: number;
}

function polyPerimeter(poly: Polygon): number {
  let p = 0;
  for (const [a, b] of polyEdges(poly)) {
    p += dist(a, b);
  }
  return p;
}

/** Находит ближайшую точку среди всех дорог и площадей + касательную */
function findNearestRoadInfo(
  pt: Vec2,
  roads: Road[],
  plazas: Plaza[]
): { point: Vec2; dist: number; angle: number; tier: 'main' | 'street' | 'alley' | 'plaza' } {
  let bestDist = Infinity;
  let bestPt: Vec2 = { x: pt.x + 1, y: pt.y };
  let bestAngle = 0;
  let bestTier: 'main' | 'street' | 'alley' | 'plaza' = 'street';

  for (const r of roads) {
    const hit = nearestOnPolyline(pt, r.points);
    const edgeDist = Math.max(0, hit.dist - r.width * 0.5);
    if (edgeDist < bestDist) {
      bestDist = edgeDist;
      bestPt = hit.point;
      bestAngle = angleOf(hit.tangent);
      bestTier = r.tier;
    }
  }

  for (const pl of plazas) {
    const edges = polyEdges(pl.polygon);
    for (const [a, b] of edges) {
      const hit = nearestOnPolyline(pt, [a, b]);
      if (hit.dist < bestDist) {
        bestDist = hit.dist;
        bestPt = hit.point;
        bestAngle = angleOf(sub(b, a));
        bestTier = 'plaza';
      }
    }
  }

  return { point: bestPt, dist: bestDist, angle: bestAngle, tier: bestTier };
}

/** Рекурсивно режет прямоугольник квартала на сетку участков под дома (с зазорами) */
function splitBlockIntoRects(
  x: number,
  y: number,
  w: number,
  h: number,
  minSize: number,
  maxSize: number,
  gap: number,
  rng: RNG,
  out: { x: number; y: number; w: number; h: number }[]
): void {
  if (w < minSize * 0.75 || h < minSize * 0.75) return;

  const canSplitX = w >= minSize * 2 + gap;
  const canSplitY = h >= minSize * 2 + gap;

  const mustSplitX = w > maxSize;
  const mustSplitY = h > maxSize;

  if (!canSplitX && !canSplitY) {
    out.push({ x, y, w, h });
    return;
  }

  if (!mustSplitX && !mustSplitY && rng.chance(0.28)) {
    out.push({ x, y, w, h });
    return;
  }

  let splitX: boolean;
  if (mustSplitX && !mustSplitY) splitX = true;
  else if (mustSplitY && !mustSplitX) splitX = false;
  else if (canSplitX && !canSplitY) splitX = true;
  else if (canSplitY && !canSplitX) splitX = false;
  else splitX = w > h * 1.15 ? true : h > w * 1.15 ? false : rng.chance(0.5);

  if (splitX) {
    const minCut = minSize;
    const maxCut = w - minSize - gap;
    if (maxCut <= minCut) {
      out.push({ x, y, w, h });
      return;
    }
    // Привязка к полуклетке сетки D&D, чтобы стены аккуратно ложились на сетку
    const cut = Math.round(rng.range(minCut, maxCut) * 2) / 2;
    splitBlockIntoRects(x, y, cut, h, minSize, maxSize, gap, rng, out);
    splitBlockIntoRects(x + cut + gap, y, w - cut - gap, h, minSize, maxSize, gap, rng, out);
  } else {
    const minCut = minSize;
    const maxCut = h - minSize - gap;
    if (maxCut <= minCut) {
      out.push({ x, y, w, h });
      return;
    }
    const cut = Math.round(rng.range(minCut, maxCut) * 2) / 2;
    splitBlockIntoRects(x, y, w, cut, minSize, maxSize, gap, rng, out);
    splitBlockIntoRects(x, y + cut + gap, w, h - cut - gap, minSize, maxSize, gap, rng, out);
  }
}

/** Вырезает угол у прямоугольного участка, делая Г-образный дом */
function maybeMakeLShape(
  cell: { x: number; y: number; w: number; h: number },
  lShapeChance: number,
  minSize: number,
  rng: RNG
): Polygon {
  const base = rectPoly(cell.x, cell.y, cell.w, cell.h);
  if (cell.w < minSize + 2 || cell.h < minSize + 2 || !rng.chance(lShapeChance)) {
    return base;
  }

  const nw = Math.max(2.5, Math.round(cell.w * rng.range(0.28, 0.42) * 2) / 2);
  const nh = Math.max(2.5, Math.round(cell.h * rng.range(0.28, 0.42) * 2) / 2);
  if (cell.w - nw < 3.5 || cell.h - nh < 3.5) return base;

  const corner = rng.int(0, 3);
  let notch: Polygon;
  if (corner === 0) notch = rectPoly(cell.x - 0.1, cell.y - 0.1, nw + 0.1, nh + 0.1);
  else if (corner === 1) notch = rectPoly(cell.x + cell.w - nw, cell.y - 0.1, nw + 0.1, nh + 0.1);
  else if (corner === 2) notch = rectPoly(cell.x + cell.w - nw, cell.y + cell.h - nh, nw + 0.1, nh + 0.1);
  else notch = rectPoly(cell.x - 0.1, cell.y + cell.h - nh, nw + 0.1, nh + 0.1);

  const res = diffPolys([base], [notch]);
  return res.length > 0 ? res[0] : base;
}

/** Приводит угол к диапазону [-PI/4, PI/4], чтобы дом не переворачивался лишний раз */
function normalizeHouseAngle(rad: number): number {
  let a = rad % (Math.PI * 0.5);
  if (a > Math.PI * 0.25) a -= Math.PI * 0.5;
  if (a < -Math.PI * 0.25) a += Math.PI * 0.5;
  return a;
}

export function generateLots(
  config: CityConfig,
  wallInnerPoly: Polygon,
  towers: Tower[],
  gates: Gate[],
  plazas: Plaza[],
  roads: Road[],
  rng: RNG
): BuildingLot[] {
  // 1. Вычисляем чистую застраиваемую зону внутри стен (с отступом под проход защитников)
  const wallSetback = config.hasWalls ? 1.8 + config.buildingGap * 0.3 : 1.0;
  const innerZone = offsetPoly(wallInnerPoly, wallSetback);
  const buildableBase = innerZone.length >= 3 ? innerZone : wallInnerPoly;

  // 2. Вычитаем дороги, площади и башни
  const clipPolys: Polygon[] = [];
  const roadPad = Math.max(0.25, config.buildingGap * 0.35);

  for (const r of roads) {
    if (r.polygon.length >= 3) {
      const expanded = offsetPoly(r.polygon, -roadPad);
      clipPolys.push(expanded.length >= 3 ? expanded : r.polygon);
    }
  }
  for (const pl of plazas) {
    if (pl.polygon.length >= 3) {
      const expanded = offsetPoly(pl.polygon, -roadPad);
      clipPolys.push(expanded.length >= 3 ? expanded : pl.polygon);
    }
  }
  for (const t of towers) {
    clipPolys.push(circlePoly(t.center, t.radius + 1.4, 14));
  }

  const blocks = diffPolys([buildableBase], clipPolys);

  const minS = clamp(config.minHouseSize, 4.5, 12);
  const maxS = Math.max(minS + 2, config.maxHouseSize);
  const gap = clamp(config.buildingGap, 0.5, 3.0);
  const minArea = Math.max(15, minS * minS * 0.42);

  const lots: BuildingLot[] = [];

  for (const block of blocks) {
    if (polyArea(block) < minArea) continue;
    const b = polyBounds(block);

    // Снапим начало разбиения к целым клеткам сетки D&D
    const startX = Math.floor(b.minX);
    const startY = Math.floor(b.minY);
    const spanW = Math.ceil(b.maxX) - startX;
    const spanH = Math.ceil(b.maxY) - startY;

    const cells: { x: number; y: number; w: number; h: number }[] = [];
    splitBlockIntoRects(startX, startY, spanW, spanH, minS, maxS, gap, rng, cells);

    for (const cell of cells) {
      if (!rng.chance(config.buildingDensity)) continue;

      const cellCenter: Vec2 = { x: cell.x + cell.w * 0.5, y: cell.y + cell.h * 0.5 };
      const roadInfo = findNearestRoadInfo(cellCenter, roads, plazas);
      const snappedRoadAngle = normalizeHouseAngle(roadInfo.angle);

      // Выбираем Метод А (ортогональный + скошенный фасад) или Метод Б (целиком повёрнутый дом)
      const useMethodB =
        config.rotatedHouseRatio > 0 &&
        Math.abs(snappedRoadAngle) > 0.08 &&
        rng.chance(config.rotatedHouseRatio);

      let candidateFootprints: Polygon[] = [];
      let rotation = 0;

      if (useMethodB) {
        // Метод Б: строим повёрнутый прямоугольник вдоль касательной к дороге,
        // затем обрезаем по кварталу и ограничиваем ячейкой, чтобы не пересекать соседей
        const shrink = 0.86;
        const rw = Math.max(minS * 0.78, cell.w * shrink);
        const rh = Math.max(minS * 0.78, cell.h * shrink);
        const rawRect = rectPoly(
          cellCenter.x - rw * 0.5,
          cellCenter.y - rh * 0.5,
          rw,
          rh
        );
        const rotated = rawRect.map((p) => rotateAround(p, cellCenter, snappedRoadAngle));
        const cellBox = rectPoly(cell.x, cell.y, cell.w, cell.h);
        const inCell = intersectPolys(rotated, cellBox);
        if (inCell.length > 0) {
          candidateFootprints = intersectPolys(inCell[0], block);
          rotation = snappedRoadAngle;
        }
      } else {
        // Метод А: ортогональный прямоугольник или Г-образный дом,
        // чьи грани вдоль кривой дороги/круглой площади автоматически срезаются по контуру квартала!
        const shapePoly = maybeMakeLShape(cell, config.lShapeChance, minS, rng);
        candidateFootprints = intersectPolys(shapePoly, block);
        rotation = 0;
      }

      for (const fp of candidateFootprints) {
        const cleaned = ensurePositiveWinding(cleanPoly(fp, 0.15));
        if (cleaned.length < 3) continue;

        const area = polyArea(cleaned);
        if (area < minArea) continue;

        // Отсеиваем слишком узкие «иголки» и огрызки
        const perim = polyPerimeter(cleaned);
        const compactness = area / Math.max(1, perim);
        if (compactness < 1.15) continue;

        const c = polyCentroid(cleaned);
        const rInfo = findNearestRoadInfo(c, roads, plazas);

        // Определяем тип здания по расположению и площади
        const nearGate = gates.some((g) => dist(c, g.pos) < 16);
        const nearPlaza = rInfo.tier === 'plaza' || plazas.some((p) => dist(c, p.center) < p.radius + 9);
        const nearMain = rInfo.tier === 'main' && rInfo.dist < 5;

        let type: BuildingType = 'house';
        if (nearGate && area > 45 && rng.chance(0.45)) {
          type = 'barracks';
        } else if ((nearPlaza || nearMain) && area > 58 && rng.chance(0.32)) {
          type = 'tavern';
        } else if ((nearPlaza || nearMain) && rng.chance(0.42)) {
          type = 'shop';
        } else if (area > 68 && rng.chance(0.22)) {
          type = 'warehouse';
        }

        const wallStyle: 'stone' | 'timber' =
          type === 'barracks' || type === 'tavern'
            ? 'stone'
            : type === 'warehouse'
              ? rng.chance(0.6)
                ? 'stone'
                : 'timber'
              : rng.chance(0.35)
                ? 'stone'
                : 'timber';

        lots.push({
          footprint: cleaned,
          rotation,
          type,
          wallStyle,
          nearestRoadPoint: rInfo.point,
          nearestRoadDist: rInfo.dist,
        });
      }
    }
  }

  return lots;
}
