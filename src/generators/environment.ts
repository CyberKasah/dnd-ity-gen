import { createNoise2D } from 'simplex-noise';
import { RNG } from '../core/rng';
import {
  cleanPoly,
  diffPolys,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  polyPerimeter,
  rectPoly,
  unionPolys,
} from '../core/poly';
import { nearestOnPolyline, resamplePolyline, sampleCatmullRom } from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
  lerp,
  norm,
  perp,
  rotate,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  CityConfig,
  FarmField,
  Gate,
  Polygon,
  RiverBranch,
  RiverData,
  Road,
  Segment,
  Vec2,
} from '../types';

/** Сглаживает полилинию Лапласом (убирает резкие изломы и складки на рукавах) */
function smoothPolyline(pts: Vec2[], passes = 3): Vec2[] {
  if (pts.length < 4) return pts.slice();
  let cur = pts.slice();
  for (let p = 0; p < passes; p++) {
    const next = cur.slice();
    for (let i = 1; i < cur.length - 1; i++) {
      next[i] = {
        x: cur[i - 1].x * 0.25 + cur[i].x * 0.5 + cur[i + 1].x * 0.25,
        y: cur[i - 1].y * 0.25 + cur[i].y * 0.5 + cur[i + 1].y * 0.25,
      };
    }
    cur = next;
  }
  return cur;
}

/** Строит полигон русла с плавно меняющейся естественной шириной */
function polylineToVariableRibbon(
  points: Vec2[],
  halfWidths: number[],
  extraPad = 0
): Polygon {
  if (points.length < 2) return [];
  const left: Vec2[] = [];
  const right: Vec2[] = [];

  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dir = norm(sub(next, prev));
    const n = perp(dir);
    const hw = Math.max(0.75, (halfWidths[i] ?? halfWidths[0]) + extraPad);
    left.push(add(points[i], scale(n, hw)));
    right.push(add(points[i], scale(n, -hw)));
  }

  return ensurePositiveWinding(cleanPoly([...left, ...right.reverse()], 0.08));
}

function buildBranchFromPoints(
  centerline: Vec2[],
  widthFn: (t: number, pt: Vec2) => number,
  noise2d: (x: number, y: number) => number,
  rng: RNG
): RiverBranch {
  const widths: number[] = [];
  const halfWidths: number[] = [];
  const phase = rng.range(0, 100);

  for (let i = 0; i < centerline.length; i++) {
    const t = i / Math.max(1, centerline.length - 1);
    const p = centerline[i];
    const baseW = widthFn(t, p);
    const n1 = noise2d(p.x * 0.04 + phase, p.y * 0.04);
    const n2 = noise2d(p.x * 0.1 - phase, p.y * 0.1);
    const mult = 1.0 + n1 * 0.2 + n2 * 0.08;
    const w = clamp(baseW * mult, 1.9, baseW * 1.38);
    widths.push(w);
    halfWidths.push(w * 0.5);
  }

  const waterPoly = polylineToVariableRibbon(centerline, halfWidths, 0);
  const bankPoly = polylineToVariableRibbon(centerline, halfWidths, 1.15);
  return { centerline, widths, waterPoly, bankPoly };
}

/**
 * Генерирует естественную реку без острых углов и самопересечений:
 * - 'meander': плавная извилистая река
 * - 'island': аккуратное раздвоение на два рукава с заселяемым островом посередине
 * - 'confluence': плавное слияние двух притоков по касательной (с расширением русла ниже)
 * - 'edge': река вдоль окраины города
 */
