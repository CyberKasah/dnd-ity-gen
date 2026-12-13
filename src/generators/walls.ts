import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyCentroid,
  polyEdges,
  polyPerimeter,
  circlePoly,
  smoothPolyChaikin,
  unionPolys,
} from '../core/poly';
import { polylineLength, resamplePolyline } from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
  dot,
  lerp,
  mid,
  norm,
  perp,
  pointToSegmentDist,
  rotate,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  Bastion,
  Bridge,
  CityConfig,
  Gate,
  InnerWallData,
  MoatType,
  OuterDefenseData,
  Polygon,
  PolygonWithHoles,
  RiverData,
  Road,
  SeaData,
  Tower,
  TowerShape,
  Vec2,
} from '../types';

export interface WallsResult {
  wallOutline: Polygon;
  wallInnerPoly: Polygon;
  wallOuterPoly: Polygon;
  towers: Tower[];
  bastions: Bastion[];
  gates: Gate[];
  moatPoly: PolygonWithHoles[];
  moatBridges: Bridge[];
  effectiveMoatType: MoatType;
  innerWall: InnerWallData | null;
  outerDefense: OuterDefenseData | null;
}

function makeRectPoly(center: Vec2, angle: number, length: number, width: number): Polygon {
  const hl = length * 0.5;
  const hw = width * 0.5;
  const local: Vec2[] = [
    { x: -hl, y: -hw },
    { x: hl, y: -hw },
    { x: hl, y: hw },
    { x: -hl, y: hw },
  ];
  return ensurePositiveWinding(local.map((p) => add(center, rotate(p, angle))));
}

/**
 * Точно вписывает любой силуэт города внутрь безопасного прямоугольника `[minX..maxX, minY..maxY]`
 * по фактическому bounding-box (исправляет перекос треугольника/пятиугольника и вылет за край карты!).
 */
function fitPolyToSafeBox(
  pts: Vec2[],
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  fillScaleX = 1.0,
  fillScaleY = 1.0,
  shiftFracX = 0.0,
  shiftFracY = 0.0
): Polygon {
  if (pts.length < 3) return pts;
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  const srcW = Math.max(1e-4, x1 - x0);
  const srcH = Math.max(1e-4, y1 - y0);
  const dstW = Math.max(20, maxX - minX);
  const dstH = Math.max(16, maxY - minY);

  const targetW = dstW * clamp(fillScaleX, 0.78, 1.0);
  const targetH = dstH * clamp(fillScaleY, 0.78, 1.0);
  const sx = targetW / srcW;
  const sy = targetH / srcH;
  const slackX = dstW - targetW;
  const slackY = dstH - targetH;
  const offX = minX + slackX * clamp(0.5 + shiftFracX, 0.08, 0.92);
  const offY = minY + slackY * clamp(0.5 + shiftFracY, 0.08, 0.92);

  return ensurePositiveWinding(
    cleanPoly(
      pts.map((p) => ({
        x: offX + (p.x - x0) * sx,
        y: offY + (p.y - y0) * sy,
      })),
      0.35
    )
  );
}

/**
 * Внешний буфер полигона со срезом (bevel) острых углов:
 * на треугольнике (60°), прямоугольнике (90°), пяти-/шести-/восьмиугольнике ров и внешний вал
 * НИКОГДА не взрываются острыми пиками и НЕ залезают под угловые башни!
 */
function offsetPolyOutwardBevel(poly: Polygon, outDist: number): Polygon {
  const src = ensurePositiveWinding(cleanPoly(poly, 0.25));
  const n = src.length;
  if (n < 3 || outDist <= 1e-4) return src;

  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = src[(i - 1 + n) % n];
    const curr = src[i];
    const next = src[(i + 1) % n];

    const d1 = norm(sub(curr, prev));
    const d2 = norm(sub(next, curr));
    // В экранных координатах (CW = positive winding) внешняя нормаль = `-perp(dir)`
    const n1 = scale(perp(d1), -1);
    const n2 = scale(perp(d2), -1);

    const p1 = add(curr, scale(n1, outDist));
    const p2 = add(curr, scale(n2, outDist));

    const dotN = clamp(n1.x * n2.x + n1.y * n2.y, -1, 1);
    const bisX = n1.x + n2.x;
    const bisY = n1.y + n2.y;
    const bisLen = Math.hypot(bisX, bisY);

    // Если угол тупой/плавный (dotN > 0.45, > ~117°) — аккуратный митр-стык;
    // если угол острый/прямой (треугольник/квадрат/пятиугольник) — чистая фаска-срез без шипов!
    if (dotN > 0.45 && bisLen > 1e-4) {
      const miterScale = Math.min(1.35, 1 / Math.max(0.5, Math.sqrt((1 + dotN) * 0.5)));
      out.push(add(curr, scale({ x: bisX / bisLen, y: bisY / bisLen }, outDist * miterScale)));
    } else {
      // Две точки на нормалях + средняя точка по биссектрисе -> плавный ровный обход башни!
      out.push(p1);
      if (bisLen > 1e-4) {
        out.push(add(curr, scale({ x: bisX / bisLen, y: bisY / bisLen }, outDist * 1.04)));
      }
      out.push(p2);
    }
  }

  return ensurePositiveWinding(cleanPoly(out, 0.25));
}

/**
 * Добавляет естественные исторические надломы и неровности стен вдоль полигона (v53),
 * сохраняя узнаваемый силуэт формы, но делая КАЖДЫЙ город живым и неповторимым от сида к сиду!
 */
function addOrganicWallKinks(
  verts: Vec2[],
  kinkProb: number,
  kinkAmp: number,
  rng: RNG
): Vec2[] {
  const out: Vec2[] = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    out.push(a);
    const len = dist(a, b);
    if (len > 0.35 && rng.chance(kinkProb)) {
      const t = rng.range(0.36, 0.64);
      const midPt = lerp(a, b, t);
      const dir = norm(sub(b, a));
      const outN = scale(perp(dir), -1);
      const bump = rng.range(-kinkAmp * 0.45, kinkAmp);
      out.push(add(midPt, scale(outN, bump * len)));
    }
  }
  return out;
}

/**
 * Срезает острые V-образные изломы (< minAngleDeg) на обычных стенах (`wallType !== 'bastion'`),
 * чтобы стандартные стены не ломались в уродливые острые шпильки с наезжающими друг на друга зубцами!
 */
function smoothAcuteWallCorners(
  pts: Polygon,
  minAngleDeg = 114,
  chamferDist = 3.4
): Polygon {
  if (pts.length < 4) return pts;
  const minRad = (minAngleDeg * Math.PI) / 180;
  let cur = pts.slice();

  for (let pass = 0; pass < 3; pass++) {
    const next: Vec2[] = [];
    const n = cur.length;
    let changed = false;
    for (let i = 0; i < n; i++) {
      const prev = cur[(i - 1 + n) % n];
      const p = cur[i];
      const nxt = cur[(i + 1) % n];
      const len1 = dist(p, prev);
      const len2 = dist(p, nxt);
      if (len1 < 0.2 || len2 < 0.2) {
        next.push(p);
        continue;
      }
      const v1 = norm(sub(prev, p));
      const v2 = norm(sub(nxt, p));
      const ang = Math.acos(clamp(dot(v1, v2), -1, 1));
      if (ang < minRad) {
        const d1 = Math.min(chamferDist, len1 * 0.34);
        const d2 = Math.min(chamferDist, len2 * 0.34);
        next.push(add(p, scale(v1, d1)), add(p, scale(v2, d2)));
        changed = true;
      } else {
        next.push(p);
      }
    }
    cur = cleanPoly(next, 0.35);
    if (!changed) break;
  }
  return ensurePositiveWinding(cur);
}

