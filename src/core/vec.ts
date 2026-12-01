import type { Vec2 } from '../types';

export const vec = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });

export const lenSq = (a: Vec2): number => a.x * a.x + a.y * a.y;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const distSq = (a: Vec2, b: Vec2): number => lenSq(sub(a, b));
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;

export const norm = (a: Vec2): Vec2 => {
  const l = Math.hypot(a.x, a.y);
  return l > 1e-9 ? { x: a.x / l, y: a.y / l } : { x: 1, y: 0 };
};

/** Поворот на +90° в экранных координатах (Y вниз) */
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });

export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

export const angleOf = (a: Vec2): number => Math.atan2(a.y, a.x);

export const rotate = (p: Vec2, angle: number): Vec2 => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
};

export const rotateAround = (p: Vec2, origin: Vec2, angle: number): Vec2 =>
  add(rotate(sub(p, origin), angle), origin);

export const clamp = (v: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, v));

export const mid = (a: Vec2, b: Vec2): Vec2 => ({
  x: (a.x + b.x) * 0.5,
  y: (a.y + b.y) * 0.5,
});

/** Ближайшая точка на отрезке AB к точке P */
export function projectPointOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const ab = sub(b, a);
  const l2 = lenSq(ab);
  if (l2 < 1e-9) return a;
  const t = clamp(dot(sub(p, a), ab) / l2, 0, 1);
  return add(a, scale(ab, t));
}

export function pointToSegmentDist(p: Vec2, a: Vec2, b: Vec2): number {
  return dist(p, projectPointOnSegment(p, a, b));
}

/** Пересечение отрезков AB и CD (или null, если не пересекаются) */
export function segmentIntersection(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  d: Vec2
): Vec2 | null {
  const r = sub(b, a);
  const s = sub(d, c);
  const denom = cross(r, s);
  if (Math.abs(denom) < 1e-9) return null;

  const qp = sub(c, a);
  const t = cross(qp, s) / denom;
  const u = cross(qp, r) / denom;

  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return add(a, scale(r, t));
  }
  return null;
}

/** Пересечение бесконечных прямых (точка + направление) */
export function lineIntersection(
  p1: Vec2,
  d1: Vec2,
  p2: Vec2,
  d2: Vec2
): Vec2 | null {
  const denom = cross(d1, d2);
  if (Math.abs(denom) < 1e-8) return null;
  const t = cross(sub(p2, p1), d2) / denom;
  return add(p1, scale(d1, t));
}
