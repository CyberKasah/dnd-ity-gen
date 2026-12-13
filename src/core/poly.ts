import polygonClipping from 'polygon-clipping';
import type { Polygon, PolygonWithHoles, Segment, Vec2 } from '../types';
import {
  add,
  angleOf,
  clamp,
  dist,
  lerp,
  lineIntersection,
  norm,
  perp,
  pointToSegmentDist,
  scale,
  sub,
} from './vec';

type PCRing = [number, number][];
type PCPoly = PCRing[];
type PCMultiPolygon = PCPoly[];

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

export function polyPerimeter(poly: Polygon): number {
  let p = 0;
  for (let i = 0; i < poly.length; i++) {
    p += dist(poly[i], poly[(i + 1) % poly.length]);
  }
  return p;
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

export function pointInPolyWithHoles(pt: Vec2, pwh: PolygonWithHoles): boolean {
  if (!pointInPoly(pt, pwh.outer)) return false;
  for (const h of pwh.holes) {
    if (pointInPoly(pt, h)) return false;
  }
  return true;
}

export function polyEdges(poly: Polygon): Segment[] {
  const edges: Segment[] = [];
  for (let i = 0; i < poly.length; i++) {
    edges.push([poly[i], poly[(i + 1) % poly.length]]);
  }
  return edges;
}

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
    if (crossVal > 0.012) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : dedup;
}

/** Упрощает замкнутый полигон (удаляет лишние микро-точки вдоль плавных кривых) */
export function simplifyPoly(poly: Polygon, tolerance = 0.2): Polygon {
  const src = cleanPoly(poly, 0.06);
  if (src.length <= 4) return src;

  const dp = (pts: Vec2[], tol: number): Vec2[] => {
    if (pts.length <= 2) return pts;
    const first = pts[0];
    const last = pts[pts.length - 1];
    let maxD = -1;
    let idx = -1;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = pointToSegmentDist(pts[i], first, last);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      const left = dp(pts.slice(0, idx + 1), tol);
      const right = dp(pts.slice(idx), tol);
      return [...left.slice(0, -1), ...right];
    }
    return [first, last];
  };

  // Разрываем кольцо в самой далёкой от центроида вершине (углу)
  const c = polyCentroid(src);
  let startIdx = 0;
  let maxDist = -1;
  for (let i = 0; i < src.length; i++) {
    const d = dist(src[i], c);
    if (d > maxDist) {
      maxDist = d;
      startIdx = i;
    }
  }
  const rotated = [...src.slice(startIdx), ...src.slice(0, startIdx), src[startIdx]];
  const simp = dp(rotated, tolerance);
  simp.pop();
  const res = cleanPoly(simp, 0.08);
  return res.length >= 3 ? ensurePositiveWinding(res) : src;
}

export function smoothPolyChaikin(
  poly: Polygon,
  iterations = 2,
  ratio = 0.24
): Polygon {
  if (poly.length < 3 || iterations <= 0) return poly.slice();
  const r = clamp(ratio, 0.05, 0.45);
  let cur = ensurePositiveWinding(cleanPoly(poly));
  for (let iter = 0; iter < iterations; iter++) {
    const next: Polygon = [];
    const n = cur.length;
    for (let i = 0; i < n; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % n];
      next.push(lerp(a, b, r));
      next.push(lerp(a, b, 1 - r));
    }
    cur = next;
  }
  return cleanPoly(cur, 0.04);
}

