import { createNoise2D } from 'simplex-noise';
import { RNG } from '../core/rng';
import { pointInPoly, polyBounds } from '../core/poly';
import { clamp, dist } from '../core/vec';
import type { CityConfig, HeightMapData, Polygon, Vec2 } from '../types';

/**
 * Этап 1 гибридного пайплайна: генерация карты высот (Симплекс-шум + возвышенность под цитадель/собор).
 * Используется A*-агентами (Desire Paths) для учёта уклонов местности и серпантинов,
 * а также для размещения замка на высоком месте.
 */
export function generateHeightMap(config: CityConfig, rng: RNG): HeightMapData {
  const cellSize = 2.0;
  const cols = Math.max(10, Math.ceil(config.gridWidth / cellSize) + 1);
  const rows = Math.max(10, Math.ceil(config.gridHeight / cellSize) + 1);
  const values = new Array<number>(cols * rows).fill(0.35);

  const noise = createNoise2D(() => rng.next());
  const W = config.gridWidth;
  const H = config.gridHeight;

  // Главный холм города (историческое ядро — замок/детинец)
  const hillCenter: Vec2 = {
    x: W * rng.range(0.28, 0.72),
    y: H * rng.range(0.30, 0.70),
  };
  const hillRadius = Math.min(W, H) * 0.34;
  const strength = clamp(config.hillStrength, 0, 1);

  // Дополнительный вторичный холмик для рельефа
  const hill2: Vec2 = {
    x: W * (hillCenter.x > W * 0.5 ? rng.range(0.18, 0.36) : rng.range(0.64, 0.82)),
    y: H * rng.range(0.22, 0.78),
  };

  let minV = Infinity;
  let maxV = -Infinity;

  for (let r = 0; r < rows; r++) {
    const wy = r * cellSize;
    for (let c = 0; c < cols; c++) {
      const wx = c * cellSize;
      const n1 = noise(wx * 0.018, wy * 0.018) * 0.5 + 0.5;
      const n2 = noise(wx * 0.048 + 31.7, wy * 0.048 - 14.3) * 0.5 + 0.5;

      const d1 = dist({ x: wx, y: wy }, hillCenter) / hillRadius;
      const bump1 = Math.exp(-d1 * d1 * 1.65) * 0.62;

      const d2 = dist({ x: wx, y: wy }, hill2) / (hillRadius * 0.75);
      const bump2 = Math.exp(-d2 * d2 * 1.9) * 0.34;

      const raw = (n1 * 0.48 + n2 * 0.18 + bump1 + bump2) * strength + (1 - strength) * 0.35;
      values[r * cols + c] = raw;
      if (raw < minV) minV = raw;
      if (raw > maxV) maxV = raw;
    }
  }

  const span = Math.max(0.001, maxV - minV);
  for (let i = 0; i < values.length; i++) {
    values[i] = clamp(((values[i] - minV) / span) * strength + (1 - strength) * 0.35, 0, 1);
  }

  return { cols, rows, cellSize, values, hillCenter };
}

export function sampleElevation(hm: HeightMapData, pt: Vec2): number {
  const fx = clamp(pt.x / hm.cellSize, 0, hm.cols - 1.001);
  const fy = clamp(pt.y / hm.cellSize, 0, hm.rows - 1.001);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;

  const v00 = hm.values[y0 * hm.cols + x0];
  const v10 = hm.values[y0 * hm.cols + x0 + 1];
  const v01 = hm.values[(y0 + 1) * hm.cols + x0];
  const v11 = hm.values[(y0 + 1) * hm.cols + x0 + 1];

  const top = v00 + (v10 - v00) * tx;
  const bot = v01 + (v11 - v01) * tx;
  return top + (bot - top) * ty;
}

export function sampleSlope(hm: HeightMapData, pt: Vec2): number {
  const eps = hm.cellSize * 0.75;
  const dx =
    sampleElevation(hm, { x: pt.x + eps, y: pt.y }) -
    sampleElevation(hm, { x: pt.x - eps, y: pt.y });
  const dy =
    sampleElevation(hm, { x: pt.x, y: pt.y + eps }) -
    sampleElevation(hm, { x: pt.x, y: pt.y - eps });
  return Math.hypot(dx, dy) / (2 * eps);
}

/** Ищет самую высокую точку внутри заданного полигона (например, для цитадели или собора) */
export function findHighestPointInPoly(hm: HeightMapData, poly: Polygon): Vec2 {
  const b = polyBounds(poly);
  let best: Vec2 = { x: (b.minX + b.maxX) * 0.5, y: (b.minY + b.maxY) * 0.5 };
  let bestH = -1;

  for (let y = b.minY; y <= b.maxY; y += hm.cellSize * 1.5) {
    for (let x = b.minX; x <= b.maxX; x += hm.cellSize * 1.5) {
      const p: Vec2 = { x, y };
      if (!pointInPoly(p, poly)) continue;
      const h = sampleElevation(hm, p);
      if (h > bestH) {
        bestH = h;
        best = p;
      }
    }
  }
  return best;
}
