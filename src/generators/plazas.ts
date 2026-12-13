import { RNG } from '../core/rng';
import {
  circlePoly,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
} from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
  lerp,
  pointToSegmentDist,
  rotate,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  CityConfig,
  Gate,
  InnerWallData,
  Plaza,
  Polygon,
  RiverData,
  Road,
  SeaData,
  Vec2,
} from '../types';

function isWetOrUnsafeForPlaza(
  pt: Vec2,
  radius: number,
  wallInnerPoly: Polygon,
  gates: Gate[],
  innerWall: InnerWallData | null,
  river: RiverData | null,
  sea: SeaData | null
): boolean {
  const safeWall = offsetPoly(wallInnerPoly, radius + 3.6);
  const container = safeWall.length >= 3 && polyArea(safeWall) > 120 ? safeWall : wallInnerPoly;
  if (!pointInPoly(pt, container)) return true;

  for (const g of gates) {
    if (dist(pt, g.pos) < radius + 9.0) return true;
  }

  if (innerWall && innerWall.outline.length >= 3) {
    for (const [a, b] of polyEdges(innerWall.outline)) {
      if (pointToSegmentDist(pt, a, b) < radius + 2.8) return true;
    }
  }

  if (sea) {
    if (pointInPoly(pt, sea.waterPoly) || pointInPoly(pt, sea.beachPoly)) return true;
    if (sea.coastLine.length >= 2 && nearestOnPolyline(pt, sea.coastLine).dist < radius + 6.5) {
      return true;
    }
  }

  if (river) {
    // Точная проверка по скалярному полю глубины `depthField` (учитывает устья, заводи и реальную ширину!)
    const df = river.depthField;
    if (df) {
      const gx = clamp(Math.round(pt.x / df.cellSize), 0, df.cols - 1);
      const gy = clamp(Math.round(pt.y / df.cellSize), 0, df.rows - 1);
      const dVal = df.depth[gy * df.cols + gx]; // > 0 вода, < 0 расстояние до суши
      if (dVal > -(radius + 2.8)) return true;
    } else {
      for (const wp of river.waterPolys) {
        if (pointInPoly(pt, wp)) return true;
      }
      for (const bp of river.bankPolys) {
        if (pointInPoly(pt, bp)) return true;
      }
    }
    for (const wf of river.waterfalls ?? []) {
      if (dist(pt, wf.pos) < wf.width * 0.65 + radius + 4.5) return true;
      if (dist(pt, wf.poolCenter) < wf.poolRadius + radius + 2.5) return true;
    }
  }

  return false;
}

function buildPlazaPoly(
  center: Vec2,
  radius: number,
  shape: Plaza['shape'],
  angle: number
): Polygon {
  if (shape === 'circle') {
    return circlePoly(center, radius, 18);
  }
  if (shape === 'trapezoid') {
    const rw = radius * 1.18;
    const rh = radius * 0.92;
    const pts: Vec2[] = [
      { x: -rw * 0.9, y: -rh },
      { x: rw * 0.9, y: -rh },
      { x: rw * 1.08, y: rh },
      { x: -rw * 1.08, y: rh },
    ];
    return ensurePositiveWinding(pts.map((p) => add(center, rotate(p, angle))));
  }
  const pts: Vec2[] = [];
  for (let i = 0; i < 8; i++) {
    const a = angle + (i / 8) * Math.PI * 2 + Math.PI / 8;
    pts.push({
      x: center.x + Math.cos(a) * radius * 1.05,
      y: center.y + Math.sin(a) * radius * 1.05,
    });
  }
  return ensurePositiveWinding(pts);
}

/**
 * ЭТАП 1 ПЛОЩАДЕЙ (v14):
 * Создаёт ТОЛЬКО Главную площадь (1 шт.) на естественном сухом перекрёстке главных трактов.
 * Вторичные площади НЕ ставятся в пустоте до дорог — они рождаются позже в `promoteSecondaryPlazasFromRoads`
 * СТРОГО поверх реальных многолучевых перекрёстков (>= 3 улиц), связанных с Главной площадью!
 */
