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
  BoardwalkSegment,
  CityConfig,
  DryDockSlot,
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

  const harborDepth = clamp(Math.min(W, H) * 0.145, 16, 24);
  const coastPts: Vec2[] = [];
  const steps = 52;

  if (side === 'south' || side === 'north') {
    const isSouth = side === 'south';
    const baseLineY = isSouth
      ? clamp(wb.maxY + harborDepth, H * 0.78, H * 0.87)
      : clamp(wb.minY - harborDepth, H * 0.13, H * 0.22);

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = lerpNum(-6, W + 6, t);
      const harborBay = Math.sin(t * Math.PI) * 3.0;
      const n = noise(x * 0.018, 4.1) * 3.2 + noise(x * 0.05, 1.3) * 1.0;
      const y = isSouth ? baseLineY - harborBay + n : baseLineY + harborBay + n;
      coastPts.push({ x, y: clamp(y, 12, H - 12) });
    }
  } else {
    const isEast = side === 'east';
    const baseLineX = isEast
      ? clamp(wb.maxX + harborDepth, W * 0.78, W * 0.87)
      : clamp(wb.minX - harborDepth, W * 0.13, W * 0.22);

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const y = lerpNum(-6, H + 6, t);
      const harborBay = Math.sin(t * Math.PI) * 3.0;
      const n = noise(4.1, y * 0.018) * 3.2 + noise(1.3, y * 0.05) * 1.0;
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

  const isNearRiver = (pt: Vec2, pad = 5.5): boolean => {
    if (!river) return false;
    for (const wp of river.waterPolys) {
      if (pointInPoly(pt, wp)) return true;
    }
    for (const bp of river.bankPolys) {
      if (pointInPoly(pt, bp)) return true;
    }
    for (const br of river.branches) {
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
    const dockLen = 8.4;
    const dockWid = 4.4;
    const slipCenter = add(coastPt, scale(seaIn, dockLen * 0.44));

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
  isCanal: boolean,
  rng: RNG
): RiverBranch {
  const widths: number[] = [];
  const halfWidths: number[] = [];
  const phase = rng.range(0, 100);

  for (let i = 0; i < centerline.length; i++) {
    const t = i / Math.max(1, centerline.length - 1);
    const p = centerline[i];
    const baseW = widthFn(t, p);
    const mult = isCanal
      ? 1.0
      : 1.0 + noise2d(p.x * 0.024 + phase, p.y * 0.024) * 0.16 + noise2d(p.x * 0.065 - phase, p.y * 0.065) * 0.05;
    const w = clamp(baseW * mult, 1.8, baseW * 1.6);
    widths.push(w);
    halfWidths.push(w * 0.5);
  }

  const waterPoly = polylineToVariableRibbon(centerline, halfWidths, 0);
  const bankPoly = polylineToVariableRibbon(centerline, halfWidths, isCanal ? 0.9 : 1.4);
  return { centerline, widths, waterPoly, bankPoly };
}

/**
 * НОВЫЙ ГИДРОЛОГИЧЕСКИЙ ДВИЖОК РЕК v7 (4 стиля, 0 перехлёстов-спагетти!):
 * - `meander`: плавная равнинная река с естественными Simplex-излучинами (без механической синусоиды).
 * - `braided`: разветвлённое русло с чистыми НЕПЕРЕСЕКАЮЩИМИСЯ протоками и каплевидными островами.
 * - `delta`: река плавно расходится веером на 2–3 рукава перед выходом/морем!
 * - `canal`: ровный судоходный канал с каменными берегами.
 * - Закон сохранения расхода воды: после каждого притока главное русло реально становится шире!
 * - Притоки впадают строго под острым углом (25–45°) по течению, не пересекая острова и друг друга!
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
  const style = config.riverStyle ?? 'meander';
  const isCanal = style === 'canal';
  const baseWidth = clamp(config.riverWidth, 2.6, 10.5);
  const curv = isCanal ? 0.06 : clamp(config.riverCurviness, 0.05, 1.0);
  const bends = isCanal ? 1 : clamp(Math.round(config.riverBends), 1, 4);

  // Ограничиваем число островов до 3 (гарантированно чистых, НЕпересекающихся!), а притоков до 3!
  const maxSplits = style === 'canal' ? 0 : style === 'delta' ? 1 : 3;
  const splits =
    config.riverMode === 'edge'
      ? 0
      : clamp(
          Math.round(style === 'braided' ? Math.max(2, config.riverSplits) : config.riverSplits),
          0,
          maxSplits
        );
  const tribs =
    config.riverMode === 'edge' || isCanal
      ? 0
      : clamp(Math.round(config.riverTributaries), 0, 3);

  const noise2d = createNoise2D(() => rng.next());
  const isWide = W >= H * 1.08;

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
  const noiseSeedX = rng.range(0, 50);
  const noiseSeedY = rng.range(0, 50);

  for (const fracOff of tryOffsets) {
    const lateralShift =
      config.riverMode === 'edge'
        ? (Math.min(W, H) * 0.5 - Math.max(config.wallMargin * 0.36, baseWidth * 0.72 + 2.8)) *
          Math.sign(fracOff)
        : Math.min(W, H) * fracOff;

    const origin = add(center0, scale(sideAxis, lateralShift));
    const maxAmp =
      config.riverMode === 'edge'
        ? Math.min(W, H) * (0.02 + curv * 0.035)
        : Math.min(W, H) * (0.03 + curv * 0.115);

    const ctrlCount = Math.max(7, bends * 2 + 5);
    const ctrl: Vec2[] = [];
    for (let i = 0; i < ctrlCount; i++) {
      const t = i / (ctrlCount - 1);
      const along = lerpNum(-diag, diag, t);
      // Естественный органический меандр через низкочастотный Simplex-шум + мягкая основная дуга (НЕ жесткий зигзаг!)
      const nSlow = noise2d(t * (1.2 + bends * 0.65) + noiseSeedX, noiseSeedY);
      const nSoft = Math.sin(t * Math.PI * (0.85 + bends * 0.45)) * bendSign * 0.55;
      const lateral = (nSlow * 0.72 + nSoft * 0.52) * maxAmp;
      ctrl.push(add(add(origin, scale(flowAxis, along)), scale(sideAxis, lateral)));
    }

    const cl = smoothPolyline(resamplePolyline(sampleCatmullRom(ctrl, 24), 1.2), 10);
    let visibleCL = cl.filter(
      (p) => p.x >= -8 && p.x <= W + 8 && p.y >= -8 && p.y <= H + 8
    );

    // При впадении в море — плавно доводим русло на 8 клеток в море для мягкого слияния устья
    if (sea && visibleCL.length >= 8) {
      let inSeaCount = 0;
      const trimmed: Vec2[] = [];
      for (const p of visibleCL) {
        trimmed.push(p);
        if (pointInPoly(p, sea.waterPoly)) {
          inSeaCount++;
          if (inSeaCount >= 7) break;
        }
      }
      if (trimmed.length >= 8) visibleCL = trimmed;
    }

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

  // --- 1. ЗАРАНЕЕ ПЛАНИРУЕМ НЕПЕРЕСЕКАЮЩИЕСЯ СЛОТЫ ПОД ОСТРОВА И ТОЧКИ ВПАДЕНИЯ ПРИТОКОВ ---
  interface IslandWindow {
    t0: number;
    t1: number;
    side: 1 | -1;
    bulge: number;
    skew: number;
  }
  const islandsSpec: IslandWindow[] = [];

  if (splits > 0 && nPts >= 20) {
    const minT = 0.16;
    const maxT = sea ? 0.68 : 0.84;
    const totalAvail = maxT - minT;
    const gap = 0.08;
    const eachLen = Math.min(0.24, (totalAvail - gap * (splits - 1)) / splits);

    if (eachLen >= 0.1) {
      let curSide: 1 | -1 = rng.chance(0.5) ? 1 : -1;
      for (let s = 0; s < splits; s++) {
        const t0 = minT + s * (eachLen + gap);
        const t1 = t0 + eachLen;

        // Сторона протоки выбирается по внутренней стороне локального поворота
        const midIdx = clamp(Math.floor(((t0 + t1) * 0.5) * (nPts - 1)), 3, nPts - 4);
        const d1 = norm(sub(baseCL[midIdx], baseCL[Math.max(0, midIdx - 4)]));
        const d2 = norm(sub(baseCL[Math.min(nPts - 1, midIdx + 4)], baseCL[midIdx]));
        const cross = d1.x * d2.y - d1.y * d2.x;
        const side: 1 | -1 = Math.abs(cross) > 0.06 ? (cross > 0 ? 1 : -1) : curSide;
        curSide = side === 1 ? -1 : 1;

        const bulge = clamp(baseWidth * 1.15 + rng.range(4.2, 6.4), 8.2, 13.8);
        islandsSpec.push({ t0, t1, side, bulge, skew: rng.range(0.4, 0.6) });
      }
    }
  }

  // Точки впадения притоков (строго ВНЕ окон островов, чтобы не было мешанины!)
  const tribJoinTs: { t: number; side: 1 | -1; widthFrac: number }[] = [];
  if (tribs > 0) {
    const maxJoinT = sea ? 0.58 : 0.72;
    for (let tr = 0; tr < tribs; tr++) {
      let candT = lerpNum(0.18, maxJoinT, (tr + 0.5) / tribs);
      // Если попало в окно острова — сдвигаем чуть выше по течению до ближайшего чистого участка
      for (let shift = 0; shift < 8; shift++) {
        const inIsl = islandsSpec.some((iw) => candT >= iw.t0 - 0.04 && candT <= iw.t1 + 0.04);
        const nearOther = tribJoinTs.some((ex) => Math.abs(ex.t - candT) < 0.14);
        if (!inIsl && !nearOther) break;
        candT = clamp(candT - 0.055 * (shift % 2 === 0 ? 1 : -1.5), 0.12, maxJoinT);
      }
      tribJoinTs.push({
        t: candT,
        side: tr % 2 === 0 ? 1 : -1,
        widthFrac: tr === 0 ? 0.52 : rng.range(0.38, 0.48),
      });
    }
    tribJoinTs.sort((a, b) => a.t - b.t);
  }

  // Основное русло (слегка расходится на островах + реально РАСШИРЯЕТСЯ после каждого притока!)
  const mainShifted = baseCL.slice();
  for (let i = 0; i < nPts; i++) {
    const t = i / Math.max(1, nPts - 1);
    const prev = baseCL[Math.max(0, i - 1)];
    const next = baseCL[Math.min(nPts - 1, i + 1)];
    const n = perp(norm(sub(next, prev)));

    for (const iw of islandsSpec) {
      if (t > iw.t0 && t < iw.t1) {
        const u = (t - iw.t0) / (iw.t1 - iw.t0);
        const env = Math.pow(Math.sin(u * Math.PI), 1.35);
        mainShifted[i] = add(mainShifted[i], scale(n, -iw.side * iw.bulge * 0.28 * env));
        break;
      }
    }
  }

  const mainSmooth = smoothPolyline(mainShifted, 10);
  const mainBranch = buildBranchFromPoints(
    mainSmooth,
    (t) => {
      // Гидрологический закон сохранения расхода воды: река чуть уже выше притоков и шире после каждого впадения!
      let flowFactor = tribs > 0 ? 0.72 : 1.0;
      for (const tj of tribJoinTs) {
        if (t > tj.t) {
          const blend = clamp((t - tj.t) / 0.08, 0, 1);
          flowFactor += blend * (tj.widthFrac * 0.36);
        }
      }
      // Воронка устья при впадении в море!
      const estuaryBoost =
        sea && t > 0.65 ? 1.0 + Math.pow((t - 0.65) / 0.35, 1.5) * 1.15 : 1.0;

      let w = baseWidth * flowFactor * estuaryBoost;
      for (const iw of islandsSpec) {
        if (t > iw.t0 && t < iw.t1) {
          const u = (t - iw.t0) / (iw.t1 - iw.t0);
          w *= 1.0 - 0.24 * Math.sin(u * Math.PI);
        }
      }
      return w;
    },
    noise2d,
    isCanal,
    rng
  );
  branches.push(mainBranch);

  // --- 2. СТРОИМ ЧИСТЫЕ НЕПЕРЕСЕКАЮЩИЕСЯ ПРОТОКИ И ОСТРОВА ---
  for (const iw of islandsSpec) {
    const iStart = clamp(Math.floor(iw.t0 * (nPts - 1)), 2, nPts - 8);
    const iEnd = clamp(Math.ceil(iw.t1 * (nPts - 1)), iStart + 6, nPts - 3);
    const sidePts: Vec2[] = [];
    const mainSeg: Vec2[] = [];

    sidePts.push(mainSmooth[Math.max(0, iStart - 2)], mainSmooth[Math.max(0, iStart - 1)]);
    for (let i = iStart; i <= iEnd; i++) {
      const u = (i - iStart) / Math.max(1, iEnd - iStart);
      const prev = mainSmooth[Math.max(0, i - 1)];
      const next = mainSmooth[Math.min(nPts - 1, i + 1)];
      const n = perp(norm(sub(next, prev)));

      const warpedU = Math.pow(clamp(u, 0, 1), Math.log(0.5) / Math.log(iw.skew));
      const shapeEnv = Math.pow(Math.sin(warpedU * Math.PI), 1.5);
      const pt = add(mainSmooth[i], scale(n, iw.side * iw.bulge * shapeEnv));
      sidePts.push(pt);
      mainSeg.push(mainSmooth[i]);
    }
    sidePts.push(mainSmooth[Math.min(nPts - 1, iEnd + 1)], mainSmooth[Math.min(nPts - 1, iEnd + 2)]);

    const smoothSide = smoothPolyline(sidePts, 10);
    const sideBranch = buildBranchFromPoints(
      smoothSide,
      (u) => baseWidth * 0.48 * (0.85 + 0.22 * Math.sin(u * Math.PI)),
      noise2d,
      isCanal,
      rng
    );
    branches.push(sideBranch);

    const innerSide = smoothSide.slice(2, -2);
    if (innerSide.length >= 3 && mainSeg.length >= 3) {
      const rawIsl = ensurePositiveWinding(
        cleanPoly([...mainSeg, ...innerSide.slice().reverse()], 0.16)
      );
      const carved = diffPolys([rawIsl], [mainBranch.waterPoly, sideBranch.waterPoly]);
      for (const isl of carved) {
        const rounded = offsetPoly(offsetPoly(isl, 0.6), -0.48);
        const finalIsl = rounded.length >= 4 && polyArea(rounded) > 14 ? rounded : isl;
        if (polyArea(finalIsl) > 16) islandPolys.push(finalIsl);
      }
    }
  }

  // --- 3. СТИЛЬ `delta`: ПЛАВНЫЕ РУКАВА ДЕЛЬТЫ У ВЫХОДА / МОРЯ! ---
  if (style === 'delta' && nPts >= 18) {
    const splitIdx = clamp(Math.floor(0.58 * (nPts - 1)), 6, nPts - 8);
    const originPt = mainSmooth[splitIdx];
    const endPt = mainSmooth[nPts - 1];
    const flowDir = norm(sub(endPt, originPt));
    const sideN = perp(flowDir);
    const deltaLen = dist(originPt, endPt);

    for (const sgn of [-1, 1]) {
      const spread = clamp(deltaLen * 0.34, 14, 28);
      const p1 = add(lerp(originPt, endPt, 0.32), scale(sideN, sgn * spread * 0.42));
      const p2 = add(lerp(originPt, endPt, 0.68), scale(sideN, sgn * spread * 0.88));
      const pEnd = add(endPt, scale(sideN, sgn * spread));

      const dCL = smoothPolyline(
        resamplePolyline(sampleCatmullRom([mainSmooth[splitIdx - 2], originPt, p1, p2, pEnd], 18), 1.2),
        8
      );
      const deltaBr = buildBranchFromPoints(
        dCL,
        (u) => baseWidth * (0.58 + u * 0.32),
        noise2d,
        false,
        rng
      );
      branches.push(deltaBr);
    }
  }

  // --- 4. ПЛАВНЫЕ ПРИТОКИ (входят по касательной под углом 30–40° по течению!) ---
  for (const tj of tribJoinTs) {
    const cl = mainBranch.centerline;
    const joinIdx = clamp(Math.round(tj.t * (cl.length - 1)), 4, cl.length - 6);
    const joinPt = cl[joinIdx];
    const afterPt = cl[Math.min(cl.length - 1, joinIdx + 3)];
    const flowDir = norm(sub(afterPt, joinPt));
    const sideN = scale(perp(flowDir), tj.side);

    // Острый естественный угол впадения (~38° по течению)
    const entryDir = norm(add(scale(sideN, 0.62), scale(flowDir, -0.78)));
    const farDist = Math.max(W, H) * 0.82;
    const startPt = add(joinPt, scale(entryDir, farDist));

    const p1 = add(
      lerp(startPt, joinPt, 0.38),
      scale(perp(entryDir), tj.side * (3.0 + curv * 4.2))
    );
    const p2 = add(
      lerp(startPt, joinPt, 0.72),
      scale(perp(entryDir), -tj.side * (2.2 + curv * 2.5))
    );
    const p3 = add(joinPt, add(scale(flowDir, -9.0), scale(sideN, 3.6)));
    const mergePt = add(joinPt, scale(flowDir, 2.5));

    const tribCL = smoothPolyline(
      resamplePolyline(sampleCatmullRom([startPt, p1, p2, p3, joinPt, mergePt], 22), 1.25),
      9
    );

    const tribBranch = buildBranchFromPoints(
      tribCL,
      (t) => baseWidth * tj.widthFrac * (0.76 + 0.26 * t),
      noise2d,
      false,
      rng
    );
    branches.push(tribBranch);
  }

  // --- 5. КАНАЛЫ ПОДПИТКИ РВА (если река вдоль города `edge`) ---
  const moatFeederPolys: Polygon[] = [];
  if (config.riverMode === 'edge' && effectiveMoatType === 'water' && moatPoly.length > 0) {
    const moatOuter = moatPoly[0].outer;
    const cl = mainBranch.centerline;

    const pairs: { rPt: Vec2; mPt: Vec2; d: number }[] = [];
    for (let i = 3; i < cl.length - 3; i += 3) {
      const rPt = cl[i];
      const hit = nearestOnPolyline(rPt, [...moatOuter, moatOuter[0]]);
      if (hit.dist < 30) pairs.push({ rPt, mPt: hit.point, d: hit.dist });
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

  // Речные камни (только на речном участке, не в море и не в канале)
  const rocks: RiverRock[] = [];
  if (!isCanal) {
    for (const br of branches) {
      for (let i = 3; i < br.centerline.length - 3; i += 3) {
        if (!rng.chance(0.38)) continue;
        const p = br.centerline[i];
        if (sea && (pointInPoly(p, sea.waterPoly) || pointInPoly(p, sea.beachPoly))) continue;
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
          rx: rng.range(0.32, inWater ? 0.68 : 0.82),
          ry: rng.range(0.24, inWater ? 0.5 : 0.6),
          angle: rng.range(0, Math.PI),
          flowAngle: angleOf(flowDir),
          inWater,
        });
      }
    }
  }

  // Песчаные косы на внутренних поворотах
  if (!isCanal) {
    for (const br of branches) {
      for (let i = 6; i < br.centerline.length - 6; i += 10) {
        const pPrev = br.centerline[i - 4];
        const pCurr = br.centerline[i];
        const pNext = br.centerline[i + 4];
        if (sea && pointInPoly(pCurr, sea.waterPoly)) continue;
        const d1 = norm(sub(pCurr, pPrev));
        const d2 = norm(sub(pNext, pCurr));
        const turn = d1.x * d2.y - d1.y * d2.x;
        if (Math.abs(turn) < 0.08) continue;

        const inward = scale(perp(d1), turn > 0 ? 1 : -1);
        const hw = (br.widths[i] ?? baseWidth) * 0.5;
        const barCenter = add(pCurr, scale(inward, hw * 0.82));
        const barLen = rng.range(3.2, 5.4);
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
