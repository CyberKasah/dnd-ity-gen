import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  offsetPoly,
  pointInPoly,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
  rectPoly,
} from '../core/poly';
import { nearestOnPolyline } from '../core/spline';
import {
  add,
  angleOf,
  clamp,
  dist,
  lerp,
  mid,
  norm,
  perp,
  scale,
  sub,
} from '../core/vec';
import type {
  CitadelData,
  CityConfig,
  Gate,
  Polygon,
  RiverData,
  Segment,
  Tower,
  Vec2,
} from '../types';

export function generateCitadel(
  config: CityConfig,
  wallInnerPoly: Polygon,
  river: RiverData | null,
  rng: RNG
): CitadelData | null {
  if (
    !config.hasCitadel ||
    !config.enabledBuildings.castle ||
    !config.hasWalls ||
    config.wallType === 'none'
  ) {
    return null;
  }

  const cityArea = polyArea(wallInnerPoly);
  const b = polyBounds(wallInnerPoly);
  const minDim = Math.min(b.w, b.h);
  if (minDim < 38 || cityArea < 1200) return null;

  // Размер цитадели не превышает ~11% площади города (чтобы не съедать треугольник/малый город!)
  const maxByArea = Math.sqrt(cityArea * 0.115);
  const baseW = Math.min(minDim * 0.28, maxByArea * 1.12);
  const baseH = Math.min(minDim * 0.23, maxByArea * 0.92);
  const citW = clamp(baseW * config.citadelScale, 13, 22);
  const citH = clamp(baseH * config.citadelScale, 11, 18);
  const wallT = 1.5;
  const halfT = wallT * 0.5;

  const safeZone = offsetPoly(wallInnerPoly, Math.max(citW, citH) * 0.52 + 2.8);
  const checkPoly = safeZone.length >= 3 ? safeZone : wallInnerPoly;
  const cityCenter = polyCentroid(wallInnerPoly);

  const candidates: Vec2[] = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + rng.range(-0.08, 0.08);
    for (const rFrac of [0.22, 0.3]) {
      candidates.push({
        x: cityCenter.x + Math.cos(a) * b.w * rFrac,
        y: cityCenter.y + Math.sin(a) * b.h * rFrac,
      });
    }
  }

  let bestCenter: Vec2 | null = null;
  let bestScore = -Infinity;

  for (const cand of rng.shuffle(candidates)) {
    const testRect = rectPoly(
      cand.x - citW * 0.5 - 1.8,
      cand.y - citH * 0.5 - 1.8,
      citW + 3.6,
      citH + 3.6
    );
    if (!testRect.every((p) => pointInPoly(p, wallInnerPoly))) continue;
    if (!pointInPoly(cand, checkPoly)) continue;

    let rDist = 40;
    if (river) {
      let minD = 999;
      for (const br of river.branches) {
        const hit = nearestOnPolyline(cand, br.centerline);
        const maxW = Math.max(...br.widths, config.riverWidth);
        const d = hit.dist - maxW * 0.5 - Math.max(citW, citH) * 0.56;
        if (d < minD) minD = d;
      }
      rDist = minD;
      if (rDist < 2.8) continue;
    }

    const score = Math.min(rDist, 22) + dist(cand, cityCenter) * 0.25;
    if (score > bestScore) {
      bestScore = score;
      bestCenter = cand;
    }
  }

  if (!bestCenter) return null;

  const x0 = Math.round((bestCenter.x - citW * 0.5) * 2) / 2;
  const y0 = Math.round((bestCenter.y - citH * 0.5) * 2) / 2;
  const w = Math.round(citW);
  const h = Math.round(citH);
  const wallOutline = ensurePositiveWinding(cleanPoly(rectPoly(x0, y0, w, h), 0.1));
  const innerPoly = offsetPoly(wallOutline, halfT);
  const outerPoly = offsetPoly(wallOutline, -halfT);

  const towerR = 1.85;
  const towers: Tower[] = wallOutline.map((pt) => ({
    center: pt,
    radius: towerR,
    shape: 'round',
    angle: 0,
    isGatehouse: false,
  }));

  const edges = polyEdges(wallOutline);
  let bestEdgeIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < edges.length; i++) {
    const d = dist(mid(edges[i][0], edges[i][1]), cityCenter);
    if (d < bestDist) {
      bestDist = d;
      bestEdgeIdx = i;
    }
  }

  const [gA, gB] = edges[bestEdgeIdx];
  const gDir = norm(sub(gB, gA));
  const gOut = scale(perp(gDir), -1);
  const gPos = lerp(gA, gB, 0.5);
  const gWidth = 3.0;
  const gtOffset = gWidth * 0.5 + 1.05;

  const leftTower: Tower = {
    center: add(gPos, scale(gDir, -gtOffset)),
    radius: 1.4,
    shape: 'square',
    angle: angleOf(gDir),
    isGatehouse: true,
  };
  const rightTower: Tower = {
    center: add(gPos, scale(gDir, gtOffset)),
    radius: 1.4,
    shape: 'square',
    angle: angleOf(gDir),
    isGatehouse: true,
  };
  towers.push(leftTower, rightTower);

  const gate: Gate = {
    pos: gPos,
    normal: gOut,
    angle: angleOf(gOut),
    width: gWidth,
    leftTower,
    rightTower,
  };

  // Донжон (Замок) внутри цитадели
  const keepMargin = 2.0;
  const innerB = polyBounds(innerPoly.length >= 3 ? innerPoly : wallOutline);
  const availW = innerB.w - keepMargin * 2;
  const availH = innerB.h - keepMargin * 2;

  let kx = innerB.minX + keepMargin;
  let ky = innerB.minY + keepMargin;
  let kw = availW;
  let kh = availH;
  const courtShare = 0.34;

  if (Math.abs(gOut.y) > Math.abs(gOut.x)) {
    kh = Math.max(5.5, Math.round(availH * (1 - courtShare)));
    if (gOut.y < 0) ky = innerB.maxY - keepMargin - kh;
  } else {
    kw = Math.max(5.5, Math.round(availW * (1 - courtShare)));
    if (gOut.x < 0) kx = innerB.maxX - keepMargin - kw;
  }

  kx = Math.round(kx);
  ky = Math.round(ky);
  kw = Math.max(5.5, Math.round(kw));
  kh = Math.max(5.5, Math.round(kh));

  const keepFootprint = ensurePositiveWinding(rectPoly(kx, ky, kw, kh));

  let keepFrontEdge: Segment = [keepFootprint[0], keepFootprint[1]];
  let bestKeepDist = Infinity;
  for (const seg of polyEdges(keepFootprint)) {
    const d = dist(mid(seg[0], seg[1]), gPos);
    if (d < bestKeepDist) {
      bestKeepDist = d;
      keepFrontEdge = seg;
    }
  }

  return {
    center: { x: x0 + w * 0.5, y: y0 + h * 0.5 },
    wallOutline,
    innerPoly: innerPoly.length >= 3 ? innerPoly : wallOutline,
    outerPoly: outerPoly.length >= 3 ? outerPoly : wallOutline,
    towers,
    gate,
    keepFootprint,
    keepFrontEdge,
    keepRotation: 0,
  };
}