export function generatePlazas(
  config: CityConfig,
  wallInnerPoly: Polygon,
  gates: Gate[],
  innerWall: InnerWallData | null,
  river: RiverData | null,
  sea: SeaData | null,
  rng: RNG
): Plaza[] {
  if (config.plazaCount <= 0 || wallInnerPoly.length < 3) return [];

  const bounds = polyBounds(wallInnerPoly);
  const cityCenter = polyCentroid(wallInnerPoly);
  const mainRadius = clamp(Math.min(bounds.w, bounds.h) * 0.055, 4.3, 6.2);

  let targetPt = cityCenter;
  if (gates.length >= 4) {
    const sorted = gates
      .slice()
      .sort((a, b) => angleOf(sub(a.pos, cityCenter)) - angleOf(sub(b.pos, cityCenter)));
    const half = Math.floor(sorted.length / 2);
    const inter = segmentIntersection(
      sorted[0].pos,
      sorted[half].pos,
      sorted[1].pos,
      sorted[(1 + half) % sorted.length].pos
    );
    if (inter && pointInPoly(inter, wallInnerPoly)) {
      targetPt = lerp(cityCenter, inter, 0.55);
    }
  } else if (innerWall && innerWall.innerPoly.length >= 3 && polyArea(innerWall.innerPoly) > 400) {
    targetPt = polyCentroid(innerWall.innerPoly);
  }

  let bestPt = targetPt;
  if (isWetOrUnsafeForPlaza(bestPt, mainRadius, wallInnerPoly, gates, innerWall, river, sea)) {
    let found = false;
    for (let rad = 3.0; rad <= Math.max(bounds.w, bounds.h) * 0.44 && !found; rad += 2.6) {
      const steps = Math.max(12, Math.round((2 * Math.PI * rad) / 4.0));
      let bestCand: Vec2 | null = null;
      let bestDist = Infinity;
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const cand: Vec2 = {
          x: targetPt.x + Math.cos(a) * rad,
          y: targetPt.y + Math.sin(a) * rad,
        };
        if (isWetOrUnsafeForPlaza(cand, mainRadius, wallInnerPoly, gates, innerWall, river, sea)) {
          continue;
        }
        const d = dist(cand, targetPt);
        if (d < bestDist) {
          bestDist = d;
          bestCand = cand;
        }
      }
      if (bestCand) {
        bestPt = bestCand;
        found = true;
      }
    }
  }

  const shape: Plaza['shape'] =
    config.layout === 'grid' || config.layout === 'linear'
      ? 'polygon'
      : rng.chance(0.65)
        ? 'circle'
        : 'polygon';
  const poly = buildPlazaPoly(bestPt, mainRadius, shape, 0);

  return [
    {
      id: 'plaza_main',
      center: bestPt,
      radius: mainRadius,
      shape,
      polygon: poly,
      centerpiece: 'fountain',
      isMainCivic: true,
    },
  ];
}

/**
 * ЭТАП 2 ПЛОЩАДЕЙ (v14 — ZERO LOLLIPOPS!):
 * Превращает реальные крупные перекрёстки уже построенной дорожной сети (степень >= 3 улиц!)
 * в компактные вторичные площади, соединённые с Главной площадью по существующему тракту!
 */
