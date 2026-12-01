import polygonClipping from 'polygon-clipping';
import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  offsetPoly,
  polyArea,
} from '../core/poly';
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
  sub,
} from '../core/vec';
import type {
  Bastion,
  Bridge,
  CityConfig,
  Gate,
  Polygon,
  PolygonWithHoles,
  Tower,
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
}

type PCRing = [number, number][];
type PCPoly = PCRing[];

const snap = (v: number): number => Math.round(v * 1000) / 1000;

function toPC(poly: Polygon): PCPoly {
  if (poly.length < 3) return [];
  const ring: PCRing = poly.map((p) => [snap(p.x), snap(p.y)]);
  ring.push([ring[0][0], ring[0][1]]);
  return [ring];
}

function diffToWithHoles(outers: Polygon[], inners: Polygon[]): PolygonWithHoles[] {
  const vOut = outers.filter((p) => p.length >= 3);
  const vIn = inners.filter((p) => p.length >= 3);
  if (vOut.length === 0) return [];
  try {
    const uOut =
      vOut.length === 1
        ? [toPC(vOut[0])]
        : polygonClipping.union(toPC(vOut[0]), ...vOut.slice(1).map(toPC));
    const res =
      vIn.length === 0
        ? uOut
        : polygonClipping.difference(uOut, ...vIn.map(toPC));
    const out: PolygonWithHoles[] = [];
    for (const poly of res) {
      if (!poly[0] || poly[0].length < 4) continue;
      const outer = ensurePositiveWinding(
        cleanPoly(
          poly[0].slice(0, -1).map(([x, y]) => ({ x, y })),
          0.05
        )
      );
      if (outer.length < 3 || polyArea(outer) < 1) continue;
      const holes: Polygon[] = [];
      for (let h = 1; h < poly.length; h++) {
        const hole = ensurePositiveWinding(
          cleanPoly(
            poly[h].slice(0, -1).map(([x, y]) => ({ x, y })),
            0.05
          )
        );
        if (hole.length >= 3 && polyArea(hole) > 1) holes.push(hole);
      }
      out.push({ outer, holes });
    }
    return out;
  } catch {
    return [];
  }
}

function pickTowerShape(
  config: CityConfig,
  rng: RNG,
  isCorner: boolean
): 'round' | 'square' {
  if (config.wallType === 'palisade') return 'square';
  if (config.towerShape === 'round') return 'round';
  if (config.towerShape === 'square') return 'square';
  return isCorner ? 'round' : rng.chance(0.55) ? 'square' : 'round';
}

function buildBastion(center: Vec2, outDir: Vec2, size: number): Bastion {
  const ang = angleOf(outDir);
  const local: Vec2[] = [
    { x: -size * 0.45, y: -size * 0.72 },
    { x: size * 0.48, y: -size * 1.02 },
    { x: size * 1.72, y: 0 },
    { x: size * 0.48, y: size * 1.02 },
    { x: -size * 0.45, y: size * 0.72 },
  ];
  const world = ensurePositiveWinding(local.map((p) => add(center, rotate(p, ang))));
  const inner = offsetPoly(world, Math.max(0.65, size * 0.24));
  return {
    center,
    polygon: world,
    innerPoly: inner.length >= 3 ? inner : world,
    angle: ang,
  };
}