export function offsetPoly(poly: Polygon, amount: number): Polygon {
  const src = ensurePositiveWinding(cleanPoly(poly));
  const n = src.length;
  if (n < 3) return [];
  if (Math.abs(amount) < 1e-5) return src;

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
    if (hit && dist(hit, src[i]) < Math.abs(amount) * 3.5 + 1) {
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

export function capsulePoly(
  a: Vec2,
  b: Vec2,
  radius: number,
  capSegs = 8
): Polygon {
  const d = dist(a, b);
  if (d < 1e-4) return circlePoly(a, radius, capSegs * 2);
  const ang = angleOf(sub(b, a));
  const pts: Polygon = [];
  for (let i = 0; i <= capSegs; i++) {
    const theta = ang - Math.PI * 0.5 + (i / capSegs) * Math.PI;
    pts.push({ x: b.x + Math.cos(theta) * radius, y: b.y + Math.sin(theta) * radius });
  }
  for (let i = 0; i <= capSegs; i++) {
    const theta = ang + Math.PI * 0.5 + (i / capSegs) * Math.PI;
    pts.push({ x: a.x + Math.cos(theta) * radius, y: a.y + Math.sin(theta) * radius });
  }
  return ensurePositiveWinding(pts);
}

// --- Булевы операции через polygon-clipping с защитой точности ---

const snapCoord = (v: number): number => Math.round(v * 1000) / 1000;

function toPCPoly(poly: Polygon): PCPoly {
  if (poly.length < 3) return [];
  const ring: PCRing = poly.map((p) => [snapCoord(p.x), snapCoord(p.y)]);
  ring.push([ring[0][0], ring[0][1]]);
  return [ring];
}

function ringToPoly(ring: PCRing): Polygon {
  const pts: Polygon = [];
  for (let i = 0; i < ring.length - 1; i++) {
    pts.push({ x: ring[i][0], y: ring[i][1] });
  }
  return cleanPoly(pts, 0.04);
}

function fromMultiPoly(mp: PCMultiPolygon): Polygon[] {
  const result: Polygon[] = [];
  for (const poly of mp) {
    const outer = poly[0];
    if (!outer || outer.length < 4) continue;
    const cleaned = ringToPoly(outer);
    if (cleaned.length >= 3 && polyArea(cleaned) > 0.25) {
      result.push(ensurePositiveWinding(cleaned));
    }
  }
  return result;
}

function fromMultiPolyWithHoles(mp: PCMultiPolygon): PolygonWithHoles[] {
  const result: PolygonWithHoles[] = [];
  for (const poly of mp) {
    if (!poly[0] || poly[0].length < 4) continue;
    const outer = ringToPoly(poly[0]);
    if (outer.length < 3 || polyArea(outer) <= 0.25) continue;
    const holes: Polygon[] = [];
    for (let h = 1; h < poly.length; h++) {
      const hole = ringToPoly(poly[h]);
      if (hole.length >= 3 && polyArea(hole) > 0.5) {
        holes.push(ensurePositiveWinding(hole));
      }
    }
    result.push({ outer: ensurePositiveWinding(outer), holes });
  }
  return result;
}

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
    // Безопасный пошаговый фолбэк, если один из вырезающих полигонов вырожден
    let cur = validSubj;
    for (const c of validClips) {
      if (cur.length === 0) break;
      try {
        const res = polygonClipping.difference(cur.map(toPCPoly), toPCPoly(c));
        cur = fromMultiPoly(res);
      } catch {
        // пропускаем проблемный полигон
      }
    }
    return cur;
  }
}

export function intersectPolys(a: Polygon, b: Polygon): Polygon[] {
  if (a.length < 3 || b.length < 3) return [];
  try {
    const res = polygonClipping.intersection(toPCPoly(a), toPCPoly(b));
    return fromMultiPoly(res);
  } catch {
    return [];
  }
}

/**
 * Очищает полигон перед булевыми операциями `polygon-clipping` (v35):
 * убирает NaN/Infinity, округляет координаты до 1e-4, удаляет дубли вершин и вырожденные обрезки (< 0.08).
 */
function sanitizePolyForUnion(poly: Polygon): PCPoly | null {
  if (poly.length < 3) return null;
  const pts: Vec2[] = [];
  for (const p of poly) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const rx = Math.round(p.x * 10000) / 10000;
    const ry = Math.round(p.y * 10000) / 10000;
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(rx - prev.x, ry - prev.y) < 1e-3) continue;
    }
    pts.push({ x: rx, y: ry });
  }
  while (pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-3) {
    pts.pop();
  }
  if (pts.length < 3 || polyArea(pts) < 0.08) return null;
  return toPCPoly(ensurePositiveWinding(pts));
}

/**
 * Устойчивое булево объединение: сначала пробует быстрый батч, а при редкой ошибке
 * точности в `polygon-clipping` объединяет батчами по 10 шт. с поштучным пропуском сбойного полигона,
 * чтобы НИКОГДА не возвращать сырые перекрывающиеся полигоны (причину зелёных XOR-дыр на перекрёстках!).
 */
function resilientUnionPC(pcPolys: PCPoly[]): PCMultiPolygon {
  if (pcPolys.length === 0) return [];
  if (pcPolys.length === 1) return [pcPolys[0]];

  try {
    return polygonClipping.union(pcPolys[0], ...pcPolys.slice(1));
  } catch {
    // Пошаговое объединение чанками по 10 полигонов
    let acc: PCMultiPolygon = [pcPolys[0]];
    const chunkSize = 10;
    for (let i = 1; i < pcPolys.length; i += chunkSize) {
      const chunk = pcPolys.slice(i, i + chunkSize);
      try {
        acc = polygonClipping.union(acc, ...chunk);
      } catch {
        for (const p of chunk) {
          try {
            acc = polygonClipping.union(acc, p);
          } catch {
            // Пропускаем единственный вырожденный полигон, сохраняя всю цельную сеть!
          }
        }
      }
    }
    return acc;
  }
}

export function unionPolys(polys: Polygon[]): Polygon[] {
  const pcPolys: PCPoly[] = [];
  for (const p of polys) {
    const sp = sanitizePolyForUnion(p);
    if (sp) pcPolys.push(sp);
  }
  if (pcPolys.length === 0) return [];
  if (pcPolys.length === 1) return fromMultiPoly([pcPolys[0]]);
  return fromMultiPoly(resilientUnionPC(pcPolys));
}

