import polygonClipping from 'polygon-clipping';
import type { Polygon, Segment, Vec2 } from '../types';
import { add, clamp, dist, lineIntersection, norm, perp, scale, sub } from './vec';

type PCRing = [number, number][];
type PCPoly = PCRing[];
type PCMultiPolygon = PCPoly[];

/**
 * Знаковая площадь полигона.
 * В экранных координатах (X вправо, Y вниз) > 0 означает обход по часовой стрелке,
 * при котором внутренняя нормаль ребра a->b равна perp(norm(b - a)) = (-dy, dx).
 */
export function polySignedArea(poly: Polygon): number {
  let area = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

export function polyArea(poly: Polygon): number {
  return Math.abs(polySignedArea(poly));
}

export function ensurePositiveWinding(poly: Polygon): Polygon {
  return polySignedArea(poly) < 0 ? poly.slice().reverse() : poly.slice();
}

export function polyCentroid(poly: Polygon): Vec2 {
  const n = poly.length;
  if (n === 0) return { x: 0, y: 0 };
  let cx = 0;
  let cy = 0;
  let area6 = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const c = a.x * b.y - b.x * a.y;
    area6 += c;
    cx += (a.x + b.x) * c;
    cy += (a.y + b.y) * c;
  }
  if (Math.abs(area6) < 1e-6) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }
  return { x: cx / (3 * area6), y: cy / (3 * area6) };
}

export function polyBounds(poly: Polygon): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  w: number;
  h: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export function pointInPoly(pt: Vec2, poly: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;

    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function polyEdges(poly: Polygon): Segment[] {
  const edges: Segment[] = [];
  for (let i = 0; i < poly.length; i++) {
    edges.push([poly[i], poly[(i + 1) % poly.length]]);
  }
  return edges;
}

/** Убирает слипшиеся и коллинеарные вершины */
export function cleanPoly(poly: Polygon, eps = 0.05): Polygon {
  if (poly.length < 3) return [];
  const dedup: Polygon = [];
  for (const p of poly) {
    const prev = dedup[dedup.length - 1];
    if (!prev || dist(prev, p) > eps) {
      dedup.push(p);
    }
  }
  if (dedup.length >= 2 && dist(dedup[0], dedup[dedup.length - 1]) <= eps) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];

  const out: Polygon = [];
  const n = dedup.length;
  for (let i = 0; i < n; i++) {
    const prev = dedup[(i - 1 + n) % n];
    const curr = dedup[i];
    const next = dedup[(i + 1) % n];
    const v1 = norm(sub(curr, prev));
    const v2 = norm(sub(next, curr));
    const crossVal = Math.abs(v1.x * v2.y - v1.y * v2.x);
    if (crossVal > 0.015) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : dedup;
}

/**
 * Смещает рёбра простого полигона внутрь (amount > 0) или наружу (amount < 0).
 * Используется для отступов городской стены, тротуаров и зазоров между домами.
 */
export function offsetPoly(poly: Polygon, amount: number): Polygon {
  const src = ensurePositiveWinding(cleanPoly(poly));
  const n = src.length;
  if (n < 3) return [];

  const shifted: { p: Vec2; d: Vec2 }[] = [];
  for (let i = 0; i < n; i++) {
    const a = src[i];
    const b = src[(i + 1) % n];
    const d = norm(sub(b, a));
    const inward = perp(d);
    shifted.push({ p: add(a, scale(inward, amount)), d });
  }

  const out: Polygon = [];
  for (let i = 0; i < n; i++) {
    const prev = shifted[(i - 1 + n) % n];
    const curr = shifted[i];
    const hit = lineIntersection(prev.p, prev.d, curr.p, curr.d);
    if (hit && dist(hit, src[i]) < Math.abs(amount) * 4 + 1) {
      out.push(hit);
    } else {
      out.push(curr.p);
    }
  }

  const cleaned = cleanPoly(out);
  if (cleaned.length < 3 || polySignedArea(cleaned) <= 0.1) return [];
  return cleaned;
}

export function rectPoly(x: number, y: number, w: number, h: number): Polygon {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

export function circlePoly(center: Vec2, radius: number, segments = 24): Polygon {
  const pts: Polygon = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({
      x: center.x + Math.cos(a) * radius,
      y: center.y + Math.sin(a) * radius,
    });
  }
  return pts;
}

// --- Конвертация и булевы операции через polygon-clipping ---

function toPCPoly(poly: Polygon): PCPoly {
  if (poly.length < 3) return [];
  const ring: PCRing = poly.map((p) => [p.x, p.y]);
  ring.push([poly[0].x, poly[0].y]);
  return [ring];
}

function fromMultiPoly(mp: PCMultiPolygon): Polygon[] {
  const result: Polygon[] = [];
  for (const poly of mp) {
    const outer = poly[0];
    if (!outer || outer.length < 4) continue;
    const pts: Polygon = [];
    for (let i = 0; i < outer.length - 1; i++) {
      pts.push({ x: outer[i][0], y: outer[i][1] });
    }
    const cleaned = cleanPoly(pts);
    if (cleaned.length >= 3 && polyArea(cleaned) > 0.25) {
      result.push(ensurePositiveWinding(cleaned));
    }
  }
  return result;
}

/** Вычитает из списка полигонов subjects все полигоны clips: subjects \ clips */
export function diffPolys(subjects: Polygon[], clips: Polygon[]): Polygon[] {
  const validSubj = subjects.filter((p) => p.length >= 3);
  if (validSubj.length === 0) return [];
  const validClips = clips.filter((p) => p.length >= 3);
  if (validClips.length === 0) return validSubj;

  try {
    const subjMP: PCMultiPolygon = validSubj.map(toPCPoly);
    const clipMP: PCPoly[] = validClips.map(toPCPoly);
    const res = polygonClipping.difference(subjMP, ...clipMP);
    return fromMultiPoly(res);
  } catch {
    return validSubj;
  }
}

/** Пересечение двух полигонов: a ∩ b */
export function intersectPolys(a: Polygon, b: Polygon): Polygon[] {
  if (a.length < 3 || b.length < 3) return [];
  try {
    const res = polygonClipping.intersection(toPCPoly(a), toPCPoly(b));
    return fromMultiPoly(res);
  } catch {
    return [];
  }
}

/** Объединение массива полигонов */
export function unionPolys(polys: Polygon[]): Polygon[] {
  const valid = polys.filter((p) => p.length >= 3);
  if (valid.length === 0) return [];
  if (valid.length === 1) return valid;
  try {
    const [first, ...rest] = valid.map(toPCPoly);
    const res = polygonClipping.union(first, ...rest);
    return fromMultiPoly(res);
  } catch {
    return valid;
  }
}

/**
 * Сдвигает вершины полигона внутрь границ [pad, w-pad] x [pad, h-pad].
 */
export function clampPolyToBounds(
  poly: Polygon,
  w: number,
  h: number,
  pad = 1
): Polygon {
  return poly.map((p) => ({
    x: clamp(p.x, pad, w - pad),
    y: clamp(p.y, pad, h - pad),
  }));
}