export function generateRiver(
  config: CityConfig,
  wallOutline: Polygon,
  wallInnerPoly: Polygon,
  gates: Gate[],
  rng: RNG
): RiverData | null {
  if (config.riverMode === 'none') return null;

  const W = config.gridWidth;
  const H = config.gridHeight;
  const baseWidth = clamp(config.riverWidth, 2.8, 9.5);
  const curv = clamp(config.riverCurviness, 0.1, 1.0);
  const noise2d = createNoise2D(() => rng.next());
  const isWide = W >= H * 1.08;

  // В режиме island / confluence на широкой карте река течёт сверху вниз (делит город на 2 больших берега),
  // в edge — вдоль длинной стороны
  const defaultHoriz = config.riverMode === 'edge' ? isWide : !isWide;

  let bestCtrl: Vec2[] = [];
  let bestClearance = -1;

  for (let attempt = 0; attempt < 12; attempt++) {
    const horiz =
      config.riverMode === 'edge'
        ? defaultHoriz
        : attempt < 8
          ? defaultHoriz
          : !defaultHoriz;
    const ctrl: Vec2[] = [];

    if (config.riverMode === 'edge') {
      const amp = (horiz ? H : W) * (0.03 + curv * 0.045);
      if (horiz) {
        const baseY = H - Math.max(config.wallMargin * 0.5, baseWidth * 0.75 + 2.4);
        ctrl.push({ x: -5, y: baseY + rng.range(-amp, amp) });
        ctrl.push({ x: W * 0.33, y: baseY - amp * rng.range(0.3, 0.9) });
        ctrl.push({ x: W * 0.67, y: baseY + amp * rng.range(0.3, 0.9) });
        ctrl.push({ x: W + 5, y: baseY + rng.range(-amp, amp) });
      } else {
        const baseX = W - Math.max(config.wallMargin * 0.5, baseWidth * 0.75 + 2.4);
        ctrl.push({ x: baseX + rng.range(-amp, amp), y: -5 });
        ctrl.push({ x: baseX - amp * rng.range(0.3, 0.9), y: H * 0.33 });
        ctrl.push({ x: baseX + amp * rng.range(0.3, 0.9), y: H * 0.67 });
        ctrl.push({ x: baseX + rng.range(-amp, amp), y: H + 5 });
      }
    } else {
      // Спокойные естественные меандры (без диких 160° петель!)
      const ampScale =
        config.riverMode === 'island'
          ? 0.02 + curv * 0.035
          : 0.04 + curv * 0.075;
      const amp = (horiz ? H : W) * ampScale;
      const sgn = rng.chance(0.5) ? 1 : -1;

      if (horiz) {
        const baseY = H * (config.riverMode === 'island' ? rng.range(0.45, 0.55) : rng.range(0.38, 0.62));
        ctrl.push({ x: -5, y: clamp(baseY + rng.range(-amp, amp), H * 0.22, H * 0.78) });
        ctrl.push({ x: W * 0.28, y: clamp(baseY + sgn * amp * rng.range(0.55, 1.0), H * 0.2, H * 0.8) });
        ctrl.push({ x: W * 0.72, y: clamp(baseY - sgn * amp * rng.range(0.55, 1.0), H * 0.2, H * 0.8) });
        ctrl.push({ x: W + 5, y: clamp(baseY + rng.range(-amp, amp), H * 0.22, H * 0.78) });
      } else {
        const baseX = W * (config.riverMode === 'island' ? rng.range(0.45, 0.55) : rng.range(0.38, 0.62));
        ctrl.push({ x: clamp(baseX + rng.range(-amp, amp), W * 0.22, W * 0.78), y: -5 });
        ctrl.push({ x: clamp(baseX + sgn * amp * rng.range(0.55, 1.0), W * 0.2, W * 0.8), y: H * 0.28 });
        ctrl.push({ x: clamp(baseX - sgn * amp * rng.range(0.55, 1.0), W * 0.2, W * 0.8), y: H * 0.72 });
        ctrl.push({ x: clamp(baseX + rng.range(-amp, amp), W * 0.22, W * 0.78), y: H + 5 });
      }
    }

    const preview = resamplePolyline(sampleCatmullRom(ctrl, 16), 2.0);
    let minGateD = 999;
    for (const g of gates) {
      const d = nearestOnPolyline(g.pos, preview).dist;
      if (d < minGateD) minGateD = d;
    }

    if (minGateD > bestClearance) {
      bestClearance = minGateD;
      bestCtrl = ctrl;
      if (minGateD > baseWidth + 5.5) break;
    }
  }

  const baseCL = smoothPolyline(resamplePolyline(sampleCatmullRom(bestCtrl, 20), 1.6), 2);
  const branches: RiverBranch[] = [];
  const islandPolys: Polygon[] = [];
  const sandbars: Polygon[] = [];

  if (config.riverMode === 'island') {
    // --- Плавное раздвоение на два симметрично-живых рукава (0 острых складок!) ---
    const nPts = baseCL.length;
    const tSplit = rng.range(0.24, 0.30);
    const tMerge = rng.range(0.70, 0.76);
    const islandHalfW = clamp(Math.min(W, H) * 0.115 + baseWidth * 0.45, 7.2, 13.5);

    const leftPts: Vec2[] = [];
    const rightPts: Vec2[] = [];

    for (let i = 0; i < nPts; i++) {
      const t = i / Math.max(1, nPts - 1);
      const prev = baseCL[Math.max(0, i - 1)];
      const next = baseCL[Math.min(nPts - 1, i + 1)];
      const n = perp(norm(sub(next, prev)));

      if (t <= tSplit || t >= tMerge) {
        leftPts.push(baseCL[i]);
        rightPts.push(baseCL[i]);
      } else {
        const u = (t - tSplit) / (tMerge - tSplit);
        // Гладкая S-колоколообразная кривая без изломов на развилках
        const bulge = Math.pow(Math.sin(u * Math.PI), 1.15);
        leftPts.push(add(baseCL[i], scale(n, islandHalfW * bulge)));
        rightPts.push(add(baseCL[i], scale(n, -islandHalfW * 0.92 * bulge)));
      }
    }

    const leftSmooth = smoothPolyline(leftPts, 4);
    const rightSmooth = smoothPolyline(rightPts, 4);

    // До развилки и после слияния ширина = baseWidth, на рукавах = 0.62 * baseWidth
    const branchWidthFn = (t: number) => {
      if (t <= tSplit || t >= tMerge) return baseWidth;
      const u = (t - tSplit) / (tMerge - tSplit);
      const splitBlend = Math.sin(u * Math.PI);
      return baseWidth * (1.0 - 0.38 * splitBlend);
    };

    const brLeft = buildBranchFromPoints(leftSmooth, branchWidthFn, noise2d, rng);
    const brRight = buildBranchFromPoints(rightSmooth, (t) => branchWidthFn(t) * 0.94, noise2d, rng);
    branches.push(brLeft, brRight);

    // Остров между рукавами
    const islLeft: Vec2[] = [];
    const islRight: Vec2[] = [];
    for (let i = 0; i < nPts; i++) {
      const t = i / Math.max(1, nPts - 1);
      if (t > tSplit + 0.02 && t < tMerge - 0.02) {
        islLeft.push(leftSmooth[i]);
        islRight.push(rightSmooth[i]);
      }
    }
    if (islLeft.length >= 3) {
      const rawIsl = ensurePositiveWinding(cleanPoly([...islLeft, ...islRight.reverse()], 0.2));
      const carved = diffPolys([rawIsl], [brLeft.waterPoly, brRight.waterPoly]);
      for (const isl of carved) {
        if (polyArea(isl) > 14) islandPolys.push(isl);
      }
    }
  } else if (config.riverMode === 'confluence') {
    // --- Плавное слияние по касательной: два более узких потока -> один широкий ниже ---
    const nPts = baseCL.length;
    const tJoin = rng.range(0.46, 0.56);
    const joinIdx = clamp(Math.round(tJoin * (nPts - 1)), 4, nPts - 5);

    const mainBranch = buildBranchFromPoints(
      baseCL,
      (t) => (t < tJoin ? baseWidth * 0.74 : baseWidth * (0.74 + 0.36 * clamp((t - tJoin) / 0.12, 0, 1))),
      noise2d,
      rng
    );
    branches.push(mainBranch);

    // Приток плавно вливается по касательной к течению mainCL
    const joinPt = baseCL[joinIdx];
    const afterPt = baseCL[Math.min(nPts - 1, joinIdx + 3)];
    const flowDir = norm(sub(afterPt, joinPt));
    const sideSign = rng.chance(0.5) ? 1 : -1;
    const sideN = scale(perp(flowDir), sideSign);

    // Контрольные точки притока: от края карты -> плавная дуга -> точно в поток по течению
    const entryDir = norm(add(scale(sideN, 0.68), scale(flowDir, -0.73)));
    const farDist = Math.max(W, H) * 0.85;
    const startPt = add(joinPt, scale(entryDir, farDist));

    const mid1 = add(lerp(startPt, joinPt, 0.42), scale(perp(entryDir), sideSign * 3.5));
    const mid2 = add(joinPt, add(scale(flowDir, -9.5), scale(sideN, 4.2)));
    const mergePt = add(joinPt, scale(flowDir, 2.5));

    const tribCL = smoothPolyline(
      resamplePolyline(sampleCatmullRom([startPt, mid1, mid2, joinPt, mergePt], 18), 1.6),
      3
    );

    const tribBranch = buildBranchFromPoints(
      tribCL,
      (t) => baseWidth * (t > 0.85 ? 0.62 * (1 - (t - 0.85) * 1.4) : 0.62),
      noise2d,
      rng
    );
    branches.push(tribBranch);
  } else {
    const mainBranch = buildBranchFromPoints(baseCL, () => baseWidth, noise2d, rng);
    branches.push(mainBranch);
  }

  const waterPolys = unionPolys(branches.map((b) => b.waterPoly));
  const bankPolys = unionPolys(branches.map((b) => b.bankPoly));

  // Аккуратные песчаные косы строго внутри русла на внутренних поворотах
  for (const br of branches) {
    for (let i = 5; i < br.centerline.length - 5; i += 8) {
      const pPrev = br.centerline[i - 3];
      const pCurr = br.centerline[i];
      const pNext = br.centerline[i + 3];
      const d1 = norm(sub(pCurr, pPrev));
      const d2 = norm(sub(pNext, pCurr));
      const turn = d1.x * d2.y - d1.y * d2.x;
      if (Math.abs(turn) < 0.1) continue;

      const inward = scale(perp(d1), turn > 0 ? 1 : -1);
      const hw = (br.widths[i] ?? baseWidth) * 0.5;
      const barCenter = add(pCurr, scale(inward, hw * 0.82));
      const barLen = rng.range(3.0, 4.8);
      const barWid = hw * 0.34;
      const ang = angleOf(add(d1, d2));

      const pts: Polygon = [];
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        pts.push(
          add(
            barCenter,
            rotate({ x: Math.cos(a) * barLen * 0.5, y: Math.sin(a) * barWid * 0.5 }, ang)
          )
        );
      }
      const rawBar = ensurePositiveWinding(pts);
      for (const wp of waterPolys) {
        const clipped = intersectPolys(rawBar, wp);
        for (const c of clipped) {
          if (polyArea(c) > 0.6) sandbars.push(c);
        }
      }
    }
  }

  // Каменные набережные внутри городских стен
  const embankmentPolys: Polygon[] = [];
  if (wallInnerPoly.length >= 3) {
    for (const bp of bankPolys) {
      const insideBank = intersectPolys(bp, wallInnerPoly);
      const quays = diffPolys(insideBank, waterPolys);
      for (const q of quays) {
        if (polyArea(q) > 2.5) embankmentPolys.push(q);
      }
    }
  }

  // Водные ворота в стенах
  const watergates: { pos: Vec2; angle: number; width: number }[] = [];
  if (config.hasWalls && config.wallType !== 'none' && wallOutline.length >= 3) {
    for (const br of branches) {
      for (const [wA, wB] of polyEdges(wallOutline)) {
        for (let i = 0; i < br.centerline.length - 1; i++) {
          const hit = segmentIntersection(br.centerline[i], br.centerline[i + 1], wA, wB);
          if (hit) {
            if (watergates.some((wg) => dist(wg.pos, hit) < 5.0)) continue;
            const localW = br.widths[i] ?? baseWidth;
            watergates.push({
              pos: hit,
              angle: angleOf(sub(wB, wA)),
              width: localW + 1.1,
            });
          }
        }
      }
    }
  }

  return {
    mode: config.riverMode,
    branches,
    waterPolys,
    bankPolys,
    islandPolys,
    sandbars,
    embankmentPolys,
    watergates,
  };
}

