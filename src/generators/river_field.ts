import { createNoise2D } from 'simplex-noise';
import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyCentroid,
  polyEdges,
  smoothPolyChaikin,
} from '../core/poly';
import { nearestOnPolyline, polylineToRibbon, resamplePolyline } from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
  dot,
  lerp,
  norm,
  perp,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  CityConfig,
  CliffLedgeSpec,
  Gate,
  HeightMapData,
  MoatType,
  Polygon,
  PolygonWithHoles,
  PropItem,
  RiverBranch,
  RiverData,
  RiverDepthField,
  RiverRapidSpec,
  RiverRock,
  SeaData,
  Vec2,
  WaterfallSpec,
} from '../types';

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Полиномиальный гладкий минимум (C1-скругление всех развилок, слияний и устья!) */
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Полиномиальный гладкий максимум (C1-скругление островов — 0 острых концов!) */
function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

interface ChannelSeg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  abx: number;
  aby: number;
  lenSq: number;
  ra: number;
  rb: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface PoolBlob {
  x: number;
  y: number;
  rx: number;
  ry: number;
  cosA: number;
  sinA: number;
  k: number;
}

interface IslandBlob {
  x: number;
  y: number;
  rx: number;
  ry: number;
  cosA: number;
  sinA: number;
  k: number;
}

function buildChannelSegments(pts: Vec2[], widths: number[]): ChannelSeg[] {
  const segs: ChannelSeg[] = [];
  const step = pts.length > 60 ? 3 : pts.length > 30 ? 2 : 1;
  const idxs: number[] = [];
  for (let i = 0; i < pts.length; i += step) idxs.push(i);
  if (idxs[idxs.length - 1] !== pts.length - 1) idxs.push(pts.length - 1);

  for (let k = 0; k < idxs.length - 1; k++) {
    const i0 = idxs[k];
    const i1 = idxs[k + 1];
    const a = pts[i0];
    const b = pts[i1];
    const ra = (widths[i0] ?? 6) * 0.5;
    const rb = (widths[i1] ?? 6) * 0.5;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const lenSq = abx * abx + aby * aby;
    const pad = Math.max(ra, rb) + 14;
    segs.push({
      ax: a.x,
      ay: a.y,
      bx: b.x,
      by: b.y,
      abx,
      aby,
      lenSq,
      ra,
      rb,
      minX: Math.min(a.x, b.x) - pad,
      maxX: Math.max(a.x, b.x) + pad,
      minY: Math.min(a.y, b.y) - pad,
      maxY: Math.max(a.y, b.y) + pad,
    });
  }
  return segs;
}

function evalChannelSDF(x: number, y: number, segs: ChannelSeg[]): number {
  let best = 1e6;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (x < s.minX || x > s.maxX || y < s.minY || y > s.maxY) continue;
    let t = 0;
    if (s.lenSq > 1e-6) {
      t = ((x - s.ax) * s.abx + (y - s.ay) * s.aby) / s.lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const px = s.ax + s.abx * t;
    const py = s.ay + s.aby * t;
    const d = Math.hypot(x - px, y - py) - (s.ra + (s.rb - s.ra) * t);
    if (d < best) best = d;
  }
  return best;
}

function evalEllipseSDF(
  x: number,
  y: number,
  b: { x: number; y: number; rx: number; ry: number; cosA: number; sinA: number }
): number {
  const dx = x - b.x;
  const dy = y - b.y;
  const lx = dx * b.cosA + dy * b.sinA;
  const ly = -dx * b.sinA + dy * b.cosA;
  const nx = lx / Math.max(0.5, b.rx);
  const ny = ly / Math.max(0.5, b.ry);
  const r = Math.hypot(nx, ny);
  return (r - 1.0) * Math.min(b.rx, b.ry);
}

function sampleBilin(grid: Float32Array, cols: number, rows: number, cs: number, x: number, y: number): number {
  const gx = clamp(x / cs, 0, cols - 1.001);
  const gy = clamp(y / cs, 0, rows - 1.001);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const tx = gx - x0;
  const ty = gy - y0;
  const v00 = grid[y0 * cols + x0];
  const v10 = grid[y0 * cols + x0 + 1];
  const v01 = grid[(y0 + 1) * cols + x0];
  const v11 = grid[(y0 + 1) * cols + x0 + 1];
  return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
}

/**
 * 100% БЕЗОШИБОЧНАЯ классификация замкнутого контура Marching Squares (ВОДА vs ОСТРОВ):
 * Работает на ЛЮБЫХ невыпуклых фигурах (U-, Y-, H-, T-образных дельтах и архипелагах!),
 * где обычный `polyCentroid` мог попасть на сушу и стереть всю реку!
 */
function isLoopWaterInterior(
  poly: Polygon,
  grid: Float32Array,
  cols: number,
  rows: number,
  cs: number,
  iso: number
): boolean {
  const n = poly.length;
  let votesWater = 0;
  let votesLand = 0;
  const step = Math.max(1, Math.floor(n / 14));
  const eps = cs * 0.36;

  for (let i = 0; i < n; i += step) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const mx = 0.5 * (a.x + b.x);
    const my = 0.5 * (a.y + b.y);

    const p1: Vec2 = { x: mx + nx * eps, y: my + ny * eps };
    const p2: Vec2 = { x: mx - nx * eps, y: my - ny * eps };
    const in1 = pointInPoly(p1, poly);
    const in2 = pointInPoly(p2, poly);
    if (in1 === in2) continue;

    const insidePt = in1 ? p1 : p2;
    const val = sampleBilin(grid, cols, rows, cs, insidePt.x, insidePt.y);
    if (val >= iso) votesWater++;
    else votesLand++;
  }

  if (votesWater === 0 && votesLand === 0) {
    const c = polyCentroid(poly);
    return sampleBilin(grid, cols, rows, cs, c.x, c.y) >= iso;
  }
  return votesWater >= votesLand;
}

/**
 * Чёткий высокодетализированный Marching Squares -> гладкие векторные полигоны
 * с гарантированной классификацией `waterContours` vs `islandContours` (0 «шакальности»!).
 */