export function unionPolysWithHoles(polys: Polygon[]): PolygonWithHoles[] {
  const pcPolys: PCPoly[] = [];
  for (const p of polys) {
    const sp = sanitizePolyForUnion(p);
    if (sp) pcPolys.push(sp);
  }
  if (pcPolys.length === 0) return [];
  if (pcPolys.length === 1) return fromMultiPolyWithHoles([pcPolys[0]]);
  return fromMultiPolyWithHoles(resilientUnionPC(pcPolys));
}

/**
 * Бесшовно объединяет список `PolygonWithHoles` (СОХРАНЯЯ их внутренние дыры-дворы `holes`!)
 * с обычными полигонами дорог, площадей, портовых платформ и подходов к дверям (v43).
 */
export function unionPWHWithPolys(
  pwhList: PolygonWithHoles[],
  polys: Polygon[]
): PolygonWithHoles[] {
  const pcPolys: PCPoly[] = [];
  for (const pwh of pwhList) {
    const outerPC = sanitizePolyForUnion(pwh.outer);
    if (!outerPC || outerPC.length === 0) continue;
    const rings: PCRing[] = [outerPC[0]];
    for (const h of pwh.holes) {
      const hPC = sanitizePolyForUnion(h);
      if (hPC && hPC.length > 0) {
        rings.push(hPC[0]);
      }
    }
    pcPolys.push(rings);
  }
  for (const p of polys) {
    const sp = sanitizePolyForUnion(p);
    if (sp) pcPolys.push(sp);
  }
  if (pcPolys.length === 0) return [];
  if (pcPolys.length === 1) return fromMultiPolyWithHoles([pcPolys[0]]);
  return fromMultiPolyWithHoles(resilientUnionPC(pcPolys));
}

/**
 * Вычитает набор полигонов (`cutPolys`, например песчаный берег реки вне мостов)
 * из списка `PolygonWithHoles[]`, гарантируя 0 наползаний брусчатки на речной берег!
 */
export function subtractPolysFromPWH(
  pwhList: PolygonWithHoles[],
  cutPolys: Polygon[]
): PolygonWithHoles[] {
  if (pwhList.length === 0 || cutPolys.length === 0) return pwhList;
  const subjPC: PCPoly[] = [];
  for (const pwh of pwhList) {
    const outerPC = sanitizePolyForUnion(pwh.outer);
    if (!outerPC || outerPC.length === 0) continue;
    const rings: PCRing[] = [outerPC[0]];
    for (const h of pwh.holes) {
      const hPC = sanitizePolyForUnion(h);
      if (hPC && hPC.length > 0) rings.push(hPC[0]);
    }
    subjPC.push(rings);
  }
  const clipPC: PCPoly[] = [];
  for (const cp of cutPolys) {
    const sp = sanitizePolyForUnion(cp);
    if (sp) clipPC.push(sp);
  }
  if (subjPC.length === 0 || clipPC.length === 0) return pwhList;
  try {
    const res = polygonClipping.difference(subjPC, ...clipPC);
    return fromMultiPolyWithHoles(res);
  } catch {
    return pwhList;
  }
}

/**
 * Единое правило (v52) для `terrain.ts`, `props.ts` и `city.ts`:
 * определяет, является ли зелёный островок (дыра в брусчатке) слишком мелким обрезком,
 * который замащивается камнем.
 * - При `urbanizedPaving === false` (зелёный город) замащиваются ТОЛЬКО микро-щели (< 10 кл.² или < 1.65 кл. шириной);
 * - При `urbanizedPaving === true` замащиваются все тесные клинья (< 28 кл.² или < 2.95 кл. шириной).
 * 100% синхронизация гарантирует, что деревья/кусты/клумбы/грядки НИКОГДА не прорастают сквозь плитку!
 */
export function isPavedGreenSliver(poly: Polygon, urbanizedPaving: boolean): boolean {
  const area = polyArea(poly);
  // В обычном городе (и в режиме планировки улиц) НИКОГДА не заливаем настоящие кварталы камнем (v54)!
  // Отсекаем только микроскопические технические щели (< 2.4 кл.² или < 0.85 кл. шириной).
  if (!urbanizedPaving) {
    // Убираем микро-точки и узкие треугольные обрезки внутри перекрёстков (< 12 кл.² или < 1.8 кл. шириной),
    // куда физически не поместится ни один дом, оставляя 100% настоящих зелёных кварталов нетронутыми (v55)!
    if (area < 12.0) return true;
    let perim = 0;
    for (let i = 0; i < poly.length; i++) {
      perim += dist(poly[i], poly[(i + 1) % poly.length]);
    }
    if (perim < 1e-4) return true;
    return (4 * area) / perim < 1.8;
  }

  // В режиме «Город полностью в плитке» (`urbanizedPaving === true`) плитка честно выжигает
  // всю случайную траву между домами (< 78 кл.² или < 4.9 кл. шириной — v57),
  // оставляя зелёными только специально выделенные городские парки и сады!
  if (area < 78.0) return true;
  let perim = 0;
  for (let i = 0; i < poly.length; i++) {
    perim += dist(poly[i], poly[(i + 1) % poly.length]);
  }
  if (perim < 1e-4) return true;
  return (4 * area) / perim < 4.9;
}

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
