import polygonClipping from 'polygon-clipping';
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
import {
  nearestOnPolyline,
  polylineToRibbon,
  resamplePolyline,
  sampleCatmullRom,
} from '../core/spline';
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
  MoatType,
  OuterDefenseData,
  Pier,
  Polygon,
  PolygonWithHoles,
  RiverBranch,
  RiverData,
  RiverRock,
  Road,
  SeaData,
  Segment,
  Ship,
  Tower,
  Vec2,
} from '../types';

type PCRing = [number, number][];
type PCPoly = PCRing[];

const snapCoord = (v: number): number => Math.round(v * 1000) / 1000;

function toPC(poly: Polygon): PCPoly {
  if (poly.length < 3) return [];
  const ring: PCRing = poly.map((p) => [snapCoord(p.x), snapCoord(p.y)]);
  ring.push([ring[0][0], ring[0][1]]);
  return [ring];
}

function pwhToPC(pwh: PolygonWithHoles): PCPoly {
  const rings: PCRing[] = [];
  const outer: PCRing = pwh.outer.map((p) => [snapCoord(p.x), snapCoord(p.y)]);
  outer.push([outer[0][0], outer[0][1]]);
  rings.push(outer);
  for (const h of pwh.holes) {
    if (h.length < 3) continue;
    const hr: PCRing = h.map((p) => [snapCoord(p.x), snapCoord(p.y)]);
    hr.push([hr[0][0], hr[0][1]]);
    rings.push(hr);
  }
  return rings;
}