function buildCitySilhouette(
  config: CityConfig,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  rng: RNG
): Polygon {
  const jitter = clamp(config.wallJitter, 0, 1);
  // Даже при малом `wallJitter` оставляем живую историческую неровность (0.35..1.17),
  // чтобы формы городов выглядели живыми, асимметричными и менялись от сида к сиду (v53)!
  const warp = 0.35 + jitter * 0.82;
  const shape = config.cityShape;
  let rawPts: Vec2[] = [];
  let fillX = rng.range(0.92, 1.0);
  let fillY = rng.range(0.91, 1.0);
  const shiftX = rng.range(-0.22, 0.22);
  const shiftY = rng.range(-0.22, 0.22);

  if (shape === 'rectangle') {
    const topL = rng.range(-1.05, -0.84);
    const topR = rng.range(0.84, 1.05);
    const botR = rng.range(0.84, 1.08);
    const botL = rng.range(-1.08, -0.84);
    const yT = rng.range(-1.05, -0.86);
    const yB = rng.range(0.86, 1.05);
    const corners: Vec2[] = [
      { x: topL, y: yT + rng.range(-0.07, 0.07) * warp },
      { x: topR, y: yT + rng.range(-0.07, 0.07) * warp },
      { x: botR, y: yB + rng.range(-0.07, 0.07) * warp },
      { x: botL, y: yB + rng.range(-0.07, 0.07) * warp },
    ];
    const bevelled: Vec2[] = [];
    for (let i = 0; i < 4; i++) {
      const prev = corners[(i + 3) % 4];
      const curr = corners[i];
      const next = corners[(i + 1) % 4];
      const ch = rng.range(0.05, 0.11);
      bevelled.push(lerp(curr, prev, ch), lerp(curr, next, ch));
    }
    const tilt = rng.range(-0.14, 0.14) * warp;
    const kinked = addOrganicWallKinks(bevelled, 0.42, 0.055 * warp, rng);
    rawPts = kinked.map((p) => rotate(p, tilt));
    fillX = rng.range(0.86, 0.99);
    fillY = rng.range(0.85, 0.99);
  } else if (shape === 'triangle') {
    const apexX = rng.range(-0.28, 0.28) * warp;
    const baseTilt = rng.range(-0.12, 0.12) * warp;
    const verts: Vec2[] = [
      { x: apexX, y: -1.02 + rng.range(-0.06, 0.06) },
      { x: rng.range(0.88, 1.08), y: 0.84 + baseTilt },
      { x: rng.range(-1.08, -0.88), y: 0.84 - baseTilt },
    ];
    const bevelled: Vec2[] = [];
    for (let i = 0; i < 3; i++) {
      const prev = verts[(i + 2) % 3];
      const curr = verts[i];
      const next = verts[(i + 1) % 3];
      const ch = rng.range(0.07, 0.12);
      bevelled.push(lerp(curr, prev, ch), lerp(curr, next, ch));
    }
    const tilt = rng.range(-0.18, 0.18) * warp;
    rawPts = addOrganicWallKinks(bevelled, 0.45, 0.06 * warp, rng).map((p) => rotate(p, tilt));
  } else if (shape === 'pentagon' || shape === 'hexagon' || shape === 'octagon') {
    const sides = shape === 'pentagon' ? 5 : shape === 'hexagon' ? 6 : 8;
    const baseAng =
      (shape === 'pentagon' ? -Math.PI * 0.5 : -Math.PI * 0.5 + Math.PI / sides) +
      rng.range(-0.26, 0.26) * warp;
    const sector = (Math.PI * 2) / sides;
    const verts: Vec2[] = [];
    for (let i = 0; i < sides; i++) {
      const a = baseAng + i * sector + rng.range(-sector * 0.15, sector * 0.15) * warp;
      const rMod = 1 + rng.range(-0.15, 0.16) * warp;
      verts.push({ x: Math.cos(a) * rMod, y: Math.sin(a) * rMod });
    }
    rawPts = addOrganicWallKinks(verts, 0.48, 0.07 * warp, rng);
    fillX = rng.range(0.88, 1.0);
    fillY = rng.range(0.86, 1.0);
  } else if (shape === 'oval') {
    const n = rng.int(13, 17);
    const p1 = rng.range(0, Math.PI * 2);
    const p2 = rng.range(0, Math.PI * 2);
    const tilt = rng.range(-0.32, 0.32) * warp;
    const stretchX = rng.range(0.92, 1.15);
    const stretchY = rng.range(0.82, 1.02);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rng.range(-0.06, 0.06) * warp;
      const wave = Math.sin(a + p1) * 0.08 + Math.sin(a * 2 + p2) * 0.055;
      const rMod = 1 + wave * warp + rng.range(-0.045, 0.045) * warp;
      rawPts.push(rotate({ x: Math.cos(a) * rMod * stretchX, y: Math.sin(a) * rMod * stretchY }, tilt));
    }
    fillX = rng.range(0.86, 1.0);
    fillY = rng.range(0.84, 0.99);
  } else {
    // ОРГАНИЧЕСКАЯ ИСТОРИЧЕСКАЯ ФОРМА (v53): 6 реально разных средневековых силуэтов от сида к сиду!
    const archetype = rng.int(0, 5);
    const n = rng.int(11, 16);
    const rotAng = rng.range(0, Math.PI * 2);
    const p1 = rng.range(0, Math.PI * 2);
    const p2 = rng.range(0, Math.PI * 2);
    const p3 = rng.range(0, Math.PI * 2);
    const p4 = rng.range(0, Math.PI * 2);

    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rng.range(-0.09, 0.09) * warp;
      let r = 1.0;

      if (archetype === 0) {
        r = 1.0 + 0.24 * Math.cos(a) + 0.11 * Math.sin(2 * a + p1) + 0.06 * Math.cos(3 * a + p2);
      } else if (archetype === 1) {
        const s = Math.sin(a);
        const c = Math.cos(a);
        const dent = s > 0 ? -0.22 * s * s : 0.14 * s * s;
        r = 1.0 + dent + 0.16 * Math.abs(c) + 0.08 * Math.sin(3 * a + p1);
      } else if (archetype === 2) {
        r = 1.0 + 0.2 * Math.cos(2 * a) + 0.12 * Math.sin(a + p1) + 0.08 * Math.cos(3 * a + p2);
      } else if (archetype === 3) {
        const k = rng.chance(0.5) ? 3 : 5;
        r = 1.0 + 0.18 * Math.cos(k * a + p1) * 0.65 + 0.16 * Math.sin(2 * a + p2) + 0.1 * Math.cos(a + p3);
      } else if (archetype === 4) {
        r = 1.0 + 0.26 * Math.cos(2 * a) * 0.7 + 0.13 * Math.sin(3 * a + p1) + 0.09 * Math.cos(a + p2);
      } else {
        r =
          1.0 +
          Math.sin(a + p1) * 0.14 +
          Math.sin(2 * a + p2) * 0.15 +
          Math.cos(3 * a + p3) * 0.11 +
          Math.sin(4 * a + p4) * 0.065;
      }

      const rFinal = clamp(1 + (r - 1) * (0.7 + warp * 0.45) + rng.range(-0.075, 0.075) * warp, 0.62, 1.48);
      rawPts.push(rotate({ x: Math.cos(a) * rFinal, y: Math.sin(a) * rFinal }, rotAng));
    }

    if (rng.chance(0.5)) {
      fillX = rng.range(0.84, 1.0);
      fillY = rng.range(0.79, 0.94);
    } else {
      fillX = rng.range(0.8, 0.95);
      fillY = rng.range(0.85, 1.0);
    }
  }

  return fitPolyToSafeBox(rawPts, minX, maxX, minY, maxY, fillX, fillY, shiftX, shiftY);
}

function buildBastionAtVertex(corner: Vec2, prev: Vec2, next: Vec2, size: number): Bastion {
  const d1 = norm(sub(prev, corner));
  const d2 = norm(sub(next, corner));
  let outDir = norm(scale(add(d1, d2), -1));
  if (Math.hypot(outDir.x, outDir.y) < 0.1) {
    outDir = perp(norm(sub(next, prev)));
  }
  const side = perp(outDir);
  const ang = angleOf(outDir);

  const tip = add(corner, scale(outDir, size * 1.45));
  const flankL = add(add(corner, scale(outDir, size * 0.35)), scale(side, -size * 0.92));
  const flankR = add(add(corner, scale(outDir, size * 0.35)), scale(side, size * 0.92));
  const baseL = add(add(corner, scale(outDir, -size * 0.45)), scale(side, -size * 0.62));
  const baseR = add(add(corner, scale(outDir, -size * 0.45)), scale(side, size * 0.62));

  const polygon = ensurePositiveWinding([baseL, flankL, tip, flankR, baseR]);
  const innerPoly = offsetPoly(polygon, 0.85);
  return {
    center: add(corner, scale(outDir, size * 0.45)),
    polygon,
    innerPoly: innerPoly.length >= 3 ? innerPoly : polygon,
    angle: ang,
  };
}

