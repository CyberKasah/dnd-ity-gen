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
  smoothPolyChaikin,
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

function buildCitySilhouette(
  config: CityConfig,
  center: Vec2,
  rx: number,
  ry: number,
  rng: RNG
): Polygon {
  const jitter = clamp(config.wallJitter, 0, 1);
  const shape = config.cityShape;
  const pts: Vec2[] = [];

  if (shape === 'rectangle') {
    const segs = 3;
    const corners: Vec2[] = [
      { x: center.x - rx, y: center.y - ry },
      { x: center.x + rx, y: center.y - ry },
      { x: center.x + rx, y: center.y + ry },
      { x: center.x - rx, y: center.y + ry },
    ];
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      for (let s = 0; s < segs; s++) {
        pts.push(lerp(a, b, s / segs));
      }
    }
  } else if (
    shape === 'triangle' ||
    shape === 'pentagon' ||
    shape === 'hexagon' ||
    shape === 'octagon'
  ) {
    const sides =
      shape === 'triangle' ? 3 : shape === 'pentagon' ? 5 : shape === 'hexagon' ? 6 : 8;
    const baseAng = shape === 'triangle' ? -Math.PI * 0.5 : -Math.PI * 0.5 + Math.PI / sides;
    const corners: Vec2[] = [];
    for (let i = 0; i < sides; i++) {
      const a = baseAng + (i / sides) * Math.PI * 2;
      corners.push({ x: center.x + Math.cos(a) * rx, y: center.y + Math.sin(a) * ry });
    }
    const subDiv = sides <= 5 ? 2 : 1;
    for (let i = 0; i < sides; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % sides];
      for (let s = 0; s < subDiv; s++) {
        pts.push(lerp(a, b, s / subDiv));
      }
    }
  } else if (shape === 'oval') {
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const rMod = 1 + rng.range(-0.04, 0.04) * jitter;
      pts.push({
        x: center.x + Math.cos(a) * rx * rMod,
        y: center.y + Math.sin(a) * ry * rMod,
      });
    }
  } else {
    const n = 14;
    const p1 = rng.range(0, Math.PI * 2);
    const p2 = rng.range(0, Math.PI * 2);
    const p3 = rng.range(0, Math.PI * 2);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const wave =
        Math.sin(a * 2 + p1) * 0.085 +
        Math.sin(a * 3 + p2) * 0.055 +
        Math.cos(a * 4 + p3) * 0.03;
      const rMod = 1 + wave * (0.55 + jitter * 0.85) + rng.range(-0.035, 0.035) * jitter;
      pts.push({
        x: center.x + Math.cos(a) * rx * rMod,
        y: center.y + Math.sin(a) * ry * rMod,
      });
    }
  }

  return ensurePositiveWinding(cleanPoly(pts, 0.4));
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
  smoothness: number
): PolygonWithHoles[] {
  if (outline.length < 3) return [];
  const innerGap = wallHalfT + 1.35;
  const rawInner = offsetPoly(outline, -innerGap);
  const rawOuter = offsetPoly(outline, -(innerGap + moatWidth));
  if (rawInner.length < 3 || rawOuter.length < 3) return [];

  const passes = smoothness > 0.55 ? 2 : smoothness > 0.2 ? 1 : 0;
  const mInner = passes > 0 ? smoothPolyChaikin(rawInner, passes, 0.22) : rawInner;
  const mOuter = passes > 0 ? smoothPolyChaikin(rawOuter, passes, 0.22) : rawOuter;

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

  const margin = clamp(config.wallMargin, 8, Math.min(W, H) * 0.28);
  let minX = margin;
  let maxX = W - margin;
  let minY = margin;
  let maxY = H - margin;

  const seaReserve = config.moatType !== 'none' ? 0.3 : 0.25;
  if (config.seaSide === 'south') maxY = Math.min(maxY, H * (1 - seaReserve));
  else if (config.seaSide === 'north') minY = Math.max(minY, H * seaReserve);
  else if (config.seaSide === 'east') maxX = Math.min(maxX, W * (1 - seaReserve));
  else if (config.seaSide === 'west') minX = Math.max(minX, W * seaReserve);

  const center: Vec2 = { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 };
  const rx = Math.max(24, (maxX - minX) * 0.5);
  const ry = Math.max(18, (maxY - minY) * 0.5);

  const wallOutline = buildCitySilhouette(config, center, rx, ry, rng.fork(11));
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
    const iwOutlineRaw = ensurePositiveWinding(
      wallOutline.map((p) => ({
        x: center.x + (p.x - center.x) * iwFactor,
        y: center.y + (p.y - center.y) * iwFactor,
      }))
    );
    const iwOutline = cleanPoly(iwOutlineRaw, 0.4);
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
  const hasWaterSource = config.riverMode !== 'none' || config.seaSide !== 'none';
  const effectiveMoatType: MoatType =
    config.moatType === 'water' && !hasWaterSource ? 'dry' : config.moatType;

  let moatPoly: PolygonWithHoles[] = [];
  const moatBridges: Bridge[] = [];

  if (effectiveMoatType !== 'none') {
    const moatW = clamp(config.moatWidth, 2.2, 8.5);
    const moatHostOutline = !hasOuterWall && innerWall ? innerWall.outline : wallOutline;
    const moatHostHalfT = !hasOuterWall && innerWall ? innerWall.thickness * 0.5 : halfT;

    moatPoly = buildMoatRingAround(moatHostOutline, moatHostHalfT, moatW, config.moatSmoothness);

    if (hasOuterWall && moatPoly.length > 0) {
      const bLen = moatW + 4.4;
      for (const g of gates) {
        const bCenter = add(g.pos, scale(g.normal, moatHostHalfT + 1.35 + moatW * 0.5));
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
    const moatOffset = effectiveMoatType !== 'none' ? config.moatWidth + 3.0 : 2.6;
    const hostOut = !hasOuterWall && innerWall ? innerWall.outline : wallOutline;
    const hostHalf = !hasOuterWall && innerWall ? innerWall.thickness * 0.5 : halfT;

    if (config.outerDefense === 'ravelins') {
      const ravelins: Bastion[] = [];
      for (const g of gates) {
        ravelins.push(buildRavelinAheadOfGate(g, hostHalf + moatOffset, 4.4));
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
      const defOutlineRaw = offsetPoly(hostOut, -(hostHalf + moatOffset + 1.8));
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
  moatBridges: Bridge[] = []
): void {
  const hasOuterWall = config.hasWalls && config.wallType !== 'none';

  if (innerWall && innerWall.outline.length >= 3) {
    const center = polyCentroid(innerWall.outline);
    const edges = polyEdges(innerWall.outline);
    const gates: Gate[] = [];
    const gateW = innerWall.wallType === 'palisade' ? 3.0 : 3.5;
    const tRad = innerWall.wallType === 'palisade' ? 1.4 : clamp(config.towerRadius * 0.78, 1.5, 2.5);

    const priorityRoads = [
      ...roads.filter((r) => r.tier === 'main'),
      ...roads.filter((r) => r.tier === 'street'),
      ...roads.filter((r) => r.tier === 'alley'),
    ];

    for (const r of priorityRoads) {
      if (r.points.length < 2) continue;
      for (let i = 0; i < r.points.length - 1; i++) {
        for (const [wA, wB] of edges) {
          const hit = segmentIntersection(r.points[i], r.points[i + 1], wA, wB);
          if (!hit) continue;
          if (gates.some((g) => dist(g.pos, hit) < gateW + 4.5)) continue;

          const edgeDir = norm(sub(wB, wA));
          let outN = scale(perp(edgeDir), -1);
          if (dot(outN, sub(hit, center)) < 0) outN = scale(outN, -1);

          const w = Math.max(gateW, r.width + 0.7);
          const off = w * 0.5 + tRad * 0.72;
          const lt: Tower = {
            center: add(hit, scale(edgeDir, -off)),
            radius: tRad,
            shape: 'square',
            angle: angleOf(edgeDir),
            isGatehouse: true,
          };
          const rt: Tower = {
            center: add(hit, scale(edgeDir, off)),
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
      (t) => !t.isGatehouse && !gates.some((g) => dist(t.center, g.pos) < g.width + t.radius + 1.4)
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
  config: CityConfig
): void {
  if (!outerDefense || outerDefense.palisadeOutline.length < 3) return;

  const outline = outerDefense.palisadeOutline;
  const edges = polyEdges(outline);
  const gateGaps: { pos: Vec2; width: number }[] = [];
  const gateTowers: Tower[] = [];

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

  // 1. Ворота для КАЖДОЙ дороги, пересекающей внешний частокол / внешнюю стену!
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
          if (!isInHarborOrWater(lt)) {
            gateTowers.push({
              center: lt,
              radius: tRad,
              shape: tShape,
              angle: angleOf(edgeDir),
              isGatehouse: true,
            });
          }
          if (!isInHarborOrWater(rt)) {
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

  // 2. Реку внешняя стена/частокол НЕ обрывает (чтобы не было огрызков на островках между рекой и рвом!):
  //    внешняя стена перекрывает реку водными воротами/решёткой прямо поверх русла, как и основная каменная стена!

  // 3. Фильтруем старые вышки: убираем всё, что попало в ворота, реку, море или порт!
  const keptTowers = outerDefense.watchtowers.filter((wt) => {
    if (wt.isGatehouse) return false;
    if (isInHarborOrWater(wt.center)) return false;
    if (gateGaps.some((g) => dist(wt.center, g.pos) < g.width * 0.65 + wt.radius + 1.8)) {
      return false;
    }
    return true;
  });

  outerDefense.gateGaps = gateGaps;
  outerDefense.watchtowers = [...keptTowers, ...gateTowers];
  void config;
}