function pcToPWHList(mp: polygonClipping.MultiPolygon): PolygonWithHoles[] {
  const out: PolygonWithHoles[] = [];
  for (const poly of mp) {
    if (!poly[0] || poly[0].length < 4) continue;
    const outer = ensurePositiveWinding(
      cleanPoly(
        poly[0].slice(0, -1).map(([x, y]) => ({ x, y })),
        0.05
      )
    );
    if (outer.length < 3 || polyArea(outer) < 0.8) continue;
    const holes: Polygon[] = [];
    for (let h = 1; h < poly.length; h++) {
      const hole = ensurePositiveWinding(
        cleanPoly(
          poly[h].slice(0, -1).map(([x, y]) => ({ x, y })),
          0.05
        )
      );
      if (hole.length >= 3 && polyArea(hole) > 0.8) holes.push(hole);
    }
    out.push({ outer, holes });
  }
  return out;
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothPolyline(pts: Vec2[], passes = 5): Vec2[] {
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

/**
 * ПОРТОВЫЙ ГОРОД: генерирует море/бухту, береговую линию, каменную портовую набережную,
 * пирсы/причалы, швартовые тумбы, маячные башни и пришвартованные корабли/лодки!
 */
export function generateSea(
  config: CityConfig,
  wallOuterPoly: Polygon,
  rng: RNG
): SeaData | null {
  if (config.seaSide === 'none') return null;

  const W = config.gridWidth;
  const H = config.gridHeight;
  const side = config.seaSide;
  const noise = createNoise2D(() => rng.next());
  const wb = polyBounds(wallOuterPoly);

  // Определяем базовую линию берега чуть снаружи морской стороны города
  const coastPts: Vec2[] = [];
  const steps = 36;

  if (side === 'south' || side === 'north') {
    const isSouth = side === 'south';
    const baseLineY = isSouth
      ? clamp(wb.maxY + 2.8, H * 0.68, H * 0.84)
      : clamp(wb.minY - 2.8, H * 0.16, H * 0.32);

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = lerpNum(-6, W + 6, t);
      // Лёгкая природная бухта в центре города + плавный шум
      const harborBay = Math.sin(t * Math.PI) * 2.8;
      const n = noise(x * 0.025, 4.1) * 4.2 + noise(x * 0.06, 1.3) * 1.4;
      const y = isSouth ? baseLineY - harborBay + n : baseLineY + harborBay + n;
      coastPts.push({ x, y: clamp(y, 6, H - 6) });
    }
  } else {
    const isEast = side === 'east';
    const baseLineX = isEast
      ? clamp(wb.maxX + 2.8, W * 0.68, W * 0.84)
      : clamp(wb.minX - 2.8, W * 0.16, W * 0.32);

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = lerpNum(-6, H + 6, t);
      const harborBay = Math.sin(t * Math.PI) * 2.8;
      const n = noise(4.1, y * 0.025) * 4.2 + noise(1.3, y * 0.06) * 1.4;
      const x = isEast ? baseLineX - harborBay + n : baseLineX + harborBay + n;
      coastPts.push({ x: clamp(x, 6, W - 6), y });
    }
  }

  const smoothCoast = smoothPolyline(coastPts, 4);

  // Полигон моря и берегового пляжа/отмели
  let waterRaw: Vec2[];
  let beachRaw: Vec2[];
  const beachShift = 2.6;

  if (side === 'south') {
    waterRaw = [...smoothCoast, { x: W + 8, y: H + 8 }, { x: -8, y: H + 8 }];
    beachRaw = [
      ...smoothCoast.map((p) => ({ x: p.x, y: p.y - beachShift })),
      { x: W + 8, y: H + 8 },
      { x: -8, y: H + 8 },
    ];
  } else if (side === 'north') {
    waterRaw = [{ x: -8, y: -8 }, { x: W + 8, y: -8 }, ...smoothCoast.slice().reverse()];
    beachRaw = [
      { x: -8, y: -8 },
      { x: W + 8, y: -8 },
      ...smoothCoast.slice().reverse().map((p) => ({ x: p.x, y: p.y + beachShift })),
    ];
  } else if (side === 'east') {
    waterRaw = [...smoothCoast, { x: W + 8, y: H + 8 }, { x: W + 8, y: -8 }];
    beachRaw = [
      ...smoothCoast.map((p) => ({ x: p.x - beachShift, y: p.y })),
      { x: W + 8, y: H + 8 },
      { x: W + 8, y: -8 },
    ];
  } else {
    waterRaw = [{ x: -8, y: -8 }, ...smoothCoast, { x: -8, y: H + 8 }];
    beachRaw = [
      { x: -8, y: -8 },
      ...smoothCoast.map((p) => ({ x: p.x + beachShift, y: p.y })),
      { x: -8, y: H + 8 },
    ];
  }

  const waterPoly = ensurePositiveWinding(cleanPoly(waterRaw, 0.1));
  const beachPoly = ensurePositiveWinding(cleanPoly(beachRaw, 0.1));

  // Каменная портовая набережная напротив центра города (от 22% до 78% длины побережья)
  const qStartIdx = Math.floor(smoothCoast.length * 0.22);
  const qEndIdx = Math.ceil(smoothCoast.length * 0.78);
  const quaySpan = smoothCoast.slice(qStartIdx, qEndIdx + 1);
  const seaOut: Vec2 =
    side === 'south'
      ? { x: 0, y: 1 }
      : side === 'north'
        ? { x: 0, y: -1 }
        : side === 'east'
          ? { x: 1, y: 0 }
          : { x: -1, y: 0 };

  const quayPoly = polylineToRibbon(
    quaySpan.map((p) => add(p, scale(seaOut, -0.9))),
    1.8
  );

  // --- ПИРСЫ И ПРИЧАЛЫ В ГАВАНИ ---
  const pierCount = clamp(Math.round(config.pierCount), 1, 6);
  const piers: Pier[] = [];
  const ships: Ship[] = [];
  const sailColors = ['#e8dec8', '#b83c32', '#355e8a', '#c99c38', '#44704c'];

  const harborSpanLen = quaySpan.length;
  for (let i = 0; i < pierCount; i++) {
    const frac = pierCount === 1 ? 0.5 : 0.12 + (i / (pierCount - 1)) * 0.76;
    const idx = clamp(Math.round(frac * (harborSpanLen - 1)), 1, harborSpanLen - 2);
    const rootPt = add(quaySpan[idx], scale(seaOut, -1.2));

    const maxLen =
      side === 'south'
        ? H - rootPt.y - 3.5
        : side === 'north'
          ? rootPt.y - 3.5
          : side === 'east'
            ? W - rootPt.x - 3.5
            : rootPt.x - 3.5;

    const pLen = clamp(rng.range(10.5, 16.5), 7.5, Math.max(7.5, maxLen));
    const isStone = i === 0 || i === pierCount - 1;
    const pWid = isStone ? rng.range(2.8, 3.6) : rng.range(2.1, 2.8);
    const pDir = rotate(seaOut, rng.range(-0.06, 0.06));
    const endPt = add(rootPt, scale(pDir, pLen));
    const pAng = angleOf(pDir);
    const pPerp = perp(pDir);

    const hl = pLen * 0.5;
    const hw = pWid * 0.5;
    const c = lerp(rootPt, endPt, 0.5);
    const localRect: Vec2[] = [
      { x: -hl, y: -hw },
      { x: hl, y: -hw },
      { x: hl, y: hw },
      { x: -hl, y: hw },
    ];
    const polygon = ensurePositiveWinding(localRect.map((p) => add(c, rotate(p, pAng))));

    const bollards: Vec2[] = [];
    for (let d = 3.0; d < pLen - 0.8; d += 3.2) {
      bollards.push(add(add(rootPt, scale(pDir, d)), scale(pPerp, hw - 0.25)));
      bollards.push(add(add(rootPt, scale(pDir, d)), scale(pPerp, -(hw - 0.25))));
    }

    piers.push({ start: rootPt, end: endPt, width: pWid, angle: pAng, style: isStone ? 'stone' : 'wood', polygon, bollards });

    // Швартуем 1–2 корабля/лодки сбоку от каждого пирса!
    for (const sideSgn of [-1, 1]) {
      if (sideSgn === 1 && !rng.chance(0.58)) continue;
      const kind = rng.weightedPick([
        { value: 'cog' as const, weight: 45 },
        { value: 'boat' as const, weight: 38 },
        { value: 'galley' as const, weight: 17 },
      ]);
      const shipLen = kind === 'galley' ? 8.2 : kind === 'cog' ? 6.4 : 3.2;
      const shipWid = kind === 'galley' ? 2.4 : kind === 'cog' ? 2.6 : 1.35;
      const along = rng.range(Math.max(3.8, pLen * 0.4), Math.max(4.5, pLen - 1.5));
      const shipPos = add(
        add(rootPt, scale(pDir, along)),
        scale(pPerp, sideSgn * (hw + shipWid * 0.5 + 0.55))
      );

      if (shipPos.x < 3 || shipPos.x > W - 3 || shipPos.y < 3 || shipPos.y > H - 3) continue;
      if (ships.some((sh) => dist(sh.pos, shipPos) < (sh.length + shipLen) * 0.55)) continue;
      if (piers.some((pr) => pointInPoly(shipPos, pr.polygon))) continue;

      ships.push({
        pos: shipPos,
        angle: pAng + (rng.chance(0.5) ? 0 : Math.PI) + rng.range(-0.08, 0.08),
        length: shipLen,
        width: shipWid,
        kind,
        sailColor: rng.pick(sailColors),
      });
    }
  }

  // Две маячные башни на концах главных каменных молов
  const harborBeacons: Tower[] = [];
  if (piers.length > 0) {
    harborBeacons.push({
      center: piers[0].end,
      radius: 1.9,
      shape: 'round',
      angle: 0,
      isGatehouse: false,
    });
    if (piers.length > 1) {
      harborBeacons.push({
        center: piers[piers.length - 1].end,
        radius: 1.9,
        shape: 'round',
        angle: 0,
        isGatehouse: false,
      });
    }
  }

  return {
    side,
    waterPoly,
    beachPoly,
    quayPoly,
    coastLine: smoothCoast,
    piers,
    ships,
    harborBeacons,
  };
}

