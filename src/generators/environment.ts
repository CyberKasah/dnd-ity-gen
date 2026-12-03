import polygonClipping from 'polygon-clipping';
import { createNoise2D } from 'simplex-noise';
import { applyCliffsAndValleyToHeightMap, generateNaturalRiver } from './river_field';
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
  sub,
} from '../core/vec';
import type {
  BoardwalkSegment,
  CityConfig,
  DryDockSlot,
  FarmField,
  Gate,
  HeightMapData,
  MoatType,
  OuterDefenseData,
  Pier,
  Polygon,
  PolygonWithHoles,
  RiverData,
  Road,
  SeaData,
  Segment,
  Ship,
  ShipyardSlot,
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

function smoothPolyline(pts: Vec2[], passes = 8): Vec2[] {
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

function seaOutVector(side: SeaData['side']): Vec2 {
  if (side === 'south') return { x: 0, y: 1 };
  if (side === 'north') return { x: 0, y: -1 };
  if (side === 'east') return { x: 1, y: 0 };
  return { x: -1, y: 0 };
}

/**
 * Этап 1 генерации моря: береговая линия, бухта, пляж и просторная территория портового района.
 * Пирсы, верфи, краны и корабли размещаются ПОСЛЕ генерации реки в `populateSeaHarbor`,
 * чтобы НИ ОДИН пирс и НИ ОДНА верфь никогда не попали в устье реки!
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

  const harborDepth = clamp(Math.min(W, H) * 0.17, 19, 28);
  const coastPts: Vec2[] = [];
  const steps = 52;

  if (side === 'south' || side === 'north') {
    const isSouth = side === 'south';
    const baseLineY = isSouth
      ? clamp(wb.maxY + harborDepth, H * 0.84, H * 0.9)
      : clamp(wb.minY - harborDepth, H * 0.1, H * 0.16);

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = lerpNum(-6, W + 6, t);
      const harborBay = Math.sin(t * Math.PI) * 2.2;
      const n = noise(x * 0.016, 4.1) * 2.2 + noise(x * 0.045, 1.3) * 0.7;
      const y = isSouth ? baseLineY - harborBay + n : baseLineY + harborBay + n;
      coastPts.push({ x, y: clamp(y, 12, H - 12) });
    }
  } else {
    const isEast = side === 'east';
    const baseLineX = isEast
      ? clamp(wb.maxX + harborDepth, W * 0.84, W * 0.9)
      : clamp(wb.minX - harborDepth, W * 0.1, W * 0.16);

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = lerpNum(-6, H + 6, t);
      const harborBay = Math.sin(t * Math.PI) * 2.2;
      const n = noise(4.1, y * 0.016) * 2.2 + noise(1.3, y * 0.045) * 0.7;
      const x = isEast ? baseLineX - harborBay + n : baseLineX + harborBay + n;
      coastPts.push({ x: clamp(x, 12, W - 12), y });
    }
  }

  const smoothCoast = smoothPolyline(coastPts, 8);
  const seaOut = seaOutVector(side);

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

  // Широкая каменная платформа портовых доков (глубиной 8.5 кл. вглубь суши!)
  const qStartIdx = Math.floor(smoothCoast.length * 0.12);
  const qEndIdx = Math.ceil(smoothCoast.length * 0.88);
  const quaySpan = smoothCoast.slice(qStartIdx, qEndIdx + 1);

  const quayBackPts = quaySpan.map((p) => add(p, scale(seaOut, -8.5)));
  const quayFrontPts = quaySpan.map((p) => add(p, scale(seaOut, 0.4)));
  const quayPoly = ensurePositiveWinding(
    cleanPoly([...quayBackPts, ...quayFrontPts.slice().reverse()], 0.15)
  );

  // Огромный портовый район (22 кл. вглубь — под доки, склады, верфи и торговый проспект)
  const harborBackPts = quaySpan.map((p) => add(p, scale(seaOut, -22.0)));
  const harborZonePoly = ensurePositiveWinding(
    cleanPoly([...harborBackPts, ...quayFrontPts.slice().reverse()], 0.2)
  );

  return {
    side,
    waterPoly,
    beachPoly,
    quayPoly,
    harborZonePoly,
    coastLine: smoothCoast,
    piers: [],
    ships: [],
    shipyardSlots: [],
    dryDocks: [],
    boardwalks: [],
    craneSpots: [],
    harborBeacons: [],
  };
}

/**
 * Этап 2 генерации порта (вызывается ПОСЛЕ генерации реки!):
 * Размещает пирсы, верфи, портовые краны, маячные башни и корабли СТРОГО НА СУХИХ УЧАСТКАХ
 * каменной набережной, гарантированно обходя устье реки и любые речные рукава!
 */
export function populateSeaHarbor(
  sea: SeaData | null,
  river: RiverData | null,
  config: CityConfig,
  rng: RNG
): void {
  if (!sea) return;

  const W = config.gridWidth;
  const H = config.gridHeight;
  const side = sea.side;
  const seaOut = seaOutVector(side);
  const seaIn = scale(seaOut, -1);

  const qStartIdx = Math.floor(sea.coastLine.length * 0.14);
  const qEndIdx = Math.ceil(sea.coastLine.length * 0.86);
  const quaySpan = sea.coastLine.slice(qStartIdx, qEndIdx + 1);

  const expandedRiverWater = river
    ? river.waterPolys
        .map((wp) => offsetPoly(wp, -4.2))
        .filter((p) => p.length >= 3)
    : [];

  const isNearRiver = (pt: Vec2, pad = 5.8): boolean => {
    if (!river) return false;
    for (const wp of river.waterPolys) {
      if (pointInPoly(pt, wp)) return true;
    }
    for (const ewp of expandedRiverWater) {
      if (pointInPoly(pt, ewp)) return true;
    }
    for (const bp of river.bankPolys) {
      if (pointInPoly(pt, bp)) return true;
    }
    for (const br of river.branches) {
      if (br.centerline.length < 2) continue;
      const hit = nearestOnPolyline(pt, br.centerline);
      const maxW = Math.max(...br.widths, config.riverWidth);
      if (hit.dist < maxW * 0.5 + pad) return true;
    }
    return false;
  };

  // Отбираем ТОЛЬКО сухие участки берега (вдали от устья реки!) для пирсов и верфей
  const dryCoastIndices: number[] = [];
  for (let i = 1; i < quaySpan.length - 1; i++) {
    const pt = quaySpan[i];
    const backPt = add(pt, scale(seaIn, 3.0));
    if (!isNearRiver(pt, 5.2) && !isNearRiver(backPt, 4.0)) {
      dryCoastIndices.push(i);
    }
  }

  const pierCount = clamp(Math.round(config.pierCount), 1, 6);
  const piers: Pier[] = [];
  const ships: Ship[] = [];
  const craneSpots: { pos: Vec2; angle: number }[] = [];
  const shipyardSlots: ShipyardSlot[] = [];
  const sailColors = ['#ebe2cc', '#b83c32', '#355e8a', '#cfa036', '#42704a'];

  // Равномерно выбираем индексы среди СУХИХ участков берега (0 пирсов в реке!)
  const chosenIndices: number[] = [];
  if (dryCoastIndices.length > 0) {
    const minPierGap = Math.max(11.0, (Math.max(W, H) * 0.56) / Math.max(2, pierCount));
    for (let k = 0; k < pierCount; k++) {
      const targetPos =
        pierCount === 1
          ? Math.floor(dryCoastIndices.length * 0.5)
          : Math.round((k / (pierCount - 1)) * (dryCoastIndices.length - 1));
      const idx = dryCoastIndices[clamp(targetPos, 0, dryCoastIndices.length - 1)];
      const pt = quaySpan[idx];
      if (chosenIndices.some((ex) => dist(quaySpan[ex], pt) < minPierGap * 0.72)) continue;
      chosenIndices.push(idx);
    }
  }

  for (let i = 0; i < chosenIndices.length; i++) {
    const idx = chosenIndices[i];
    const rootPt = add(quaySpan[idx], scale(seaIn, 2.2));

    const maxLen =
      side === 'south'
        ? H - rootPt.y - 2.2
        : side === 'north'
          ? rootPt.y - 2.2
          : side === 'east'
            ? W - rootPt.x - 2.2
            : rootPt.x - 2.2;

    const isMole = i === 0 || i === chosenIndices.length - 1;
    const pLen = clamp(rng.range(isMole ? 14 : 11, isMole ? 20 : 16), 8.5, Math.max(8.5, maxLen));
    const pWid = isMole ? rng.range(3.4, 4.2) : rng.range(2.6, 3.2);
    const pDir = rotate(seaOut, rng.range(-0.03, 0.03));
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
    for (let d = 3.2; d < pLen - 0.8; d += 3.0) {
      bollards.push(add(add(rootPt, scale(pDir, d)), scale(pPerp, hw - 0.25)));
      bollards.push(add(add(rootPt, scale(pDir, d)), scale(pPerp, -(hw - 0.25))));
    }

    piers.push({
      start: rootPt,
      end: endPt,
      width: pWid,
      angle: pAng,
      style: isMole ? 'stone' : 'wood',
      polygon,
      bollards,
    });

    // Портовый кран на сухой каменной набережной рядом с пирсом
    const cranePt = add(add(rootPt, scale(seaIn, 2.0)), scale(pPerp, hw + 2.0));
    if (!isNearRiver(cranePt, 2.5) && pointInPoly(cranePt, sea.quayPoly)) {
      craneSpots.push({ pos: cranePt, angle: pAng + rng.range(-0.25, 0.25) });
    }

    // Пришвартованные суда (в открытой морской воде, строго не на пирсах и не в реке)
    for (const sideSgn of [-1, 1]) {
      if (sideSgn === 1 && !rng.chance(0.68)) continue;
      const kind = rng.weightedPick([
        { value: 'cog' as const, weight: 46 },
        { value: 'boat' as const, weight: 32 },
        { value: 'galley' as const, weight: 22 },
      ]);
      const shipLen = kind === 'galley' ? 8.8 : kind === 'cog' ? 6.8 : 3.4;
      const shipWid = kind === 'galley' ? 2.5 : kind === 'cog' ? 2.8 : 1.4;
      const along = rng.range(Math.max(5.2, pLen * 0.45), Math.max(5.8, pLen - 1.5));
      const shipPos = add(
        add(rootPt, scale(pDir, along)),
        scale(pPerp, sideSgn * (hw + shipWid * 0.5 + 0.75))
      );

      if (shipPos.x < 3 || shipPos.x > W - 3 || shipPos.y < 3 || shipPos.y > H - 3) continue;
      if (!pointInPoly(shipPos, sea.waterPoly)) continue;
      if (ships.some((sh) => dist(sh.pos, shipPos) < (sh.length + shipLen) * 0.58)) continue;
      if (piers.some((pr) => pointInPoly(shipPos, pr.polygon))) continue;

      ships.push({
        pos: shipPos,
        angle: pAng + (rng.chance(0.5) ? 0 : Math.PI) + rng.range(-0.06, 0.06),
        length: shipLen,
        width: shipWid,
        kind,
        sailColor: rng.pick(sailColors),
      });
    }
  }

  // --- УГЛУБЛЁННЫЕ П-ОБРАЗНЫЕ СУХИЕ ДОКИ-ЭЛЛИНГИ (врезаны в каменную набережную и открыты прямо в море!) ---
  const dryDocks: DryDockSlot[] = [];
  const dockAngle = angleOf(seaOut);
  const dockPerp = perp(seaOut);

  for (const idx of dryCoastIndices) {
    if (dryDocks.length >= 2) break;
    const coastPt = quaySpan[idx];
    const dockLen = 6.6;
    const dockWid = 4.2;
    const slipCenter = add(coastPt, scale(seaIn, dockLen * 0.46));

    if (!pointInPoly(slipCenter, sea.quayPoly)) continue;
    if (isNearRiver(slipCenter, 7.5) || isNearRiver(coastPt, 7.2)) continue;
    if (piers.some((pr) => dist(pr.start, slipCenter) < 9.5)) continue;
    if (dryDocks.some((dd) => dist(dd.pos, slipCenter) < 18.0)) continue;

    // Внутренняя углублённая чаша дока (открыта в сторону seaOut к воде!)
    const hl = dockLen * 0.5;
    const hw = dockWid * 0.5;
    const basinLocal: Vec2[] = [
      { x: -hl, y: -hw },
      { x: hl + 1.0, y: -hw },
      { x: hl + 1.0, y: hw },
      { x: -hl, y: hw },
    ];
    const basinPoly = ensurePositiveWinding(
      basinLocal.map((p) => add(slipCenter, rotate(p, dockAngle)))
    );

    // П-образный деревянный/каменный помост-стена вокруг 3 сторон сухого дока
    const rim = 1.45;
    const wallLocal: Vec2[] = [
      { x: -hl - rim, y: -hw - rim },
      { x: hl + 0.5, y: -hw - rim },
      { x: hl + 0.5, y: -hw },
      { x: -hl, y: -hw },
      { x: -hl, y: hw },
      { x: hl + 0.5, y: hw },
      { x: hl + 0.5, y: hw + rim },
      { x: -hl - rim, y: hw + rim },
    ];
    const wallPoly = ensurePositiveWinding(
      wallLocal.map((p) => add(slipCenter, rotate(p, dockAngle)))
    );

    const hasHull = dryDocks.length === 0 || rng.chance(0.75);
    dryDocks.push({
      pos: slipCenter,
      angle: dockAngle,
      length: dockLen,
      width: dockWid,
      basinPoly,
      wallPoly,
      hasHull,
    });

    // Кран на боковой стенке сухого дока (смотрит внутрь дока на строящийся корабль!)
    const craneSide = dryDocks.length % 2 === 1 ? 1 : -1;
    const cranePt = add(
      add(slipCenter, scale(seaOut, 0.8)),
      scale(dockPerp, craneSide * (hw + rim * 0.65))
    );
    craneSpots.push({
      pos: cranePt,
      angle: angleOf(scale(dockPerp, -craneSide)) + rng.range(-0.2, 0.2),
    });

    // Сразу синхронизируем shipyardSlots для учёта в расстановке штабелей брёвен и исключения наездов
    if (hasHull) {
      shipyardSlots.push({
        pos: slipCenter,
        angle: dockAngle,
        length: dockLen * 0.86,
        width: dockWid * 0.72,
      });
    }
  }

  // --- СТУПЕНЧАТЫЕ ДЕРЕВЯННЫЕ ПРИЧАЛЬНЫЕ НАСТИЛЫ ВДОЛЬ КРОМКИ ВОДЫ (между пирсами и доками) ---
  const boardwalks: BoardwalkSegment[] = [];
  let bwRun: Vec2[] = [];
  const flushBoardwalk = () => {
    if (bwRun.length >= 2) {
      const a = bwRun[0];
      const b = bwRun[bwRun.length - 1];
      const segLen = dist(a, b);
      if (segLen >= 4.5) {
        const dir = norm(sub(b, a));
        const ang = angleOf(dir);
        const bwW = 2.05;
        const c = add(lerp(a, b, 0.5), scale(seaOut, 0.35));
        const hl = segLen * 0.5;
        const hw = bwW * 0.5;
        const localRect: Vec2[] = [
          { x: -hl, y: -hw },
          { x: hl, y: -hw },
          { x: hl, y: hw },
          { x: -hl, y: hw },
        ];
        const poly = ensurePositiveWinding(localRect.map((p) => add(c, rotate(p, ang))));
        const stairsMid = add(c, scale(seaIn, hw));
        const stairsEdge: Segment = [
          add(stairsMid, scale(dir, -1.2)),
          add(stairsMid, scale(dir, 1.2)),
        ];
        boardwalks.push({ polygon: poly, angle: ang, stairsEdge });
      }
    }
    bwRun = [];
  };

  for (let i = 1; i < quaySpan.length - 1; i++) {
    const pt = quaySpan[i];
    const blocked =
      isNearRiver(pt, 5.2) ||
      piers.some((pr) => dist(pr.start, pt) < pr.width * 0.65 + 2.2) ||
      dryDocks.some((dd) => dist(dd.pos, pt) < dd.width * 0.8 + 4.0);
    if (blocked) {
      flushBoardwalk();
    } else {
      bwRun.push(pt);
    }
  }
  flushBoardwalk();

  // Маячные башни на концах каменных молов
  const harborBeacons: Tower[] = [];
  if (piers.length > 0) {
    harborBeacons.push({
      center: piers[0].end,
      radius: 2.0,
      shape: 'round',
      angle: 0,
      isGatehouse: false,
    });
    if (piers.length > 1) {
      harborBeacons.push({
        center: piers[piers.length - 1].end,
        radius: 2.0,
        shape: 'round',
        angle: 0,
        isGatehouse: false,
      });
    }
  }

  sea.piers = piers;
  sea.ships = ships;
  sea.shipyardSlots = shipyardSlots;
  sea.dryDocks = dryDocks;
  sea.boardwalks = boardwalks;
  sea.craneSpots = craneSpots;
  sea.harborBeacons = harborBeacons;
}

/**
 * ЕДИНОЕ БУЛЕВО ЗЕРКАЛО ВОДЫ (море + река + каналы подпитки + водный ров МИНУС острова)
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
    // Используем готовые waterPolys (уже включают рукава + плавные обводные расширения вокруг островов!)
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

      // Вычитаем ВСЕ плавные округлые острова (пойменные `islandPolys` и песчаные `midstreamBars`)
      // напрямую из воды -> идеальные округлые берега без единого острого шипа!
      if (river) {
        // Двойная страховка: остров всегда компактнее 38% карты и строго вырезается из водного зеркала
        const allCarveIslands: PCPoly[] = [
          ...river.islandPolys,
          ...(river.midstreamBars ?? []),
        ]
          .filter((p) => {
            if (p.length < 3) return false;
            const a = polyArea(p);
            return a > 4.0 && a < 14000;
          })
          .map(toPC)
          .filter((p) => p.length > 0);

        if (allCarveIslands.length > 0) {
          merged = polygonClipping.difference(merged, ...allCarveIslands);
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
      let mergedB =
        bankParts.length === 1
          ? [bankParts[0]]
          : polygonClipping.union(bankParts[0], ...bankParts.slice(1));

      // Из песчаной подложки берегов вырезаем ЗЕЛЁНУЮ СЕРДЦЕВИНУ каждого пойменного острова
      // (с отступом ~1.05 кл. внутрь), оставляя вокруг каждого острова ровный природный песчаный пляж
      // и живую зелёную траву с рельефом внутри!
      if (river && river.islandPolys.length > 0) {
        const greenCores: PCPoly[] = [];
        for (const isl of river.islandPolys) {
          const core = offsetPoly(isl, 1.05);
          if (core.length >= 3 && polyArea(core) > 3.5) {
            const pc = toPC(core);
            if (pc.length > 0) greenCores.push(pc);
          }
        }
        if (greenCores.length > 0) {
          mergedB = polygonClipping.difference(mergedB, ...greenCores);
        }
      }

      unifiedWaterBanks = pcToPWHList(mergedB);
    }
  } catch {
    unifiedWaterBanks = river
      ? river.bankPolys.map((p) => ({ outer: p, holes: [] }))
      : [];
  }

  return { unifiedWater, unifiedWaterBanks };
}

/**
 * Вырезает естественную речную долину в карте высот (`heightMap`):
 * - Вдоль русла реки и берегов рельеф плавно понижается к уровню воды;
 * - По обе стороны от долины холмы естественно поднимаются, поэтому изолинии и 3D-светотень
 *   органично огибают излучины реки, а не режут воду поперёк!
 */
export function carveRiverValleyIntoHeightMap(
  hm: HeightMapData,
  river: RiverData | null,
  sea: SeaData | null
): void {
  applyCliffsAndValleyToHeightMap(hm, river, sea);
}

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
  return generateNaturalRiver(
    config,
    wallOutline,
    wallInnerPoly,
    moatPoly,
    effectiveMoatType,
    sea,
    gates,
    rng
  );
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

  if (sea) {
    if (sea.beachPoly.length >= 3) {
      const sMask = offsetPoly(sea.beachPoly, -1.5);
      clips.push(sMask.length >= 3 ? sMask : sea.beachPoly);
    }
    if (sea.harborZonePoly.length >= 3) {
      const hMask = offsetPoly(sea.harborZonePoly, -1.5);
      clips.push(hMask.length >= 3 ? hMask : sea.harborZonePoly);
    }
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
