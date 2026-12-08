import type { Polygon, Vec2 } from '../types';
import { add, dist, lerp, norm, perp, scale, sub } from './vec';

/**
 * Превращает контрольные точки в плавную кривую Catmull-Rom.
 */
export function sampleCatmullRom(
  controlPoints: Vec2[],
  samplesPerSegment = 14
): Vec2[] {
  if (controlPoints.length < 2) return controlPoints.slice();
  if (controlPoints.length === 2) {
    const out: Vec2[] = [];
    for (let i = 0; i <= samplesPerSegment; i++) {
      out.push(lerp(controlPoints[0], controlPoints[1], i / samplesPerSegment));
    }
    return out;
  }

  const pts = [
    sub(scale(controlPoints[0], 2), controlPoints[1]),
    ...controlPoints,
    sub(
      scale(controlPoints[controlPoints.length - 1], 2),
      controlPoints[controlPoints.length - 2]
    ),
  ];

  const out: Vec2[] = [];
  for (let i = 1; i < pts.length - 2; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2];

    const steps = i === pts.length - 3 ? samplesPerSegment : samplesPerSegment - 1;
    for (let s = 0; s <= steps; s++) {
      const t = s / samplesPerSegment;
      const t2 = t * t;
      const t3 = t2 * t;

      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);

      out.push({ x, y });
    }
  }
  return out;
}

/** Длина ломаной */
export function polylineLength(points: Vec2[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += dist(points[i - 1], points[i]);
  }
  return total;
}

/**
 * Пересэмплирует кривую с равномерным шагом step (в клетках),
 * чтобы брусчатка и дома раскладывались ровно без сжатий на поворотах.
 */
export function resamplePolyline(points: Vec2[], step = 1.0): Vec2[] {
  if (points.length < 2) return points.slice();
  const out: Vec2[] = [points[0]];
  let accum = 0;

  for (let i = 1; i < points.length; i++) {
    let prev = points[i - 1];
    const curr = points[i];
    let segLen = dist(prev, curr);

    while (accum + segLen >= step && segLen > 1e-6) {
      const remain = step - accum;
      const t = remain / segLen;
      const nextPt = lerp(prev, curr, t);
      out.push(nextPt);
      prev = nextPt;
      segLen = dist(prev, curr);
      accum = 0;
    }
    accum += segLen;
  }

  const last = points[points.length - 1];
  if (dist(out[out.length - 1], last) > step * 0.25) {
    out.push(last);
  }
  return out;
}

/**
 * Превращает осевую линию дороги в замкнутый полигон полосы шириной halfWidth * 2.
 */
export function polylineToRibbon(points: Vec2[], halfWidth: number): Polygon {
  if (points.length < 2) return [];

  // Вычисляем касательные и сглаженные нормали с защитой от обратного перехлёста на вогнутой стороне поворота
  const tangents: Vec2[] = [];
  const rawNormals: Vec2[] = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const t = norm(sub(next, prev));
    tangents.push(t);
    rawNormals.push(perp(t));
  }

  const left: Vec2[] = [];
  const right: Vec2[] = [];

  for (let i = 0; i < points.length; i++) {
    let n = rawNormals[i];
    if (i > 0 && i < points.length - 1) {
      const prevN = rawNormals[i - 1];
      const nextN = rawNormals[i + 1];
      const sx = prevN.x * 0.16 + n.x * 0.68 + nextN.x * 0.16;
      const sy = prevN.y * 0.16 + n.y * 0.68 + nextN.y * 0.16;
      const l = Math.hypot(sx, sy);
      if (l > 1e-6) n = { x: sx / l, y: sy / l };
    }

    const pL = add(points[i], scale(n, halfWidth));
    const pR = add(points[i], scale(n, -halfWidth));

    // На вогнутой стороне крутого изгиба предотвращаем обратный залом (который даёт V-дырку при булевом union!)
    if (left.length > 0) {
      const prevL = left[left.length - 1];
      const stepL = sub(pL, prevL);
      if (stepL.x * tangents[i].x + stepL.y * tangents[i].y < -0.02) {
        left[left.length - 1] = { x: (prevL.x + pL.x) * 0.5, y: (prevL.y + pL.y) * 0.5 };
      } else {
        left.push(pL);
      }
    } else {
      left.push(pL);
    }

    if (right.length > 0) {
      const prevR = right[right.length - 1];
      const stepR = sub(pR, prevR);
      if (stepR.x * tangents[i].x + stepR.y * tangents[i].y < -0.02) {
        right[right.length - 1] = { x: (prevR.x + pR.x) * 0.5, y: (prevR.y + pR.y) * 0.5 };
      } else {
        right.push(pR);
      }
    } else {
      right.push(pR);
    }
  }

  return [...left, ...right.reverse()];
}

/** Возвращает ближайшую точку на ломаной, дистанцию и касательную */
export function nearestOnPolyline(
  p: Vec2,
  points: Vec2[]
): { point: Vec2; dist: number; tangent: Vec2 } {
  let bestDist = Infinity;
  let bestPt = points[0];
  let bestTan: Vec2 = { x: 1, y: 0 };

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const ab = sub(b, a);
    const l2 = ab.x * ab.x + ab.y * ab.y;
    const t =
      l2 > 1e-9
        ? Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / l2))
        : 0;
    const proj = { x: a.x + ab.x * t, y: a.y + ab.y * t };
    const d = dist(p, proj);
    if (d < bestDist) {
      bestDist = d;
      bestPt = proj;
      bestTan = norm(ab);
    }
  }

  return { point: bestPt, dist: bestDist, tangent: bestTan };
}