/**
 * НАСТОЯЩЕЕ БУЛЕВО ОБЪЕДИНЕНИЕ ВСЕЙ ВОДЫ (море + река + каналы подпитки + водный ров МИНУС острова)!
 * Жёсткое правило: если нет ни реки, ни моря — водный ров НИКОГДА не попадает в unifiedWater.
 */
export function buildUnifiedWaterPolys(
  moatPoly: PolygonWithHoles[],
  effectiveMoatType: MoatType,
  river: RiverData | null,
  sea: SeaData | null
): { unifiedWater: PolygonWithHoles[]; unifiedWaterBanks: PolygonWithHoles[] } {
  const waterParts: PCPoly[] = [];
  const bankParts: PCPoly[] = [];

  const allowWaterMoat = effectiveMoatType === 'water' && (river !== null || sea !== null);

  if (allowWaterMoat) {
    for (const m of moatPoly) {
      if (m.outer.length >= 3) {
        waterParts.push(pwhToPC(m));
        const expOuter = offsetPoly(m.outer, -1.15);
        const shrunkHoles = m.holes
          .map((h) => offsetPoly(h, 0.95))
          .filter((h) => h.length >= 3);
        if (expOuter.length >= 3) {
          bankParts.push(pwhToPC({ outer: expOuter, holes: shrunkHoles }));
        }
      }
    }
  }

  if (sea && sea.waterPoly.length >= 3) {
    waterParts.push(toPC(sea.waterPoly));
    if (sea.beachPoly.length >= 3) bankParts.push(toPC(sea.beachPoly));
  }

  if (river) {
    for (const wp of river.waterPolys) {
      if (wp.length >= 3) waterParts.push(toPC(wp));
    }
    for (const fp of river.moatFeederPolys) {
      if (fp.length >= 3) {
        waterParts.push(toPC(fp));
        const fBank = offsetPoly(fp, -1.0);
        if (fBank.length >= 3) bankParts.push(toPC(fBank));
      }
    }
    for (const bp of river.bankPolys) {
      if (bp.length >= 3) bankParts.push(toPC(bp));
    }
  }

  let unifiedWater: PolygonWithHoles[] = [];
  let unifiedWaterBanks: PolygonWithHoles[] = [];

  try {
    if (waterParts.length > 0) {
      let merged =
        waterParts.length === 1
          ? [waterParts[0]]
          : polygonClipping.union(waterParts[0], ...waterParts.slice(1));
      if (river && river.islandPolys.length > 0) {
        const islPC = river.islandPolys.filter((p) => p.length >= 3).map(toPC);
        if (islPC.length > 0) {
          merged = polygonClipping.difference(merged, ...islPC);
        }
      }
      unifiedWater = pcToPWHList(merged);
    }
  } catch {
    unifiedWater = [
      ...(allowWaterMoat ? moatPoly : []),
      ...(sea ? [{ outer: sea.waterPoly, holes: [] }] : []),
      ...(river ? river.waterPolys.map((p) => ({ outer: p, holes: [] })) : []),
    ];
  }

  try {
    if (bankParts.length > 0) {
      const mergedB =
        bankParts.length === 1
          ? [bankParts[0]]
          : polygonClipping.union(bankParts[0], ...bankParts.slice(1));
      unifiedWaterBanks = pcToPWHList(mergedB);
    }
  } catch {
    unifiedWaterBanks = river
      ? river.bankPolys.map((p) => ({ outer: p, holes: [] }))
      : [];
  }

  return { unifiedWater, unifiedWaterBanks };
}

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
    const n1 = noise2d(p.x * 0.032 + phase, p.y * 0.032);
    const n2 = noise2d(p.x * 0.085 - phase, p.y * 0.085);
    const mult = 1.0 + n1 * 0.22 + n2 * 0.07;
    const w = clamp(baseW * mult, 1.9, baseW * 1.48);
    widths.push(w);
    halfWidths.push(w * 0.5);
  }

  const waterPoly = polylineToVariableRibbon(centerline, halfWidths, 0);
  const bankPoly = polylineToVariableRibbon(centerline, halfWidths, 1.35);
  return { centerline, widths, waterPoly, bankPoly };
}

