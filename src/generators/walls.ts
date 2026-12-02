import polygonClipping from 'polygon-clipping';
import { RNG } from '../core/rng';
import {
  circlePoly,
  cleanPoly,
  ensurePositiveWinding,
  offsetPoly,
  polyArea,
  polyBounds,
  polyEdges,
  smoothPolyChaikin,
} from '../core/poly';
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
  Bastion,
  Bridge,
  CityConfig,
  Gate,
  InnerWallData,
  MoatType,
  OuterDefenseData,
  Polygon,
  PolygonWithHoles,
  Road,
  SeaSide,
  Tower,
  TowerShape,
  Vec2,
} from '../types';

export interface WallsResult {
  effectiveMoatType: MoatType;
  wallOutline: Polygon;
  wallInnerPoly: Polygon;
  wallOuterPoly: Polygon;
  towers: Tower[];
  bastions: Bastion[];
  gates: Gate[];
  moatPoly: PolygonWithHoles[];
  moatBridges: Bridge[];
  innerWall: InnerWallData | null;
  outerDefense: OuterDefenseData | null;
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

/**
 * Гидрологическое правило реализма:
 * - Водный ров возможен, если есть река ИЛИ море (портовый город).
 * - Если нет ни реки, ни моря -> водный ров принудительно превращается в сухой с кольями.
 * - Если есть река/море -> сухой ров с кольями становится водным.
 */
export function resolveEffectiveMoatType(config: CityConfig): MoatType {
  if (!config.hasWalls || config.wallType === 'none' || config.moatType === 'none') {
    return 'none';
  }
  const hasWaterSource = config.riverMode !== 'none' || config.seaSide !== 'none';
  if (!hasWaterSource && config.moatType === 'water') return 'dry';
  if (hasWaterSource && config.moatType === 'dry') return 'water';
  return config.moatType;
}

function seaOutwardVector(side: SeaSide): Vec2 | null {
  if (side === 'south') return { x: 0, y: 1 };
  if (side === 'north') return { x: 0, y: -1 };
  if (side === 'east') return { x: 1, y: 0 };
  if (side === 'west') return { x: -1, y: 0 };
  return null;
}

function diffMoatWithRoundedOuter(
  outers: Polygon[],
  inners: Polygon[],
  smoothLevel: number
): PolygonWithHoles[] {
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

    const effSmooth = Math.max(0.55, smoothLevel);
    const outerIters = effSmooth > 0.65 ? 3 : 2;
    const innerIters = effSmooth > 0.6 ? 2 : 1;
    const ratio = 0.2 + effSmooth * 0.06;

    const out: PolygonWithHoles[] = [];
    for (const poly of res) {
      if (!poly[0] || poly[0].length < 4) continue;
      let outer = ensurePositiveWinding(
        cleanPoly(
          poly[0].slice(0, -1).map(([x, y]) => ({ x, y })),
          0.12
        )
      );
      if (outer.length < 3 || polyArea(outer) < 1) continue;
      outer = smoothPolyChaikin(outer, outerIters, ratio);

      const holes: Polygon[] = [];
      for (let h = 1; h < poly.length; h++) {
        let hole = ensurePositiveWinding(
          cleanPoly(
            poly[h].slice(0, -1).map(([x, y]) => ({ x, y })),
            0.12
          )
        );
        if (hole.length < 3 || polyArea(hole) <= 1) continue;
        hole = smoothPolyChaikin(hole, innerIters, ratio * 0.85);
        holes.push(hole);
      }
      out.push({ outer, holes });
    }
    return out;
  } catch {
    return [];
  }
}

function pickTowerShape(
  towerShape: TowerShape,
  isPalisade: boolean,
  rng: RNG,
  isCorner: boolean
): 'round' | 'square' {
  if (isPalisade) return 'square';
  if (towerShape === 'round') return 'round';
  if (towerShape === 'square') return 'square';
  return isCorner ? 'round' : rng.chance(0.55) ? 'square' : 'round';
}