function buildRavelinAheadOfGate(gate: Gate, moatOuterDist: number, size: number): Bastion {
  const out = gate.normal;
  const side = perp(out);
  const baseCenter = add(gate.pos, scale(out, moatOuterDist + size * 0.45));

  const tip = add(baseCenter, scale(out, size * 1.4));
  const left = add(baseCenter, scale(side, -size * 1.15));
  const right = add(baseCenter, scale(side, size * 1.15));
  const gorge = add(baseCenter, scale(out, -size * 0.25));

  const polygon = ensurePositiveWinding([left, tip, right, gorge]);
  const innerPoly = offsetPoly(polygon, 0.9);
  const glacisPoly = offsetPoly(polygon, -2.4);
  const ditchOuterPoly = offsetPoly(polygon, -1.6);

  return {
    center: baseCenter,
    polygon,
    innerPoly: innerPoly.length >= 3 ? innerPoly : polygon,
    angle: angleOf(out),
    glacisPoly: glacisPoly.length >= 3 ? glacisPoly : undefined,
    ditchOuterPoly: ditchOuterPoly.length >= 3 ? ditchOuterPoly : undefined,
  };
}

function pickTowerShape(pref: TowerShape, isCorner: boolean): 'round' | 'square' {
  if (pref === 'round') return 'round';
  if (pref === 'square') return 'square';
  return isCorner ? 'round' : 'square';
}

function buildMoatRingAround(
  outline: Polygon,
  wallHalfT: number,
  moatWidth: number,
  smoothness: number,
  towerClearance = 0,
  isGeometricShape = false,
  bastions: Bastion[] = []
): PolygonWithHoles[] {
  if (outline.length < 3) return [];
  const innerGap = wallHalfT + 1.45 + towerClearance;
  const rawInner = offsetPolyOutwardBevel(outline, innerGap);
  const rawOuter = offsetPolyOutwardBevel(outline, innerGap + moatWidth);
  if (rawInner.length < 3 || rawOuter.length < 3) return [];

  // Если на стенах стоят бастионы — объединяем контур стены с выступающими полигонами бастионов,
  // чтобы ров ПЛАВНО ОГИБАЛ каждый бастион снаружи (НИКОГДА не резал бастион насквозь! — v71)
  let mInnerBase = rawInner;
  let mOuterBase = rawOuter;

  if (bastions.length > 0) {
    const bastionInnerShells: Polygon[] = [];
    const bastionOuterShells: Polygon[] = [];
    for (const bs of bastions) {
      if (bs.polygon.length < 3) continue;
      const bIn = offsetPolyOutwardBevel(bs.polygon, 1.55);
      const bOut = offsetPolyOutwardBevel(bs.polygon, 1.55 + moatWidth);
      if (bIn.length >= 3) bastionInnerShells.push(bIn);
      if (bOut.length >= 3) bastionOuterShells.push(bOut);
    }
    const mergedIn = unionPolys([rawInner, ...bastionInnerShells]);
    const mergedOut = unionPolys([rawOuter, ...bastionOuterShells]);
    if (mergedIn.length > 0) {
      mergedIn.sort((a, b) => polyArea(b) - polyArea(a));
      mInnerBase = cleanPoly(mergedIn[0], 0.35);
    }
    if (mergedOut.length > 0) {
      mergedOut.sort((a, b) => polyArea(b) - polyArea(a));
      mOuterBase = cleanPoly(mergedOut[0], 0.35);
    }
  }

  const passes = isGeometricShape || bastions.length > 0
    ? (bastions.length > 0 ? 1 : 0)
    : smoothness > 0.55
      ? 2
      : smoothness > 0.2
        ? 1
        : 0;
  const mInner = passes > 0 ? smoothPolyChaikin(mInnerBase, passes, bastions.length > 0 ? 0.14 : 0.2) : mInnerBase;
  const mOuter = passes > 0 ? smoothPolyChaikin(mOuterBase, passes, bastions.length > 0 ? 0.14 : 0.2) : mOuterBase;

  return [{ outer: ensurePositiveWinding(mOuter), holes: [ensurePositiveWinding(mInner)] }];
}

function buildWallTowersAndGates(
  outline: Polygon,
  desiredGates: number,
  desiredTowers: number,
  towerShape: TowerShape,
  towerRadius: number,
  isBastion: boolean,
  isPalisade: boolean,
  seaSide: CityConfig['seaSide']
): { towers: Tower[]; bastions: Bastion[]; gates: Gate[] } {
  const edges = polyEdges(outline);
  const center = polyCentroid(outline);
  const gates: Gate[] = [];
  const towers: Tower[] = [];
  const bastions: Bastion[] = [];

  const targetAngles: number[] = [];
  for (let i = 0; i < desiredGates; i++) {
    targetAngles.push(-Math.PI * 0.5 + (i / Math.max(1, desiredGates)) * Math.PI * 2);
  }

  const usedEdgeIndices = new Set<number>();
  const gateWidth = isPalisade ? 3.2 : 3.8;
  const gateTowerR = isPalisade ? Math.max(1.5, towerRadius * 0.72) : Math.max(1.85, towerRadius * 0.92);

  for (const tAng of targetAngles) {
    const tDir: Vec2 = { x: Math.cos(tAng), y: Math.sin(tAng) };
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let i = 0; i < edges.length; i++) {
      if (usedEdgeIndices.has(i)) continue;
      const [a, b] = edges[i];
      const len = dist(a, b);
      if (len < gateWidth + 2.8) continue;
      const m = mid(a, b);
      const outDir = norm(sub(m, center));
      const align = dot(outDir, tDir);
      let seaPen = 0;
      if (seaSide === 'south' && outDir.y > 0.72) seaPen = 0.25;
      if (seaSide === 'north' && outDir.y < -0.72) seaPen = 0.25;
      if (seaSide === 'east' && outDir.x > 0.72) seaPen = 0.25;
      if (seaSide === 'west' && outDir.x < -0.72) seaPen = 0.25;

      const score = align - seaPen + Math.min(len, 24) * 0.015;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) continue;
    usedEdgeIndices.add(bestIdx);
    const [a, b] = edges[bestIdx];
    const edgeDir = norm(sub(b, a));
    let outN = scale(perp(edgeDir), -1);
    const gPos = mid(a, b);
    if (dot(outN, sub(gPos, center)) < 0) outN = scale(outN, -1);

    const flankOff = gateWidth * 0.5 + gateTowerR * 0.78;
    const lt: Tower = {
      center: add(gPos, scale(edgeDir, -flankOff)),
      radius: gateTowerR,
      shape: 'square',
      angle: angleOf(edgeDir),
      isGatehouse: true,
    };
    const rt: Tower = {
      center: add(gPos, scale(edgeDir, flankOff)),
      radius: gateTowerR,
      shape: 'square',
      angle: angleOf(edgeDir),
      isGatehouse: true,
    };
    towers.push(lt, rt);
    gates.push({
      pos: gPos,
      normal: outN,
      angle: angleOf(outN),
      width: gateWidth,
      leftTower: lt,
      rightTower: rt,
    });
  }

  const n = outline.length;
  const perim = polyPerimeter(outline);
  const minSpacing = Math.max(9.0, perim / Math.max(4, desiredTowers + gates.length));

  for (let i = 0; i < n; i++) {
    const pt = outline[i];
    if (gates.some((g) => dist(pt, g.pos) < g.width + gateTowerR * 1.7 + 1.5)) continue;
    if (towers.some((t) => dist(pt, t.center) < minSpacing * 0.62)) continue;
    if (bastions.some((bs) => dist(pt, bs.center) < minSpacing * 0.72)) continue;

    if (isBastion) {
      const prev = outline[(i - 1 + n) % n];
      const next = outline[(i + 1) % n];
      bastions.push(buildBastionAtVertex(pt, prev, next, clamp(towerRadius * 1.45, 3.2, 5.2)));
    } else {
      const prev = outline[(i - 1 + n) % n];
      const next = outline[(i + 1) % n];
      const edgeAng = angleOf(sub(next, prev));
      towers.push({
        center: pt,
        radius: isPalisade ? Math.max(1.35, towerRadius * 0.72) : towerRadius,
        shape: isPalisade ? 'square' : pickTowerShape(towerShape, true),
        angle: edgeAng,
        isGatehouse: false,
      });
    }
  }

  // На длинных прямых стенах геометрических форм (прямоугольник, треугольник, пяти-/шести-/восьмиугольник)
  // равномерно расставляем промежуточные куртинные башни между углами (не мешая воротам!)
  for (let i = 0; i < edges.length; i++) {
    const [a, b] = edges[i];
    const eLen = dist(a, b);
    if (eLen < minSpacing * 1.65) continue;
    const eDir = norm(sub(b, a));
    const count = Math.max(1, Math.floor(eLen / Math.max(minSpacing * 1.1, 18.0)) - 1);
    for (let k = 1; k <= count; k++) {
      const pt = lerp(a, b, k / (count + 1));
      if (gates.some((g) => dist(pt, g.pos) < g.width + gateTowerR * 1.9 + 2.0)) continue;
      if (towers.some((t) => dist(pt, t.center) < minSpacing * 0.65)) continue;
      if (bastions.some((bs) => dist(pt, bs.center) < minSpacing * 0.72)) continue;
      towers.push({
        center: pt,
        radius: isPalisade ? Math.max(1.3, towerRadius * 0.68) : towerRadius * 0.9,
        shape: isPalisade ? 'square' : pickTowerShape(towerShape, false),
        angle: angleOf(eDir),
        isGatehouse: false,
      });
    }
  }

  return { towers, bastions, gates };
}

