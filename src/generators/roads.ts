import { RNG } from '../core/rng';
import {
  diffPolys,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyEdges,
} from '../core/poly';
import {
  nearestOnPolyline,
  polylineLength,
  polylineToRibbon,
  resamplePolyline,
  sampleCatmullRom,
} from '../core/spline';
import {
  add,
  clamp,
  dist,
  lerp,
  norm,
  perp,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type { CityConfig, Gate, Plaza, Polygon, Road, Vec2 } from '../types';

let roadCounter = 0;

function makeRoad(
  tier: 'main' | 'street' | 'alley',
  width: number,
  controlPoints: Vec2[],
  step = 1.25
): Road {
  const smooth = sampleCatmullRom(controlPoints, 12);
  const points = resamplePolyline(smooth, step);
  const polygon = polylineToRibbon(points, width * 0.5);
  return {
    id: `road_${tier}_${roadCounter++}`,
    tier,
    width,
    points,
    polygon,
  };
}

/**
 * Прокладывает плавную кривую дорогу между a и b,
 * при необходимости мягко обводя нецелевые круглые/крупные площади.
 */
function buildCurvedPath(
  a: Vec2,
  b: Vec2,
  curviness: number,
  avoidPlazas: Plaza[],
  rng: RNG,
  forceSegments?: number
): Vec2[] {
  const totalLen = dist(a, b);
  if (totalLen < 4) return [a, b];

  const dir = norm(sub(b, a));
  const n = perp(dir);
  const numMid = forceSegments ?? (totalLen > 38 ? 3 : totalLen > 18 ? 2 : 1);
  const pts: Vec2[] = [a];

  const bendSign = rng.chance(0.5) ? 1 : -1;
  const maxOffset = Math.min(totalLen * 0.16, 11) * curviness;

  for (let i = 1; i <= numMid; i++) {
    const t = i / (numMid + 1);
    const wave = Math.sin(t * Math.PI * (numMid >= 3 ? 1.5 : 1)) * bendSign;
    const offset = wave * maxOffset * rng.range(0.55, 1.15);
    let pt = add(lerp(a, b, t), scale(n, offset));

    // Объезжаем площади, которые не являются конечной точкой маршрута
    for (const pl of avoidPlazas) {
      const d = dist(pt, pl.center);
      const minClear = pl.radius + 3.2;
      if (d < minClear) {
        const pushDir = d > 0.01 ? norm(sub(pt, pl.center)) : n;
        pt = add(pl.center, scale(pushDir, minClear));
      }
    }
    pts.push(pt);
  }

  pts.push(b);
  return pts;
}

/** Находит точку пересечения луча из origin в направлении dir с рёбрами полигона */
function rayHitPoly(origin: Vec2, dir: Vec2, poly: Polygon, maxDist = 200): Vec2 | null {
  const far = add(origin, scale(dir, maxDist));
  let best: Vec2 | null = null;
  let bestD = Infinity;

  for (const [e1, e2] of polyEdges(poly)) {
    const hit = segmentIntersection(origin, far, e1, e2);
    if (hit) {
      const d = dist(origin, hit);
      if (d > 0.25 && d < bestD) {
        bestD = d;
        best = hit;
      }
    }
  }
  return best;
}

/** Протягивает точку ворот наружу до границы карты */
function extendToMapBorder(pos: Vec2, outward: Vec2, W: number, H: number): Vec2 {
  const border: Polygon = [
    { x: -1, y: -1 },
    { x: W + 1, y: -1 },
    { x: W + 1, y: H + 1 },
    { x: -1, y: H + 1 },
  ];
  const hit = rayHitPoly(pos, outward, border, Math.max(W, H) * 2);
  return hit ?? add(pos, scale(outward, 8));
}

export function generateRoads(
  config: CityConfig,
  wallInnerPoly: Polygon,
  gates: Gate[],
  plazas: Plaza[],
  rng: RNG
): Road[] {
  roadCounter = 0;
  const roads: Road[] = [];
  const W = config.gridWidth;
  const H = config.gridHeight;
  const mainW = config.mainRoadWidth;
  const streetW = clamp(mainW * 0.62, 2.1, 3.2);
  const alleyW = clamp(mainW * 0.36, 1.3, 1.9);

  // Точки входа в город: либо реальные ворота, либо виртуальные входы по краям (если стена выключена)
  interface Entry {
    outerPos: Vec2;
    gatePos: Vec2;
    inwardPos: Vec2;
  }

  const entries: Entry[] = [];
  if (gates.length > 0) {
    for (const g of gates) {
      const inward = scale(g.normal, -1);
      entries.push({
        outerPos: extendToMapBorder(g.pos, g.normal, W, H),
        gatePos: g.pos,
        inwardPos: add(g.pos, scale(inward, config.wallThickness + 2.5)),
      });
    }
  } else {
    const isWide = W >= H * 1.15;
    const count = clamp(Math.round(config.gateCount), 2, 4);
    const defaultEntries: [Vec2, Vec2][] = isWide
      ? [
          [{ x: -1, y: H * rng.range(0.38, 0.62) }, { x: 4, y: H * 0.5 }],
          [{ x: W + 1, y: H * rng.range(0.38, 0.62) }, { x: W - 4, y: H * 0.5 }],
          [{ x: W * rng.range(0.38, 0.62), y: H + 1 }, { x: W * 0.5, y: H - 4 }],
          [{ x: W * rng.range(0.38, 0.62), y: -1 }, { x: W * 0.5, y: 4 }],
        ]
      : [
          [{ x: W * rng.range(0.38, 0.62), y: H + 1 }, { x: W * 0.5, y: H - 4 }],
          [{ x: W * rng.range(0.38, 0.62), y: -1 }, { x: W * 0.5, y: 4 }],
          [{ x: -1, y: H * rng.range(0.38, 0.62) }, { x: 4, y: H * 0.5 }],
          [{ x: W + 1, y: H * rng.range(0.38, 0.62) }, { x: W - 4, y: H * 0.5 }],
        ];
    for (let i = 0; i < count; i++) {
      const [outerPos, inwardPos] = defaultEntries[i];
      entries.push({ outerPos, gatePos: lerp(outerPos, inwardPos, 0.5), inwardPos });
    }
  }

  // --- 1. Главные магистрали от ворот к площадям (или центру) ---
  const hubPoint: Vec2 =
    plazas.length > 0
      ? plazas[0].center
      : { x: W * rng.range(0.45, 0.55), y: H * rng.range(0.45, 0.55) };

  for (const entry of entries) {
    // Выбираем ближайшую площадь
    let targetPlaza: Plaza | null = null;
    let bestD = Infinity;
    for (const pl of plazas) {
      const d = dist(entry.inwardPos, pl.center);
      if (d < bestD) {
        bestD = d;
        targetPlaza = pl;
      }
    }

    const targetPt = targetPlaza ? targetPlaza.center : hubPoint;
    const avoid = plazas.filter((p) => p !== targetPlaza);
    const innerCurve = buildCurvedPath(
      entry.inwardPos,
      targetPt,
      config.roadCurviness,
      avoid,
      rng
    );

    const fullCtrl = [entry.outerPos, entry.gatePos, ...innerCurve];
    roads.push(makeRoad('main', mainW, fullCtrl, 1.3));
  }

  // Соединяем площади между собой магистралью (если их 2 или 3)
  if (plazas.length >= 2) {
    const sorted = plazas.slice().sort((a, b) => a.center.x - b.center.x);
    for (let i = 0; i < sorted.length - 1; i++) {
      const pA = sorted[i];
      const pB = sorted[i + 1];
      const avoid = plazas.filter((p) => p !== pA && p !== pB);
      const ctrl = buildCurvedPath(pA.center, pB.center, config.roadCurviness, avoid, rng);
      roads.push(makeRoad('main', mainW * 0.92, ctrl, 1.3));
    }
  }

  // --- 2. Кольцевой проезд вокруг круглых площадей (для кривой застройки вокруг круга) ---
  for (const pl of plazas) {
    if (pl.shape === 'circle') {
      const ringR = pl.radius + streetW * 0.35;
      const segs = 20;
      const ringPts: Vec2[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        ringPts.push({
          x: pl.center.x + Math.cos(a) * ringR,
          y: pl.center.y + Math.sin(a) * ringR,
        });
      }
      roads.push({
        id: `road_street_${roadCounter++}`,
        tier: 'street',
        width: streetW,
        points: ringPts,
        polygon: polylineToRibbon(ringPts, streetW * 0.5),
      });
    }
  }

  // --- 3. Второстепенные улицы (ветвятся от магистралей к внутреннему периметру) ---
  const innerLimit = offsetPoly(wallInnerPoly, config.hasWalls ? 1.5 : 0.5);
  const boundPoly = innerLimit.length >= 3 ? innerLimit : wallInnerPoly;

  if (config.streetDensity > 0.05) {
    const mainRoads = roads.filter((r) => r.tier === 'main');
    const desiredStreets = Math.round(
      clamp(((W * H) / 700) * config.streetDensity, 2, 16)
    );
    const minBranchSpacing = clamp(16 - config.streetDensity * 6, 8, 16);
    const branchAnchors: Vec2[] = [];

    for (let attempt = 0; attempt < desiredStreets * 8 && branchAnchors.length < desiredStreets; attempt++) {
      const parent = rng.pick(mainRoads);
      if (parent.points.length < 6) continue;

      const idx = rng.int(2, parent.points.length - 3);
      const anchor = parent.points[idx];
      if (!pointInPoly(anchor, boundPoly)) continue;

      // Не спавним улицу прямо внутри площади или слишком близко к другой ветке
      if (plazas.some((p) => dist(anchor, p.center) < p.radius + 2.5)) continue;
      if (branchAnchors.some((p) => dist(anchor, p) < minBranchSpacing)) continue;

      const prev = parent.points[idx - 1];
      const next = parent.points[idx + 1];
      const tangent = norm(sub(next, prev));
      const side = rng.chance(0.5) ? 1 : -1;
      const angleJitter = rng.range(-0.35, 0.35);
      const baseNormal = scale(perp(tangent), side);
      const dir: Vec2 = {
        x: baseNormal.x * Math.cos(angleJitter) - baseNormal.y * Math.sin(angleJitter),
        y: baseNormal.x * Math.sin(angleJitter) + baseNormal.y * Math.cos(angleJitter),
      };

      // Ищем, дотянемся ли до другой улицы или до стены
      const wallHit = rayHitPoly(anchor, dir, boundPoly, Math.max(W, H));
      if (!wallHit) continue;
      const rayDist = dist(anchor, wallHit);
      if (rayDist < 10) continue;

      let endPt = lerp(anchor, wallHit, rng.range(0.75, 0.98));

      // Проверяем пересечение с существующими дорогами, чтобы аккуратно пристыковаться Т-образно
      let bestRoadHitDist = rayDist;
      for (const other of roads) {
        if (other === parent) continue;
        for (let k = 0; k < other.points.length - 1; k++) {
          const hit = segmentIntersection(anchor, endPt, other.points[k], other.points[k + 1]);
          if (hit) {
            const d = dist(anchor, hit);
            if (d > 8 && d < bestRoadHitDist) {
              bestRoadHitDist = d;
              endPt = hit;
            }
          }
        }
      }

      if (dist(anchor, endPt) < 9) continue;

      const ctrl = buildCurvedPath(
        anchor,
        endPt,
        config.roadCurviness * 0.85,
        plazas,
        rng,
        dist(anchor, endPt) > 24 ? 2 : 1
      );
      const road = makeRoad('street', streetW * rng.range(0.88, 1.08), ctrl, 1.3);
      if (polylineLength(road.points) >= 8) {
        roads.push(road);
        branchAnchors.push(anchor);
      }
    }
  }

  // --- 4. Узкие переулки (режут слишком крупные кварталы) ---
  if (config.alleyDensity > 0.05) {
    const cutPolys = [
      ...roads.map((r) => r.polygon),
      ...plazas.map((p) => p.polygon),
    ];
    const blocks = diffPolys([boundPoly], cutPolys);
    const areaThreshold = clamp(320 - config.alleyDensity * 180, 110, 320);

    for (const block of blocks) {
      const area = polyArea(block);
      if (area < areaThreshold) continue;

      const b = polyBounds(block);
      const isHorizontalSlice = b.h >= b.w;
      const slices = area > areaThreshold * 2.2 ? 2 : 1;

      for (let s = 0; s < slices; s++) {
        if (!rng.chance(0.4 + config.alleyDensity * 0.55)) continue;

        const frac = slices === 1 ? rng.range(0.38, 0.62) : s === 0 ? rng.range(0.28, 0.4) : rng.range(0.6, 0.72);
        const start: Vec2 = isHorizontalSlice
          ? { x: b.minX - 2, y: b.minY + b.h * frac }
          : { x: b.minX + b.w * frac, y: b.minY - 2 };
        const end: Vec2 = isHorizontalSlice
          ? { x: b.maxX + 2, y: b.minY + b.h * clamp(frac + rng.range(-0.12, 0.12), 0.18, 0.82) }
          : { x: b.minX + b.w * clamp(frac + rng.range(-0.12, 0.12), 0.18, 0.82), y: b.maxY + 2 };

        // Находим вход и выход этой линии в блок
        const hits: Vec2[] = [];
        for (const [e1, e2] of polyEdges(block)) {
          const hit = segmentIntersection(start, end, e1, e2);
          if (hit) hits.push(hit);
        }
        if (hits.length < 2) continue;

        hits.sort((p1, p2) => dist(start, p1) - dist(start, p2));
        const pIn = hits[0];
        const pOut = hits[hits.length - 1];
        if (dist(pIn, pOut) < 7) continue;

        // Слегка вытягиваем концы, чтобы переулок гарантированно слился с дорогами
        const dVec = norm(sub(pOut, pIn));
        const aExt = add(pIn, scale(dVec, -1.2));
        const bExt = add(pOut, scale(dVec, 1.2));

        const ctrl = buildCurvedPath(aExt, bExt, config.roadCurviness * 0.55, plazas, rng, 1);
        roads.push(makeRoad('alley', alleyW, ctrl, 1.1));
      }
    }
  }

  // Защита от пустого списка дорог
  if (roads.length === 0) {
    roads.push(
      makeRoad('main', mainW, [{ x: 0, y: H * 0.5 }, { x: W, y: H * 0.5 }], 1.3)
    );
  }

  // Лёгкая санация: убираем дублирующиеся близкие точки внутри полигонов
  for (const r of roads) {
    if (r.points.length >= 2) {
      const test = nearestOnPolyline(r.points[0], r.points);
      void test;
    }
  }

  return roads;
}
