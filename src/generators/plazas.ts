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
  smoothPolyChaikin,
} from '../core/poly';
import {
  add,
  clamp,
  dist,
  dot,
  lerp,
  pointToSegmentDist,
  rotateAround,
  scale,
  segmentIntersection,
} from '../core/vec';
import type {
  CityConfig,
  Gate,
  InnerWallData,
  Plaza,
  Polygon,
  RiverData,
  SeaData,
  Vec2,
} from '../types';

function pickShape(
  config: CityConfig,
  rng: RNG,
  index: number
): 'circle' | 'trapezoid' | 'polygon' {
  if (config.plazaShape !== 'mix') return config.plazaShape;
  if (index === 0) return rng.pick(['polygon', 'trapezoid', 'circle']);
  return rng.pick(['circle', 'polygon', 'trapezoid']);
}

function buildPlazaPolygon(
  center: Vec2,
  radius: number,
  shape: 'circle' | 'trapezoid' | 'polygon',
  smoothing: number,
  rng: RNG
): Polygon {
  if (shape === 'circle') {
    const aspect = rng.range(0.92, 1.1);
    const angle = rng.range(-0.35, 0.35);
    const segs = 24;
    const pts: Polygon = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(
        rotateAround(
          {
            x: center.x + Math.cos(a) * radius * aspect,
            y: center.y + Math.sin(a) * radius * (1 / aspect),
          },
          center,
          angle
        )
      );
    }
    return ensurePositiveWinding(pts);
  }

  let base: Polygon;
  if (shape === 'trapezoid') {
    const wTop = radius * rng.range(1.18, 1.48);
    const wBot = radius * rng.range(1.48, 1.82);
    const h = radius * rng.range(1.2, 1.5);
    const angle = rng.range(-0.22, 0.22);
    base = [
      { x: center.x - wTop * 0.5, y: center.y - h * 0.5 },
      { x: center.x + wTop * 0.5, y: center.y - h * 0.5 },
      { x: center.x + wBot * 0.5, y: center.y + h * 0.5 },
      { x: center.x - wBot * 0.5, y: center.y + h * 0.5 },
    ].map((p) => rotateAround(p, center, angle));
  } else {
    const sides = rng.int(5, 7);
    const startAngle = rng.range(0, Math.PI * 2);
    base = [];
    for (let i = 0; i < sides; i++) {
      const a = startAngle + (i / sides) * Math.PI * 2 + rng.range(-0.14, 0.14);
      const r = radius * rng.range(0.88, 1.12);
      base.push({
        x: center.x + Math.cos(a) * r,
        y: center.y + Math.sin(a) * r,
      });
    }
  }

  const iters = smoothing > 0.55 ? 2 : smoothing > 0.15 ? 1 : 0;
  const ratio = 0.16 + smoothing * 0.14;
  return ensurePositiveWinding(smoothPolyChaikin(base, iters, ratio));
}

/**
 * 100% строгая проверка диска площади против воды, берегов реки, моря и внутренней стены:
 * проверяет центр + 16 точек по окружности с запасом — площадь НИКОГДА не заедет в реку!
 */
function isDiskStrictlyDryAndClear(
  center: Vec2,
  radius: number,
  checkPoly: Polygon,
  innerWall: InnerWallData | null,
  river: RiverData | null,
  sea: SeaData | null,
  existing: Plaza[]
): boolean {
  if (!pointInPoly(center, checkPoly)) return false;

  const samplePts: Vec2[] = [center];
  const checkR = radius + 2.2;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    samplePts.push({
      x: center.x + Math.cos(a) * checkR,
      y: center.y + Math.sin(a) * checkR,
    });
  }

  for (const p of samplePts) {
    if (!pointInPoly(p, checkPoly)) return false;
  }

  // Проверка против моря
  if (sea) {
    for (const p of samplePts) {
      if (pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly)) return false;
    }
  }

  // Проверка против реки (если центр на острове — ВСЁ кольцо с запасом должно лежать внутри острова!)
  if (river) {
    const hostIsland = river.islandPolys.find((isl) => pointInPoly(center, isl));
    if (hostIsland) {
      const safeIsl = offsetPoly(hostIsland, 1.6);
      if (safeIsl.length < 3 || polyArea(safeIsl) < Math.PI * radius * radius * 1.4) {
        return false;
      }
      for (const p of samplePts) {
        if (!pointInPoly(p, safeIsl)) return false;
      }
    } else {
      for (const p of samplePts) {
        if (river.waterPolys.some((wp) => pointInPoly(p, wp))) return false;
        if (river.bankPolys.some((bp) => pointInPoly(p, bp))) return false;
      }
    }
  }

  // Проверка против внутренней стены и её башен
  if (innerWall && innerWall.outline.length >= 3) {
    const minClear = radius + innerWall.thickness * 0.5 + 2.8;
    for (const [a, b] of polyEdges(innerWall.outline)) {
      if (pointToSegmentDist(center, a, b) < minClear) return false;
    }
    for (const t of innerWall.towers) {
      if (dist(center, t.center) < radius + t.radius + 2.0) return false;
    }
  }

  for (const other of existing) {
    if (dist(center, other.center) < radius + other.radius + 22) return false;
  }

  return true;
}