function splitFieldZone(
  poly: Polygon,
  minArea: number,
  maxArea: number,
  depth: number,
  rng: RNG,
  out: Polygon[]
): void {
  const area = polyArea(poly);
  if (area < minArea) return;
  if (depth >= 5 || (area <= maxArea && rng.chance(0.55))) {
    out.push(poly);
    return;
  }

  let longest = 0;
  let longDir: Vec2 = { x: 1, y: 0 };
  for (const [a, b] of polyEdges(poly)) {
    const l = dist(a, b);
    if (l > longest) {
      longest = l;
      longDir = norm(sub(b, a));
    }
  }

  const c = polyCentroid(poly);
  const cutDir = rotate(perp(longDir), rng.range(-0.18, 0.18));
  const b = polyBounds(poly);
  const span = Math.max(b.w, b.h);
  const origin = add(c, scale(longDir, rng.range(-0.16, 0.16) * span));

  const halfGap = 0.38;
  const far = 260;
  const n = perp(cutDir);
  const pA = add(origin, scale(cutDir, -far));
  const pB = add(origin, scale(cutDir, far));

  const half1: Polygon = ensurePositiveWinding([
    add(pA, scale(n, halfGap)),
    add(pB, scale(n, halfGap)),
    add(pB, scale(n, far)),
    add(pA, scale(n, far)),
  ]);
  const half2: Polygon = ensurePositiveWinding([
    add(pB, scale(n, -halfGap)),
    add(pA, scale(n, -halfGap)),
    add(pA, scale(n, -far)),
    add(pB, scale(n, -far)),
  ]);

  const pieces1 = intersectPolys(poly, half1);
  const pieces2 = intersectPolys(poly, half2);

  if (pieces1.length === 0 || pieces2.length === 0) {
    out.push(poly);
    return;
  }

  for (const p of pieces1) splitFieldZone(p, minArea, maxArea, depth + 1, rng, out);
  for (const p of pieces2) splitFieldZone(p, minArea, maxArea, depth + 1, rng, out);
}