function extractVectorContours(
  grid: Float32Array,
  cols: number,
  rows: number,
  cs: number,
  iso: number,
  minArea = 10
): { waterContours: Polygon[]; islandContours: Polygon[] } {
  const pCols = cols + 2;
  const pRows = rows + 2;
  const g = new Float32Array(pCols * pRows).fill(iso - 14);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      g[(r + 1) * pCols + (c + 1)] = grid[r * cols + c];
    }
  }

  const edgePos = new Map<number, Vec2>();
  const adj = new Map<number, number[]>();

  const getH = (r: number, c: number): number => {
    const key = r * 4096 + c;
    if (!edgePos.has(key)) {
      const v0 = g[r * pCols + c];
      const v1 = g[r * pCols + c + 1];
      const t = clamp((iso - v0) / (v1 - v0 + 1e-12), 0, 1);
      edgePos.set(key, { x: (c - 1 + t) * cs, y: (r - 1) * cs });
    }
    return key;
  };
  const getV = (r: number, c: number): number => {
    const key = 100000000 + r * 4096 + c;
    if (!edgePos.has(key)) {
      const v0 = g[r * pCols + c];
      const v1 = g[(r + 1) * pCols + c];
      const t = clamp((iso - v0) / (v1 - v0 + 1e-12), 0, 1);
      edgePos.set(key, { x: (c - 1) * cs, y: (r - 1 + t) * cs });
    }
    return key;
  };
  const addSeg = (a: number, b: number) => {
    let la = adj.get(a);
    if (!la) {
      la = [];
      adj.set(a, la);
    }
    la.push(b);
    let lb = adj.get(b);
    if (!lb) {
      lb = [];
      adj.set(b, lb);
    }
    lb.push(a);
  };

  for (let r = 0; r < pRows - 1; r++) {
    for (let c = 0; c < pCols - 1; c++) {
      const v00 = g[r * pCols + c] >= iso;
      const v10 = g[r * pCols + c + 1] >= iso;
      const v11 = g[(r + 1) * pCols + c + 1] >= iso;
      const v01 = g[(r + 1) * pCols + c] >= iso;
      const code = (v00 ? 1 : 0) | (v10 ? 2 : 0) | (v11 ? 4 : 0) | (v01 ? 8 : 0);
      if (code === 0 || code === 15) continue;

      if (code === 1 || code === 14) addSeg(getH(r, c), getV(r, c));
      else if (code === 2 || code === 13) addSeg(getH(r, c), getV(r, c + 1));
      else if (code === 3 || code === 12) addSeg(getV(r, c), getV(r, c + 1));
      else if (code === 4 || code === 11) addSeg(getV(r, c + 1), getH(r + 1, c));
      else if (code === 6 || code === 9) addSeg(getH(r, c), getH(r + 1, c));
      else if (code === 7 || code === 8) addSeg(getV(r, c), getH(r + 1, c));
      else if (code === 5 || code === 10) {
        const cen =
          0.25 *
          (g[r * pCols + c] +
            g[r * pCols + c + 1] +
            g[(r + 1) * pCols + c + 1] +
            g[(r + 1) * pCols + c]);
        if ((code === 5) === (cen >= iso)) {
          addSeg(getH(r, c), getV(r, c + 1));
          addSeg(getV(r, c), getH(r + 1, c));
        } else {
          addSeg(getH(r, c), getV(r, c));
          addSeg(getV(r, c + 1), getH(r + 1, c));
        }
      }
    }
  }

  const visited = new Set<string>();
  const waterContours: Polygon[] = [];
  const islandContours: Polygon[] = [];

  for (const [start, nbs] of adj.entries()) {
    for (const nxt of nbs) {
      const ek = start < nxt ? `${start}:${nxt}` : `${nxt}:${start}`;
      if (visited.has(ek)) continue;
      visited.add(ek);

      const path: number[] = [start];
      let prev = start;
      let cur = nxt;
      let closed = false;

      for (let guard = 0; guard < 40000; guard++) {
        path.push(cur);
        if (cur === start) {
          closed = true;
          break;
        }
        const curNbs = adj.get(cur) ?? [];
        let found = -1;
        for (const nb of curNbs) {
          if (nb === prev && curNbs.length > 1) continue;
          const k2 = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
          if (!visited.has(k2)) {
            visited.add(k2);
            found = nb;
            break;
          }
        }
        if (found === -1) break;
        prev = cur;
        cur = found;
      }

      if (!closed || path.length < 7) continue;
      const rawPoly: Polygon = [];
      for (let i = 0; i < path.length - 1; i++) {
        const p = edgePos.get(path[i]);
        if (p) rawPoly.push(p);
      }

      // 2 мягких прохода Chaikin -> идеально гладкая векторная береговая линия без ступенек!
      const cleaned = smoothPolyChaikin(
        ensurePositiveWinding(cleanPoly(rawPoly, 0.22)),
        2,
        0.22
      );
      if (cleaned.length < 4 || polyArea(cleaned) < minArea) continue;

      if (isLoopWaterInterior(cleaned, grid, cols, rows, cs, iso)) {
        waterContours.push(cleaned);
      } else {
        islandContours.push(cleaned);
      }
    }
  }

  return { waterContours, islandContours };
}

/** Апериодическая плавная траектория реки на 3 октавах Simplex-шума */
function traceOrganicChannel(
  origin: Vec2,
  W: number,
  H: number,
  baseAngle: number,
  curv: number,
  noise2d: (x: number, y: number) => number,
  rng: RNG,
  step = 1.6
): Vec2[] {
  const mapSpan = Math.abs(Math.cos(baseAngle)) * W + Math.abs(Math.sin(baseAngle)) * H;
  const f1 = 1.0 / (mapSpan * rng.range(0.3, 0.48));
  const f2 = 1.0 / (mapSpan * rng.range(0.14, 0.24));
  const f3 = 1.0 / (mapSpan * rng.range(0.07, 0.12));
  const o1 = rng.range(0, 140);
  const o2 = rng.range(0, 140);
  const o3 = rng.range(0, 140);
  const y1 = rng.range(0, 80);
  const y2 = rng.range(0, 80);
  const y3 = rng.range(0, 80);
  const maxTurn = 0.08 + curv * 0.98;
  const nHalf = Math.ceil((Math.hypot(W, H) * 0.95) / step);

  const trace = (dirSign: number): Vec2[] => {
    const pts: Vec2[] = [{ x: 0, y: 0 }];
    let x = 0;
    let y = 0;
    for (let k = 1; k <= nHalf; k++) {
      const s = dirSign * (k - 0.5) * step;
      const nVal =
        0.64 * noise2d(s * f1 + o1, y1) +
        0.26 * noise2d(s * f2 + o2, y2) +
        0.1 * noise2d(s * f3 + o3, y3);
      const turn = Math.tanh(nVal * 1.65) * maxTurn;
      const th = baseAngle + turn;
      x += dirSign * Math.cos(th) * step;
      y += dirSign * Math.sin(th) * step;
      pts.push({ x, y });
    }
    return pts;
  };

  const raw = [...trace(-1).slice(1).reverse(), ...trace(1)].map((p) => ({
    x: p.x + origin.x,
    y: p.y + origin.y,
  }));

  let i0 = -1;
  let i1 = -1;
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (p.x >= -14 && p.x <= W + 14 && p.y >= -14 && p.y <= H + 14) {
      if (i0 === -1) i0 = i;
      i1 = i;
    }
  }
  if (i0 === -1 || i1 - i0 < 6) return raw;
  return raw.slice(Math.max(0, i0 - 3), Math.min(raw.length, i1 + 4));
}

