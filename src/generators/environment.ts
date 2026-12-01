import { createNoise2D } from 'simplex-noise';
import { RNG } from '../core/rng';
import {
  cleanPoly,
  diffPolys,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  pointInPoly,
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
  dot,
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

/**
 * Строит полигон русла с ПЕРЕМЕННОЙ шириной (расширения на излучинах, естественная береговая линия).
 */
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
    const hw = Math.max(0.8, (halfWidths[i] ?? halfWidths[0]) + extraPad);
    left.push(add(points[i], scale(n, hw)));
    right.push(add(points[i], scale(n, -hw)));
  }

  return ensurePositiveWinding(cleanPoly([...left, ...right.reverse()], 0.08));
}

function buildBranchWithNaturalWidth(
  rawCtrl: Vec2[],
  baseWidth: number,
  noise2d: (x: number, y: number) => number,
  rng: RNG,
  taperEnds = false
): RiverBranch {
  const smooth = sampleCatmullRom(rawCtrl, 18);
  const centerline = resamplePolyline(smooth, 1.5);
  const widths: number[] = [];
  const halfWidths: number[] = [];

  const phase = rng.range(0, 100);
  for (let i = 0; i < centerline.length; i++) {
    const p = centerline[i];
    const t = i / Math.max(1, centerline.length - 1);
    const n1 = noise2d(p.x * 0.045 + phase, p.y * 0.045);
    const n2 = noise2d(p.x * 0.12 - phase, p.y * 0.12);
    // Ширина плавно «дышит» от 0.72x до 1.38x (заводи, перекаты, широкие плёсы)
    let mult = 1.0 + n1 * 0.28 + n2 * 0.12;
    if (taperEnds) {
      const endEase = Math.sin(clamp(t, 0.05, 0.95) * Math.PI);
      mult *= 0.65 + 0.35 * Math.pow(endEase, 0.45);
    }
    const w = clamp(baseWidth * mult, 2.1, baseWidth * 1.55);
    widths.push(w);
    halfWidths.push(w * 0.5);
  }

  const waterPoly = polylineToVariableRibbon(centerline, halfWidths, 0);
  const bankPoly = polylineToVariableRibbon(centerline, halfWidths, 1.25);

  return { centerline, widths, waterPoly, bankPoly };
}

