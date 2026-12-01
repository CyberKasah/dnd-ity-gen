import { RNG } from '../core/rng';
import {
  circlePoly,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  smoothPolyChaikin,
} from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import { clamp, dist, rotateAround } from '../core/vec';
import type { CitadelData, CityConfig, Plaza, Polygon, RiverData, Vec2 } from '../types';

function pickShape(
  config: CityConfig,
  rng: RNG,
  index: number
): 'circle' | 'trapezoid' | 'polygon' {
  if (config.plazaShape !== 'mix') return config.plazaShape;
  if (index === 0) return rng.pick(['circle', 'polygon', 'trapezoid']);
  return rng.pick(['polygon', 'circle', 'trapezoid']);
}

function buildPlazaPolygon(
  center: Vec2,
  radius: number,
  shape: 'circle' | 'trapezoid' | 'polygon',
  smoothing: number,
  rng: RNG
): Polygon {
  if (shape === 'circle') {
    const aspect = rng.range(0.9, 1.12);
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
    const wTop = radius * rng.range(1.15, 1.48);
    const wBot = radius * rng.range(1.48, 1.82);
    const h = radius * rng.range(1.2, 1.5);
    const angle = rng.range(-0.28, 0.28);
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
      const a = startAngle + (i / sides) * Math.PI * 2 + rng.range(-0.15, 0.15);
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

function minDistToRiverEdge(pt: Vec2, river: RiverData, defaultW: number): number {
  let best = Infinity;
  for (const br of river.branches) {
    const hit = nearestOnPolyline(pt, br.centerline);
    const localW = br.widths.length > 0 ? Math.max(...br.widths) : defaultW;
    const d = hit.dist - localW * 0.5;
    if (d < best) best = d;
  }
  return best;
}

export function generatePlazas(
  config: CityConfig,
  wallInnerPoly: Polygon,
  river: RiverData | null,
  citadel: CitadelData | null,
  rng: RNG
): Plaza[] {
  const count = clamp(Math.round(config.plazaCount), 0, 3);
  if (count === 0) return [];

  const bounds = polyBounds(wallInnerPoly);
  const center0 = polyCentroid(wallInnerPoly);
  const minDim = Math.min(bounds.w, bounds.h);
  const baseRadius = clamp(minDim * 0.082 * config.plazaScale, 3.2, minDim * 0.125);

  const safeZone = offsetPoly(wallInnerPoly, baseRadius + 7.2);
  const checkPoly = safeZone.length >= 3 ? safeZone : wallInnerPoly;
  const citadelGuard = citadel ? offsetPoly(citadel.outerPoly, -(baseRadius + 4.2)) : [];

  const isClear = (pt: Vec2, radius: number, existing: Plaza[], allowIsland = false): boolean => {
    if (!pointInPoly(pt, checkPoly)) return false;
    if (citadelGuard.length >= 3 && pointInPoly(pt, citadelGuard)) return false;
    if (river) {
      if (river.waterPolys.some((wp) => pointInPoly(pt, wp))) return false;
      const clearance = allowIsland ? radius + 1.8 : radius + 3.0;
      if (minDistToRiverEdge(pt, river, config.riverWidth) < clearance) return false;
    }
    for (const other of existing) {
      if (dist(pt, other.center) < radius + other.radius + 14) return false;
    }
    return true;
  };

  const plazas: Plaza[] = [];

  for (let i = 0; i < count; i++) {
    const radius = baseRadius * (i === 0 ? 1.0 : 0.78) * rng.range(0.92, 1.06);
    let center: Vec2 | null = null;

    // Если есть крупный речной остров — первую площадь можно красиво поставить на острове (как Сите)
    if (i === 0 && river && river.islandPolys.length > 0) {
      const mainIsl = river.islandPolys[0];
      if (polyArea(mainIsl) > 130) {
        const ic = polyCentroid(mainIsl);
        const islRad = Math.min(radius * 0.85, 4.2);
        if (isClear(ic, islRad, plazas, true)) {
          center = ic;
        }
      }
    }

    if (!center && i === 0) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const spread = attempt < 15 ? 0.16 : 0.32;
        const cand: Vec2 = {
          x: center0.x + rng.range(-bounds.w * spread, bounds.w * spread),
          y: center0.y + rng.range(-bounds.h * spread, bounds.h * spread),
        };
        if (isClear(cand, radius, plazas)) {
          center = cand;
          break;
        }
      }
    }

    if (!center) {
      for (let attempt = 0; attempt < 80; attempt++) {
        const cand: Vec2 = {
          x: bounds.minX + bounds.w * rng.range(0.16, 0.84),
          y: bounds.minY + bounds.h * rng.range(0.16, 0.84),
        };
        if (isClear(cand, radius, plazas)) {
          center = cand;
          break;
        }
      }
    }

    if (!center) continue;

    const shape = pickShape(config, rng, i);
    const polygon = buildPlazaPolygon(center, radius, shape, config.roadSmoothing, rng);
    const centerpiece =
      i === 0
        ? rng.pick(['fountain', 'statue', 'market'] as const)
        : rng.pick(['well', 'market', 'statue'] as const);

    plazas.push({
      id: `plaza_${i}`,
      center,
      radius,
      shape,
      polygon: polygon.length >= 3 ? polygon : circlePoly(center, radius, 20),
      centerpiece,
    });
  }

  return plazas;
}