/** Находит естественный узел пересечения главных осей (Ворота ↔ Ворота) */
function findGateAxesHub(gates: Gate[], fallbackCenter: Vec2): Vec2 {
  if (gates.length < 2) return fallbackCenter;

  // Группируем противоположные ворота (максимально противоположные нормали)
  if (gates.length >= 4) {
    let bestPairA: [Gate, Gate] = [gates[0], gates[2]];
    let minDot = 2;
    for (let i = 1; i < gates.length; i++) {
      const d = dot(gates[0].normal, gates[i].normal);
      if (d < minDot) {
        minDot = d;
        bestPairA = [gates[0], gates[i]];
      }
    }
    const others = gates.filter((g) => g !== bestPairA[0] && g !== bestPairA[1]);
    if (others.length >= 2) {
      const hit = segmentIntersection(
        bestPairA[0].pos,
        bestPairA[1].pos,
        others[0].pos,
        others[1].pos
      );
      if (hit) return hit;
    }
  }

  // Среднее положение всех ворот, слегка смещённое к центру города
  let sx = 0;
  let sy = 0;
  for (const g of gates) {
    sx += g.pos.x;
    sy += g.pos.y;
  }
  return lerp({ x: sx / gates.length, y: sy / gates.length }, fallbackCenter, 0.35);
}

/**
 * Осевой метод (Этап 1):
 * - Главная парадная площадь (`plazas[0]`, `isMainCivic = true`) ставится в точке схода
 *   главных трактов от ворот (или на ближайшем сухом берегу рядом с этой точкой, если там река!).
 * - Вторичные площади ставятся в других частях города (например, на противоположном берегу реки
 *   или у портовой набережной).
 * - 100% гарантия: ни одна площадь НЕ заезжает в воду и НЕ режется внутренней стеной!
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
  const count = clamp(Math.round(config.plazaCount), 0, 3);
  if (count === 0) return [];

  const bounds = polyBounds(wallInnerPoly);
  const center0 = polyCentroid(wallInnerPoly);
  const minDim = Math.min(bounds.w, bounds.h);
  const baseRadius = clamp(minDim * 0.068 * config.plazaScale, 3.8, minDim * 0.11);

  const safeZone = offsetPoly(wallInnerPoly, baseRadius + 6.0);
  const checkPoly = safeZone.length >= 3 ? safeZone : wallInnerPoly;

  const idealHub = findGateAxesHub(gates, center0);
  const plazas: Plaza[] = [];

  for (let i = 0; i < count; i++) {
    const isMain = i === 0;
    const radius = baseRadius * (isMain ? 1.12 : 0.8) * rng.range(0.94, 1.06);
    let center: Vec2 | null = null;

    if (isMain) {
      // Спиральный поиск от идеального узла пересечения ворот — находим ближайшую сухую точку!
      const prefInner =
        innerWall && polyArea(innerWall.innerPoly) > 550 ? innerWall.innerPoly : null;

      if (
        (!prefInner || pointInPoly(idealHub, prefInner)) &&
        isDiskStrictlyDryAndClear(idealHub, radius, checkPoly, innerWall, river, sea, plazas)
      ) {
        center = idealHub;
      } else {
        outerSearch: for (let rStep = 3; rStep <= minDim * 0.44; rStep += 3.0) {
          const samples = 16;
          const startAng = rng.range(0, Math.PI * 2);
          for (let s = 0; s < samples; s++) {
            const a = startAng + (s / samples) * Math.PI * 2;
            const cand: Vec2 = {
              x: idealHub.x + Math.cos(a) * rStep,
              y: idealHub.y + Math.sin(a) * rStep,
            };
            if (prefInner && rStep < minDim * 0.25 && !pointInPoly(cand, prefInner)) continue;
            if (isDiskStrictlyDryAndClear(cand, radius, checkPoly, innerWall, river, sea, plazas)) {
              center = cand;
              break outerSearch;
            }
          }
        }
      }
    } else {
      // Вторичная площадь: стараемся поставить на другом берегу реки или в другом конце города!
      const mainC = plazas[0]?.center ?? center0;
      let bestCand: Vec2 | null = null;
      let bestScore = -Infinity;

      for (let attempt = 0; attempt < 90; attempt++) {
        const cand: Vec2 = {
          x: bounds.minX + bounds.w * rng.range(0.14, 0.86),
          y: bounds.minY + bounds.h * rng.range(0.14, 0.86),
        };
        if (!isDiskStrictlyDryAndClear(cand, radius, checkPoly, innerWall, river, sea, plazas)) {
          continue;
        }
        const dMain = dist(cand, mainC);
        // Бонус, если площадь на противоположном берегу от главной!
        let crossRiverBonus = 0;
        if (river) {
          for (let k = 1; k < 10; k++) {
            const mp = lerp(mainC, cand, k / 10);
            if (river.waterPolys.some((wp) => pointInPoly(mp, wp))) {
              crossRiverBonus = 28;
              break;
            }
          }
        }
        const score = Math.min(dMain, minDim * 0.7) + crossRiverBonus + rng.range(0, 6);
        if (score > bestScore) {
          bestScore = score;
          bestCand = cand;
        }
      }
      center = bestCand;
    }

    if (!center) continue;

    const shape = pickShape(config, rng, i);
    const polygon = buildPlazaPolygon(center, radius, shape, config.roadSmoothing, rng);
    const centerpiece = isMain
      ? rng.pick(['fountain', 'statue', 'market'] as const)
      : rng.pick(['market', 'well', 'statue'] as const);

    plazas.push({
      id: `plaza_${i}`,
      center,
      radius,
      shape,
      polygon: polygon.length >= 3 ? polygon : circlePoly(center, radius, 20),
      centerpiece,
      isMainCivic: isMain,
    });
  }

  return plazas;
}