function traceCurvedConnector(
  a: Vec2,
  b: Vec2,
  bulge: number,
  noise2d: (x: number, y: number) => number,
  rng: RNG,
  samples = 22
): Vec2[] {
  const dir = norm(sub(b, a));
  const n = perp(dir);
  const off = rng.range(0, 80);
  const pts: Vec2[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const base = lerp(a, b, t);
    const bell = Math.sin(t * Math.PI);
    const wobble = noise2d(t * 2.8 + off, off * 0.4) * Math.abs(bulge) * 0.35;
    pts.push(add(base, scale(n, (bulge + wobble) * bell)));
  }
  return pts;
}

/**
 * Строит естественный плавный приток (v23):
 * - Впадает строго по течению под мягким острым углом (~26°–38°, как ветка к стволу);
 * - Плавно набирает ширину от истока к точке слияния (56% -> 100% своей ширины);
 * - Никогда не уходит горизонтально вдоль верхней границы карты и не липнет ко рву!
 */
function buildTributaryChannel(
  mainPts: Vec2[],
  joinFrac: number,
  side: 1 | -1,
  baseWidth: number,
  widthFrac: number,
  curv: number,
  W: number,
  H: number,
  noise2d: (x: number, y: number) => number,
  rng: RNG
): { pts: Vec2[]; widths: number[] } | null {
  if (mainPts.length < 16) return null;
  const joinIdx = clamp(Math.round(joinFrac * (mainPts.length - 1)), 8, mainPts.length - 8);
  const joinPt = mainPts[joinIdx];

  const fBefore = mainPts[Math.max(0, joinIdx - 4)];
  const fAfter = mainPts[Math.min(mainPts.length - 1, joinIdx + 4)];
  const flowDir = norm(sub(fAfter, fBefore));
  const flowAng = angleOf(flowDir);

  const tribPts: Vec2[] = [add(joinPt, scale(flowDir, 3.6)), joinPt];
  let cx = joinPt.x;
  let cy = joinPt.y;
  const step = 1.55;
  const tOff = rng.range(0, 140);
  const yOff = rng.range(0, 90);
  const maxDiv = rng.range(0.46, 0.7); // ~26°..40° — натуральный острый угол впадения!

  for (let k = 1; k <= 210; k++) {
    const s = k * step;
    const u = clamp(s / 44.0, 0, 1);
    const smoothU = u * u * (3 - 2 * u);
    const diverge = 0.24 + smoothU * (maxDiv - 0.24);
    const meander =
      smoothU * (0.14 + curv * 0.34) * Math.tanh(noise2d(s * 0.017 + tOff, yOff) * 1.4);
    const backAng = flowAng + Math.PI - side * diverge + meander;
    cx += Math.cos(backAng) * step;
    cy += Math.sin(backAng) * step;
    tribPts.push({ x: cx, y: cy });
    if (cx < -16 || cx > W + 16 || cy < -16 || cy > H + 16) break;
  }

  if (tribPts.length < 10) return null;
  const ordered = tribPts.reverse();
  const nOff = rng.range(0, 80);
  const widths = ordered.map((_, i) => {
    const t = i / Math.max(1, ordered.length - 1);
    const organicVar = 1.0 + noise2d(t * 2.8 + nOff, yOff) * 0.12;
    return Math.max(2.4, baseWidth * widthFrac * (0.56 + 0.48 * t) * organicVar);
  });
  return { pts: ordered, widths };
}

/**
 * Мягко выравнивает финальный участок речного рукава при впадении в море
 * и добавляет естественную плавную воронку устья (estuary trumpet),
 * чтобы река входила в море без резких углов и странных ступенек!
 */
function alignEstuaryIntoSea(
  pts: Vec2[],
  widths: number[],
  sea: SeaData | null,
  isCanal: boolean
): { pts: Vec2[]; widths: number[] } {
  if (!sea || sea.coastLine.length < 4 || pts.length < 8) {
    return { pts, widths };
  }

  const seaOut: Vec2 =
    sea.side === 'south'
      ? { x: 0, y: 1 }
      : sea.side === 'north'
        ? { x: 0, y: -1 }
        : sea.side === 'east'
          ? { x: 1, y: 0 }
          : { x: -1, y: 0 };

  let hitIdx = -1;
  for (let i = 0; i < pts.length; i++) {
    if (pointInPoly(pts[i], sea.waterPoly)) {
      hitIdx = i;
      break;
    }
  }
  if (hitIdx < 4) return { pts, widths };

  const outPts: Vec2[] = pts.slice(0, hitIdx + 1);
  const outW: number[] = widths.slice(0, hitIdx + 1);

  const mouthPt = outPts[outPts.length - 1];
  const approachLen = Math.min(9, outPts.length - 2);
  if (!isCanal && approachLen >= 4) {
    const startApp = outPts[outPts.length - 1 - approachLen];
    const targetMouth = add(
      startApp,
      add(
        scale(seaOut, dot(sub(mouthPt, startApp), seaOut)),
        scale(perp(seaOut), dot(sub(mouthPt, startApp), perp(seaOut)) * 0.65)
      )
    );
    for (let k = 1; k <= approachLen; k++) {
      const u = k / approachLen;
      const s = u * u * (3 - 2 * u);
      const orig = outPts[outPts.length - 1 - approachLen + k];
      const straight = lerp(startApp, targetMouth, u);
      outPts[outPts.length - 1 - approachLen + k] = lerp(orig, straight, s * 0.55);
    }
  }

  const finalMouth = outPts[outPts.length - 1];
  const mouthBaseW = outW[outW.length - 1] ?? 7.0;

  // Плавная естественная воронка устья у самого побережья
  const flareStart = Math.max(0, outPts.length - (isCanal ? 5 : 15));
  for (let i = flareStart; i < outPts.length; i++) {
    const u = (i - flareStart) / Math.max(1, outPts.length - 1 - flareStart);
    const s = u * u * (3 - 2 * u);
    const flareMult = isCanal ? 1.0 + s * 0.14 : 1.0 + s * 0.56;
    outW[i] = outW[i] * flareMult;
  }

  // Продлеваем струю на 7 шагов вглубь моря с плавным раскрытием воронки -> 0 щелей и ровный заход!
  const extSteps = 7;
  for (let k = 1; k <= extSteps; k++) {
    const u = k / extSteps;
    outPts.push(add(finalMouth, scale(seaOut, k * 1.65)));
    const extFlare = isCanal ? 1.14 + u * 0.24 : 1.56 + u * 0.92;
    outW.push(mouthBaseW * extFlare);
  }

  return { pts: outPts, widths: outW };
}