/**
 * ПЛАВНАЯ ОРГАНИЧНАЯ РЕКА v5:
 * - Ультра-гладкий сплайн (5 проходов сглаживания) и мягкое расширение устья при впадении в море!
 * - До 6 ЕСТЕСТВЕННЫХ островов разной длины и размера (компактные речные острова и протоки,
 *   НЕ гигантский симметричный «глаз» от северной стены до южной!).
 * - До 5 притоков, вливающихся по касательной под острым естественным углом.
 * - При реке вдоль города (`edge`) или у моря — водный ров соединяется с водой каналами подпитки!
 */
export function generateRiver(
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
  const baseWidth = clamp(config.riverWidth, 2.6, 10.5);
  const curv = clamp(config.riverCurviness, 0.05, 1.0);
  const bends = clamp(Math.round(config.riverBends), 1, 6);
  const splits =
    config.riverMode === 'edge' ? 0 : clamp(Math.round(config.riverSplits), 0, 6);
  const tribs =
    config.riverMode === 'edge' ? 0 : clamp(Math.round(config.riverTributaries), 0, 5);

  const noise2d = createNoise2D(() => rng.next());
  const isWide = W >= H * 1.08;

  // Если город портовый — направляем реку прямо в море (сверху вниз на южное море и т. д.)!
  let axisAngleRad: number;
  if (Math.abs(config.riverAngle) > 1) {
    axisAngleRad = (config.riverAngle * Math.PI) / 180;
  } else if (sea && config.riverMode === 'through') {
    axisAngleRad =
      sea.side === 'south'
        ? Math.PI * 0.5
        : sea.side === 'north'
          ? -Math.PI * 0.5
          : sea.side === 'east'
            ? 0
            : Math.PI;
  } else if (config.riverMode === 'edge') {
    axisAngleRad = isWide ? 0 : Math.PI * 0.5;
  } else {
    axisAngleRad = isWide ? Math.PI * 0.5 : 0;
  }

  const flowAxis: Vec2 = { x: Math.cos(axisAngleRad), y: Math.sin(axisAngleRad) };
  const sideAxis = perp(flowAxis);
  const diag = Math.hypot(W, H) * 0.62;
  const center0: Vec2 = { x: W * 0.5, y: H * 0.5 };

  let bestCL: Vec2[] = [];
  let bestClearance = -1;

  const tryOffsets =
    config.riverMode === 'edge'
      ? [0.44, -0.44]
      : [0.06, -0.06, 0.14, -0.14, 0, 0.2, -0.2];

  const bendSign = rng.chance(0.5) ? 1 : -1;
  const bendPhase = rng.range(0, Math.PI * 0.8);

  for (const fracOff of tryOffsets) {
    const lateralShift =
      config.riverMode === 'edge'
        ? (Math.min(W, H) * 0.5 - Math.max(config.wallMargin * 0.36, baseWidth * 0.72 + 2.8)) *
          Math.sign(fracOff)
        : Math.min(W, H) * fracOff;

    const origin = add(center0, scale(sideAxis, lateralShift));
    const maxAmp =
      config.riverMode === 'edge'
        ? Math.min(W, H) * (0.02 + curv * 0.04)
        : Math.min(W, H) * (0.035 + curv * 0.125);

    const ctrlCount = Math.max(6, bends * 2 + 4);
    const ctrl: Vec2[] = [];
    for (let i = 0; i < ctrlCount; i++) {
      const t = i / (ctrlCount - 1);
      const along = lerpNum(-diag, diag, t);
      const wave = Math.sin(t * Math.PI * bends + bendPhase) * bendSign;
      const harmonic = Math.sin(t * Math.PI * (bends * 1.65) + 1.3) * 0.24;
      const lateral = (wave + harmonic) * maxAmp;
      ctrl.push(add(add(origin, scale(flowAxis, along)), scale(sideAxis, lateral)));
    }

    const cl = smoothPolyline(resamplePolyline(sampleCatmullRom(ctrl, 22), 1.4), 5);
    const visibleCL = cl.filter(
      (p) => p.x >= -8 && p.x <= W + 8 && p.y >= -8 && p.y <= H + 8
    );
    const useCL = visibleCL.length >= 8 ? visibleCL : cl;

    let minGateD = 999;
    for (const g of gates) {
      const d = nearestOnPolyline(g.pos, useCL).dist;
      if (d < minGateD) minGateD = d;
    }

    if (minGateD > bestClearance) {
      bestClearance = minGateD;
      bestCL = useCL;
      if (minGateD > baseWidth + 5.5) break;
    }
  }

  const baseCL = bestCL;
  const nPts = baseCL.length;
  if (nPts < 2) return null;

  const branches: RiverBranch[] = [];
  const islandPolys: Polygon[] = [];
  const sandbars: Polygon[] = [];

  // --- КОМПАКТНЫЕ ЕСТЕСТВЕННЫЕ ОСТРОВА И ПРОТОКИ (0..6, БЕЗ «ГЛАЗА ОТ СТЕНЫ ДО СТЕНЫ»!) ---
  const mainShifted = baseCL.slice();
  interface AnabranchSpec {
    t0: number;
    t1: number;
    side: 1 | -1;
    bulge: number;
    skew: number;
    isLarge: boolean;
  }
  const anabranches: AnabranchSpec[] = [];

  if (splits > 0 && nPts >= 16) {
    // Каждый остров занимает компактный отрезок 15–28% длины русла (а не 70% карты!)
    // Первый остров чуть крупнее (обжитой), остальные — живые разноразмерные островки по течению
    const startT = 0.14;
    const endT = sea ? 0.76 : 0.86;
    const spanAvail = endT - startT;
    const slot = spanAvail / splits;

    let curSide: 1 | -1 = rng.chance(0.5) ? 1 : -1;
    for (let s = 0; s < splits; s++) {
      const isLarge = s === 0 || (splits >= 3 && s === Math.floor(splits / 2));
      const maxFrac = splits === 1 ? 0.34 : Math.min(0.84, 0.74);
      const lenT = Math.min(
        splits === 1 ? rng.range(0.24, 0.33) : slot * rng.range(0.62, maxFrac),
        0.34
      );
      const tCenter = startT + (s + 0.5) * slot + rng.range(-slot * 0.08, slot * 0.08);
      const t0 = clamp(tCenter - lenT * 0.5, 0.08, 0.82);
      const t1 = clamp(tCenter + lenT * 0.5, t0 + 0.1, 0.92);

      // Привязываем сторону протоки к внутренней стороне естественной излучины
      const midIdx = clamp(Math.floor(((t0 + t1) * 0.5) * (nPts - 1)), 2, nPts - 3);
      const pPrev = baseCL[Math.max(0, midIdx - 4)];
      const pMid = baseCL[midIdx];
      const pNext = baseCL[Math.min(nPts - 1, midIdx + 4)];
      const d1 = norm(sub(pMid, pPrev));
      const d2 = norm(sub(pNext, pMid));
      const crossTurn = d1.x * d2.y - d1.y * d2.x;
      const side: 1 | -1 = Math.abs(crossTurn) > 0.07 ? (crossTurn > 0 ? 1 : -1) : curSide;
      curSide = side === 1 ? -1 : 1;

      const bulge = isLarge
        ? clamp(baseWidth * 1.45 + rng.range(4.2, 6.8), 9.5, 16.5)
        : clamp(baseWidth * 0.95 + rng.range(2.6, 4.5), 6.2, 11.5);

      anabranches.push({
        t0,
        t1,
        side,
        bulge,
        skew: rng.range(0.35, 0.65),
        isLarge,
      });
    }

    // Основное русло лишь чуть-чуть (~20%) сдвигается в противоположную сторону
    for (let i = 0; i < nPts; i++) {
      const t = i / Math.max(1, nPts - 1);
      const prev = baseCL[Math.max(0, i - 1)];
      const next = baseCL[Math.min(nPts - 1, i + 1)];
      const n = perp(norm(sub(next, prev)));

      for (const ab of anabranches) {
        if (t > ab.t0 && t < ab.t1) {
          const u = (t - ab.t0) / (ab.t1 - ab.t0);
          const env = Math.sin(u * Math.PI);
          mainShifted[i] = add(mainShifted[i], scale(n, -ab.side * ab.bulge * 0.2 * env));
          break;
        }
      }
    }
  }

  const mainSmooth = smoothPolyline(mainShifted, 6);
  const mainBranch = buildBranchFromPoints(
    mainSmooth,
    (t) => {
      // Если река впадает в море — устье красиво расширяется в 1.75 раза!
      const estuaryBoost = sea && t > 0.62 ? 1.0 + Math.pow((t - 0.62) / 0.38, 1.5) * 0.8 : 1.0;
      const tribGrow = tribs > 0 ? 0.76 + 0.28 * clamp((t - 0.25) / 0.55, 0, 1) : 1.0;
      let w = baseWidth * tribGrow * estuaryBoost;
      for (const ab of anabranches) {
        if (t > ab.t0 && t < ab.t1) {
          const u = (t - ab.t0) / (ab.t1 - ab.t0);
          w *= 1.0 - 0.24 * Math.sin(u * Math.PI);
        }
      }
      return w;
    },
    noise2d,
    rng
  );
  branches.push(mainBranch);

  // Строим каждую боковую протоку и её асимметричный остров
  for (const ab of anabranches) {
    const iStart = clamp(Math.floor(ab.t0 * (nPts - 1)), 1, nPts - 6);
    const iEnd = clamp(Math.ceil(ab.t1 * (nPts - 1)), iStart + 4, nPts - 2);
    const sidePts: Vec2[] = [];
    const mainSeg: Vec2[] = [];

    sidePts.push(mainSmooth[Math.max(0, iStart - 1)]);
    for (let i = iStart; i <= iEnd; i++) {
      const u = (i - iStart) / Math.max(1, iEnd - iStart);
      const prev = mainSmooth[Math.max(0, i - 1)];
      const next = mainSmooth[Math.min(nPts - 1, i + 1)];
      const n = perp(norm(sub(next, prev)));

      const warpedU = Math.pow(clamp(u, 0, 1), Math.log(0.5) / Math.log(ab.skew));
      const shapeEnv = Math.pow(Math.sin(warpedU * Math.PI), 1.15);
      const wobble = 1.0 + noise2d(mainSmooth[i].x * 0.055, mainSmooth[i].y * 0.055) * 0.2;
      const pt = add(mainSmooth[i], scale(n, ab.side * ab.bulge * shapeEnv * wobble));
      sidePts.push(pt);
      mainSeg.push(mainSmooth[i]);
    }
    sidePts.push(mainSmooth[Math.min(nPts - 1, iEnd + 1)]);

    const smoothSide = smoothPolyline(sidePts, 5);
    const sideBranch = buildBranchFromPoints(
      smoothSide,
      (u) => baseWidth * (ab.isLarge ? 0.5 : 0.4) * (0.85 + 0.25 * Math.sin(u * Math.PI)),
      noise2d,
      rng
    );
    branches.push(sideBranch);

    const innerSide = smoothSide.slice(1, -1);
    if (innerSide.length >= 3 && mainSeg.length >= 3) {
      const rawIsl = ensurePositiveWinding(
        cleanPoly([...mainSeg, ...innerSide.slice().reverse()], 0.18)
      );
      const carved = diffPolys([rawIsl], [mainBranch.waterPoly, sideBranch.waterPoly]);
      for (const isl of carved) {
        if (polyArea(isl) > 12) islandPolys.push(isl);
      }
    }
  }

  // --- ПРИТОКИ (0..5), равномерно распределённые с чередованием сторон и плавным впадением ---
  for (let tr = 0; tr < tribs; tr++) {
    const cl = mainBranch.centerline;
    if (cl.length < 10) continue;

    const maxJoinT = sea ? 0.68 : 0.8;
    const tJoin = lerpNum(0.22, maxJoinT, (tr + 0.5) / tribs) + rng.range(-0.04, 0.04);
    const joinIdx = clamp(Math.round(tJoin * (cl.length - 1)), 4, cl.length - 5);
    const joinPt = cl[joinIdx];
    const afterPt = cl[Math.min(cl.length - 1, joinIdx + 2)];
    const flowDir = norm(sub(afterPt, joinPt));
    const sideSign = tr % 2 === 0 ? 1 : -1;
    const sideN = scale(perp(flowDir), sideSign);

    const entryDir = norm(add(scale(sideN, 0.72), scale(flowDir, -0.69)));
    const farDist = Math.max(W, H) * 0.85;
    const startPt = add(joinPt, scale(entryDir, farDist));

    const p1 = add(
      lerp(startPt, joinPt, 0.35),
      scale(perp(entryDir), sideSign * (3.5 + curv * 5.0))
    );
    const p2 = add(
      lerp(startPt, joinPt, 0.68),
      scale(perp(entryDir), -sideSign * (2.5 + curv * 3.0))
    );
    const p3 = add(joinPt, add(scale(flowDir, -8.5), scale(sideN, 4.2)));
    const mergePt = add(joinPt, scale(flowDir, 2.2));

    const tribCL = smoothPolyline(
      resamplePolyline(sampleCatmullRom([startPt, p1, p2, p3, joinPt, mergePt], 20), 1.5),
      5
    );

    const tribWidthFrac = tr === 0 ? 0.56 : rng.range(0.4, 0.52);
    const tribBranch = buildBranchFromPoints(
      tribCL,
      (t) => baseWidth * tribWidthFrac * (0.78 + 0.25 * t),
      noise2d,
      rng
    );
    branches.push(tribBranch);
  }

  // --- КАНАЛЫ ПОДПИТКИ РВА (если река идёт вдоль города `edge`, ров гидрологически уходит в реку!) ---
  const moatFeederPolys: Polygon[] = [];
  if (config.riverMode === 'edge' && effectiveMoatType === 'water' && moatPoly.length > 0) {
    const moatOuter = moatPoly[0].outer;
    const cl = mainBranch.centerline;

    const pairs: { rPt: Vec2; mPt: Vec2; d: number }[] = [];
    for (let i = 3; i < cl.length - 3; i += 3) {
      const rPt = cl[i];
      const hit = nearestOnPolyline(rPt, [...moatOuter, moatOuter[0]]);
      if (hit.dist < 30) {
        pairs.push({ rPt, mPt: hit.point, d: hit.dist });
      }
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
      const pStart = add(ch.rPt, scale(dir, -1.2));
      const pEnd = add(ch.mPt, scale(dir, config.moatWidth * 0.6));
      const canalW = clamp(config.moatWidth * 0.5, 1.6, 3.0);
      const rib = polylineToRibbon([pStart, pEnd], canalW);
      if (rib.length >= 3) moatFeederPolys.push(rib);
    }
  }

  const waterPolys = unionPolys(branches.map((b) => b.waterPoly));
  const bankPolys = unionPolys(branches.map((b) => b.bankPoly));

  // Речные валуны (исключаем попадание на острова и в открытое море)
  const rocks: RiverRock[] = [];
  for (const br of branches) {
    for (let i = 2; i < br.centerline.length - 2; i += 2) {
      if (!rng.chance(0.42)) continue;
      const p = br.centerline[i];
      if (sea && pointInPoly(p, sea.waterPoly)) continue;
      const next = br.centerline[Math.min(br.centerline.length - 1, i + 1)];
      const flowDir = norm(sub(next, p));
      const n = perp(flowDir);
      const hw = (br.widths[i] ?? baseWidth) * 0.5;
      const side = rng.chance(0.5) ? 1 : -1;

      const inWater = rng.chance(0.4);
      const lat = inWater ? rng.range(0.15, 0.7) * hw * side : rng.range(0.88, 1.15) * hw * side;
      const pos = add(p, scale(n, lat));
      if (islandPolys.some((isl) => pointInPoly(pos, isl))) continue;

      rocks.push({
        pos,
        rx: rng.range(0.32, inWater ? 0.7 : 0.85),
        ry: rng.range(0.24, inWater ? 0.52 : 0.62),
        angle: rng.range(0, Math.PI),
        flowAngle: angleOf(flowDir),
        inWater,
      });
    }
  }

  // Песчаные косы на внутренних поворотах
  for (const br of branches) {
    for (let i = 5; i < br.centerline.length - 5; i += 8) {
      const pPrev = br.centerline[i - 3];
      const pCurr = br.centerline[i];
      const pNext = br.centerline[i + 3];
      if (sea && pointInPoly(pCurr, sea.waterPoly)) continue;
      const d1 = norm(sub(pCurr, pPrev));
      const d2 = norm(sub(pNext, pCurr));
      const turn = d1.x * d2.y - d1.y * d2.x;
      if (Math.abs(turn) < 0.09) continue;

      const inward = scale(perp(d1), turn > 0 ? 1 : -1);
      const hw = (br.widths[i] ?? baseWidth) * 0.5;
      const barCenter = add(pCurr, scale(inward, hw * 0.82));
      const barLen = rng.range(3.0, 5.2);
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
    rocks,
    embankmentPolys,
    watergates,
    moatFeederPolys,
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

  const halfGap = 0.42;
  const far = 340;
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
  moatPoly: PolygonWithHoles[],
  outerDefense: OuterDefenseData | null,
  sea: SeaData | null,
  river: RiverData | null,
  roads: Road[],
  suburbRoads: Road[],
  outsideBuildingPolys: Polygon[],
  rng: RNG
): FarmField[] {
  if (!config.hasFields || config.fieldDensity <= 0.05) return [];

  const W = config.gridWidth;
  const H = config.gridHeight;
  const mapRect = ensurePositiveWinding(rectPoly(0.8, 0.8, W - 1.6, H - 1.6));

  const clips: Polygon[] = [];
  if (outerDefense && outerDefense.palisadeOutline.length >= 3) {
    const outMask = offsetPoly(outerDefense.palisadeOutline, -2.0);
    clips.push(outMask.length >= 3 ? outMask : outerDefense.palisadeOutline);
  } else if (moatPoly.length > 0 && moatPoly[0].outer.length >= 3) {
    const mMask = offsetPoly(moatPoly[0].outer, -1.8);
    clips.push(mMask.length >= 3 ? mMask : moatPoly[0].outer);
  } else if (wallOuterPoly.length >= 3) {
    const cityMask = offsetPoly(wallOuterPoly, -2.4);
    clips.push(cityMask.length >= 3 ? cityMask : wallOuterPoly);
  }

  if (outerDefense) {
    for (const rav of outerDefense.ravelins) {
      const rPad = rav.glacisPoly ?? offsetPoly(rav.polygon, -2.4);
      if (rPad.length >= 3) clips.push(rPad);
    }
  }

  if (sea && sea.beachPoly.length >= 3) {
    const sMask = offsetPoly(sea.beachPoly, -1.5);
    clips.push(sMask.length >= 3 ? sMask : sea.beachPoly);
  }

  for (const ob of outsideBuildingPolys) {
    if (ob.length >= 3) {
      const pad = offsetPoly(ob, -2.0);
      clips.push(pad.length >= 3 ? pad : ob);
    }
  }

  if (river) {
    for (const bp of river.bankPolys) {
      const rMask = offsetPoly(bp, -0.9);
      clips.push(rMask.length >= 3 ? rMask : bp);
    }
    for (const fp of river.moatFeederPolys) {
      const fMask = offsetPoly(fp, -1.2);
      clips.push(fMask.length >= 3 ? fMask : fp);
    }
  }

  for (const r of [...roads, ...suburbRoads]) {
    if (r.polygon.length >= 3) {
      const exp = offsetPoly(r.polygon, -1.2);
      clips.push(exp.length >= 3 ? exp : r.polygon);
    }
  }

  const outerZones = diffPolys([mapRect], clips);
  const fields: FarmField[] = [];
  let seq = 0;

  for (const zone of outerZones) {
    if (polyArea(zone) < 22) continue;
    const plots: Polygon[] = [];
    splitFieldZone(zone, 28, 190, 0, rng, plots);

    for (const p of plots) {
      if (!rng.chance(config.fieldDensity)) continue;
      const cleaned = ensurePositiveWinding(cleanPoly(p, 0.18));
      const area = polyArea(cleaned);
      if (cleaned.length < 3 || area < 20) continue;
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