/**
 * НЕЗАВИСИМЫЙ ГЕНЕРАТОР СТЕН, ВНУТРЕННЕГО ПОЯСА, РВА И ВНЕШНИХ УКРЕПЛЕНИЙ (v16):
 * - Отключение основных стен (`wallType === 'none'`) НЕ отключает внутренний пояс стен, ров и укрепления!
 * - Если внешних стен нет, но есть внутренняя стена — ров опоясывает внутреннюю стену;
 *   если нет никаких стен — ров опоясывает внешний контур открытого города!
 */
export function generateWalls(config: CityConfig, rng: RNG): WallsResult {
  const W = config.gridWidth;
  const H = config.gridHeight;

  const hasOuterWall = config.hasWalls && config.wallType !== 'none';
  const hasInnerWall = config.hasInnerWall && config.innerWallType !== 'none';

  const hasWaterSourcePre = config.riverMode !== 'none';
  const effectiveMoatPre: MoatType =
    config.moatType === 'water' && !hasWaterSourcePre ? 'dry' : config.moatType;
  const halfTPre = hasOuterWall ? clamp(config.wallThickness, 1.2, 4.0) * 0.5 : 0.4;
  const towerRPre = hasOuterWall ? clamp(config.towerRadius, 1.5, 4.2) : 0;
  const bastionPadPre = hasOuterWall && config.wallType === 'bastion' ? 3.2 : 0;
  const moatPadPre = effectiveMoatPre !== 'none' ? clamp(config.moatWidth, 2.2, 8.5) + 2.8 + towerRPre * 0.45 : 0;
  const outerDefPadPre =
    config.outerDefense === 'ravelins' ? 7.0 : config.outerDefense !== 'none' ? 5.2 : 0;

  // Гарантируем безопасный отступ от границ карты под стены, башни, ров и внешний вал для ВСЕХ 7 форм города!
  const requiredDefenseMargin = halfTPre + towerRPre * 0.75 + bastionPadPre + moatPadPre + outerDefPadPre + 2.5;
  const margin = clamp(Math.max(config.wallMargin, requiredDefenseMargin), 8, Math.min(W, H) * 0.34);
  let minX = margin;
  let maxX = W - margin;
  let minY = margin;
  let maxY = H - margin;

  const seaReserve = effectiveMoatPre !== 'none' ? 0.3 : 0.25;
  if (config.seaSide === 'south') maxY = Math.min(maxY, H * (1 - seaReserve));
  else if (config.seaSide === 'north') minY = Math.max(minY, H * seaReserve);
  else if (config.seaSide === 'east') maxX = Math.min(maxX, W * (1 - seaReserve));
  else if (config.seaSide === 'west') minX = Math.max(minX, W * seaReserve);

  const rawWallOutline = buildCitySilhouette(config, minX, maxX, minY, maxY, rng.fork(11));
  // Обычные стены (НЕ бастионы) сглаживаем от резких острых V-поворотов!
  const wallOutline =
    config.wallType === 'bastion' || config.cityShape === 'triangle'
      ? rawWallOutline
      : smoothAcuteWallCorners(rawWallOutline, 114, 3.6);
  const center: Vec2 = polyCentroid(wallOutline);
  const halfT = hasOuterWall ? clamp(config.wallThickness, 1.2, 4.0) * 0.5 : 0.4;
  const wallInnerPoly = hasOuterWall ? offsetPoly(wallOutline, halfT) : wallOutline.slice();
  const wallOuterPoly = hasOuterWall ? offsetPoly(wallOutline, -halfT) : wallOutline.slice();

  const safeInner = wallInnerPoly.length >= 3 ? wallInnerPoly : wallOutline;
  const safeOuter = wallOuterPoly.length >= 3 ? wallOuterPoly : wallOutline;

  // 1. Основные внешние стены (только если wallType !== 'none')
  let towers: Tower[] = [];
  let bastions: Bastion[] = [];
  let gates: Gate[] = [];

  if (hasOuterWall) {
    const built = buildWallTowersAndGates(
      wallOutline,
      clamp(Math.round(config.gateCount), 1, 6),
      clamp(Math.round(config.towerCount), 4, 22),
      config.towerShape,
      clamp(config.towerRadius, 1.5, 4.2),
      config.wallType === 'bastion',
      config.wallType === 'palisade',
      config.seaSide
    );
    towers = built.towers;
    bastions = built.bastions;
    gates = built.gates;
  }

  // 2. Внутренний пояс стен (ПОЛНОСТЬЮ НЕЗАВИСИМ ОТ ОСНОВНЫХ СТЕН!)
  let innerWall: InnerWallData | null = null;
  if (hasInnerWall) {
    const iwFactor = 0.56;
    let iwOutlineRaw: Polygon;
    if (config.layout === 'radial') {
      // В радиальной планировке внутренняя стена идёт СТРОГО ровным кольцом по внутреннему радиусу,
      // чтобы совпадать с кольцевыми проспектами и радиальными лучами!
      const rx = (maxX - minX) * 0.5 * 0.52;
      const ry = (maxY - minY) * 0.5 * 0.52;
      const ringR = Math.min(rx, ry);
      iwOutlineRaw = ensurePositiveWinding(circlePoly(center, Math.max(12, ringR), 14));
    } else {
      iwOutlineRaw = ensurePositiveWinding(
        wallOutline.map((p) => ({
          x: center.x + (p.x - center.x) * iwFactor,
          y: center.y + (p.y - center.y) * iwFactor,
        }))
      );
    }
    const iwCleaned = cleanPoly(iwOutlineRaw, 0.4);
    const iwOutline =
      config.innerWallType === 'bastion'
        ? iwCleaned
        : smoothAcuteWallCorners(iwCleaned, 118, 2.8);
    if (iwOutline.length >= 4 && polyArea(iwOutline) > 320) {
      const iwThick =
        config.innerWallType === 'palisade'
          ? 1.3
          : config.innerWallType === 'bastion'
            ? 2.2
            : 1.85;
      const iwHalf = iwThick * 0.5;
      const iwIn = offsetPoly(iwOutline, iwHalf);
      const iwOut = offsetPoly(iwOutline, -iwHalf);
      const iwRad =
        config.innerWallType === 'palisade'
          ? 1.5
          : clamp(config.towerRadius * 0.82, 1.55, 2.8);

      const iwBuilt = buildWallTowersAndGates(
        iwOutline,
        0,
        Math.max(5, Math.round(config.towerCount * 0.7)),
        config.innerWallTowerShape,
        iwRad,
        config.innerWallType === 'bastion',
        config.innerWallType === 'palisade',
        'none'
      );

      innerWall = {
        wallType: config.innerWallType,
        towerShape: config.innerWallTowerShape,
        outline: iwOutline,
        innerPoly: iwIn.length >= 3 ? iwIn : iwOutline,
        outerPoly: iwOut.length >= 3 ? iwOut : iwOutline,
        thickness: iwThick,
        towers: iwBuilt.towers,
        bastions: iwBuilt.bastions,
        gates: [],
      };
    }
  }

  // 3. Крепостной ров (работает и с основными стенами, и только с внутренней стеной, и в открытом городе!)
  // Водный ров питается ТОЛЬКО от реки (при море без реки ров автоматически сухой!)
  const hasWaterSource = config.riverMode !== 'none';
  const effectiveMoatType: MoatType =
    config.moatType === 'water' && !hasWaterSource ? 'dry' : config.moatType;

  let moatPoly: PolygonWithHoles[] = [];
  const moatBridges: Bridge[] = [];

  if (effectiveMoatType !== 'none') {
    const moatW = clamp(config.moatWidth, 2.2, 8.5);
    const moatHostOutline = !hasOuterWall && innerWall ? innerWall.outline : wallOutline;
    const moatHostHalfT = !hasOuterWall && innerWall ? innerWall.thickness * 0.5 : halfT;
    const moatHostBastions = !hasOuterWall && innerWall ? innerWall.bastions : bastions;

    const isGeometricShape = config.cityShape !== 'organic' && config.cityShape !== 'oval';
    const moatTowerClear = hasOuterWall ? clamp(config.towerRadius, 1.5, 4.2) * 0.45 : 0;
    moatPoly = buildMoatRingAround(
      moatHostOutline,
      moatHostHalfT,
      moatW,
      config.moatSmoothness,
      moatTowerClear,
      isGeometricShape,
      moatHostBastions
    );

    if (hasOuterWall && moatPoly.length > 0) {
      const bLen = moatW + 4.8 + moatTowerClear;
      for (const g of gates) {
        const bCenter = add(g.pos, scale(g.normal, moatHostHalfT + 1.45 + moatTowerClear + moatW * 0.5));
        const bWid = Math.max(g.width * 0.92, config.mainRoadWidth + 0.6);
        const style: Bridge['style'] = config.wallType === 'palisade' ? 'wood' : 'stone';
        moatBridges.push({
          center: bCenter,
          angle: angleOf(g.normal),
          length: bLen,
          width: bWid,
          style,
          polygon: makeRectPoly(bCenter, angleOf(g.normal), bLen, bWid),
        });
      }
    }
  }

  // 4. Внешние укрепления (равелины / палисад / земляной вал)
  let outerDefense: OuterDefenseData | null = null;
  if (config.outerDefense !== 'none') {
    const moatTowerClearOD = hasOuterWall ? clamp(config.towerRadius, 1.5, 4.2) * 0.45 : 0;
    const moatOffset =
      effectiveMoatType !== 'none'
        ? clamp(config.moatWidth, 2.2, 8.5) + 3.2 + moatTowerClearOD
        : 2.8 + moatTowerClearOD;
    const hostOut = !hasOuterWall && innerWall ? innerWall.outline : wallOutline;
    const hostHalf = !hasOuterWall && innerWall ? innerWall.thickness * 0.5 : halfT;

    if (config.outerDefense === 'ravelins') {
      // Равелины/люнеты ставятся НА СВОБОДНЫХ КУРТИНАХ МЕЖДУ ВОРОТАМИ, а не прямо поверх выездных дорог и мостов!
      const ravelins: Bastion[] = [];
      const hostEdges = polyEdges(hostOut);
      const hostCen = polyCentroid(hostOut);
      for (const [eA, eB] of hostEdges) {
        const eLen = dist(eA, eB);
        if (eLen < 12.5) continue;
        const em = mid(eA, eB);
        if (gates.some((g) => dist(em, g.pos) < 10.5)) continue;
        if (bastions.some((bs) => dist(em, bs.center) < 9.5)) continue;
        if (ravelins.some((rv) => dist(em, rv.center) < 18.0)) continue;

        const eDir = norm(sub(eB, eA));
        let outN = scale(perp(eDir), -1);
        if (dot(outN, sub(em, hostCen)) < 0) outN = scale(outN, -1);

        const synthGate: Gate = {
          pos: em,
          normal: outN,
          angle: angleOf(outN),
          width: 3.0,
          leftTower: { center: em, radius: 1, shape: 'round', angle: 0, isGatehouse: false },
          rightTower: { center: em, radius: 1, shape: 'round', angle: 0, isGatehouse: false },
        };
        const candRav = buildRavelinAheadOfGate(synthGate, hostHalf + moatOffset + 0.8, 4.2);
        // Проверяем, чтобы равелин не вылезал за края карты
        if (candRav.polygon.every((p) => p.x >= 4 && p.x <= W - 4 && p.y >= 4 && p.y <= H - 4)) {
          ravelins.push(candRav);
        }
        if (ravelins.length >= 4) break;
      }
      outerDefense = {
        type: 'ravelins',
        towerShape: config.outerDefenseTowerShape,
        palisadeOutline: [],
        watchtowers: [],
        ravelins,
        gateGaps: gates.map((g) => ({ pos: g.pos, width: g.width + 1.2 })),
      };
    } else {
      const defOutlineRaw = offsetPolyOutwardBevel(hostOut, hostHalf + moatOffset + 1.8);
      if (defOutlineRaw.length >= 4) {
        const defOutline = ensurePositiveWinding(cleanPoly(defOutlineRaw, 0.4));
        const watchtowers: Tower[] = [];
        if (config.outerDefenseTowerShape !== 'none') {
          const n = defOutline.length;
          for (let i = 0; i < n; i++) {
            const pt = defOutline[i];
            if (gates.some((g) => dist(pt, g.pos) < g.width + moatOffset + 3.5)) continue;
            if (watchtowers.some((wt) => dist(pt, wt.center) < 15.0)) continue;
            watchtowers.push({
              center: pt,
              radius: config.outerDefenseTowerShape === 'wood' ? 1.35 : 1.65,
              shape: config.outerDefenseTowerShape === 'round' ? 'round' : 'square',
              angle: angleOf(sub(defOutline[(i + 1) % n], defOutline[(i - 1 + n) % n])),
              isGatehouse: false,
            });
          }
        }
        const gateGaps = gates.map((g) => ({
          pos: add(g.pos, scale(g.normal, hostHalf + moatOffset + 1.8)),
          width: g.width + 1.6,
        }));
        outerDefense = {
          type: config.outerDefense,
          towerShape: config.outerDefenseTowerShape,
          palisadeOutline: defOutline,
          watchtowers,
          ravelins: [],
          gateGaps,
        };
      }
    }
  }

  return {
    wallOutline,
    wallInnerPoly: safeInner,
    wallOuterPoly: safeOuter,
    towers,
    bastions,
    gates,
    moatPoly,
    moatBridges,
    effectiveMoatType,
    innerWall,
    outerDefense,
  };
}