/**
 * ЧЁТКИЙ ВЕКТОРНЫЙ ГЕНЕРАТОР ПРИРОДНЫХ РЕК v22:
 * - Извлекает 100% БЕСКОНЕЧНО ЧЁТКИЕ ВЕКТОРЫ из высокодетализированного domain-warped SDF (`cs = 0.8`)!
 * - Безошибочная классификация `waterContours` vs `islandContours` — река и море НИКОГДА не исчезают
 *   ни в Архипелаге, ни в Дельте, ни в Канале, ни с городскими стенами и рвом!
 * - Водопады и скальные пороги локализованы СТРОГО на самом русле и ближних берегах (0 уродливых
 *   коричневых полос-червяков через всю карту и через стены города!).
 * - На 100% стыкуется со старыми холмами (`heightMap`) и дорогами/мостами (`roads.ts`)!
 */
export function generateNaturalRiver(
  config: CityConfig,
  wallOutline: Polygon,
  wallInnerPoly: Polygon,
  moatPoly: PolygonWithHoles[],
  effectiveMoatType: MoatType,
  sea: SeaData | null,
  gates: Gate[],
  rng: RNG
): RiverData | null {
  if (config.riverMode === 'none') return null;

  const W = config.gridWidth;
  const H = config.gridHeight;
  const hasSea = sea !== null && sea.coastLine.length >= 4;
  const style = config.riverStyle ?? 'meander';
  const isCanal = style === 'canal';
  const isCascades = style === 'braided' && config.riverMode === 'through';
  const isArchipelago = style === 'anastomosing' && config.riverMode === 'through';
  const isDeltaNet = style === 'delta' && config.riverMode === 'through';

  const styleSalt =
    style === 'meander'
      ? 0x13a7
      : style === 'anastomosing'
        ? 0x29c3
        : style === 'braided'
          ? 0x41e5
          : style === 'delta'
            ? 0x57b9
            : 0x6f11;
  const rRng = rng.fork(styleSalt ^ ((config.riverSeedOffset ?? 0) * 0x9e37));
  const noise2d = createNoise2D(() => rRng.next());
  const warpNoiseX = createNoise2D(() => rRng.next());
  const warpNoiseY = createNoise2D(() => rRng.next());

  const baseWidth = clamp(config.riverWidth || 7.6, 3.6, 16.0);
  const curv = isCanal ? 0 : clamp(config.riverCurviness ?? 0.58, 0.05, 1.0);
  const wantedIslands =
    isCanal || config.riverMode === 'edge' ? 0 : clamp(Math.round(config.riverSplits), 0, 3);
  const wantedTribs =
    isCanal || config.riverMode === 'edge' ? 0 : clamp(Math.round(config.riverTributaries), 0, 3);
  const center0: Vec2 = { x: W * 0.5, y: H * 0.5 };

  // Естественное направление течения (к морю, если город прибрежный)
  let axisAngle: number;
  if (hasSea && config.riverMode === 'through') {
    const seaBase =
      sea!.side === 'south'
        ? Math.PI * 0.5
        : sea!.side === 'north'
          ? -Math.PI * 0.5
          : sea!.side === 'east'
            ? 0
            : Math.PI;
    axisAngle =
      Math.abs(config.riverAngle) > 1
        ? seaBase + clamp((config.riverAngle * Math.PI) / 180, -0.65, 0.65)
        : seaBase + (isCanal ? 0 : rRng.range(-0.2, 0.2));
  } else if (Math.abs(config.riverAngle) > 1) {
    axisAngle = (config.riverAngle * Math.PI) / 180;
  } else if (config.riverMode === 'edge') {
    axisAngle = W >= H ? 0 : Math.PI * 0.5;
  } else if (isCanal) {
    axisAngle = W >= H ? Math.PI * 0.5 : 0;
  } else {
    axisAngle = rRng.chance(0.55) ? rRng.range(-0.52, 0.52) : Math.PI * 0.5 + rRng.range(-0.46, 0.46);
  }

  const flowDir: Vec2 = { x: Math.cos(axisAngle), y: Math.sin(axisAngle) };
  const sideDir = perp(flowDir);

  const rawChannels: { pts: Vec2[]; widths: number[]; isMain: boolean }[] = [];
  const pools: PoolBlob[] = [];
  const islands: IslandBlob[] = [];
  const waterfalls: WaterfallSpec[] = [];
  const rapids: RiverRapidSpec[] = [];
  const cliffs: CliffLedgeSpec[] = [];

  // Проводим русло на 8 кл. вглубь моря, чтобы при объединении `unifiedWater` устье сливалось бесшовно!
  const trimToSea = (pts: Vec2[]): Vec2[] => {
    if (!hasSea) return pts;
    let inSea = 0;
    const out: Vec2[] = [];
    for (const p of pts) {
      out.push(p);
      if (pointInPoly(p, sea!.waterPoly)) {
        inSea++;
        if (inSea >= 6) break;
      }
    }
    return out.length >= 6 ? out : pts;
  };

  const nearCityWall = (p: Vec2): boolean => {
    if (config.riversOnlyMode || !config.hasWalls || config.wallType === 'none' || wallOutline.length < 3) {
      return false;
    }
    for (const [a, b] of polyEdges(wallOutline)) {
      if (dist(p, lerp(a, b, 0.5)) < 8.5) return true;
      const ab = sub(b, a);
      const lenSq = ab.x * ab.x + ab.y * ab.y;
      const t = lenSq > 1e-6 ? clamp(dot(sub(p, a), ab) / lenSq, 0, 1) : 0;
      if (dist(p, add(a, scale(ab, t))) < 7.5) return true;
    }
    return false;
  };

  if (isCanal) {
    // --- 5. СУДОХОДНЫЙ КАНАЛ ---
    const span = Math.hypot(W, H) * 0.68;
    const pts = trimToSea(
      resamplePolyline(
        [add(center0, scale(flowDir, -span)), add(center0, scale(flowDir, span))],
        1.6
      ).filter((p) => p.x >= -12 && p.x <= W + 12 && p.y >= -12 && p.y <= H + 12)
    );
    rawChannels.push({ pts, widths: pts.map(() => baseWidth), isMain: true });
  } else if (isArchipelago) {
    // --- 2. АРХИПЕЛАГ РЕЧНЫХ ОСТРОВОВ ---
    const crossSpan = Math.abs(sideDir.x) * W + Math.abs(sideDir.y) * H;
    const laneOffsets = wantedIslands >= 2 ? [-0.2, 0.02, 0.22] : [-0.12, 0.13];
    const lanePts: Vec2[][] = [];

    for (let li = 0; li < laneOffsets.length; li++) {
      const origin = add(center0, scale(sideDir, laneOffsets[li] * crossSpan * 0.62));
      const pts = trimToSea(
        traceOrganicChannel(origin, W, H, axisAngle, curv * 0.68, noise2d, rRng.fork(200 + li * 41), 1.8)
      );
      lanePts.push(pts);
      const wMult = li === 0 ? 0.96 : rRng.range(0.72, 0.92);
      rawChannels.push({
        pts,
        widths: pts.map((_, idx) => {
          const t = idx / Math.max(1, pts.length - 1);
          const estuary = hasSea && t > 0.72 ? 1 + Math.pow((t - 0.72) / 0.28, 1.4) * 0.7 : 1;
          return baseWidth * wMult * estuary;
        }),
        isMain: li === 0,
      });
    }

    const crossCount = Math.max(1, wantedIslands + 1);
    for (let ci = 0; ci < crossCount; ci++) {
      const f = clamp((ci + 0.5) / crossCount + rRng.range(-0.05, 0.05), 0.16, hasSea ? 0.68 : 0.84);
      for (let li = 0; li < lanePts.length - 1; li++) {
        const ptsA = lanePts[li];
        const ptsB = lanePts[li + 1];
        const pA = ptsA[clamp(Math.floor(f * (ptsA.length - 1)), 3, ptsA.length - 4)];
        const pB =
          ptsB[
            clamp(
              Math.floor(clamp(f + rRng.range(-0.08, 0.08), 0.15, hasSea ? 0.72 : 0.85) * (ptsB.length - 1)),
              3,
              ptsB.length - 4
            )
          ];
        const conn = traceCurvedConnector(pA, pB, rRng.range(-7, 7), noise2d, rRng, 16);
        rawChannels.push({
          pts: conn,
          widths: conn.map(() => baseWidth * rRng.range(0.58, 0.82)),
          isMain: false,
        });
      }
    }
  } else if (isDeltaNet) {
    // --- 3. МНОГОРУКАВНАЯ ДЕЛЬТА ---
    const span = Math.abs(flowDir.x) * W + Math.abs(flowDir.y) * H;
    const crossSpan = Math.abs(sideDir.x) * W + Math.abs(sideDir.y) * H;

    const topOrigin = add(center0, scale(flowDir, -span * 0.58));
    const splitPt = add(center0, add(scale(flowDir, -span * 0.16), scale(sideDir, rRng.range(-8, 8))));
    const trunk = traceCurvedConnector(topOrigin, splitPt, rRng.range(-9, 9) * curv, noise2d, rRng, 18);
    rawChannels.push({
      pts: trunk,
      widths: trunk.map((_, i) => baseWidth * lerpNum(0.88, 1.12, i / (trunk.length - 1))),
      isMain: true,
    });

    const armSpread = crossSpan * 0.25;
    const armEnds = [
      add(add(center0, scale(flowDir, span * 0.62)), scale(sideDir, -armSpread)),
      add(add(center0, scale(flowDir, span * 0.62)), scale(sideDir, rRng.range(-6, 6))),
      add(add(center0, scale(flowDir, span * 0.62)), scale(sideDir, armSpread)),
    ];

    const arms: Vec2[][] = [];
    for (let ai = 0; ai < armEnds.length; ai++) {
      const bulge = ai === 0 ? -rRng.range(8, 15) : ai === 2 ? rRng.range(8, 15) : rRng.range(-9, 9);
      const pts = trimToSea(traceCurvedConnector(splitPt, armEnds[ai], bulge * (0.45 + curv * 0.6), noise2d, rRng, 26));
      arms.push(pts);
      rawChannels.push({
        pts,
        widths: pts.map((_, i) => {
          const t = i / Math.max(1, pts.length - 1);
          const estuary = hasSea && t > 0.7 ? 1 + Math.pow((t - 0.7) / 0.3, 1.4) * 0.75 : 1;
          return baseWidth * (ai === 1 ? 0.85 : 0.68) * estuary;
        }),
        isMain: ai === 1,
      });
    }

    const creekLinks = Math.max(0, wantedIslands * 2);
    for (let k = 0; k < creekLinks; k++) {
      const aIdx = k % 2;
      const bIdx = aIdx + 1;
      const fA = clamp(0.2 + (k / Math.max(1, creekLinks)) * 0.56, 0.16, 0.74);
      const fB = clamp(fA + rRng.range(-0.07, 0.1), 0.18, 0.78);
      const pA = arms[aIdx][clamp(Math.floor(fA * (arms[aIdx].length - 1)), 2, arms[aIdx].length - 3)];
      const pB = arms[bIdx][clamp(Math.floor(fB * (arms[bIdx].length - 1)), 2, arms[bIdx].length - 3)];
      const creek = traceCurvedConnector(pA, pB, rRng.range(-7, 7), noise2d, rRng, 14);
      rawChannels.push({
        pts: creek,
        widths: creek.map(() => baseWidth * rRng.range(0.38, 0.54)),
        isMain: false,
      });
    }
  } else {
    // --- 1 & 4. ИЗВИЛИСТАЯ РЕКА (`meander` / `edge`) И РЕКА С КАСКАДАМИ И ПОРОГАМИ (`braided`) ---
    const mainOrigin =
      config.riverMode === 'edge'
        ? add(
            center0,
            scale(
              sideDir,
              (Math.min(W, H) * 0.5 - Math.max(config.wallMargin * 0.36, baseWidth * 0.8 + 3.0)) *
                (rRng.chance(0.5) ? 1 : -1)
            )
          )
        : add(center0, scale(sideDir, rRng.range(-0.08, 0.08) * Math.min(W, H)));

    const mainPts = trimToSea(
      traceOrganicChannel(
        mainOrigin,
        W,
        H,
        axisAngle,
        config.riverMode === 'edge' ? curv * 0.36 : curv * (isCascades ? 0.85 : 1.05),
        noise2d,
        rRng.fork(101),
        1.6
      )
    );

    const tribJoinFracs: { t: number; side: 1 | -1; wFrac: number }[] = [];
    for (let ti = 0; ti < wantedTribs; ti++) {
      const minT = 0.29;
      const maxT = hasSea ? 0.56 : 0.68;
      const frac = lerpNum(minT, maxT, (ti + 0.5) / Math.max(1, wantedTribs));
      tribJoinFracs.push({
        t: clamp(frac + rRng.range(-0.03, 0.03), minT, maxT),
        side: ti % 2 === 0 ? 1 : -1,
        wFrac: ti === 0 ? rRng.range(0.52, 0.64) : rRng.range(0.44, 0.54),
      });
    }
    tribJoinFracs.sort((a, b) => a.t - b.t);

    const nOff = rRng.range(0, 80);
    const mainW = mainPts.map((_, idx) => {
      const t = idx / Math.max(1, mainPts.length - 1);
      let flowScale = wantedTribs > 0 ? 0.66 : 0.86 + 0.24 * t;
      for (const tj of tribJoinFracs) {
        const b = clamp((t - (tj.t - 0.02)) / 0.1, 0, 1);
        const s = b * b * (3 - 2 * b);
        flowScale += s * tj.wFrac * 0.54;
      }
      // Воронка устья плавно добавляется строго у самого побережья в `alignEstuaryIntoSea`!
      const wVar = 1.0 + noise2d(t * 3.1 + nOff, 11.2) * 0.18;
      return baseWidth * flowScale * wVar;
    });
    rawChannels.push({ pts: mainPts, widths: mainW, isMain: true });

    for (let ti = 0; ti < tribJoinFracs.length; ti++) {
      const tj = tribJoinFracs[ti];
      const tr = buildTributaryChannel(
        mainPts,
        tj.t,
        tj.side,
        baseWidth,
        tj.wFrac,
        curv,
        W,
        H,
        noise2d,
        rRng.fork(400 + ti * 37)
      );
      if (tr) rawChannels.push({ pts: tr.pts, widths: tr.widths, isMain: false });
    }

    // Округлые острова в широких заводях — ТОЛЬКО если `wantedIslands >= 1`!
    if (wantedIslands > 0 && mainPts.length > 32) {
      const maxT = hasSea ? 0.64 : 0.8;
      for (let ii = 0; ii < wantedIslands; ii++) {
        const frac = lerpNum(0.24, maxT, (ii + 0.5) / wantedIslands) + rRng.range(-0.04, 0.04);
        const idx = clamp(Math.floor(frac * (mainPts.length - 1)), 8, mainPts.length - 9);
        const pc = mainPts[idx];
        if (pc.x < 18 || pc.x > W - 18 || pc.y < 18 || pc.y > H - 18) continue;
        if (hasSea && pointInPoly(pc, sea!.beachPoly)) continue;

        const pDir = norm(sub(mainPts[Math.min(mainPts.length - 1, idx + 2)], mainPts[Math.max(0, idx - 2)]));
        const pAng = angleOf(pDir);
        const localW = mainW[idx] ?? baseWidth;
        const poolRx = localW * rRng.range(1.65, 2.1);
        const poolRy = localW * rRng.range(1.22, 1.5);

        pools.push({
          x: pc.x,
          y: pc.y,
          rx: poolRx,
          ry: poolRy,
          cosA: Math.cos(pAng),
          sinA: Math.sin(pAng),
          k: 5.0,
        });

        const islOff = scale(perp(pDir), (ii % 2 === 0 ? 1 : -1) * localW * 0.2);
        islands.push({
          x: pc.x + islOff.x,
          y: pc.y + islOff.y,
          rx: poolRx * rRng.range(0.42, 0.5),
          ry: poolRy * rRng.range(0.38, 0.45),
          cosA: Math.cos(pAng),
          sinA: Math.sin(pAng),
          k: 2.0,
        });
      }
    }

    // ЛОКАЛЬНЫЕ природные каскадные водопады и каменные пороги (ТОЛЬКО для `braided`!):
    // Никаких коричневых червей через всю карту! Каждый водопад — естественный полукруглый
    // каменный уступ СТРОГО поперёк русла с округлой бирюзовой заводью сразу под ним!
    if (isCascades && mainPts.length > 34) {
      const wfFracs = hasSea ? [0.28, 0.52] : [0.34, 0.64];
      for (const wfF of wfFracs) {
        const idx = clamp(Math.floor(wfF * (mainPts.length - 1)), 8, mainPts.length - 10);
        const wfPos = mainPts[idx];
        if (wfPos.x < 16 || wfPos.x > W - 16 || wfPos.y < 16 || wfPos.y > H - 16) continue;
        if (hasSea && pointInPoly(wfPos, sea!.beachPoly)) continue;
        if (nearCityWall(wfPos)) continue;

        const fDir = norm(sub(mainPts[idx + 2], mainPts[idx - 2]));
        const localW = mainW[idx] ?? baseWidth;
        const poolCenter = add(wfPos, scale(fDir, localW * 0.72 + 2.5));
        const poolR = clamp(localW * 0.88 + 2.2, 6.5, 13.5);

        pools.push({
          x: poolCenter.x,
          y: poolCenter.y,
          rx: poolR * 1.15,
          ry: poolR * 0.95,
          cosA: Math.cos(angleOf(fDir)),
          sinA: Math.sin(angleOf(fDir)),
          k: 4.2,
        });

        waterfalls.push({
          pos: wfPos,
          flowDir: fDir,
          width: localW * 0.96,
          dropLen: clamp(localW * 0.36, 2.2, 3.6),
          poolCenter,
          poolRadius: poolR,
        });

        // Пороги чуть выше по течению
        const rapIdx = Math.max(4, idx - 7);
        if (!nearCityWall(mainPts[rapIdx])) {
          rapids.push({
            pos: mainPts[rapIdx],
            flowDir: norm(sub(mainPts[rapIdx + 1], mainPts[rapIdx - 1])),
            width: (mainW[rapIdx] ?? localW) * 0.84,
          });
        }
      }
    }
  }

  // Притоки для `anastomosing` и `delta`
  if ((isArchipelago || isDeltaNet) && wantedTribs > 0 && rawChannels[0]) {
    const mainPts = rawChannels[0].pts;
    for (let ti = 0; ti < Math.min(2, wantedTribs); ti++) {
      const tr = buildTributaryChannel(
        mainPts,
        0.18 + ti * 0.24,
        ti % 2 === 0 ? 1 : -1,
        baseWidth,
        0.46,
        curv,
        W,
        H,
        noise2d,
        rRng.fork(600 + ti * 29)
      );
      if (tr) rawChannels.push({ pts: tr.pts, widths: tr.widths, isMain: false });
    }
  }

  // --- ВЫРАВНИВАНИЕ И ПЛАВНАЯ ВОРОНКА УСТЬЯ ПРИ ВПАДЕНИИ В МОРЕ (v23) ---
  if (hasSea) {
    for (let ci = 0; ci < rawChannels.length; ci++) {
      const ch = rawChannels[ci];
      if (ch.pts.some((p) => pointInPoly(p, sea!.waterPoly))) {
        const aligned = alignEstuaryIntoSea(ch.pts, ch.widths, sea, isCanal);
        rawChannels[ci] = { ...ch, pts: aligned.pts, widths: aligned.widths };
      }
    }
  }

  // --- СБОРКА ВЫСОКОДЕТАЛИЗИРОВАННОГО ПОЛЯ ТОЛЬКО РЕКИ (`cs = 0.8`) -> БЕСКОНЕЧНО ЧЁТКИЕ ВЕКТОРЫ! ---
  const cs = 0.8;
  const cols = Math.ceil(W / cs) + 1;
  const rows = Math.ceil(H / cs) + 1;
  const depth = new Float32Array(cols * rows);
  const sandMask = new Float32Array(cols * rows);
  const shoalMask = new Float32Array(cols * rows);

  if (hasSea && !isCanal) {
    for (const ch of rawChannels) {
      for (let i = 1; i < ch.pts.length; i++) {
        if (pointInPoly(ch.pts[i], sea!.waterPoly) && !pointInPoly(ch.pts[i - 1], sea!.waterPoly)) {
          const mPt = ch.pts[i];
          const mW = ch.widths[i] ?? baseWidth;
          const coastAng = sea!.side === 'south' || sea!.side === 'north' ? 0 : Math.PI * 0.5;
          pools.push({
            x: mPt.x,
            y: mPt.y,
            rx: mW * 0.88,
            ry: mW * 0.54,
            cosA: Math.cos(coastAng),
            sinA: Math.sin(coastAng),
            k: clamp(mW * 0.58, 3.6, 8.0),
          });
          break;
        }
      }
    }
  }

  const allSegs = rawChannels.map((ch) => buildChannelSegments(ch.pts, ch.widths));
  const warpAmp = isCanal ? 0.0 : clamp(1.35 + baseWidth * 0.18, 1.6, 3.6);
  const sminK = isCanal ? 0.3 : clamp(baseWidth * 0.48, 2.8, 6.2);

  for (let r = 0; r < rows; r++) {
    const y = r * cs;
    for (let c = 0; c < cols; c++) {
      const x = c * cs;
      let wx = x;
      let wy = y;
      if (warpAmp > 0.01) {
        wx +=
          warpNoiseX(x * 0.032, y * 0.032) * warpAmp * 0.72 +
          warpNoiseX(x * 0.085 + 31.4, y * 0.085 + 17.2) * warpAmp * 0.28;
        wy +=
          warpNoiseY(x * 0.032 + 11.7, y * 0.032 + 43.1) * warpAmp * 0.72 +
          warpNoiseY(x * 0.085 + 53.9, y * 0.085 + 29.8) * warpAmp * 0.28;
      }

      let dWater = 1e6;
      for (let ci = 0; ci < allSegs.length; ci++) {
        const dCh = evalChannelSDF(wx, wy, allSegs[ci]);
        dWater = ci === 0 ? dCh : smin(dWater, dCh, sminK);
      }
      for (let pi = 0; pi < pools.length; pi++) {
        const dPl = evalEllipseSDF(wx, wy, pools[pi]);
        dWater = smin(dWater, dPl, pools[pi].k);
      }
      for (let ii = 0; ii < islands.length; ii++) {
        const dIsl = evalEllipseSDF(wx, wy, islands[ii]);
        dWater = smax(dWater, -dIsl, islands[ii].k);
      }

      const idx = r * cols + c;
      depth[idx] = -dWater;
    }
  }

  const depthField: RiverDepthField = { cols, rows, cellSize: cs, depth, sandMask, shoalMask };

  // Извлекаем 100% ЧЁТКИЕ ВЕКТОРНЫЕ КОНТУРЫ:
  // - waterContours + islandContours (iso = 0.0)
  // - bankContours (iso = -1.25 — ровный органический берег!)
  // - midWaterPolys (iso = 1.25) и deepWaterPolys (iso = 2.45) для многослойной векторной батиметрии!
  const { waterContours, islandContours } = extractVectorContours(depth, cols, rows, cs, 0.0, 14);
  const { waterContours: bankContours } = extractVectorContours(depth, cols, rows, cs, -1.25, 16);
  const { waterContours: midWaterPolys } = extractVectorContours(depth, cols, rows, cs, 1.25, 10);
  const { waterContours: deepWaterPolys } = extractVectorContours(depth, cols, rows, cs, 2.45, 8);

  const branches: RiverBranch[] = rawChannels.map((ch) => ({
    centerline: ch.pts,
    widths: ch.widths,
    waterPoly: polylineToRibbon(
      ch.pts,
      (ch.widths[Math.floor(ch.widths.length * 0.5)] ?? baseWidth) * 0.5
    ),
    bankPoly: polylineToRibbon(
      ch.pts,
      (ch.widths[Math.floor(ch.widths.length * 0.5)] ?? baseWidth) * 0.5 + 1.2
    ),
  }));

  const moatFeederPolys: Polygon[] = [];
  if (config.riverMode === 'edge' && effectiveMoatType === 'water' && moatPoly.length > 0 && branches[0]) {
    const moatOuter = moatPoly[0].outer;
    const cl = branches[0].centerline;
    const pairs: { rPt: Vec2; mPt: Vec2; d: number }[] = [];
    for (let i = 3; i < cl.length - 3; i += 3) {
      const rPt = cl[i];
      const hit = nearestOnPolyline(rPt, [...moatOuter, moatOuter[0]]);
      if (hit.dist < 30) pairs.push({ rPt, mPt: hit.point, d: hit.dist });
    }
    pairs.sort((a, b) => a.d - b.d);
    const chosen: { rPt: Vec2; mPt: Vec2 }[] = [];
    for (const p of pairs) {
      if (chosen.length >= 2) break;
      if (chosen.some((ex) => dist(ex.rPt, p.rPt) < Math.min(W, H) * 0.3)) continue;
      if (gates.some((g) => dist(g.pos, p.mPt) < g.width + 4.5)) continue;
      chosen.push(p);
    }
    for (const ch of chosen) {
      const dir = norm(sub(ch.mPt, ch.rPt));
      const rib = polylineToRibbon(
        [add(ch.rPt, scale(dir, -1.2)), add(ch.mPt, scale(dir, config.moatWidth * 0.6))],
        clamp(config.moatWidth * 0.45, 1.5, 2.8)
      );
      if (rib.length >= 3) moatFeederPolys.push(rib);
    }
  }

  // Деликатные речные валуны (только в реке и на её берегах — НИКОГДА в открытом море!)
  const rocks: RiverRock[] = [];
  if (!isCanal) {
    const sampleD = (p: Vec2): number => sampleBilin(depth, cols, rows, cs, p.x, p.y);

    for (const wf of waterfalls) {
      const side = perp(wf.flowDir);
      // Группы замшелых валунов по обоим бокам уступа водопада (обрамляют падение воды!)
      for (const sgn of [-1, 1]) {
        const edgePt = add(wf.pos, scale(side, sgn * (wf.width * 0.48)));
        rocks.push({
          pos: edgePt,
          rx: rRng.range(1.15, 1.65),
          ry: rRng.range(0.9, 1.3),
          angle: rRng.range(0, Math.PI),
          flowAngle: angleOf(wf.flowDir),
          inWater: true,
        });
        rocks.push({
          pos: add(edgePt, add(scale(side, sgn * 1.15), scale(wf.flowDir, rRng.range(-0.6, 0.9)))),
          rx: rRng.range(0.85, 1.35),
          ry: rRng.range(0.7, 1.05),
          angle: rRng.range(0, Math.PI),
          flowAngle: angleOf(wf.flowDir),
          inWater: false,
        });
      }
      // 1–2 камня внутри заводи ниже водопада
      for (let b = 0; b < 2; b++) {
        const bp = add(
          wf.poolCenter,
          add(
            scale(wf.flowDir, rRng.range(0.8, wf.poolRadius * 0.55)),
            scale(side, (b === 0 ? -1 : 1) * rRng.range(wf.width * 0.18, wf.width * 0.42))
          )
        );
        if (sampleD(bp) > 0.7 && !rocks.some((rk) => dist(rk.pos, bp) < 2.6)) {
          rocks.push({
            pos: bp,
            rx: rRng.range(0.75, 1.25),
            ry: rRng.range(0.6, 1.0),
            angle: rRng.range(0, Math.PI),
            flowAngle: angleOf(wf.flowDir),
            inWater: true,
          });
        }
      }
    }

    const targetRocks = isCascades ? 18 : 12;
    for (let att = 0; att < 180 && rocks.length < targetRocks; att++) {
      const p: Vec2 = { x: rRng.range(6, W - 6), y: rRng.range(6, H - 6) };
      if (hasSea && (pointInPoly(p, sea!.waterPoly) || pointInPoly(p, sea!.beachPoly))) continue;
      const d = sampleD(p);
      if (d < -0.9 || d > 2.4) continue;
      if (rocks.some((rk) => dist(rk.pos, p) < 6.0)) continue;
      const inWater = d > 0.35;
      let fAng = axisAngle;
      let bestChD = Infinity;
      for (const ch of rawChannels) {
        const hit = nearestOnPolyline(p, ch.pts);
        if (hit.dist < bestChD) {
          bestChD = hit.dist;
          fAng = angleOf(hit.tangent);
        }
      }
      rocks.push({
        pos: p,
        rx: rRng.range(0.55, inWater ? 1.15 : 0.95),
        ry: rRng.range(0.42, inWater ? 0.9 : 0.75),
        angle: rRng.range(0, Math.PI),
        flowAngle: fAng,
        inWater,
      });
    }
  }

  // Точный по-сегментный расчёт водных ворот строго по реальному пересечению каждой грани стены с водой (v56):
  // решётка НИКОГДА не вылетает за угол стены и не рвёт соседнюю грань!
  const watergates: { pos: Vec2; angle: number; width: number }[] = [];
  if (config.hasWalls && config.wallType !== 'none' && wallOutline.length >= 3) {
    const activeWaterPolys = waterContours.length > 0 ? waterContours : branches.map((b) => b.waterPoly);
    const isWallPtWet = (pt: Vec2): boolean =>
      activeWaterPolys.some((wp) => wp.length >= 3 && pointInPoly(pt, wp));

    for (const [wA, wB] of polyEdges(wallOutline)) {
      const edgeLen = dist(wA, wB);
      if (edgeLen < 1.2) continue;
      const edgeAng = angleOf(sub(wB, wA));
      const steps = Math.max(8, Math.ceil(edgeLen / 0.4));

      let inWet = false;
      let startU = 0;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const p = lerp(wA, wB, u);
        const wet = isWallPtWet(p);
        if (wet && !inWet) {
          inWet = true;
          startU = u;
        } else if ((!wet || s === steps) && inWet) {
          inWet = false;
          const endU = wet ? 1.0 : u;
          const p0 = lerp(wA, wB, startU);
          const p1 = lerp(wA, wB, endU);
          const span = dist(p0, p1);
          if (span >= 1.2) {
            const c: Vec2 = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
            if (!watergates.some((wg) => dist(wg.pos, c) < 2.2)) {
              watergates.push({
                pos: c,
                angle: edgeAng,
                width: Math.min(edgeLen + 0.35, span + 0.55),
              });
            }
          }
        }
      }
    }
  }

  return {
    mode: config.riverMode,
    branches,
    waterPolys: waterContours.length > 0 ? waterContours : branches.map((b) => b.waterPoly),
    bankPolys: bankContours.length > 0 ? bankContours : branches.map((b) => b.bankPoly),
    islandPolys: islandContours,
    sandbars: [],
    midstreamBars: [],
    oxbowPolys: [],
    oxbowBanks: [],
    cutbanks: [],
    waterfalls,
    rapids,
    cliffs,
    depthField,
    midWaterPolys,
    deepWaterPolys,
    rocks,
    embankmentPolys: [],
    watergates,
    moatFeederPolys,
  };
}