export function generateFields(
  config: CityConfig,
  wallOuterPoly: Polygon,
  river: RiverData | null,
  roads: Road[],
  rng: RNG
): FarmField[] {
  if (!config.hasFields || config.fieldDensity <= 0.05) return [];

  const W = config.gridWidth;
  const H = config.gridHeight;
  const mapRect = ensurePositiveWinding(rectPoly(0.8, 0.8, W - 1.6, H - 1.6));

  const clips: Polygon[] = [];
  if (wallOuterPoly.length >= 3) {
    const hasMoat = config.hasWalls && config.wallType !== 'none' && config.moatType !== 'none';
    const extraPad =
      !config.hasWalls || config.wallType === 'none'
        ? 1.8
        : hasMoat
          ? config.moatWidth + 2.8
          : 2.2;
    const cityMask = offsetPoly(wallOuterPoly, -extraPad);
    clips.push(cityMask.length >= 3 ? cityMask : wallOuterPoly);
  }

  if (river) {
    for (const bp of river.bankPolys) {
      const rMask = offsetPoly(bp, -0.8);
      clips.push(rMask.length >= 3 ? rMask : bp);
    }
  }

  for (const r of roads) {
    if (r.polygon.length >= 3) {
      const exp = offsetPoly(r.polygon, -1.1);
      clips.push(exp.length >= 3 ? exp : r.polygon);
    }
  }

  const outerZones = diffPolys([mapRect], clips);
  const fields: FarmField[] = [];
  let seq = 0;

  for (const zone of outerZones) {
    if (polyArea(zone) < 20) continue;
    const plots: Polygon[] = [];
    splitFieldZone(zone, 24, 150, 0, rng, plots);

    for (const p of plots) {
      if (!rng.chance(config.fieldDensity)) continue;
      const cleaned = ensurePositiveWinding(cleanPoly(p, 0.18));
      const area = polyArea(cleaned);
      if (cleaned.length < 3 || area < 18) continue;
      if (area / Math.max(1, polyPerimeter(cleaned)) < 1.15) continue;

      let longestLen = 0;
      let furrowAngle = 0;
      const fenceEdges: Segment[] = [];
      for (const [e1, e2] of polyEdges(cleaned)) {
        const l = dist(e1, e2);
        if (l > longestLen) {
          longestLen = l;
          furrowAngle = angleOf(sub(e2, e1));
        }
        if (l > 2.4 && rng.chance(0.58)) {
          fenceEdges.push([e1, e2]);
        }
      }

      const crop = rng.weightedPick([
        { value: 'wheat' as const, weight: 40 },
        { value: 'plowed' as const, weight: 28 },
        { value: 'pasture' as const, weight: 18 },
        { value: 'orchard' as const, weight: 14 },
      ]);

      fields.push({
        id: `field_${seq++}`,
        polygon: cleaned,
        crop,
        furrowAngle,
        fenceEdges,
      });
    }
  }

  return fields;
}