/**
 * Прорубает реальные ворота с фланкирующими башнями во внутренней стене (`innerWall`)
 * СТРОГО в местах, где её пересекают построенные городские дороги!
 * При отсутствии внешних стен также строит мосты через ров на каждом пересечении дороги со рвом.
 */
export function alignInnerWallGatesToRoads(
  innerWall: InnerWallData | null,
  roads: Road[],
  config: CityConfig,
  moatPoly: PolygonWithHoles[] = [],
  moatBridges: Bridge[] = [],
  river: RiverData | null = null,
  sea: SeaData | null = null,
  allBridges: Bridge[] = []
): void {
  const hasOuterWall = config.hasWalls && config.wallType !== 'none';

  const isOnAnyBridgeDeck = (pt: Vec2, pad = 1.8): boolean =>
    allBridges.some((br) => {
      if (pointInPoly(pt, br.polygon)) return true;
      const dx = pt.x - br.center.x;
      const dy = pt.y - br.center.y;
      const ca = Math.cos(br.angle);
      const sa = Math.sin(br.angle);
      return Math.abs(dx * ca + dy * sa) < br.length * 0.5 + pad && Math.abs(-dx * sa + dy * ca) < br.width * 0.5 + pad;
    });

  const isInnerWet = (pt: Vec2): boolean => {
    if (isOnAnyBridgeDeck(pt, 1.8)) return true;
    if (sea && (pointInPoly(pt, sea.waterPoly) || pointInPoly(pt, sea.beachPoly))) return true;
    if (river) {
      if (river.waterPolys.some((wp) => pointInPoly(pt, wp))) return true;
      if (river.bankPolys.some((bp) => pointInPoly(pt, bp))) return true;
    }
    return false;
  };

  if (innerWall && innerWall.outline.length >= 3) {
    const center = polyCentroid(innerWall.outline);
    const edges = polyEdges(innerWall.outline);
    const gates: Gate[] = [];
    const gateW = innerWall.wallType === 'palisade' ? 2.8 : 3.2;
    const tRad = innerWall.wallType === 'palisade' ? 1.25 : clamp(config.towerRadius * 0.64, 1.25, 1.85);
    const maxInnerGates = clamp(Math.max(4, config.gateCount + 1), 4, 6);

    const priorityRoads = [
      ...roads.filter((r) => r.tier === 'main' && !r.id.startsWith('r_port_')),
      ...roads.filter((r) => r.tier === 'street' && !r.id.startsWith('r_port_')),
    ];

    for (const r of priorityRoads) {
      if (gates.length >= maxInnerGates) break;
      if (r.points.length < 2) continue;
      for (let i = 0; i < r.points.length - 1 && gates.length < maxInnerGates; i++) {
        for (const [wA, wB] of edges) {
          if (gates.length >= maxInnerGates) break;
          const hit = segmentIntersection(r.points[i], r.points[i + 1], wA, wB);
          if (!hit) continue;
          if (isInnerWet(hit)) continue;
          if (gates.some((g) => dist(g.pos, hit) < 18.5)) continue;

          const edgeDir = norm(sub(wB, wA));
          let outN = scale(perp(edgeDir), -1);
          if (dot(outN, sub(hit, center)) < 0) outN = scale(outN, -1);

          const w = Math.max(gateW, r.width + 0.65);
          const off = w * 0.5 + tRad * 0.78;
          const ltPos = add(hit, scale(edgeDir, -off));
          const rtPos = add(hit, scale(edgeDir, off));
          if (isInnerWet(ltPos) || isInnerWet(rtPos)) continue;

          const lt: Tower = {
            center: ltPos,
            radius: tRad,
            shape: 'square',
            angle: angleOf(edgeDir),
            isGatehouse: true,
          };
          const rt: Tower = {
            center: rtPos,
            radius: tRad,
            shape: 'square',
            angle: angleOf(edgeDir),
            isGatehouse: true,
          };
          gates.push({
            pos: hit,
            normal: outN,
            angle: angleOf(outN),
            width: w,
            leftTower: lt,
            rightTower: rt,
          });
        }
      }
    }

    const cleanTowers = innerWall.towers.filter(
      (t) =>
        !t.isGatehouse &&
        !isInnerWet(t.center) &&
        !gates.some((g) => dist(t.center, g.pos) < g.width + t.radius + 3.2)
    );
    for (const g of gates) {
      cleanTowers.push(g.leftTower, g.rightTower);
    }
    innerWall.towers = cleanTowers;
    innerWall.gates = gates;
  }

  if (!hasOuterWall && moatPoly.length > 0) {
    const moatRing = moatPoly[0];
    const inMoat = (p: Vec2): boolean =>
      pointInPoly(p, moatRing.outer) && !moatRing.holes.some((h) => pointInPoly(p, h));

    for (const r of roads) {
      if (r.points.length < 2) continue;
      const dense = resamplePolyline(r.points, 0.4);
      let inside = false;
      let sIdx = 0;
      for (let i = 0; i < dense.length; i++) {
        const wet = inMoat(dense[i]);
        if (wet && !inside) {
          inside = true;
          sIdx = Math.max(0, i - 1);
        } else if (!wet && inside) {
          inside = false;
          const pA = dense[sIdx];
          const pB = dense[i];
          const span = dist(pA, pB);
          if (span < 1.2 || span > 22) continue;
          const c = mid(pA, pB);
          if (moatBridges.some((br) => dist(br.center, c) < 4.8)) continue;
          const ang = angleOf(sub(pB, pA));
          const len = span + 2.6;
          const isWood =
            r.tier === 'dirt' ||
            r.tier === 'alley' ||
            (innerWall !== null && innerWall.wallType === 'palisade');
          const wid = isWood ? Math.max(1.85, r.width + 0.45) : Math.max(2.3, r.width + 0.68);
          moatBridges.push({
            center: c,
            angle: ang,
            length: len,
            width: wid,
            style: isWood ? 'wood' : 'stone',
            polygon: makeRectPoly(c, ang, len, wid),
          });
        }
      }
    }
  }

  void polylineLength;
}