export function promoteSecondaryPlazasFromRoads(
  config: CityConfig,
  basePlazas: Plaza[],
  roads: Road[],
  wallInnerPoly: Polygon,
  gates: Gate[],
  innerWall: InnerWallData | null,
  river: RiverData | null,
  sea: SeaData | null,
  rng: RNG
): Plaza[] {
  const desiredTotal = clamp(Math.round(config.plazaCount), 0, 4);
  if (desiredTotal <= basePlazas.length || roads.length === 0) return basePlazas;

  const result: Plaza[] = basePlazas.slice();
  const mainPlaza = result[0] ?? null;
  const mainRadius = mainPlaza?.radius ?? 5.4;
  const secRadius = clamp(mainRadius * 0.66, 3.2, 4.3);

  const stoneRoads = roads.filter((r) => r.tier !== 'dirt' && r.points.length >= 2);
  if (stoneRoads.length < 3) return result;

  // Собираем ВСЕ реальные узлы перекрёстков сети (концы рёбер + геометрические пересечения)
  const rawPts: Vec2[] = [];
  for (const r of stoneRoads) {
    rawPts.push(r.points[0], r.points[r.points.length - 1]);
  }
  for (let i = 0; i < stoneRoads.length; i++) {
    const a = stoneRoads[i].points;
    for (let j = i + 1; j < stoneRoads.length; j++) {
      const b = stoneRoads[j].points;
      for (let ia = 0; ia < a.length - 1; ia++) {
        for (let ib = 0; ib < b.length - 1; ib++) {
          const hit = segmentIntersection(a[ia], a[ia + 1], b[ib], b[ib + 1]);
          if (hit) rawPts.push(hit);
        }
      }
    }
  }

  // Кластеризуем близкие перекрёстки
  const nodes: Vec2[] = [];
  for (const p of rawPts) {
    if (!nodes.some((n) => dist(n, p) < 3.2)) {
      nodes.push(p);
    }
  }

  interface JunctionCand {
    pos: Vec2;
    exitCount: number;
    onMainArtery: boolean;
    acrossRiverFromMain: boolean;
    score: number;
  }

  const candidates: JunctionCand[] = [];
  for (const pos of nodes) {
    if (isWetOrUnsafeForPlaza(pos, secRadius, wallInnerPoly, gates, innerWall, river, sea)) {
      continue;
    }
    if (result.some((pl) => dist(pl.center, pos) < mainRadius + secRadius + 18.0)) continue;

    // Считаем реальные расходящиеся направления улиц на радиусе 3.2..9.5 кл. (минимум 3 ветки под разными углами!)
    const exitAngles: number[] = [];
    let onMainArtery = false;

    for (const r of stoneRoads) {
      const hit = nearestOnPolyline(pos, r.points);
      if (hit.dist > r.width * 0.5 + 1.8) continue;
      if (r.tier === 'main') onMainArtery = true;

      for (const pt of r.points) {
        const d = dist(pt, pos);
        if (d >= 3.0 && d <= 10.0) {
          const ang = angleOf(sub(pt, pos));
          const dup = exitAngles.some(
            (ea) => Math.abs(Math.atan2(Math.sin(ang - ea), Math.cos(ang - ea))) < 0.6
          );
          if (!dup) exitAngles.push(ang);
        }
      }
    }

    // ЖЁСТКОЕ ПРАВИЛО: вторичная площадь бывает ТОЛЬКО на реальном перекрёстке >= 3 улиц!
    if (exitAngles.length < 3) continue;

    let acrossRiverFromMain = false;
    if (river && mainPlaza) {
      for (let k = 1; k < 12; k++) {
        const probe = lerp(mainPlaza.center, pos, k / 12);
        if (river.waterPolys.some((wp) => pointInPoly(probe, wp))) {
          acrossRiverFromMain = true;
          break;
        }
      }
    }

    const dMain = mainPlaza ? dist(pos, mainPlaza.center) : 38;
    const idealDistPenalty = Math.abs(dMain - 42) * 0.25;
    const score =
      exitAngles.length * 16 +
      (onMainArtery ? 34 : 0) +
      (acrossRiverFromMain ? 24 : 0) -
      idealDistPenalty;

    candidates.push({
      pos,
      exitCount: exitAngles.length,
      onMainArtery,
      acrossRiverFromMain,
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  const centerpieces: Plaza['centerpiece'][] = ['execution', 'herald', 'market', 'statue', 'well'];
  for (const cand of candidates) {
    if (result.length >= desiredTotal) break;
    if (result.some((pl) => dist(pl.center, cand.pos) < secRadius * 2 + 22.0)) continue;

    const shape: Plaza['shape'] =
      config.layout === 'grid' || config.layout === 'linear'
        ? 'polygon'
        : rng.chance(0.55)
          ? 'circle'
          : 'polygon';
    const poly = buildPlazaPoly(cand.pos, secRadius, shape, 0);

    result.push({
      id: `plaza_sec_${result.length}`,
      center: cand.pos,
      radius: secRadius,
      shape,
      polygon: poly,
      centerpiece: centerpieces[(result.length - 1) % centerpieces.length],
      isMainCivic: false,
    });
  }

  return result;
}