function buildBastion(center: Vec2, outDir: Vec2, size: number): Bastion {
  const ang = angleOf(outDir);
  const local: Vec2[] = [
    { x: -size * 0.45, y: -size * 0.72 },
    { x: size * 0.48, y: -size * 1.02 },
    { x: size * 1.65, y: 0 },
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

/**
 * НАСТОЯЩИЙ МАССИВНЫЙ РАВЕЛИН ВОБАНА (не "стрелочка на палочке"!):
 * - Крупный каменный редут-полумесяц/клин (~11×9 кл.) с широкой артиллерийской площадкой.
 * - Сидит ВНУТРИ единого широкого рва (без смешных отдельных круглых пузырей вокруг каждого треугольника).
 * - Соединён с крепостью широким каменным капониром/мостом.
 */
function buildMassiveVaubanRavelin(
  wallPoint: Vec2,
  outDir: Vec2,
  offsetDist: number,
  size: number
): Bastion {
  const ang = angleOf(outDir);
  const center = add(wallPoint, scale(outDir, offsetDist));

  // Массивный широкоплечий клин (горжа слегка вогнута к крепости, фасы сходятся под ~80°)
  const local: Vec2[] = [
    { x: -size * 0.62, y: -size * 1.45 },
    { x: size * 0.22, y: -size * 1.25 },
    { x: size * 1.38, y: 0 },
    { x: size * 0.22, y: size * 1.25 },
    { x: -size * 0.62, y: size * 1.45 },
    { x: -size * 0.28, y: size * 0.55 },
    { x: -size * 0.28, y: -size * 0.55 },
  ];
  const world = ensurePositiveWinding(local.map((p) => add(center, rotate(p, ang))));
  const inner = offsetPoly(world, Math.max(0.95, size * 0.24));

  // Широкий каменный переход из тыла равелина к стене
  const gorgePt = add(center, scale(outDir, -size * 0.28));
  const brCenter = lerp(wallPoint, gorgePt, 0.5);
  const brLen = dist(wallPoint, gorgePt) + 1.4;
  const brWid = 2.6;
  const bridge: Bridge = {
    center: brCenter,
    angle: ang,
    length: brLen,
    width: brWid,
    style: 'stone',
    polygon: makeBridgePoly(brCenter, ang, brLen, brWid),
  };

  return {
    center,
    polygon: world,
    innerPoly: inner.length >= 3 ? inner : world,
    angle: ang,
    bridge,
  };
}

function buildCityContour(
  config: CityConfig,
  margins: { left: number; right: number; top: number; bottom: number },
  rng: RNG
): { outline: Polygon; cornerIndices: Set<number> } {
  const W = config.gridWidth;
  const H = config.gridHeight;
  const innerLeft = margins.left;
  const innerRight = W - margins.right;
  const innerTop = margins.top;
  const innerBottom = H - margins.bottom;

  const cx = (innerLeft + innerRight) * 0.5;
  const cy = (innerTop + innerBottom) * 0.5;
  const rx = Math.max(20, (innerRight - innerLeft) * 0.5);
  const ry = Math.max(20, (innerBottom - innerTop) * 0.5);
  const shape = config.cityShape;
  const jitter = config.wallType === 'bastion' ? config.wallJitter * 0.28 : config.wallJitter;

  const pts: Vec2[] = [];
  const cornerIndices = new Set<number>();

  if (shape === 'rectangle') {
    const innerW = innerRight - innerLeft;
    const innerH = innerBottom - innerTop;
    const segTarget = config.wallType === 'bastion' ? 28 : 22;
    const topSteps = Math.max(2, Math.round(innerW / segTarget));
    const sideSteps = Math.max(2, Math.round(innerH / segTarget));
    const jAmp = jitter * Math.min(innerW, innerH) * 0.04;

    for (let i = 0; i < topSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: innerLeft + (innerW * i) / topSteps + (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
        y: innerTop + (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
      });
    }
    for (let i = 0; i < sideSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: innerRight - (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
        y: innerTop + (innerH * i) / sideSteps + (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
      });
    }
    for (let i = 0; i < topSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: innerRight - (innerW * i) / topSteps - (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
        y: innerBottom - (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
      });
    }
    for (let i = 0; i < sideSteps; i++) {
      if (i === 0) cornerIndices.add(pts.length);
      pts.push({
        x: innerLeft + (i === 0 ? 0 : rng.range(-jAmp, jAmp)),
        y: innerBottom - (innerH * i) / sideSteps - (i === 0 ? 0 : rng.range(-1.2, 1.2) * jitter),
      });
    }
  } else if (shape === 'organic') {
    const verts = clamp(Math.round((rx + ry) / 9.5), 10, 15);
    const p2 = rng.range(0, Math.PI * 2);
    const p3 = rng.range(0, Math.PI * 2);
    const p4 = rng.range(0, Math.PI * 2);
    const a2 = 0.08 + jitter * 0.08;
    const a3 = 0.06 + jitter * 0.08;
    const a4 = 0.03 + jitter * 0.05;

    for (let i = 0; i < verts; i++) {
      const a = (i / verts) * Math.PI * 2 + rng.range(-0.06, 0.06) * jitter;
      const radial =
        0.92 +
        a2 * Math.cos(2 * a + p2) +
        a3 * Math.cos(3 * a + p3) +
        a4 * Math.cos(4 * a + p4);
      pts.push({
        x: clamp(cx + Math.cos(a) * rx * radial, innerLeft, innerRight),
        y: clamp(cy + Math.sin(a) * ry * radial, innerTop, innerBottom),
      });
      if (i % 2 === 0) cornerIndices.add(i);
    }
  } else if (shape === 'oval') {
    const verts = clamp(Math.round((rx + ry) / 9.0), 12, 16);
    for (let i = 0; i < verts; i++) {
      const a = (i / verts) * Math.PI * 2;
      const rj = 1 + rng.range(-0.03, 0.03) * jitter;
      pts.push({
        x: clamp(cx + Math.cos(a) * rx * 0.98 * rj, innerLeft, innerRight),
        y: clamp(cy + Math.sin(a) * ry * 0.98 * rj, innerTop, innerBottom),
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
        ? -Math.PI * 0.5 + rng.range(-0.14, 0.14)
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
        x: clamp(cx + Math.cos(a) * scaleX * rj, innerLeft, innerRight),
        y: clamp(cy + Math.sin(a) * scaleY * rj, innerTop, innerBottom),
      });
    }

    const maxSeg = config.wallType === 'bastion' ? 36 : 28;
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

  // Если город портовый — выравниваем сторону к гавани, чтобы стена/набережная красиво шла вдоль моря!
  if (config.seaSide !== 'none') {
    for (const p of pts) {
      if (config.seaSide === 'south' && p.y > innerBottom - ry * 0.22) {
        p.y = p.y + (innerBottom - p.y) * 0.72;
      } else if (config.seaSide === 'north' && p.y < innerTop + ry * 0.22) {
        p.y = p.y + (innerTop - p.y) * 0.72;
      } else if (config.seaSide === 'east' && p.x > innerRight - rx * 0.22) {
        p.x = p.x + (innerRight - p.x) * 0.72;
      } else if (config.seaSide === 'west' && p.x < innerLeft + rx * 0.22) {
        p.x = p.x + (innerLeft - p.x) * 0.72;
      }
    }
  }

  return { outline: ensurePositiveWinding(cleanPoly(pts, 0.65)), cornerIndices };
}

/**
 * Второй (внутренний) пояс стен со СВОИМ типом (`palisade`/`stone`/`bastion`)
 * и СВОЕЙ формой башен (`round`/`square`/`mix`).
 */
function buildInnerWall(
  wallInnerPoly: Polygon,
  outerGates: Gate[],
  config: CityConfig,
  rng: RNG
): InnerWallData | null {
  const innerType = config.hasInnerWall
    ? config.innerWallType === 'none'
      ? 'stone'
      : config.innerWallType
    : config.innerWallType;

  if (innerType === 'none' || !config.hasWalls || config.wallType === 'none') return null;

  const b = polyBounds(wallInnerPoly);
  const minDim = Math.min(b.w, b.h);
  if (minDim < 58) return null;

  const inset = clamp(minDim * 0.19, 13.5, 23);
  const outline = ensurePositiveWinding(cleanPoly(offsetPoly(wallInnerPoly, inset), 0.5));
  if (outline.length < 4 || polyArea(outline) < 1100) return null;

  const isPalisade = innerType === 'palisade';
  const thickness = isPalisade ? 1.05 : innerType === 'bastion' ? 1.85 : 1.55;
  const halfT = thickness * 0.5;
  const innerPoly = offsetPoly(outline, halfT);
  const outerPoly = offsetPoly(outline, -halfT);

  const towers: Tower[] = [];
  const bastions: Bastion[] = [];
  const gates: Gate[] = [];
  const usedEdges = new Set<number>();
  const edges = polyEdges(outline);

  const gateWidth = Math.max(config.mainRoadWidth + 0.6, 3.6);
  const gtShape: 'round' | 'square' =
    isPalisade ? 'square' : config.innerWallTowerShape === 'round' ? 'round' : 'square';

  for (const og of outerGates) {
    let bestIdx = -1;
    let bestD = Infinity;
    for (let i = 0; i < edges.length; i++) {
      if (usedEdges.has(i)) continue;
      const [a, e] = edges[i];
      if (dist(a, e) < gateWidth + 2.8) continue;
      const m = lerp(a, e, 0.5);
      const d = dist(m, og.pos);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) continue;
    usedEdges.add(bestIdx);

    const [a, e] = edges[bestIdx];
    const dir = norm(sub(e, a));
    const outN = scale(perp(dir), -1);
    const pos = lerp(a, e, 0.5);
    const tOff = gateWidth * 0.5 + 1.0;

    const lt: Tower = {
      center: add(pos, scale(dir, -tOff)),
      radius: isPalisade ? 1.35 : 1.55,
      shape: gtShape,
      angle: angleOf(dir),
      isGatehouse: true,
    };
    const rt: Tower = {
      center: add(pos, scale(dir, tOff)),
      radius: isPalisade ? 1.35 : 1.55,
      shape: gtShape,
      angle: angleOf(dir),
      isGatehouse: true,
    };
    towers.push(lt, rt);
    gates.push({ pos, normal: outN, angle: angleOf(outN), width: gateWidth, leftTower: lt, rightTower: rt });
  }

  for (let i = 0; i < outline.length; i++) {
    const prev = outline[(i - 1 + outline.length) % outline.length];
    const p = outline[i];
    const next = outline[(i + 1) % outline.length];
    if (gates.some((g) => dist(p, g.pos) < gateWidth + 2.6)) continue;
    if (towers.some((t) => dist(p, t.center) < 9.5)) continue;
    if (bastions.some((bs) => dist(p, bs.center) < 12.0)) continue;

    const d1 = norm(sub(p, prev));
    const d2 = norm(sub(next, p));
    const outDir = norm(add(scale(perp(d1), -1), scale(perp(d2), -1)));

    if (innerType === 'bastion') {
      bastions.push(buildBastion(p, outDir, 2.4));
    } else {
      towers.push({
        center: p,
        radius: isPalisade ? 1.35 : 1.7,
        shape: pickTowerShape(config.innerWallTowerShape, isPalisade, rng, true),
        angle: angleOf(norm(add(d1, d2))),
        isGatehouse: false,
      });
    }
  }

  return {
    wallType: innerType,
    towerShape: config.innerWallTowerShape,
    outline,
    innerPoly: innerPoly.length >= 3 ? innerPoly : outline,
    outerPoly: outerPoly.length >= 3 ? outerPoly : outline,
    thickness,
    towers,
    bastions,
    gates,
  };
}

/**
 * Пост-выравнивание ворот внутренней стены СТРОГО по точкам пересечения с главными дорогами!
 * Убирает ситуацию, когда дорога режет внутреннюю стену мимо ворот.
 */
export function alignInnerWallGatesToRoads(
  innerWall: InnerWallData | null,
  roads: Road[],
  config: CityConfig
): void {
  if (!innerWall || innerWall.outline.length < 3) return;

  const isPalisade = innerWall.wallType === 'palisade';
  const gtShape: 'round' | 'square' =
    isPalisade ? 'square' : innerWall.towerShape === 'round' ? 'round' : 'square';

  const newGates: Gate[] = [];
  const mainRoads = roads.filter((r) => r.tier === 'main' || r.tier === 'street');
  const edges = polyEdges(innerWall.outline);

  for (const r of mainRoads) {
    for (let i = 0; i < r.points.length - 1; i++) {
      const p1 = r.points[i];
      const p2 = r.points[i + 1];
      for (const [wA, wB] of edges) {
        const hit = segmentIntersection(p1, p2, wA, wB);
        if (!hit) continue;
        if (newGates.some((g) => dist(g.pos, hit) < 6.5)) continue;

        const dir = norm(sub(wB, wA));
        const outN = scale(perp(dir), -1);
        const gWidth = Math.max(r.width + 0.7, config.mainRoadWidth + 0.4);
        const tOff = gWidth * 0.5 + 0.95;

        const lt: Tower = {
          center: add(hit, scale(dir, -tOff)),
          radius: isPalisade ? 1.3 : 1.48,
          shape: gtShape,
          angle: angleOf(dir),
          isGatehouse: true,
        };
        const rt: Tower = {
          center: add(hit, scale(dir, tOff)),
          radius: isPalisade ? 1.3 : 1.48,
          shape: gtShape,
          angle: angleOf(dir),
          isGatehouse: true,
        };
        newGates.push({
          pos: hit,
          normal: outN,
          angle: angleOf(outN),
          width: gWidth,
          leftTower: lt,
          rightTower: rt,
        });
      }
    }
  }

  if (newGates.length > 0) {
    // Убираем старые надвратные башни и любые башни/бастионы, мешающие новым проездам
    innerWall.towers = innerWall.towers.filter(
      (t) => !t.isGatehouse && !newGates.some((g) => dist(t.center, g.pos) < g.width + 2.2)
    );
    innerWall.bastions = innerWall.bastions.filter(
      (bs) => !newGates.some((g) => dist(bs.center, g.pos) < g.width + 3.5)
    );
    for (const g of newGates) {
      innerWall.towers.push(g.leftTower, g.rightTower);
    }
    innerWall.gates = newGates;
  }
}

export function generateWalls(config: CityConfig, rng: RNG): WallsResult {
  const W = config.gridWidth;
  const H = config.gridHeight;
  const wallType = config.hasWalls ? config.wallType : 'none';
  const effectiveMoatType = resolveEffectiveMoatType(config);
  const hasMoat = effectiveMoatType !== 'none' && config.moatWidth > 0.5;
  const hasOuterDef = wallType !== 'none' && config.outerDefense !== 'none';
  const isRavelins = wallType !== 'none' && config.outerDefense === 'ravelins';

  const suburbExtra =
    config.manorPlacement !== 'inside' && config.enabledBuildings.manor ? 6.0 : 2.5;
  const baseMinMargin =
    wallType === 'none'
      ? Math.max(6.0, config.wallMargin * 0.7)
      : (hasMoat ? config.moatWidth + 5.0 : 4.5) +
        (isRavelins ? 7.5 : hasOuterDef ? 4.5 : 0) +
        suburbExtra;

  const landMargin = clamp(
    Math.max(config.wallMargin, baseMinMargin),
    baseMinMargin,
    Math.min(W, H) * 0.27
  );

  // Для портового города оставляем широкую полосу моря (~21% карты) со стороны гавани!
  const seaMarginH = Math.round(H * 0.22);
  const seaMarginW = Math.round(W * 0.22);
  const margins = {
    left: config.seaSide === 'west' ? Math.max(landMargin, seaMarginW) : landMargin,
    right: config.seaSide === 'east' ? Math.max(landMargin, seaMarginW) : landMargin,
    top: config.seaSide === 'north' ? Math.max(landMargin, seaMarginH) : landMargin,
    bottom: config.seaSide === 'south' ? Math.max(landMargin, seaMarginH) : landMargin,
  };

  const { outline: wallOutline, cornerIndices } = buildCityContour(config, margins, rng);

  if (wallType === 'none') {
    return {
      effectiveMoatType: 'none',
      wallOutline,
      wallInnerPoly: wallOutline,
      wallOuterPoly: wallOutline,
      towers: [],
      bastions: [],
      gates: [],
      moatPoly: [],
      moatBridges: [],
      innerWall: null,
      outerDefense: null,
    };
  }

  const effThickness =
    wallType === 'palisade'
      ? Math.min(1.15, config.wallThickness * 0.55)
      : wallType === 'bastion'
        ? Math.max(2.4, config.wallThickness * 1.15)
        : config.wallThickness;

  const halfT = Math.max(0.55, effThickness * 0.5);
  const innerCandidate = offsetPoly(wallOutline, halfT);
  const outerCandidate = offsetPoly(wallOutline, -halfT);
  const wallInnerPoly = innerCandidate.length >= 3 ? innerCandidate : wallOutline;
  const wallOuterPoly = outerCandidate.length >= 3 ? outerCandidate : wallOutline;

  const seaDir = seaOutwardVector(config.seaSide);
  const isFacingSea = (outNormal: Vec2): boolean =>
    seaDir !== null && dot(outNormal, seaDir) > 0.58;

  // Наземные ворота (в портовом городе — только на сухопутных сторонах, не прямо в море!)
  const maxLandGates = config.seaSide !== 'none' ? Math.min(config.gateCount, 3) : config.gateCount;
  const gateCount = clamp(
    config.cityShape === 'triangle' ? Math.min(maxLandGates, 3) : Math.round(maxLandGates),
    2,
    4
  );
  const gateWidth = Math.max(config.mainRoadWidth + 0.8, 3.8);
  const gates: Gate[] = [];
  const towers: Tower[] = [];
  const bastions: Bastion[] = [];
  const usedEdgeIndices = new Set<number>();

  const n = wallOutline.length;
  const baseTowerR =
    wallType === 'palisade' ? Math.min(1.9, config.towerRadius * 0.78) : config.towerRadius;

  // Задаём желаемые направления ворот (пропуская морскую сторону, если город портовый)
  const desiredGateDirs: Vec2[] = [];
  if (config.seaSide !== 'none' && seaDir) {
    const seaAng = angleOf(seaDir);
    const spread = gateCount === 2 ? [Math.PI * 0.68, -Math.PI * 0.68] : [Math.PI * 0.55, Math.PI, -Math.PI * 0.55];
    for (const off of spread) {
      desiredGateDirs.push({ x: Math.cos(seaAng + off), y: Math.sin(seaAng + off) });
    }
  } else {
    const angleOffset = config.cityShape === 'triangle' ? Math.PI / 6 : 0;
    for (let g = 0; g < gateCount; g++) {
      const a = angleOffset + (g / gateCount) * Math.PI * 2;
      desiredGateDirs.push({ x: Math.cos(a), y: Math.sin(a) });
    }
  }

  for (const targetDir of desiredGateDirs) {
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let i = 0; i < n; i++) {
      if (usedEdgeIndices.has(i)) continue;
      const a = wallOutline[i];
      const b = wallOutline[(i + 1) % n];
      const edgeLen = dist(a, b);
      if (edgeLen < gateWidth + baseTowerR * 1.5) continue;

      const edgeDir = norm(sub(b, a));
      const outNormal = scale(perp(edgeDir), -1);
      if (isFacingSea(outNormal)) continue;

      const align = dot(outNormal, targetDir);
      const score = align * 2.5 + Math.min(edgeLen, 28) * 0.03 + rng.range(-0.08, 0.08);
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

    const towerOffset = gateWidth * 0.5 + baseTowerR * 0.66;
    const gtRadius = baseTowerR * 1.04;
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
  const minTowerDist = Math.max(baseTowerR * 3.2, 8.2);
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
    const isCorner = turn > 0.3 || cornerIndices.has(i);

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
    if (gates.some((g) => dist(cand.pos, g.pos) < g.width * 0.5 + baseTowerR * 2.7)) continue;
    if (towers.some((t) => dist(cand.pos, t.center) < minTowerDist)) continue;
    if (bastions.some((bs) => dist(cand.pos, bs.center) < minTowerDist * 1.45)) continue;

    if (wallType === 'bastion' && !isFacingSea(cand.outDir) && (cand.isCorner || placed < 6)) {
      const bSize = Math.max(3.0, baseTowerR * (cand.isCorner ? 1.4 : 1.18));
      bastions.push(buildBastion(cand.pos, cand.outDir, bSize));
    } else {
      towers.push({
        center: cand.pos,
        radius: baseTowerR * (cand.isCorner ? 1.08 : 0.94),
        shape: pickTowerShape(config.towerShape, wallType === 'palisade', rng, cand.isCorner),
        angle: cand.angle,
        isGatehouse: false,
      });
    }
    placed++;
  }

  // --- МАССИВНЫЕ РАВЕЛИНЫ ВОБАНА (внутри ЕДИНОГО широкого рва, без торчащих пузырей!) ---
  const ravelins: Bastion[] = [];
  const berm = 0.85;
  const baseMoatW = clamp(config.moatWidth, 2.2, 7.0);
  // При равелинах общий ров делается естественно шире, чтобы вместить крупные форты-равелины!
  const effectiveMoatW = isRavelins ? Math.max(baseMoatW + 3.4, 8.2) : baseMoatW;

  if (isRavelins) {
    const edges = polyEdges(wallOuterPoly);
    for (const [a, e] of edges) {
      if (dist(a, e) < 16) continue;
      const m = lerp(a, e, 0.5);
      const outN = scale(perp(norm(sub(e, a))), -1);
      if (isFacingSea(outN)) continue;
      if (gates.some((g) => dist(m, g.pos) < g.width + 6.5)) continue;
      if (bastions.some((bs) => dist(m, bs.center) < 9.5)) continue;

      const ravSize = 4.6;
      const ravOffset = hasMoat ? effectiveMoatW * 0.56 : 5.0;
      const candCenter = add(m, scale(outN, ravOffset));
      if (candCenter.x < 8 || candCenter.x > W - 8 || candCenter.y < 8 || candCenter.y > H - 8) {
        continue;
      }
      if (ravelins.some((r) => dist(r.center, candCenter) < 22)) continue;
      ravelins.push(buildMassiveVaubanRavelin(m, outN, ravOffset, ravSize));
    }
  }

  // --- ОРГАНИЧНЫЙ ШИРОКИЙ ПОЛУКРУГЛЫЙ РОВ ---
  let moatPoly: PolygonWithHoles[] = [];
  const moatBridges: Bridge[] = [];

  if (hasMoat) {
    const outerParts: Polygon[] = [];
    const innerParts: Polygon[] = [];

    const wOut = offsetPoly(wallOuterPoly, -(berm + effectiveMoatW));
    const wIn = offsetPoly(wallOuterPoly, -berm);
    if (wOut.length >= 3) outerParts.push(wOut);
    if (wIn.length >= 3) innerParts.push(wIn);

    for (const bs of bastions) {
      const bIn = offsetPoly(bs.polygon, -berm);
      if (bIn.length >= 3) innerParts.push(bIn);

      let maxR = 2.5;
      for (const p of bs.polygon) {
        const d = dist(bs.center, p);
        if (d > maxR) maxR = d;
      }
      const arcCenter = add(bs.center, {
        x: Math.cos(bs.angle) * maxR * 0.26,
        y: Math.sin(bs.angle) * maxR * 0.26,
      });
      outerParts.push(circlePoly(arcCenter, maxR * 0.84 + effectiveMoatW + berm, 24));
    }

    for (const tw of towers) {
      if (!tw.isGatehouse) {
        outerParts.push(circlePoly(tw.center, tw.radius + effectiveMoatW + berm * 0.9, 18));
      }
    }

    // Равелины сидят внутри единого широкого рва — лишь мягко отодвигаем внешний контур перед остриём,
    // а сами каменные тела равелинов вычитаем как укреплённые островки!
    for (const rav of ravelins) {
      const ravOut = offsetPoly(rav.polygon, -3.2);
      if (ravOut.length >= 3) outerParts.push(ravOut);
      const rIn = offsetPoly(rav.polygon, -0.45);
      if (rIn.length >= 3) innerParts.push(rIn);
    }

    moatPoly = diffMoatWithRoundedOuter(outerParts, innerParts, config.moatSmoothness);

    const bridgeStyle = wallType === 'palisade' ? 'wood' : 'stone';
    for (const g of gates) {
      const bCenter = add(g.pos, scale(g.normal, halfT + berm + effectiveMoatW * 0.5));
      const bLen = effectiveMoatW + berm * 2 + 1.8;
      const bWid = Math.max(2.6, g.width * 0.88);
      moatBridges.push({
        center: bCenter,
        angle: g.angle,
        length: bLen,
        width: bWid,
        style: bridgeStyle,
        polygon: makeBridgePoly(bCenter, g.angle, bLen, bWid),
      });
    }

    for (const rav of ravelins) {
      if (rav.bridge) moatBridges.push(rav.bridge);
    }
  }

  // --- Передовая линия обороны за рвом (с выбором типа стены и типа башен!) ---
  let outerDefense: OuterDefenseData | null = null;
  if (hasOuterDef) {
    const distOut = hasMoat ? effectiveMoatW + 2.6 : 3.2;
    let baseLine = offsetPoly(wallOuterPoly, -distOut);
    if (hasMoat && moatPoly[0]?.outer && moatPoly[0].outer.length >= 3) {
      const shifted = offsetPoly(moatPoly[0].outer, -1.7);
      if (shifted.length >= 3) baseLine = shifted;
    }

    const palisadeOutline = ensurePositiveWinding(cleanPoly(baseLine, 0.55));
    const watchtowers: Tower[] = [];
    const gateGaps: { pos: Vec2; width: number }[] = [];

    const wantsOuterTowers =
      (config.outerDefense === 'outer_palisade' || config.outerDefense === 'outer_stone') &&
      config.outerDefenseTowerShape !== 'none';
    const outerTShape: 'round' | 'square' =
      config.outerDefenseTowerShape === 'round' ? 'round' : 'square';

    for (const g of gates) {
      const gapPos = add(g.pos, scale(g.normal, halfT + distOut));
      gateGaps.push({ pos: gapPos, width: g.width + 2.4 });

      if (wantsOuterTowers) {
        const edgeDir = perp(g.normal);
        const off = g.width * 0.5 + 1.75;
        watchtowers.push(
          {
            center: add(gapPos, scale(edgeDir, -off)),
            radius: 1.4,
            shape: outerTShape,
            angle: angleOf(edgeDir),
            isGatehouse: true,
          },
          {
            center: add(gapPos, scale(edgeDir, off)),
            radius: 1.4,
            shape: outerTShape,
            angle: angleOf(edgeDir),
            isGatehouse: true,
          }
        );
      }
    }

    if (wantsOuterTowers) {
      for (let i = 0; i < palisadeOutline.length; i++) {
        const p = palisadeOutline[i];
        if (gateGaps.some((gg) => dist(p, gg.pos) < gg.width + 2.5)) continue;
        if (watchtowers.some((w) => dist(p, w.center) < 16)) continue;
        watchtowers.push({
          center: p,
          radius: 1.35,
          shape: outerTShape,
          angle: 0,
          isGatehouse: false,
        });
      }
    }

    // Единый внешний гласис-откос вокруг рва, если выбраны равелины
    if (isRavelins && moatPoly[0]?.outer && moatPoly[0].outer.length >= 3) {
      const sharedGlacis = offsetPoly(moatPoly[0].outer, -2.6);
      if (sharedGlacis.length >= 3 && ravelins.length > 0) {
        ravelins[0].glacisPoly = sharedGlacis;
      }
    }

    outerDefense = {
      type: config.outerDefense,
      towerShape: config.outerDefenseTowerShape,
      palisadeOutline,
      watchtowers,
      ravelins,
      gateGaps,
    };
  }

  const innerWall = buildInnerWall(wallInnerPoly, gates, config, rng.fork(77));

  return {
    effectiveMoatType,
    wallOutline,
    wallInnerPoly,
    wallOuterPoly,
    towers,
    bastions,
    gates,
    moatPoly,
    moatBridges,
    innerWall,
    outerDefense,
  };
}