/**
 * Прорубает реальные ворота с фланкирующими башнями во ВНЕШНЕЙ СТЕНЕ (`outerDefense` — частокол / форбург)
 * на КАЖДОЙ дороге (главной, просёлочной, портовой), а также вырезает разрывы над рекой
 * и полностью убирает любые вышки, попавшие в воду, порт или ворота!
 */
export function alignOuterDefenseToRoadsAndWater(
  outerDefense: OuterDefenseData | null,
  roads: Road[],
  river: RiverData | null,
  sea: SeaData | null,
  config: CityConfig,
  allBridges: Bridge[] = []
): void {
  if (!outerDefense) return;

  // ЖЁСТКАЯ ФИЛЬТРАЦИЯ РАВЕЛИНОВ (v71): НИ ОДИН дополнительный бастион/равелин не смеет стоять на дороге, мосту, реке или порту!
  if (outerDefense.ravelins.length > 0) {
    const quaySafeRav = sea && sea.quayPoly.length >= 3 ? offsetPoly(sea.quayPoly, -3.5) : [];
    const ravelinBlocked = (rv: Bastion): boolean => {
      const testPts: Vec2[] = [rv.center, ...rv.polygon];
      for (const pt of testPts) {
        if (river && (river.waterPolys.some((wp) => pointInPoly(pt, wp)) || river.bankPolys.some((bp) => pointInPoly(pt, bp)))) {
          return true;
        }
        if (sea) {
          if (pointInPoly(pt, sea.waterPoly) || pointInPoly(pt, sea.beachPoly) || pointInPoly(pt, sea.harborZonePoly)) return true;
          if (quaySafeRav.length >= 3 && pointInPoly(pt, quaySafeRav)) return true;
        }
      }
      // Проверка пересечения с ЛЮБЫМ мостом (городским, рва, портовым!)
      for (const br of allBridges) {
        const brCheckR = Math.max(br.length, br.width) * 0.5 + 4.8;
        if (dist(rv.center, br.center) < brCheckR) return true;
        if (testPts.some((pt) => pointInPoly(pt, br.polygon))) return true;
      }
      // Проверка пересечения с ЛЮБОЙ дорогой (включая загородные тракты и просёлки!)
      for (const r of roads) {
        if (r.points.length < 2) continue;
        const roadClear = r.width * 0.5 + 3.2;
        for (let i = 0; i < r.points.length - 1; i++) {
          const rA = r.points[i];
          const rB = r.points[i + 1];
          if (pointToSegmentDist(rv.center, rA, rB) < roadClear + 2.8) return true;
          for (const pt of rv.polygon) {
            if (pointToSegmentDist(pt, rA, rB) < roadClear) return true;
          }
          for (const [e1, e2] of polyEdges(rv.polygon)) {
            if (segmentIntersection(rA, rB, e1, e2) !== null) return true;
          }
        }
      }
      return false;
    };
    outerDefense.ravelins = outerDefense.ravelins.filter((rv) => !ravelinBlocked(rv));
  }

  if (outerDefense.palisadeOutline.length < 3) return;

  const outline = outerDefense.palisadeOutline;
  const edges = polyEdges(outline);
  const gateGaps: { pos: Vec2; width: number }[] = [];
  const gateTowers: Tower[] = [];

  const isNearBridge = (pt: Vec2, pad = 2.0): boolean =>
    allBridges.some((br) => {
      if (pointInPoly(pt, br.polygon)) return true;
      const dx = pt.x - br.center.x;
      const dy = pt.y - br.center.y;
      const ca = Math.cos(br.angle);
      const sa = Math.sin(br.angle);
      return Math.abs(dx * ca + dy * sa) < br.length * 0.5 + pad && Math.abs(-dx * sa + dy * ca) < br.width * 0.5 + pad;
    });

  const isInHarborOrWater = (pt: Vec2): boolean => {
    if (sea) {
      if (pointInPoly(pt, sea.waterPoly) || pointInPoly(pt, sea.beachPoly)) return true;
      if (sea.quayPoly.length >= 3 && pointInPoly(pt, offsetPoly(sea.quayPoly, -2.8))) return true;
    }
    if (river && river.waterPolys.some((wp) => pointInPoly(pt, wp))) return true;
    return false;
  };

  const tRad = outerDefense.type === 'outer_stone' ? 1.55 : 1.3;
  const tShape: 'round' | 'square' =
    outerDefense.towerShape === 'round' ? 'round' : 'square';

  for (const r of roads) {
    if (r.points.length < 2) continue;
    for (let i = 0; i < r.points.length - 1; i++) {
      for (const [wA, wB] of edges) {
        const hit = segmentIntersection(r.points[i], r.points[i + 1], wA, wB);
        if (!hit) continue;
        if (isInHarborOrWater(hit)) continue;
        if (gateGaps.some((g) => dist(g.pos, hit) < 5.0)) continue;

        const w = Math.max(r.width + 1.5, 3.4);
        gateGaps.push({ pos: hit, width: w });

        if (outerDefense.towerShape !== 'none') {
          const edgeDir = norm(sub(wB, wA));
          const flank = w * 0.5 + tRad * 0.85;
          const lt = add(hit, scale(edgeDir, -flank));
          const rt = add(hit, scale(edgeDir, flank));
          if (!isInHarborOrWater(lt) && !isNearBridge(lt, 1.6)) {
            gateTowers.push({
              center: lt,
              radius: tRad,
              shape: tShape,
              angle: angleOf(edgeDir),
              isGatehouse: true,
            });
          }
          if (!isInHarborOrWater(rt) && !isNearBridge(rt, 1.6)) {
            gateTowers.push({
              center: rt,
              radius: tRad,
              shape: tShape,
              angle: angleOf(edgeDir),
              isGatehouse: true,
            });
          }
        }
      }
    }
  }

  for (const br of allBridges) {
    const bDir: Vec2 = { x: Math.cos(br.angle), y: Math.sin(br.angle) };
    const pA = add(br.center, scale(bDir, -(br.length * 0.5 + 1.5)));
    const pB = add(br.center, scale(bDir, br.length * 0.5 + 1.5));
    for (const [wA, wB] of edges) {
      const hit = segmentIntersection(pA, pB, wA, wB);
      if (hit && !gateGaps.some((g) => dist(g.pos, hit) < 4.0)) {
        gateGaps.push({ pos: hit, width: br.width + 2.2 });
      }
    }
  }

  // ЗАЩИТА ПОРТА ВНЕШНЕЙ СТЕНОЙ С ВЫХОДОМ В МОРЕ (v57):
  const harborSeaWings: Vec2[][] = [];
  const harborSeaTowers: Tower[] = [];

  if (sea && sea.coastLine.length >= 6 && sea.quayPoly.length >= 3) {
    const W = config.gridWidth;
    const H = config.gridHeight;
    const seaOut: Vec2 =
      sea.side === 'south'
        ? { x: 0, y: 1 }
        : sea.side === 'north'
          ? { x: 0, y: -1 }
          : sea.side === 'east'
            ? { x: 1, y: 0 }
            : { x: -1, y: 0 };
    const along = perp(seaOut);
    const quaySafe = offsetPoly(sea.quayPoly, -2.2);

    // ОГИБАЕМ ВЕСЬ ПОРТ ПО ВНЕШНЕЙ ГРАНИЦЕ (0 разрезания набережной, портовых домов и доков!)
    let minA = Infinity;
    let maxA = -Infinity;
    let minS = Infinity;
    let maxS = -Infinity;
    const allPortPts: Vec2[] = [...sea.quayPoly];
    for (const dd of sea.dryDocks ?? []) {
      allPortPts.push(...dd.wallPoly);
    }
    for (const p of allPortPts) {
      const pa = p.x * along.x + p.y * along.y;
      const ps = p.x * seaOut.x + p.y * seaOut.y;
      if (pa < minA) minA = pa;
      if (pa > maxA) maxA = pa;
      if (ps < minS) minS = ps;
      if (ps > maxS) maxS = ps;
    }

    const fromAS = (aVal: number, sVal: number): Vec2 => ({
      x: clamp(along.x * aVal + seaOut.x * sVal, 2.8, W - 2.8),
      y: clamp(along.y * aVal + seaOut.y * sVal, 2.8, H - 2.8),
    });

    const denseOut = resamplePolyline([...outline, outline[0]], 1.6);
    const findDryFlankJoin = (target: Vec2, sideSgn: number): Vec2 | null => {
      let best: Vec2 | null = null;
      let bestScore = Infinity;
      const midA = (minA + maxA) * 0.5;
      for (const p of denseOut) {
        if (pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly)) continue;
        if (quaySafe.length >= 3 && pointInPoly(p, quaySafe)) continue;
        const pa = p.x * along.x + p.y * along.y;
        const ps = p.x * seaOut.x + p.y * seaOut.y;
        if ((pa - midA) * sideSgn < 0) continue;
        const sPenalty = ps > minS - 0.5 ? (ps - (minS - 0.5)) * 12 : 0;
        const score = dist(p, target) + sPenalty;
        if (score < bestScore) {
          bestScore = score;
          best = p;
        }
      }
      return bestScore < 95 ? best : null;
    };

    const seaLimit =
      sea.side === 'south'
        ? H - 4.0
        : sea.side === 'north'
          ? 4.0
          : sea.side === 'east'
            ? W - 4.0
            : 4.0;
    const seaEdgeS = sea.side === 'south' || sea.side === 'east' ? seaLimit : -seaLimit;
    const seaReach = clamp(Math.abs(seaEdgeS - maxS), 5.5, 13.5);

    for (const sideSgn of [-1, 1] as const) {
      const flankA = sideSgn < 0 ? minA - 1.45 : maxA + 1.45;
      const rearCorner = fromAS(flankA, minS - 1.35);
      const frontCorner = fromAS(flankA, maxS + 0.55);
      const seaTip = fromAS(flankA, maxS + seaReach);
      const harborHook = fromAS(flankA - sideSgn * 6.4, maxS + seaReach);

      const wallJoin = findDryFlankJoin(rearCorner, sideSgn);
      if (!wallJoin) continue;

      // Строгий стык: Башня на самой состыковке (`wallJoin`) -> защитное крыло по внешней грани порта -> в море!
      harborSeaWings.push([wallJoin, rearCorner, frontCorner, seaTip, harborHook]);

      const bastionR = outerDefense.type === 'outer_stone' ? 2.45 : 1.95;
      const cornerR = outerDefense.type === 'outer_stone' ? 1.95 : 1.55;
      harborSeaTowers.push(
        {
          center: wallJoin,
          radius: cornerR * 1.08,
          shape: 'round',
          angle: angleOf(seaOut),
          isGatehouse: false,
        },
        {
          center: rearCorner,
          radius: cornerR * 0.96,
          shape: outerDefense.type === 'outer_stone' ? 'round' : 'square',
          angle: angleOf(seaOut),
          isGatehouse: false,
        },
        {
          center: frontCorner,
          radius: cornerR,
          shape: outerDefense.type === 'outer_stone' ? 'round' : 'square',
          angle: angleOf(seaOut),
          isGatehouse: false,
        },
        {
          center: seaTip,
          radius: cornerR,
          shape: 'round',
          angle: angleOf(seaOut),
          isGatehouse: false,
        },
        {
          center: harborHook,
          radius: bastionR,
          shape: 'round',
          angle: angleOf(scale(along, -sideSgn)),
          isGatehouse: true,
        }
      );
    }
  }

  const keptTowers = outerDefense.watchtowers.filter((wt) => {
    if (wt.isGatehouse) return false;
    if (isInHarborOrWater(wt.center) || isNearBridge(wt.center, 2.0)) return false;
    if (harborSeaTowers.some((ht) => dist(wt.center, ht.center) < ht.radius + wt.radius + 1.4)) return false;
    if (gateGaps.some((g) => dist(wt.center, g.pos) < g.width * 0.65 + wt.radius + 1.8)) {
      return false;
    }
    return true;
  });

  outerDefense.gateGaps = gateGaps;
  outerDefense.watchtowers = [...keptTowers, ...gateTowers];
  outerDefense.harborSeaWings = harborSeaWings;
  outerDefense.harborSeaTowers = harborSeaTowers;
}