function makeBridgePoly(center: Vec2, angle: number, length: number, width: number): Polygon {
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

function buildCityContour(
  config: CityConfig,
  margin: number,
  rng: RNG
): { outline: Polygon; cornerIndices: Set<number> } {
  const W = config.gridWidth;
  const H = config.gridHeight;
  const cx = W * 0.5;
  const cy = H * 0.5;
  const rx = (W - margin * 2) * 0.5;
  const ry = (H - margin * 2) * 0.5;
  const shape = config.cityShape;
  const jitter = config.wallType === 'bastion' ? config.wallJitter * 0.35 : config.wallJitter;

  const pts: Vec2[] = [];
  const cornerIndices = new Set<number>();

  if (shape === 'rectangle') {
    const left = margin;
    const right = W - margin;
    const top = margin;
    const bottom = H - margin;
    const innerW = right - left;
    const innerH = bottom - top;
    const segTarget = config.wallType === 'bastion' ? 24 : 18;
    const topSteps = Math.max(2, Math.round(innerW / segTarget));
    const sideSteps = Math.max(2, Math.round(innerH / segTarget));
    const jAmp = jitter * Math.min(innerW, innerH) * 0.05;

    for (let i = 0; i < topSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: left + (innerW * i) / topSteps + (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
        y: top + (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
      });
    }
    for (let i = 0; i < sideSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: right - (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
        y: top + (innerH * i) / sideSteps + (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
      });
    }
    for (let i = 0; i < topSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: right - (innerW * i) / topSteps - (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
        y: bottom - (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
      });
    }
    for (let i = 0; i < sideSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: left + (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
        y: bottom - (innerH * i) / sideSteps - (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
      });
    }
  } else if (shape === 'organic') {
    const verts = clamp(Math.round((rx + ry) / 7.5), 9, 14);
    const p2 = rng.range(0, Math.PI * 2);
    const p3 = rng.range(0, Math.PI * 2);
    const p4 = rng.range(0, Math.PI * 2);
    const a2 = 0.08 + jitter * 0.1;
    const a3 = 0.06 + jitter * 0.1;
    const a4 = 0.03 + jitter * 0.06;

    for (let i = 0; i < verts; i++) {
      const a = (i / verts) * Math.PI * 2 + rng.range(-0.08, 0.08) * jitter;
      const radial =
        0.92 +
        a2 * Math.cos(2 * a + p2) +
        a3 * Math.cos(3 * a + p3) +
        a4 * Math.cos(4 * a + p4);
      pts.push({
        x: clamp(cx + Math.cos(a) * rx * radial, margin, W - margin),
        y: clamp(cy + Math.sin(a) * ry * radial, margin, H - margin),
      });
      if (i % 2 === 0) cornerIndices.add(i);
    }
  } else if (shape === 'oval') {
    const verts = clamp(Math.round((rx + ry) / 7.2), 10, 14);
    for (let i = 0; i < verts; i++) {
      const a = (i / verts) * Math.PI * 2;
      const rj = 1 + rng.range(-0.04, 0.04) * jitter;
      pts.push({
        x: clamp(cx + Math.cos(a) * rx * 0.98 * rj, margin, W - margin),
        y: clamp(cy + Math.sin(a) * ry * 0.98 * rj, margin, H - margin),
      });
      if (i % 2 === 0) cornerIndices.add(i);
    }
  } else {
    const sides =
      shape === 'triangle'
        ? 3
        : shape === 'pentagon'
          ? 5
          : shape === 'hexagon'
            ? 6
            : 8;

    const baseRot =
      shape === 'triangle'
        ? -Math.PI * 0.5 + rng.range(-0.15, 0.15)
        : shape === 'pentagon'
          ? -Math.PI * 0.5
          : shape === 'hexagon'
            ? W >= H
              ? 0
              : Math.PI / 6
            : Math.PI / 8;

    const scaleX = shape === 'triangle' ? rx * 1.04 : rx * 0.99;
    const scaleY = shape === 'triangle' ? ry * 1.06 : ry * 0.99;

    const mainVerts: Vec2[] = [];
    for (let i = 0; i < sides; i++) {
      const a = baseRot + (i / sides) * Math.PI * 2;
      const rj = 1 + rng.range(-0.04, 0.04) * jitter;
      mainVerts.push({
        x: clamp(cx + Math.cos(a) * scaleX * rj, margin, W - margin),
        y: clamp(cy + Math.sin(a) * scaleY * rj, margin, H - margin),
      });
    }

    const maxSeg = config.wallType === 'bastion' ? 30 : 24;
    for (let i = 0; i < mainVerts.length; i++) {
      const a = mainVerts[i];
      const b = mainVerts[(i + 1) % mainVerts.length];
      const segLen = dist(a, b);
      const subs = Math.max(1, Math.round(segLen / maxSeg));
      const nOut = scale(perp(norm(sub(b, a))), -1);

      cornerIndices.add(pts.length);
      pts.push(a);

      for (let s = 1; s < subs; s++) {
        const t = s / subs;
        const bulge = Math.sin(t * Math.PI) * jitter * 1.4;
        pts.push(add(lerp(a, b, t), scale(nOut, bulge + rng.range(-0.6, 0.6) * jitter)));
      }
    }
  }

  return { outline: ensurePositiveWinding(cleanPoly(pts, 0.6)), cornerIndices };
}

export function generateWalls(config: CityConfig, rng: RNG): WallsResult {
  const W = config.gridWidth;
  const H = config.gridHeight;
  const wallType = config.hasWalls ? config.wallType : 'none';
  const hasMoat = wallType !== 'none' && config.moatType !== 'none' && config.moatWidth > 0.5;

  const minMargin =
    wallType === 'none'
      ? Math.max(4.5, config.wallMargin * 0.7)
      : hasMoat
        ? config.moatWidth + 3.6
        : 3.5;

  const margin = clamp(
    Math.max(config.wallMargin, minMargin),
    minMargin,
    Math.min(W, H) * 0.25
  );

  const { outline: wallOutline, cornerIndices } = buildCityContour(config, margin, rng);

  if (wallType === 'none') {
    return {
      wallOutline,
      wallInnerPoly: wallOutline,
      wallOuterPoly: wallOutline,
      towers: [],
      bastions: [],
      gates: [],
      moatPoly: [],
      moatBridges: [],
    };
  }

  const effThickness =
    wallType === 'palisade'
      ? Math.min(1.1, config.wallThickness * 0.55)
      : wallType === 'bastion'
        ? Math.max(2.3, config.wallThickness * 1.15)
        : config.wallThickness;

  const halfT = Math.max(0.55, effThickness * 0.5);
  const innerCandidate = offsetPoly(wallOutline, halfT);
  const outerCandidate = offsetPoly(wallOutline, -halfT);
  const wallInnerPoly = innerCandidate.length >= 3 ? innerCandidate : wallOutline;
  const wallOuterPoly = outerCandidate.length >= 3 ? outerCandidate : wallOutline;

  const gateCount = clamp(
    config.cityShape === 'triangle' ? Math.min(config.gateCount, 3) : Math.round(config.gateCount),
    2,
    4
  );
  const gateWidth = Math.max(config.mainRoadWidth + 0.7, 3.6);
  const gates: Gate[] = [];
  const towers: Tower[] = [];
  const bastions: Bastion[] = [];
  const usedEdgeIndices = new Set<number>();

  const n = wallOutline.length;
  const baseTowerR =
    wallType === 'palisade' ? Math.min(1.8, config.towerRadius * 0.78) : config.towerRadius;

  const angleOffset = config.cityShape === 'triangle' ? Math.PI / 6 : 0;
  for (let g = 0; g < gateCount; g++) {
    const targetAng = angleOffset + (g / gateCount) * Math.PI * 2;
    const targetDir: Vec2 = { x: Math.cos(targetAng), y: Math.sin(targetAng) };

    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let i = 0; i < n; i++) {
      if (usedEdgeIndices.has(i)) continue;
      const a = wallOutline[i];
      const b = wallOutline[(i + 1) % n];
      const edgeLen = dist(a, b);
      if (edgeLen < gateWidth + baseTowerR * 1.4) continue;

      const edgeDir = norm(sub(b, a));
      const outNormal = scale(perp(edgeDir), -1);
      const align = outNormal.x * targetDir.x + outNormal.y * targetDir.y;

      const score = align * 2.5 + Math.min(edgeLen, 24) * 0.03 + rng.range(-0.1, 0.1);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) continue;
    usedEdgeIndices.add(bestIdx);

    const a = wallOutline[bestIdx];
    const b = wallOutline[(bestIdx + 1) % n];
    const edgeDir = norm(sub(b, a));
    const outNormal = scale(perp(edgeDir), -1);
    const pos = lerp(a, b, rng.range(0.45, 0.55));
    const angle = angleOf(outNormal);

    const towerOffset = gateWidth * 0.5 + baseTowerR * 0.65;
    const gtRadius = baseTowerR * 1.02;
    const gtShape: 'round' | 'square' =
      wallType === 'palisade'
        ? 'square'
        : config.towerShape === 'round'
          ? 'round'
          : 'square';

    const leftTower: Tower = {
      center: add(pos, scale(edgeDir, -towerOffset)),
      radius: gtRadius,
      shape: gtShape,
      angle: angleOf(edgeDir),
      isGatehouse: true,
    };
    const rightTower: Tower = {
      center: add(pos, scale(edgeDir, towerOffset)),
      radius: gtRadius,
      shape: gtShape,
      angle: angleOf(edgeDir),
      isGatehouse: true,
    };

    towers.push(leftTower, rightTower);
    gates.push({ pos, normal: outNormal, angle, width: gateWidth, leftTower, rightTower });
  }

  // Бастионы и башни
  const minTowerDist = Math.max(baseTowerR * 3.1, 7.2);
  const candidates: {
    pos: Vec2;
    angle: number;
    outDir: Vec2;
    isCorner: boolean;
    priority: number;
  }[] = [];

  for (let i = 0; i < n; i++) {
    const prev = wallOutline[(i - 1 + n) % n];
    const curr = wallOutline[i];
    const next = wallOutline[(i + 1) % n];
    const d1 = norm(sub(curr, prev));
    const d2 = norm(sub(next, curr));
    const n1 = scale(perp(d1), -1);
    const n2 = scale(perp(d2), -1);
    const outDir = norm(add(n1, n2));
    const turn = Math.abs(d1.x * d2.y - d1.y * d2.x);
    const isCorner = turn > 0.32 || cornerIndices.has(i);

    candidates.push({
      pos: curr,
      angle: angleOf(norm(add(d1, d2))),
      outDir,
      isCorner,
      priority: isCorner ? 10 + turn * 2 : 2 + rng.next(),
    });

    const edgeLen = dist(curr, next);
    if (edgeLen > minTowerDist * 2.0 && !usedEdgeIndices.has(i)) {
      candidates.push({
        pos: lerp(curr, next, 0.5),
        angle: angleOf(d2),
        outDir: n2,
        isCorner: false,
        priority: 1 + rng.next(),
      });
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);

  let placed = 0;
  for (const cand of candidates) {
    if (placed >= config.towerCount) break;

    let tooClose = false;
    for (const g of gates) {
      if (dist(cand.pos, g.pos) < g.width * 0.5 + baseTowerR * 2.6) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    for (const t of towers) {
      if (dist(cand.pos, t.center) < minTowerDist) {
        tooClose = true;
        break;
      }
    }
    for (const bs of bastions) {
      if (dist(cand.pos, bs.center) < minTowerDist * 1.45) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    if (wallType === 'bastion' && (cand.isCorner || placed < 6)) {
      const bSize = Math.max(2.7, baseTowerR * (cand.isCorner ? 1.38 : 1.16));
      bastions.push(buildBastion(cand.pos, cand.outDir, bSize));
    } else {
      towers.push({
        center: cand.pos,
        radius: baseTowerR * (cand.isCorner ? 1.08 : 0.94),
        shape: pickTowerShape(config, rng, cand.isCorner),
        angle: cand.angle,
        isGatehouse: false,
      });
    }
    placed++;
  }

  // Ров (водный или сухой) + мосты у ворот
  let moatPoly: PolygonWithHoles[] = [];
  const moatBridges: Bridge[] = [];

  if (hasMoat) {
    const berm = 0.85;
    const moatW = clamp(config.moatWidth, 2.0, 6.2);
    const outerParts: Polygon[] = [];
    const innerParts: Polygon[] = [];

    const wOut = offsetPoly(wallOuterPoly, -(berm + moatW));
    const wIn = offsetPoly(wallOuterPoly, -berm);
    if (wOut.length >= 3) outerParts.push(wOut);
    if (wIn.length >= 3) innerParts.push(wIn);

    for (const bs of bastions) {
      const bOut = offsetPoly(bs.polygon, -(berm + moatW));
      const bIn = offsetPoly(bs.polygon, -berm);
      if (bOut.length >= 3) outerParts.push(bOut);
      if (bIn.length >= 3) innerParts.push(bIn);
    }

    moatPoly = diffToWithHoles(outerParts, innerParts);

    const bridgeStyle = wallType === 'palisade' ? 'wood' : 'stone';
    for (const g of gates) {
      const bCenter = add(g.pos, scale(g.normal, halfT + berm + moatW * 0.5));
      const bLen = moatW + berm * 2 + 1.4;
      const bWid = Math.max(2.5, g.width * 0.86);
      moatBridges.push({
        center: bCenter,
        angle: g.angle,
        length: bLen,
        width: bWid,
        style: bridgeStyle,
        polygon: makeBridgePoly(bCenter, g.angle, bLen, bWid),
      });
    }
  }

  return {
    wallOutline,
    wallInnerPoly,
    wallOuterPoly,
    towers,
    bastions,
    gates,
    moatPoly,
    moatBridges,
  };
}