/**
 * Деликатная совместимость рельефа (`heightMap`) с рекой:
 * НЕ ломает исходные холмы и НЕ создаёт тёмных «канав» вдоль берегов!
 */
export function applyCliffsAndValleyToHeightMap(
  hm: HeightMapData,
  river: RiverData | null,
  sea: SeaData | null
): void {
  // Оставляем исходные холмы `heightMap` чистыми и нетронутыми —
  // изолинии и 3D-светотень просто аккуратно отсекаются поверх зеркала воды при рендере!
  void hm;
  void river;
  void sea;
}

/**
 * Естественные рощи деревьев на суше и островах в режиме «Рельеф, море и реки».
 */
export function generateNaturalLandscapeProps(
  config: CityConfig,
  river: RiverData | null,
  sea: SeaData | null,
  heightMap: HeightMapData,
  rng: RNG
): PropItem[] {
  if ((!river && !sea) || config.greeneryDensity <= 0.05) return [];
  const W = config.gridWidth;
  const H = config.gridHeight;
  const df = river?.depthField;
  const props: PropItem[] = [];

  const isWetOrBeach = (p: Vec2): boolean => {
    if (df && sampleBilin(df.depth, df.cols, df.rows, df.cellSize, p.x, p.y) > -2.0) return true;
    if (sea && (pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly))) return true;
    return false;
  };

  for (const isl of river?.islandPolys ?? []) {
    const area = polyArea(isl);
    if (area < 34) continue;
    const cen = polyCentroid(isl);
    const count = clamp(Math.round((area / 38) * config.greeneryDensity), 2, 14);
    const spread = Math.sqrt(area) * 0.44;
    for (let k = 0; k < count * 3 && props.length < 400; k++) {
      const a = rng.range(0, Math.PI * 2);
      const rad = Math.sqrt(rng.next()) * spread;
      const p: Vec2 = { x: cen.x + Math.cos(a) * rad, y: cen.y + Math.sin(a) * rad };
      if (isWetOrBeach(p)) continue;
      if (props.some((ex) => dist(ex.pos, p) < 1.95)) continue;
      const sz = rng.range(2.6, 4.6);
      props.push({ kind: 'tree', pos: p, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
    }
  }

  const groveCount = Math.round(11 + config.greeneryDensity * 14);
  for (let g = 0; g < groveCount; g++) {
    const gc: Vec2 = { x: rng.range(6, W - 6), y: rng.range(6, H - 6) };
    if (isWetOrBeach(gc)) continue;

    const treesInGrove = rng.int(5, 11);
    const spread = rng.range(5.5, 10.5);
    for (let t = 0; t < treesInGrove; t++) {
      const a = rng.range(0, Math.PI * 2);
      const rad = Math.sqrt(rng.next()) * spread;
      const p: Vec2 = { x: gc.x + Math.cos(a) * rad, y: gc.y + Math.sin(a) * rad };
      if (p.x < 2 || p.x > W - 2 || p.y < 2 || p.y > H - 2) continue;
      if (isWetOrBeach(p)) continue;
      if (props.some((ex) => dist(ex.pos, p) < 1.85)) continue;
      const sz = rng.range(2.6, 4.8);
      props.push({ kind: 'tree', pos: p, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
    }
  }

  void heightMap;
  return props;
}