/**
 * Сдвигает любые городские ворота, попавшие прямо на реку или её устье (v26),
 * вдоль сухой городской стены в сторону от воды и синхронно обновляет фланкирующие башни и мост через ров!
 */
export function relocateGatesAwayFromRiver(
  walls: WallsResult,
  river: RiverData | null,
  sea: SeaData | null,
  config: CityConfig
): void {
  if (!river || walls.gates.length === 0 || walls.wallOutline.length < 3) return;
  if (!config.hasWalls || config.wallType === 'none') return;

  const isWetNearRiver = (pt: Vec2, pad = 4.6): boolean => {
    if (sea && pointInPoly(pt, sea.waterPoly)) return true;
    const df = river.depthField;
    if (df) {
      const gx = clamp(Math.round(pt.x / df.cellSize), 0, df.cols - 1);
      const gy = clamp(Math.round(pt.y / df.cellSize), 0, df.rows - 1);
      if (df.depth[gy * df.cols + gx] > -pad) return true;
    } else {
      for (const wp of river.waterPolys) {
        if (pointInPoly(pt, wp)) return true;
      }
      for (const bp of river.bankPolys) {
        if (pointInPoly(pt, bp)) return true;
      }
    }
    return false;
  };

  const outline = walls.wallOutline;
  const edges = polyEdges(outline);
  const halfT = config.wallThickness * 0.5;
  const moatW = walls.effectiveMoatType !== 'none' ? clamp(config.moatWidth, 2.2, 8.5) : 0;

  let movedAny = false;
  const newGates: Gate[] = [];

  for (let gi = 0; gi < walls.gates.length; gi++) {
    const g = walls.gates[gi];
    const outerCheck = add(g.pos, scale(g.normal, halfT + moatW + 2.8));
    const outerFar = add(g.pos, scale(g.normal, halfT + moatW + 7.2));
    const edgeT = norm(sub(g.rightTower.center, g.leftTower.center));
    const leftFlank = add(g.pos, scale(edgeT, -7.5));
    const rightFlank = add(g.pos, scale(edgeT, 7.5));
    const trappedBetweenChannels = isWetNearRiver(leftFlank, 1.8) && isWetNearRiver(rightFlank, 1.8);
    const hitsRiver =
      isWetNearRiver(g.pos, 5.8) ||
      isWetNearRiver(g.leftTower.center, 4.2) ||
      isWetNearRiver(g.rightTower.center, 4.2) ||
      isWetNearRiver(outerCheck, 3.8) ||
      isWetNearRiver(outerFar, 2.6) ||
      trappedBetweenChannels;

    if (!hitsRiver) {
      newGates.push(g);
      continue;
    }

    let bestCand: {
      pos: Vec2;
      edgeDir: Vec2;
      outNormal: Vec2;
      score: number;
    } | null = null;

    for (const [eA, eB] of edges) {
      const eLen = dist(eA, eB);
      if (eLen < g.width + 4.0) continue;
      const eDir = norm(sub(eB, eA));
      const outN = scale(perp(eDir), -1);
      const steps = Math.max(3, Math.ceil(eLen / 2.2));

      for (let s = 1; s < steps; s++) {
        const u = s / steps;
        if (u * eLen < g.width * 0.5 + 2.2 || (1 - u) * eLen < g.width * 0.5 + 2.2) continue;
        const pos = lerp(eA, eB, u);
        const lPos = add(pos, scale(eDir, -(g.width * 0.5 + g.leftTower.radius * 0.85)));
        const rPos = add(pos, scale(eDir, g.width * 0.5 + g.rightTower.radius * 0.85));
        const brOut = add(pos, scale(outN, halfT + moatW + 3.2));
        const brFar = add(pos, scale(outN, halfT + moatW + 7.2));
        const candTrapped =
          isWetNearRiver(add(pos, scale(eDir, -7.5)), 1.6) &&
          isWetNearRiver(add(pos, scale(eDir, 7.5)), 1.6);

        if (
          isWetNearRiver(pos, 6.0) ||
          isWetNearRiver(lPos, 4.2) ||
          isWetNearRiver(rPos, 4.2) ||
          isWetNearRiver(brOut, 3.8) ||
          isWetNearRiver(brFar, 2.6) ||
          candTrapped
        ) {
          continue;
        }
        const tooCloseOther =
          walls.gates.some((og, oi) => oi !== gi && dist(og.pos, pos) < 22.0) ||
          newGates.some((ng) => dist(ng.pos, pos) < 22.0);
        if (tooCloseOther) continue;

        const dOld = dist(pos, g.pos);
        const dirDot = outN.x * g.normal.x + outN.y * g.normal.y;
        const score = dirDot * 40 - dOld * 1.1;
        if (!bestCand || score > bestCand.score) {
          bestCand = { pos, edgeDir: eDir, outNormal: outN, score };
        }
      }
    }

    if (bestCand) {
      movedAny = true;
      const gtOff = g.width * 0.5 + g.leftTower.radius * 0.85;
      const leftTower: Tower = {
        ...g.leftTower,
        center: add(bestCand.pos, scale(bestCand.edgeDir, -gtOff)),
        angle: angleOf(bestCand.edgeDir),
      };
      const rightTower: Tower = {
        ...g.rightTower,
        center: add(bestCand.pos, scale(bestCand.edgeDir, gtOff)),
        angle: angleOf(bestCand.edgeDir),
      };
      newGates.push({
        pos: bestCand.pos,
        normal: bestCand.outNormal,
        angle: angleOf(bestCand.outNormal),
        width: g.width,
        leftTower,
        rightTower,
      });
    } else {
      newGates.push(g);
    }
  }

  if (!movedAny) return;

  walls.gates = newGates;

  const nonGateTowers = walls.towers.filter(
    (t) => !t.isGatehouse && !newGates.some((g) => dist(t.center, g.pos) < g.width + t.radius + 2.8)
  );
  const newGateTowers: Tower[] = [];
  for (const g of newGates) {
    newGateTowers.push(g.leftTower, g.rightTower);
  }
  walls.towers = [...nonGateTowers, ...newGateTowers];

  if (walls.effectiveMoatType !== 'none' && walls.moatPoly.length > 0) {
    const tClear = clamp(config.towerRadius, 1.5, 4.2) * 0.45;
    const bLen = moatW + 4.8 + tClear;
    const style: Bridge['style'] = config.wallType === 'palisade' ? 'wood' : 'stone';
    walls.moatBridges = newGates.map((g) => {
      const bCenter = add(g.pos, scale(g.normal, halfT + 1.45 + tClear + moatW * 0.5));
      const bWid = Math.max(g.width * 0.92, config.mainRoadWidth + 0.6);
      return {
        center: bCenter,
        angle: angleOf(g.normal),
        length: bLen,
        width: bWid,
        style,
        polygon: makeRectPoly(bCenter, angleOf(g.normal), bLen, bWid),
      };
    });
  }
}
