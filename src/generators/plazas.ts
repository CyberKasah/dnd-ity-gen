import { RNG } from '../core/rng';
import {
  circlePoly,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyBounds,
} from '../core/poly';
import { clamp, dist, rotateAround } from '../core/vec';
import type { CityConfig, Plaza, Polygon, Vec2 } from '../types';

function pickShape(config: CityConfig, rng: RNG, index: number): 'circle' | 'trapezoid' | 'polygon' {
  if (config.plazaShape !== 'mix') return config.plazaShape;
  if (index === 0) return rng.pick(['circle', 'trapezoid', 'polygon']);
  return rng.pick(['trapezoid', 'polygon', 'circle']);
}

function buildPlazaPolygon(
  center: Vec2,
  radius: number,
  shape: 'circle' | 'trapezoid' | 'polygon',
  rng: RNG
): Polygon {
  if (shape === 'circle') {
    const aspect = rng.range(0.88, 1.12);
    const angle = rng.range(-0.3, 0.3);
    const segs = 22;
    const pts: Polygon = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const rJitter = 1 + Math.sin(a * 3) * 0.03;
      const p: Vec2 = {
        x: center.x + Math.cos(a) * radius * aspect * rJitter,
        y: center.y + Math.sin(a) * radius * (1 / aspect) * rJitter,
      };
      pts.push(rotateAround(p, center, angle));
    }
    return ensurePositiveWinding(pts);
  }

  if (shape === 'trapezoid') {
    const wTop = radius * rng.range(1.2, 1.65);
    const wBot = radius * rng.range(1.75, 2.25);
    const h = radius * rng.range(1.3, 1.75);
    const angle = rng.range(-0.35, 0.35);
    const raw: Polygon = [
      { x: center.x - wTop * 0.5, y: center.y - h * 0.5 },
      { x: center.x + wTop * 0.5, y: center.y - h * 0.5 },
      { x: center.x + wBot * 0.5, y: center.y + h * 0.5 },
      { x: center.x - wBot * 0.5, y: center.y + h * 0.5 },
    ];
    return ensurePositiveWinding(raw.map((p) => rotateAround(p, center, angle)));
  }

  // Неправильный выпуклый многоугольник (5–7 углов)
  const sides = rng.int(5, 7);
  const startAngle = rng.range(0, Math.PI * 2);
  const pts: Polygon = [];
  for (let i = 0; i < sides; i++) {
    const a = startAngle + (i / sides) * Math.PI * 2 + rng.range(-0.18, 0.18);
    const r = radius * rng.range(0.84, 1.18);
    pts.push({
      x: center.x + Math.cos(a) * r,
      y: center.y + Math.sin(a) * r,
    });
  }
  return ensurePositiveWinding(pts);
}

export function generatePlazas(
  config: CityConfig,
  wallInnerPoly: Polygon,
  rng: RNG
): Plaza[] {
  const count = clamp(Math.round(config.plazaCount), 0, 3);
  if (count === 0) return [];

  const bounds = polyBounds(wallInnerPoly);
  const minDim = Math.min(bounds.w, bounds.h);
  const baseRadius = clamp(minDim * 0.145 * config.plazaScale, 4.5, minDim * 0.24);

  const safeZone = offsetPoly(wallInnerPoly, baseRadius + 4.5);
  const checkPoly = safeZone.length >= 3 ? safeZone : wallInnerPoly;

  const plazas: Plaza[] = [];

  // Задаём «якорные» зоны под разное число площадей (не только строго по центру!)
  const zones: { xMin: number; xMax: number; yMin: number; yMax: number; scale: number }[] = [];
  const isWide = bounds.w >= bounds.h * 1.2;

  if (count === 1) {
    zones.push({ xMin: 0.36, xMax: 0.64, yMin: 0.36, yMax: 0.64, scale: 1.0 });
  } else if (count === 2) {
    if (isWide) {
      zones.push({ xMin: 0.28, xMax: 0.44, yMin: 0.34, yMax: 0.66, scale: 1.0 });
      zones.push({ xMin: 0.60, xMax: 0.76, yMin: 0.32, yMax: 0.68, scale: 0.8 });
    } else {
      zones.push({ xMin: 0.32, xMax: 0.56, yMin: 0.28, yMax: 0.46, scale: 1.0 });
      zones.push({ xMin: 0.44, xMax: 0.70, yMin: 0.58, yMax: 0.74, scale: 0.8 });
    }
  } else {
    if (isWide) {
      zones.push({ xMin: 0.42, xMax: 0.58, yMin: 0.38, yMax: 0.62, scale: 1.0 });
      zones.push({ xMin: 0.20, xMax: 0.34, yMin: 0.28, yMax: 0.72, scale: 0.75 });
      zones.push({ xMin: 0.66, xMax: 0.80, yMin: 0.28, yMax: 0.72, scale: 0.75 });
    } else {
      zones.push({ xMin: 0.38, xMax: 0.62, yMin: 0.36, yMax: 0.60, scale: 1.0 });
      zones.push({ xMin: 0.22, xMax: 0.42, yMin: 0.22, yMax: 0.42, scale: 0.74 });
      zones.push({ xMin: 0.58, xMax: 0.78, yMin: 0.58, yMax: 0.78, scale: 0.74 });
    }
  }

  for (let i = 0; i < count; i++) {
    const z = zones[i];
    const radius = baseRadius * z.scale * rng.range(0.92, 1.08);
    let center: Vec2 | null = null;

    for (let attempt = 0; attempt < 30; attempt++) {
      const candidate: Vec2 = {
        x: bounds.minX + bounds.w * rng.range(z.xMin, z.xMax),
        y: bounds.minY + bounds.h * rng.range(z.yMin, z.yMax),
      };
      if (!pointInPoly(candidate, checkPoly)) continue;

      let overlaps = false;
      for (const other of plazas) {
        if (dist(candidate, other.center) < radius + other.radius + 7.5) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        center = candidate;
        break;
      }
    }

    if (!center) {
      if (i === 0) {
        center = { x: bounds.minX + bounds.w * 0.5, y: bounds.minY + bounds.h * 0.5 };
      } else {
        continue;
      }
    }

    const shape = pickShape(config, rng, i);
    const polygon = buildPlazaPolygon(center, radius, shape, rng);
    const centerpiece =
      i === 0
        ? rng.pick(['fountain', 'market', 'statue'] as const)
        : rng.pick(['well', 'market', 'none'] as const);

    plazas.push({
      id: `plaza_${i}`,
      center,
      radius,
      shape,
      polygon: polygon.length >= 3 ? polygon : circlePoly(center, radius, 16),
      centerpiece,
    });
  }

  return plazas;
}