/** Генерирует живую реку: извилистую, с раздвоением на два русла и островом, со слиянием притока или по краю */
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
  const baseWidth = clamp(config.riverWidth, 2.8, 10.0);
  const curv = clamp(config.riverCurviness, 0.1, 1.0);
  const noise2d = createNoise2D(() => rng.next());
  const isWide = W >= H * 1.06;

  // Подбираем траекторию главного русла с хорошими излучинами и обходом городских ворот
  let mainCtrl: Vec2[] = [];
  let bestClearance = -1;
  let mainHorizontal = !isWide;

  for (let attempt = 0; attempt < 12; attempt++) {
    const ctrl: Vec2[] = [];
    const horiz =
      config.riverMode === 'edge'
        ? isWide || rng.chance(0.6)
        : isWide
          ? attempt % 3 === 0
          : attempt % 2 === 0;

    if (config.riverMode === 'edge') {
      const amp = (horiz ? H : W) * (0.04 + curv * 0.055);
      if (horiz) {
        const baseY = H - Math.max(config.wallMargin * 0.52, baseWidth * 0.8 + 2.4);
        ctrl.push({ x: -5, y: baseY + rng.range(-amp, amp) });
        ctrl.push({ x: W * 0.28, y: baseY - amp * rng.range(0.4, 1.1) });
        ctrl.push({ x: W * 0.55, y: baseY + amp * rng.range(0.3, 1.0) });
        ctrl.push({ x: W * 0.8, y: baseY - amp * rng.range(0.2, 0.9) });
        ctrl.push({ x: W + 5, y: baseY + rng.range(-amp * 0.5, amp * 0.8) });
      } else {
        const baseX = W - Math.max(config.wallMargin * 0.52, baseWidth * 0.8 + 2.4);
        ctrl.push({ x: baseX + rng.range(-amp, amp), y: -5 });
        ctrl.push({ x: baseX - amp * rng.range(0.4, 1.1), y: H * 0.28 });
        ctrl.push({ x: baseX + amp * rng.range(0.3, 1.0), y: H * 0.55 });
        ctrl.push({ x: baseX - amp * rng.range(0.2, 0.9), y: H * 0.8 });
        ctrl.push({ x: baseX + rng.range(-amp * 0.5, amp * 0.8), y: H + 5 });
      }
    } else {
      // Настоящая меандрирующая река (5–6 опорных точек с крупными естественными излучинами)
      const amp = (horiz ? H : W) * (0.075 + curv * 0.14);
      const sgn = rng.chance(0.5) ? 1 : -1;

      if (horiz) {
        const baseY = H * rng.range(0.36, 0.64);
        ctrl.push({ x: -5, y: clamp(baseY + rng.range(-amp, amp), H * 0.18, H * 0.82) });
        ctrl.push({ x: W * 0.22, y: clamp(baseY + sgn * amp * rng.range(0.65, 1.15), H * 0.16, H * 0.84) });
        ctrl.push({ x: W * 0.5, y: clamp(baseY - sgn * amp * rng.range(0.55, 1.05), H * 0.18, H * 0.82) });
        ctrl.push({ x: W * 0.78, y: clamp(baseY + sgn * amp * rng.range(0.5, 1.0), H * 0.16, H * 0.84) });
        ctrl.push({ x: W + 5, y: clamp(baseY + rng.range(-amp, amp), H * 0.18, H * 0.82) });
      } else {
        const baseX = W * rng.range(0.34, 0.66);
        ctrl.push({ x: clamp(baseX + rng.range(-amp, amp), W * 0.18, W * 0.82), y: -5 });
        ctrl.push({ x: clamp(baseX + sgn * amp * rng.range(0.65, 1.15), W * 0.16, W * 0.84), y: H * 0.22 });
        ctrl.push({ x: clamp(baseX - sgn * amp * rng.range(0.55, 1.05), W * 0.18, W * 0.82), y: H * 0.5 });
        ctrl.push({ x: clamp(baseX + sgn * amp * rng.range(0.5, 1.0), W * 0.16, W * 0.84), y: H * 0.78 });
        ctrl.push({ x: clamp(baseX + rng.range(-amp, amp), W * 0.18, W * 0.82), y: H + 5 });
      }
    }

    const previewCL = resamplePolyline(sampleCatmullRom(ctrl, 14), 2.0);
    let minGateD = 999;
    for (const g of gates) {
      const d = nearestOnPolyline(g.pos, previewCL).dist;
      if (d < minGateD) minGateD = d;
    }

    if (minGateD > bestClearance) {
      bestClearance = minGateD;
      mainCtrl = ctrl;
      mainHorizontal = horiz;
      if (minGateD > baseWidth + 5.0) break;
    }
  }

  const branches: RiverBranch[] = [];
  const islandPolys: Polygon[] = [];
  const sandbars: Polygon[] = [];

  if (config.riverMode === 'island') {
    // --- Раздвоение реки на два живых рукава с островом в середине города ---
    const fullCL = resamplePolyline(sampleCatmullRom(mainCtrl, 18), 1.6);
    const nPts = fullCL.length;
    const splitIdx = Math.max(3, Math.floor(nPts * rng.range(0.24, 0.34)));
    const mergeIdx = Math.min(nPts - 4, Math.floor(nPts * rng.range(0.68, 0.78)));

    const upstream = fullCL.slice(0, splitIdx + 1);
    const midSpan = fullCL.slice(splitIdx, mergeIdx + 1);
    const downstream = fullCL.slice(mergeIdx);

    const islandHalfW = clamp(baseWidth * 1.15 + Math.min(W, H) * 0.055, 5.5, 12.5);
    const leftPts: Vec2[] = [];
    const rightPts: Vec2[] = [];

    for (let i = 0; i < midSpan.length; i++) {
      const t = i / Math.max(1, midSpan.length - 1);
      const bulge = Math.sin(t * Math.PI);
      const prev = midSpan[Math.max(0, i - 1)];
      const next = midSpan[Math.min(midSpan.length - 1, i + 1)];
      const n = perp(norm(sub(next, prev)));

      // Асимметричный живой остров (один рукав шире, второй уже)
      const offL = islandHalfW * Math.pow(bulge, 0.85) * (0.92 + 0.15 * Math.sin(t * Math.PI * 2));
      const offR = islandHalfW * Math.pow(bulge, 0.85) * (0.78 - 0.12 * Math.sin(t * Math.PI * 2));
      leftPts.push(add(midSpan[i], scale(n, offL)));
      rightPts.push(add(midSpan[i], scale(n, -offR)));
    }

    // Основной широкий рукав (вверх + левый рукав + вниз)
    const mainFull = [...upstream.slice(0, -1), ...leftPts, ...downstream.slice(1)];
    const mainBranch = buildBranchWithNaturalWidth(mainFull, baseWidth * 0.82, noise2d, rng, false);

    // Второй рукав (от точки разветвления по правой дуге к слиянию)
    const sideCtrl = [
      fullCL[Math.max(0, splitIdx - 1)],
      ...rightPts.filter((_, idx) => idx % 3 === 0 || idx === rightPts.length - 1),
      fullCL[Math.min(nPts - 1, mergeIdx + 1)],
    ];
    const sideBranch = buildBranchWithNaturalWidth(sideCtrl, baseWidth * 0.62, noise2d, rng, true);

    branches.push(mainBranch, sideBranch);

    // Вычисляем чистый полигон острова между двумя рукавами
    const islandRaw = ensurePositiveWinding(cleanPoly([...leftPts, ...rightPts.slice().reverse()], 0.2));
    if (islandRaw.length >= 3) {
      const islandCarved = diffPolys([islandRaw], [mainBranch.waterPoly, sideBranch.waterPoly]);
      for (const isl of islandCarved) {
        if (polyArea(isl) > 12) islandPolys.push(isl);
      }
    }
  } else if (config.riverMode === 'confluence') {
    // --- Слияние двух рек (основное русло + приток, впадающий под естественным углом) ---
    const mainBranch = buildBranchWithNaturalWidth(mainCtrl, baseWidth, noise2d, rng, false);
    branches.push(mainBranch);

    const cl = mainBranch.centerline;
    const joinIdx = Math.floor(cl.length * rng.range(0.42, 0.62));
    const joinPt = cl[joinIdx];
    const mainDir = norm(
      sub(cl[Math.min(cl.length - 1, joinIdx + 2)], cl[Math.max(0, joinIdx - 2)])
    );
    const sideSign = rng.chance(0.5) ? 1 : -1;
    const sideNormal = scale(perp(mainDir), sideSign);

    // Направляем приток вверх по течению (под острым углом ~45-65° к главному руслу)
    const tribDir = norm(add(scale(sideNormal, 0.85), scale(mainDir, -0.55)));
    const farDist = Math.max(W, H) * 0.85;
    const startPt = add(joinPt, scale(tribDir, farDist));

    const nTrib = perp(tribDir);
    const amp = Math.min(W, H) * (0.05 + curv * 0.08);
    const tribCtrl: Vec2[] = [
      startPt,
      add(lerp(startPt, joinPt, 0.35), scale(nTrib, amp)),
      add(lerp(startPt, joinPt, 0.7), scale(nTrib, -amp * 0.7)),
      add(joinPt, scale(mainDir, 1.5)),
    ];

    const tribBranch = buildBranchWithNaturalWidth(tribCtrl, baseWidth * 0.68, noise2d, rng, false);
    branches.push(tribBranch);
  } else {
    // Обычная меандрирующая река или река вдоль края
    const mainBranch = buildBranchWithNaturalWidth(mainCtrl, baseWidth, noise2d, rng, false);
    branches.push(mainBranch);
  }

  // Объединяем воду и берега всех рукавов в единые полигоны
  const waterPolys = unionPolys(branches.map((b) => b.waterPoly));
  const bankPolys = unionPolys(branches.map((b) => b.bankPoly));

  // Песчаные косы/отмели на внутренних сторонах крутых излучин
  for (const br of branches) {
    for (let i = 4; i < br.centerline.length - 4; i += 6) {
      const pPrev = br.centerline[i - 3];
      const pCurr = br.centerline[i];
      const pNext = br.centerline[i + 3];
      const d1 = norm(sub(pCurr, pPrev));
      const d2 = norm(sub(pNext, pCurr));
      const turn = d1.x * d2.y - d1.y * d2.x;
      if (Math.abs(turn) < 0.14) continue;

      // Внутренняя сторона поворота — здесь намывается песчаная коса
      const inward = scale(perp(d1), turn > 0 ? 1 : -1);
      const hw = (br.widths[i] ?? baseWidth) * 0.5;
      const barCenter = add(pCurr, scale(inward, hw * 0.76));
      const barLen = rng.range(3.2, 5.5);
      const barWid = hw * rng.range(0.32, 0.48);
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
      sandbars.push(ensurePositiveWinding(pts));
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

  // Водные ворота в местах пересечения каждого рукава с городской стеной
  const watergates: { pos: Vec2; angle: number; width: number }[] = [];
  if (config.hasWalls && config.wallType !== 'none' && wallOutline.length >= 3) {
    for (const br of branches) {
      for (const [wA, wB] of polyEdges(wallOutline)) {
        for (let i = 0; i < br.centerline.length - 1; i++) {
          const hit = segmentIntersection(br.centerline[i], br.centerline[i + 1], wA, wB);
          if (hit) {
            if (watergates.some((wg) => dist(wg.pos, hit) < 4.5)) continue;
            const localW = br.widths[i] ?? baseWidth;
            watergates.push({
              pos: hit,
              angle: angleOf(sub(wB, wA)),
              width: localW + 1.2,
            });
          }
        }
      }
    }
  }

  void mainHorizontal;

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

/** Рекурсивно режет зону на естественные (не шахматные!) поля с разными углами и размерами */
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

  // Находим самую длинную сторону и режем поперёк неё с естественным смещением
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
  const offsetDir = longDir;
  const b = polyBounds(poly);
  const span = Math.max(b.w, b.h);
  const origin = add(c, scale(offsetDir, rng.range(-0.16, 0.16) * span));

  // Делаем широкую полосу-междурядье (0.7 клетки) чтобы отделить поля друг от друга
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

/** Естественные поля, луга и сады за стенами (без шахматной сетки!) */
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

  void dot;
  void pointInPoly;
  return fields;
}
