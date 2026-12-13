import { RNG } from '../core/rng';
import {
  offsetPoly,
  pointInPoly,
  polyArea,
  polyCentroid,
  polyEdges,
} from '../core/poly';
import { polylineLength } from '../core/spline';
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
  pointToSegmentDist,
  scale,
  sub,
} from '../core/vec';
import type {
  Building,
  BuildingMode,
  CitadelData,
  CityBlock,
  CityConfig,
  CityLayout,
  District,
  Plaza,
  Polygon,
  PropItem,
  RiverData,
  Road,
  SeaData,
  Vec2,
} from '../types';

// ============================================================================
// 1. ФОРМАЛИЗОВАННЫЕ СКРИПТЫ ТОПОЛОГИИ УЛИЦ (по каждому алгоритму планировки)
// ============================================================================

export interface StreetTopologyScript {
  id: CityLayout;
  orthoStrict: boolean;
  curvinessFactor: number;
  decorRhythm: 'architectural' | 'organic' | 'bazaar';
  mainLampStep: number;
  streetLampStep: number;
  benchStep: number;
  boulevardTreeStep: number;
  allowBazaarCulDeSacs: boolean;
}

export const STREET_TOPOLOGY_SCRIPTS: Record<CityLayout, StreetTopologyScript> = {
  grid: {
    id: 'grid',
    orthoStrict: true,
    curvinessFactor: 0.0,
    decorRhythm: 'architectural',
    mainLampStep: 11.0,
    streetLampStep: 14.5,
    benchStep: 14.0,
    boulevardTreeStep: 10.5,
    allowBazaarCulDeSacs: false,
  },
  linear: {
    id: 'linear',
    orthoStrict: true,
    curvinessFactor: 0.0,
    decorRhythm: 'architectural',
    mainLampStep: 10.5,
    streetLampStep: 14.0,
    benchStep: 13.0,
    boulevardTreeStep: 10.0,
    allowBazaarCulDeSacs: false,
  },
  radial: {
    id: 'radial',
    orthoStrict: false,
    curvinessFactor: 0.28,
    decorRhythm: 'architectural',
    mainLampStep: 11.5,
    streetLampStep: 15.0,
    benchStep: 13.5,
    boulevardTreeStep: 11.0,
    allowBazaarCulDeSacs: false,
  },
  mfcg_wards: {
    id: 'mfcg_wards',
    orthoStrict: false,
    curvinessFactor: 0.58,
    decorRhythm: 'organic',
    mainLampStep: 12.0,
    streetLampStep: 15.5,
    benchStep: 13.5,
    boulevardTreeStep: 11.5,
    allowBazaarCulDeSacs: false,
  },
  organic: {
    id: 'organic',
    orthoStrict: false,
    curvinessFactor: 0.82,
    decorRhythm: 'organic',
    mainLampStep: 12.0,
    streetLampStep: 15.5,
    benchStep: 13.5,
    boulevardTreeStep: 11.5,
    allowBazaarCulDeSacs: false,
  },
  voronoi: {
    id: 'voronoi',
    orthoStrict: false,
    curvinessFactor: 0.22,
    decorRhythm: 'organic',
    mainLampStep: 12.5,
    streetLampStep: 16.0,
    benchStep: 14.5,
    boulevardTreeStep: 12.0,
    allowBazaarCulDeSacs: false,
  },
  desire_paths: {
    id: 'desire_paths',
    orthoStrict: false,
    curvinessFactor: 0.92,
    decorRhythm: 'organic',
    mainLampStep: 13.0,
    streetLampStep: 16.5,
    benchStep: 15.0,
    boulevardTreeStep: 12.5,
    allowBazaarCulDeSacs: false,
  },
  chaotic: {
    id: 'chaotic',
    orthoStrict: false,
    curvinessFactor: 1.25,
    decorRhythm: 'bazaar',
    mainLampStep: 10.5,
    streetLampStep: 13.5,
    benchStep: 15.0,
    boulevardTreeStep: 13.0,
    allowBazaarCulDeSacs: true,
  },
  village_bl: {
    id: 'village_bl',
    orthoStrict: false,
    curvinessFactor: 0.85,
    decorRhythm: 'organic',
    mainLampStep: 16.0,
    streetLampStep: 20.0,
    benchStep: 18.0,
    boulevardTreeStep: 14.0,
    allowBazaarCulDeSacs: false,
  },
};

export function getStreetTopologyScript(layout: CityLayout): StreetTopologyScript {
  return STREET_TOPOLOGY_SCRIPTS[layout] ?? STREET_TOPOLOGY_SCRIPTS.mfcg_wards;
}

// ============================================================================
// 2. ФОРМАЛИЗОВАННЫЕ СКРИПТЫ ЗАСТРОЙКИ ДОМОВ (`frontage` / `dense_row` / `chaotic`)
// ============================================================================

export interface BuildingScriptProfile {
  mode: BuildingMode;
  gapMultiplier: number;
  minGap: number;
  maxGap: number;
  densityBonus: number;
  secondRowThreshold: number;
  extraAwningChance: number;
  facadeJitterRad: number;
}

export const BUILDING_SCRIPT_PROFILES: Record<BuildingMode, BuildingScriptProfile> = {
  frontage: {
    mode: 'frontage',
    gapMultiplier: 1.0,
    minGap: 0.52,
    maxGap: 2.1,
    densityBonus: 0.0,
    secondRowThreshold: 0.82,
    extraAwningChance: 0.0,
    facadeJitterRad: 0.0,
  },
  dense_row: {
    mode: 'dense_row',
    gapMultiplier: 0.5,
    minGap: 0.3,
    maxGap: 0.88,
    densityBonus: 0.08,
    secondRowThreshold: 0.66,
    extraAwningChance: 0.08,
    facadeJitterRad: 0.0,
  },
  chaotic: {
    mode: 'chaotic',
    gapMultiplier: 1.02,
    minGap: 0.65,
    maxGap: 2.1,
    densityBonus: 0.04,
    secondRowThreshold: 0.72,
    extraAwningChance: 0.34,
    facadeJitterRad: 0.22,
  },
};

export function getBuildingScript(config: CityConfig): BuildingScriptProfile {
  const base = BUILDING_SCRIPT_PROFILES[config.buildingMode] ?? BUILDING_SCRIPT_PROFILES.frontage;
  if (config.layout === 'chaotic' && config.buildingMode !== 'chaotic') {
    return {
      ...base,
      extraAwningChance: Math.max(base.extraAwningChance, 0.28),
    };
  }
  return base;
}

// ============================================================================
// 3. ФОРМАЛИЗОВАННАЯ ПОЛИТИКА ПОКРЫТИЯ ЗЕМЛИ (Плитка / Личные сады / Парки)
// ============================================================================

export interface UrbanGroundPolicy {
  fullWallToWallPaving: boolean;
  enableFormalParks: boolean;
  enablePrivateGardens: boolean;
  enableSpontaneousEvents: boolean;
  isChaoticBazaarVibe: boolean;
}

export function resolveUrbanGroundPolicy(config: CityConfig): UrbanGroundPolicy {
  const fullWallToWallPaving = Boolean(config.urbanizedPaving);
  const enableFormalParks = Boolean(config.cityParksMode);
  const enablePrivateGardens = Boolean(config.privateGardensMode);
  const isChaoticBazaarVibe = config.layout === 'chaotic' || config.buildingMode === 'chaotic';

  return {
    fullWallToWallPaving,
    enableFormalParks,
    enablePrivateGardens,
    enableSpontaneousEvents: fullWallToWallPaving || isChaoticBazaarVibe || config.streetPropsDensity >= 0.45,
    isChaoticBazaarVibe,
  };
}

// ============================================================================
// 4. ГЕОМЕТРИЧЕСКИЕ ХЕЛПЕРЫ ДЛЯ СКРИПТОВ КОМПОЗИЦИИ (OBB + СЭМПЛИНГ ПО ДЛИНЕ)
// ============================================================================

interface LocalFrame {
  center: Vec2;
  dirU: Vec2;
  dirV: Vec2;
  uSpan: number;
  vSpan: number;
}

function computeZoneFrame(poly: Polygon): LocalFrame {
  const c = polyCentroid(poly);
  let bestAngle = 0;
  let bestArea = Infinity;
  let bestU = 1;
  let bestV = 1;

  for (const [a, b] of polyEdges(poly)) {
    if (dist(a, b) < 0.8) continue;
    const ang = angleOf(sub(b, a));
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of poly) {
      const dx = p.x - c.x;
      const dy = p.y - c.y;
      const u = dx * ca + dy * sa;
      const v = -dx * sa + dy * ca;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const uS = maxU - minU;
    const vS = maxV - minV;
    const ar = uS * vS;
    if (ar < bestArea) {
      bestArea = ar;
      bestAngle = ang;
      bestU = uS;
      bestV = vS;
    }
  }

  let dirU: Vec2 = { x: Math.cos(bestAngle), y: Math.sin(bestAngle) };
  let dirV: Vec2 = { x: -dirU.y, y: dirU.x };
  let uSpan = bestU;
  let vSpan = bestV;
  if (vSpan > uSpan) {
    const tmpD = dirU;
    dirU = dirV;
    dirV = scale(tmpD, -1);
    const tmpS = uSpan;
    uSpan = vSpan;
    vSpan = tmpS;
  }
  return { center: c, dirU, dirV, uSpan, vSpan };
}

function samplePolylineAtDist(pts: Vec2[], targetDist: number): { pt: Vec2; tangent: Vec2 } | null {
  if (pts.length < 2) return null;
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const segLen = dist(a, b);
    if (segLen < 1e-5) continue;
    if (acc + segLen >= targetDist) {
      const t = clamp((targetDist - acc) / segLen, 0, 1);
      return { pt: lerp(a, b, t), tangent: norm(sub(b, a)) };
    }
    acc += segLen;
  }
  return null;
}

// ============================================================================
// 5. СКРИПТ РИТМИЧНОЙ УЛИЧНОЙ МЕБЕЛИ И ЗЕЛЁНЫХ БУЛЬВАРОВ
// ============================================================================

export interface DecorEnvCheckers {
  isInDrivingLane: (pt: Vec2, pad?: number) => boolean;
  isOnAnyRoad: (pt: Vec2, pad?: number) => boolean;
  isInWaterOrMoat: (pt: Vec2) => boolean;
  isOnBridge: (pt: Vec2) => boolean;
  isOnRiverBank: (pt: Vec2) => boolean;
  isOnInnerOrOuterFort: (pt: Vec2, pad?: number) => boolean;
  isNearAnyGardenBed: (pt: Vec2, pad?: number) => boolean;
  isClearOfAllBuildings: (pt: Vec2, pad?: number) => boolean;
  isNearDoorway: (pt: Vec2, rad?: number) => boolean;
  isNearIntersection: (pt: Vec2, roadId: string, pad?: number) => boolean;
}

const STALL_PALETTE = ['#a63b32', '#355f8f', '#b0862e', '#3c7349', '#7d4473', '#b85c2e'];

export function runRhythmicStreetDecorScript(
  config: CityConfig,
  roads: Road[],
  plazas: Plaza[],
  buildings: Building[],
  river: RiverData | null,
  sea: SeaData | null,
  wallOuterPoly: Polygon,
  chk: DecorEnvCheckers,
  props: PropItem[],
  rng: RNG
): void {
  const streetD = config.streetPropsDensity;
  const greenD = config.greeneryDensity;
  if (streetD <= 0.02 && greenD <= 0.05) return;

  const topo = getStreetTopologyScript(config.layout);
  const policy = resolveUrbanGroundPolicy(config);
  const urbanRoads = roads.filter(
    (r) => r.tier !== 'dirt' && !r.id.startsWith('r_port_') && r.points.length >= 2
  );

  const densityScale = clamp(1.45 - streetD * 0.62, 0.78, 1.45);
  const mainLampStep = topo.mainLampStep * densityScale;
  const streetLampStep = topo.streetLampStep * densityScale;
  const benchStep = topo.benchStep * densityScale;
  const treeStep = topo.boulevardTreeStep * clamp(1.35 - greenD * 0.48, 0.85, 1.4);

  const canPlaceCurb = (pt: Vec2, clearBuild: number, clearProps: number, doorRad = 1.35): boolean => {
    if (!pointInPoly(pt, wallOuterPoly)) return false;
    if (
      chk.isInDrivingLane(pt, 0.05) ||
      chk.isInWaterOrMoat(pt) ||
      chk.isOnBridge(pt) ||
      chk.isOnRiverBank(pt) ||
      chk.isOnInnerOrOuterFort(pt, 0.9) ||
      chk.isNearAnyGardenBed(pt, 0.55)
    ) {
      return false;
    }
    if (plazas.some((pl) => dist(pt, pl.center) < pl.radius - 0.35)) return false;
    if (!chk.isClearOfAllBuildings(pt, clearBuild)) return false;
    if (chk.isNearDoorway(pt, doorRad)) return false;
    if (props.some((pr) => dist(pt, pr.pos) < clearProps)) return false;
    return true;
  };

  // 5.1. СТРОГИЙ РИТМ ФОНАРЕЙ ПО ДЛИНЕ ДУГИ
  if (streetD > 0.05) {
    for (const r of urbanRoads) {
      if (r.tier === 'alley' && !policy.isChaoticBazaarVibe) continue;
      const len = polylineLength(r.points);
      const step = r.tier === 'main' ? mainLampStep : r.tier === 'alley' ? streetLampStep * 1.15 : streetLampStep;
      if (len < step * 0.65) continue;

      let idx = 0;
      for (let s = step * 0.45; s < len - 2.6; s += step) {
        idx++;
        const samp = samplePolylineAtDist(r.points, s);
        if (!samp) continue;
        if (chk.isNearIntersection(samp.pt, r.id, 1.4)) continue;

        const sideN = perp(samp.tangent);
        const sides =
          topo.decorRhythm === 'architectural' && r.tier === 'main'
            ? [idx % 2 === 0 ? 1 : -1, idx % 2 === 0 ? -1 : 1]
            : [idx % 2 === 0 ? 1 : -1];

        for (const side of sides) {
          const pos = add(samp.pt, scale(sideN, side * (r.width * 0.5 + 0.28)));
          if (!canPlaceCurb(pos, 0.26, 1.15, 1.15)) continue;
          if (props.some((pr) => pr.kind === 'lamp' && dist(pos, pr.pos) < step * 0.58)) continue;
          props.push({ kind: 'lamp', pos, w: 0.45, h: 0.45, angle: 0 });
          break;
        }
      }
    }
  }

  // 5.2. НАБЕРЕЖНЫЕ ПРОМЕНАДЫ И БУЛЬВАРНЫЕ ЛАВОЧКИ
  if (streetD > 0.12) {
    for (const r of urbanRoads) {
      const isEmbank = r.id.startsWith('r_embank_');
      const isMain = r.tier === 'main';
      if (!isEmbank && !isMain) continue;
      const len = polylineLength(r.points);
      const step = isEmbank ? benchStep * 0.85 : benchStep * 1.1;
      if (len < step * 0.7) continue;

      let idx = 0;
      for (let s = step * 0.5; s < len - 3.0; s += step) {
        idx++;
        const samp = samplePolylineAtDist(r.points, s);
        if (!samp) continue;
        if (chk.isNearIntersection(samp.pt, r.id, 2.2)) continue;

        const sideN = perp(samp.tangent);
        let side = idx % 2 === 0 ? 1 : -1;
        if (isEmbank && river) {
          const pPlus = add(samp.pt, scale(sideN, 2.6));
          const pMinus = add(samp.pt, scale(sideN, -2.6));
          const wetPlus = river.waterPolys.some((wp) => pointInPoly(pPlus, wp));
          const wetMinus = river.waterPolys.some((wp) => pointInPoly(pMinus, wp));
          if (wetPlus && !wetMinus) side = 1;
          else if (wetMinus && !wetPlus) side = -1;
        }

        const pos = add(samp.pt, scale(sideN, side * (r.width * 0.5 + 0.44)));
        if (!canPlaceCurb(pos, 0.52, 1.65, 1.55)) continue;
        if (props.some((pr) => pr.kind === 'bench' && dist(pos, pr.pos) < step * 0.62)) continue;
        props.push({
          kind: 'bench',
          pos,
          w: 1.55,
          h: 0.48,
          angle: angleOf(samp.tangent),
        });
      }
    }
  }

  // 5.3. ЗЕЛЁНЫЕ БУЛЬВАРЫ (ритмичные аллеи деревьев вдоль проспектов при `cityParksMode`!)
  if (policy.enableFormalParks && !policy.fullWallToWallPaving && greenD > 0.15) {
    for (const r of urbanRoads) {
      if (r.tier !== 'main' && !r.id.startsWith('r_embank_')) continue;
      const len = polylineLength(r.points);
      if (len < treeStep * 1.1) continue;

      for (let s = treeStep * 0.6; s < len - 3.5; s += treeStep) {
        const samp = samplePolylineAtDist(r.points, s);
        if (!samp) continue;
        if (chk.isNearIntersection(samp.pt, r.id, 2.8)) continue;

        const sideN = perp(samp.tangent);
        for (const side of [1, -1]) {
          const pos = add(samp.pt, scale(sideN, side * (r.width * 0.5 + 1.35)));
          if (!pointInPoly(pos, wallOuterPoly)) continue;
          if (chk.isOnAnyRoad(pos, 0.95) || chk.isInWaterOrMoat(pos) || chk.isOnBridge(pos) || chk.isOnRiverBank(pos)) {
            continue;
          }
          if (chk.isOnInnerOrOuterFort(pos, 1.3) || chk.isNearAnyGardenBed(pos, 0.85)) continue;
          if (!chk.isClearOfAllBuildings(pos, 1.15) || chk.isNearDoorway(pos, 2.0)) continue;
          if (props.some((pr) => dist(pos, pr.pos) < 2.2)) continue;
          const sz = rng.range(1.75, 2.25);
          props.push({ kind: 'tree', pos, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
        }
      }
    }
  }

  // 5.4. ОРГАНИЗОВАННЫЕ ТОРГОВЫЕ РЯДЫ НА ГЛАВНЫХ УЛИЦАХ И В ХАОТИЧНОМ БАЗАРЕ
  if (streetD > 0.18) {
    const stallInterval = policy.isChaoticBazaarVibe ? 14.0 : 22.0;
    for (const r of urbanRoads) {
      if (r.tier !== 'main' && !(policy.isChaoticBazaarVibe && r.tier === 'street')) continue;
      const len = polylineLength(r.points);
      if (len < stallInterval) continue;

      for (let s = stallInterval * 0.5; s < len - 5.0; s += stallInterval) {
        const samp = samplePolylineAtDist(r.points, s);
        if (!samp) continue;
        if (chk.isNearIntersection(samp.pt, r.id, 3.0)) continue;

        const sideN = perp(samp.tangent);
        const side = rng.chance(0.5) ? 1 : -1;
        const pairCount = policy.isChaoticBazaarVibe ? 2 : 1;
        for (let k = 0; k < pairCount; k++) {
          const alongShift = (k - (pairCount - 1) * 0.5) * 2.45;
          const base = add(samp.pt, scale(samp.tangent, alongShift));
          const pos = add(base, scale(sideN, side * (r.width * 0.5 + 0.84)));
          if (!canPlaceCurb(pos, 0.95, 1.9, 1.9)) continue;
          if (props.some((pr) => pr.kind === 'stall' && dist(pos, pr.pos) < 2.15)) continue;
          props.push({
            kind: 'stall',
            pos,
            w: 2.0,
            h: 1.05,
            angle: angleOf(samp.tangent) + (policy.isChaoticBazaarVibe ? rng.range(-0.1, 0.1) : 0),
            color: rng.pick(STALL_PALETTE),
          });
        }
      }
    }
  }

  // 5.5. ОПРЯТНО ПРИПАРКОВАННЫЕ ПОВОЗКИ И ТЕЛЕЖКИ У ОБОЧИН
  if (streetD > 0.15) {
    const vehicleRoads = urbanRoads.filter((r) => r.tier === 'main' || (r.tier === 'street' && r.width >= 1.55));
    const desiredCarts = Math.round(clamp(vehicleRoads.length * 0.35, 6, 14) * streetD);
    let placedCarts = 0;
    for (const r of rng.shuffle(vehicleRoads)) {
      if (placedCarts >= desiredCarts) break;
      const len = polylineLength(r.points);
      if (len < 12) continue;
      const samp = samplePolylineAtDist(r.points, len * rng.range(0.3, 0.7));
      if (!samp || chk.isNearIntersection(samp.pt, r.id, 3.2)) continue;
      const side = rng.chance(0.5) ? 1 : -1;
      const isHandcart = r.tier === 'street' || rng.chance(0.42);
      const pos = add(samp.pt, scale(perp(samp.tangent), side * (r.width * (isHandcart ? 0.32 : 0.22))));
      if (
        !pointInPoly(pos, wallOuterPoly) ||
        chk.isInWaterOrMoat(pos) ||
        chk.isOnBridge(pos) ||
        chk.isOnRiverBank(pos) ||
        chk.isOnInnerOrOuterFort(pos, 1.2)
      ) {
        continue;
      }
      if (sea && pointInPoly(pos, sea.quayPoly)) continue;
      if (plazas.some((pl) => dist(pos, pl.center) < pl.radius + 2.0)) continue;
      if (!chk.isClearOfAllBuildings(pos, isHandcart ? 0.95 : 1.2) || chk.isNearDoorway(pos, 1.8)) continue;
      if (props.some((pr) => dist(pos, pr.pos) < 6.0)) continue;

      props.push({
        kind: isHandcart ? 'handcart' : 'cart',
        pos,
        w: isHandcart ? 1.75 : 2.45,
        h: isHandcart ? 0.92 : 1.18,
        angle: angleOf(samp.tangent),
      });
      placedCarts++;
    }
  }

  // 5.6. КОНОВЯЗИ И ПОИЛКИ У ТАВЕРН/КОНЮШЕН + ОПРЯТНЫЕ БОЧКИ У КОММЕРЧЕСКИХ ФАСАДОВ
  if (streetD > 0.15) {
    for (const b of buildings) {
      if (b.type === 'tavern' || b.type === 'stables') {
        const fm = mid(b.frontEdge[0], b.frontEdge[1]);
        const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
        let fOut = perp(fDir);
        if (dot(fOut, sub(fm, polyCentroid(b.footprint))) < 0) fOut = scale(fOut, -1);
        const hpPos = add(add(fm, scale(fDir, 2.1)), scale(fOut, 0.78));
        if (canPlaceCurb(hpPos, 0.35, 1.55, 1.35)) {
          props.push({
            kind: b.type === 'stables' ? 'water_trough' : 'hitching_post',
            pos: hpPos,
            w: 1.45,
            h: 0.55,
            angle: angleOf(fDir),
          });
        }
      }
    }

    const commercial = buildings.filter(
      (b) =>
        b.type === 'shop' ||
        b.type === 'warehouse' ||
        b.type === 'tavern' ||
        b.type === 'smithy' ||
        b.type === 'grand_bazaar' ||
        b.type === 'trading_house'
    );
    const crateGoal = Math.round(commercial.length * 0.42 * streetD);
    for (let i = 0; i < crateGoal; i++) {
      const b = rng.pick(commercial);
      if (!b) continue;
      const [fA, fB] = b.frontEdge;
      const fDir = norm(sub(fB, fA));
      let outward = perp(fDir);
      if (dot(outward, sub(mid(fA, fB), polyCentroid(b.footprint))) < 0) outward = scale(outward, -1);
      const pos = add(lerp(fA, fB, rng.chance(0.5) ? 0.14 : 0.86), scale(outward, 0.55));
      if (!canPlaceCurb(pos, 0.15, 1.35, 1.25)) continue;
      let inTightGap = false;
      for (const ob of buildings) {
        if (ob.id === b.id) continue;
        if (pointInPoly(pos, ob.footprint)) {
          inTightGap = true;
          break;
        }
        for (const [oe1, oe2] of polyEdges(ob.footprint)) {
          if (pointToSegmentDist(pos, oe1, oe2) < 2.6) {
            inTightGap = true;
            break;
          }
        }
        if (inTightGap) break;
      }
      if (inTightGap) continue;
      props.push({
        kind: rng.chance(0.55) ? 'barrel' : 'crate',
        pos,
        w: 0.72,
        h: 0.72,
        angle: angleOf(fDir),
      });
    }
  }
}

// ============================================================================
// 6. ФОРМАЛИЗОВАННЫЕ СТИХИЙНЫЕ СОБЫТИЯ И КОМПОЗИЦИОННЫЕ СЦЕНКИ ВНУТРИ КВАРТАЛОВ
// ============================================================================

export function runBlockEventScript(
  blk: CityBlock,
  blkDist: District | undefined,
  config: CityConfig,
  citadels: CitadelData[],
  chk: DecorEnvCheckers,
  props: PropItem[],
  rng: RNG
): boolean {
  if (blk.courtyardPoly.length < 3) return false;
  const courtArea = polyArea(blk.courtyardPoly);
  if (courtArea < 16) return false;

  const policy = resolveUrbanGroundPolicy(config);
  const safeCourt = offsetPoly(blk.courtyardPoly, 0.85);
  const zone = safeCourt.length >= 3 && polyArea(safeCourt) >= 10 ? safeCourt : blk.courtyardPoly;
  const frame = computeZoneFrame(zone);
  const { center, dirU, dirV, uSpan, vSpan } = frame;
  const angU = angleOf(dirU);
  const isRich = blkDist?.type === 'noble' || blkDist?.type === 'market';
  const streetD = config.streetPropsDensity;
  const greenD = config.greeneryDensity;

  const canPlaceInScene = (pt: Vec2, rad: number, allowRoad = false): boolean => {
    if (!pointInPoly(pt, zone)) return false;
    if (!allowRoad && chk.isOnAnyRoad(pt, Math.max(0.45, rad * 0.55))) return false;
    if (chk.isInWaterOrMoat(pt) || chk.isOnBridge(pt) || chk.isOnInnerOrOuterFort(pt, 0.95)) return false;
    if (chk.isNearAnyGardenBed(pt, rad + 0.35)) return false;
    if (!chk.isClearOfAllBuildings(pt, rad + 0.45)) return false;
    if (citadels.some((c) => pointInPoly(pt, c.outerPoly))) return false;
    if (props.some((pr) => dist(pt, pr.pos) < (pr.w + rad * 2) * 0.52)) return false;
    return true;
  };

  // СЦЕНАРИЙ A: ОФОРМЛЕННЫЙ ГОРОДСКОЙ ПАРК / СКВЕР (строго вокруг безопасного `blk.parkCenter`!)
  if (blk.isPark && policy.enableFormalParks && courtArea >= 46) {
    const pCenter = blk.parkCenter ?? center;
    if (canPlaceInScene(pCenter, 1.15, false)) {
      props.push({
        kind: blkDist?.type === 'noble' || rng.chance(0.65) ? 'fountain' : 'statue',
        pos: pCenter,
        w: 2.35,
        h: 2.35,
        angle: 0,
      });
    }

    const benchR = 2.45;
    for (let k = 0; k < 4; k++) {
      const a = angU + k * Math.PI * 0.5 + Math.PI * 0.25;
      const bPt: Vec2 = { x: pCenter.x + Math.cos(a) * benchR, y: pCenter.y + Math.sin(a) * benchR };
      if (canPlaceInScene(bPt, 0.72, false)) {
        props.push({ kind: 'bench', pos: bPt, w: 1.6, h: 0.48, angle: a + Math.PI * 0.5 });
      }
      const lPt: Vec2 = {
        x: pCenter.x + Math.cos(a) * (benchR + 1.45),
        y: pCenter.y + Math.sin(a) * (benchR + 1.45),
      };
      if (canPlaceInScene(lPt, 0.35, false)) {
        props.push({ kind: 'lamp', pos: lPt, w: 0.45, h: 0.45, angle: 0 });
      }
    }

    if (greenD > 0.1) {
      const flU = clamp(uSpan * 0.28, 2.6, 4.4);
      const flV = clamp(vSpan * 0.26, 2.2, 3.8);
      for (const su of [-1, 1]) {
        for (const sv of [-1, 1]) {
          const fPt = add(add(center, scale(dirU, su * flU)), scale(dirV, sv * flV));
          if (
            canPlaceInScene(fPt, 0.95, false) &&
            !blk.paths.some(([pa, pb]) => pointToSegmentDist(fPt, pa, pb) < 1.15)
          ) {
            props.push({ kind: 'flowerbed', pos: fPt, w: 2.15, h: 1.05, angle: angU });
          }
        }
      }

      const rim = offsetPoly(zone, 0.65);
      const rimEdges = polyEdges(rim.length >= 3 ? rim : zone);
      for (const [eA, eB] of rimEdges) {
        const eLen = dist(eA, eB);
        if (eLen < 3.0) continue;
        const count = Math.max(1, Math.floor(eLen / 4.2));
        for (let i = 0; i < count; i++) {
          const pt = lerp(eA, eB, (i + 0.5) / count);
          if (blk.paths.some(([pa, pb]) => pointToSegmentDist(pt, pa, pb) < 1.5)) continue;
          const isTree = i % 2 === 0;
          const sz = isTree ? rng.range(1.9, 2.55) : rng.range(1.0, 1.35);
          if (canPlaceInScene(pt, sz * 0.5, false)) {
            props.push({ kind: isTree ? 'tree' : 'bush', pos: pt, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
          }
        }
      }
    }
    return true;
  }

  // СЦЕНАРИЙ B: СТИХИЙНЫЕ СОБЫТИЯ НА КАМЕННЫХ ПЛОЩАДЯХ (`urbanizedPaving: true` или `chaotic`)
  if ((policy.fullWallToWallPaving || policy.isChaoticBazaarVibe) && !blk.isPark && courtArea >= 24 && streetD > 0.08) {
    const allowStone = policy.fullWallToWallPaving;
    const eventRoll = rng.next();
    const sceneType: 'bazaar_aisle' | 'merchant_caravan' | 'craft_fair' | 'town_square' =
      uSpan >= 9.2 && vSpan >= 5.6 && eventRoll < 0.44
        ? 'bazaar_aisle'
        : uSpan >= 8.4 && vSpan >= 5.2 && (blkDist?.type === 'market' || blkDist?.type === 'harbor' || eventRoll < 0.68)
          ? 'merchant_caravan'
          : blkDist?.type === 'craft' && eventRoll < 0.85
            ? 'craft_fair'
            : 'town_square';

    if (sceneType === 'bazaar_aisle') {
      const stallsPerRow = clamp(Math.floor((uSpan - 2.0) / 2.65), 2, 4);
      const rowOffsetV = Math.min(2.15, Math.max(1.55, vSpan * 0.25));
      for (const rowSgn of [-1, 1]) {
        for (let k = 0; k < stallsPerRow; k++) {
          const uOff = (k - (stallsPerRow - 1) * 0.5) * 2.55;
          const pt = add(add(center, scale(dirU, uOff)), scale(dirV, rowSgn * rowOffsetV));
          if (!canPlaceInScene(pt, 0.95, allowStone)) continue;
          props.push({
            kind: 'stall',
            pos: pt,
            w: 2.1,
            h: 1.08,
            angle: angU + (policy.isChaoticBazaarVibe ? rng.range(-0.1, 0.1) : 0),
            color: rng.pick(STALL_PALETTE),
          });
          if (k % 2 === 0) {
            const crPt = add(pt, scale(dirV, rowSgn * 0.92));
            if (canPlaceInScene(crPt, 0.4, allowStone)) {
              props.push({
                kind: rng.chance(0.5) ? 'crate' : 'barrel',
                pos: crPt,
                w: 0.72,
                h: 0.72,
                angle: angU,
              });
            }
          }
        }
      }
      const cartPt = add(center, scale(dirU, -(stallsPerRow * 1.25 + 0.9)));
      if (canPlaceInScene(cartPt, 0.9, allowStone)) {
        props.push({ kind: 'handcart', pos: cartPt, w: 1.75, h: 0.92, angle: angU });
      }
      for (const endSgn of [-1, 1]) {
        const lPt = add(center, scale(dirU, endSgn * (stallsPerRow * 1.2 + 0.8)));
        if (canPlaceInScene(lPt, 0.35, allowStone)) {
          props.push({ kind: 'lamp', pos: lPt, w: 0.45, h: 0.45, angle: 0 });
        }
      }
      return true;
    }

    if (sceneType === 'merchant_caravan') {
      const cartCount = uSpan >= 10.5 ? 2 : 1;
      for (let k = 0; k < cartCount; k++) {
        const uOff = (k - (cartCount - 1) * 0.5) * 3.4;
        const pt = add(add(center, scale(dirU, uOff)), scale(dirV, -0.7));
        if (canPlaceInScene(pt, 1.15, allowStone)) {
          props.push({ kind: 'cart', pos: pt, w: 2.45, h: 1.2, angle: angU });
        }
      }
      const troughPt = add(center, scale(dirV, 1.35));
      if (canPlaceInScene(troughPt, 0.72, allowStone)) {
        props.push({ kind: 'water_trough', pos: troughPt, w: 1.45, h: 0.55, angle: angU });
      }
      for (const uOff of [-1.6, 1.6]) {
        const boxPt = add(add(center, scale(dirU, uOff)), scale(dirV, 1.25));
        if (canPlaceInScene(boxPt, 0.45, allowStone)) {
          props.push({ kind: uOff < 0 ? 'crate' : 'barrel', pos: boxPt, w: 0.78, h: 0.78, angle: angU });
        }
      }
      const lampPt = add(center, scale(dirU, 2.8));
      if (canPlaceInScene(lampPt, 0.35, allowStone)) {
        props.push({ kind: 'lamp', pos: lampPt, w: 0.45, h: 0.45, angle: 0 });
      }
      return true;
    }

    if (sceneType === 'craft_fair') {
      for (const sgn of [-1, 1]) {
        const sPt = add(add(center, scale(dirU, sgn * 1.45)), scale(dirV, -1.1));
        if (canPlaceInScene(sPt, 0.95, allowStone)) {
          props.push({
            kind: 'stall',
            pos: sPt,
            w: 2.05,
            h: 1.05,
            angle: angU,
            color: rng.pick(STALL_PALETTE),
          });
        }
      }
      const wbPt = add(add(center, scale(dirU, -1.2)), scale(dirV, 1.15));
      if (canPlaceInScene(wbPt, 0.75, allowStone)) {
        props.push({ kind: 'workbench', pos: wbPt, w: 1.6, h: 0.75, angle: angU });
      }
      const hcPt = add(add(center, scale(dirU, 1.35)), scale(dirV, 1.15));
      if (canPlaceInScene(hcPt, 0.85, allowStone)) {
        props.push({ kind: 'handcart', pos: hcPt, w: 1.7, h: 0.9, angle: angU + 0.15 });
      }
      if (canPlaceInScene(center, 0.4, allowStone)) {
        props.push({ kind: 'lamp', pos: center, w: 0.45, h: 0.45, angle: 0 });
      }
      return true;
    }

    if (canPlaceInScene(center, 1.05, allowStone)) {
      const fancy = isRich && courtArea > 45;
      props.push({
        kind: fancy ? 'fountain' : rng.chance(0.6) ? 'well' : 'statue',
        pos: center,
        w: fancy ? 2.15 : 1.55,
        h: fancy ? 2.15 : 1.55,
        angle: 0,
      });
    }
    for (const sgn of [-1, 1]) {
      const bPt = add(center, scale(dirU, sgn * 2.25));
      if (canPlaceInScene(bPt, 0.72, allowStone)) {
        props.push({ kind: 'bench', pos: bPt, w: 1.55, h: 0.48, angle: angU + Math.PI * 0.5 });
      }
    }
    const stPt = add(center, scale(dirV, 2.25));
    if (canPlaceInScene(stPt, 0.95, allowStone)) {
      props.push({
        kind: 'stall',
        pos: stPt,
        w: 2.05,
        h: 1.05,
        angle: angU,
        color: rng.pick(STALL_PALETTE),
      });
    }
    const lPt = add(center, scale(dirV, -2.1));
    if (canPlaceInScene(lPt, 0.35, allowStone)) {
      props.push({ kind: 'lamp', pos: lPt, w: 0.45, h: 0.45, angle: 0 });
    }
    return true;
  }

  // СЦЕНАРИЙ C: ЛИЧНЫЕ САДЫ И ФЕРМОЧКИ (`privateGardensMode: true`)
  if (policy.enablePrivateGardens && !policy.fullWallToWallPaving && courtArea >= 22) {
    if (streetD > 0.15 && courtArea >= 34 && canPlaceInScene(center, 0.9, false)) {
      props.push({ kind: 'well', pos: center, w: 1.5, h: 1.5, angle: 0 });
    }
    if (greenD > 0.1) {
      const stepU = 3.6;
      const stepV = 3.4;
      const cols = Math.max(1, Math.min(4, Math.floor((uSpan - 1.4) / stepU)));
      const rows = Math.max(1, Math.min(3, Math.floor((vSpan - 1.4) / stepV)));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const uOff = (c - (cols - 1) * 0.5) * stepU;
          const vOff = (r - (rows - 1) * 0.5) * stepV;
          const pt = add(add(center, scale(dirU, uOff)), scale(dirV, vOff));
          if (blk.paths.some(([pa, pb]) => pointToSegmentDist(pt, pa, pb) < 1.1)) continue;
          const isTree = (r + c) % 2 === 0;
          const sz = isTree ? rng.range(1.75, 2.25) : rng.range(0.95, 1.3);
          if (canPlaceInScene(pt, sz * 0.52, false)) {
            props.push({ kind: isTree ? 'tree' : 'bush', pos: pt, w: sz, h: sz, angle: rng.range(0, Math.PI * 2) });
          }
        }
      }
    }
    return true;
  }

  return false;
}

export function runChaoticCulDeSacBazaarScript(
  config: CityConfig,
  roads: Road[],
  chk: DecorEnvCheckers,
  props: PropItem[],
  rng: RNG
): void {
  const policy = resolveUrbanGroundPolicy(config);
  if (!policy.isChaoticBazaarVibe || config.streetPropsDensity < 0.15) return;

  const culDeSacs = roads.filter((r) => r.id.startsWith('r_culdesac_') && r.points.length >= 2);
  for (const r of culDeSacs) {
    const tip = r.points[r.points.length - 1];
    const prev = r.points[r.points.length - 2];
    const dir = norm(sub(tip, prev));
    const sideN = perp(dir);

    if (
      !chk.isInWaterOrMoat(tip) &&
      chk.isClearOfAllBuildings(tip, 0.35) &&
      !props.some((pr) => dist(tip, pr.pos) < 1.2)
    ) {
      props.push({ kind: 'lamp', pos: tip, w: 0.45, h: 0.45, angle: 0 });
    }
    for (const sgn of [-1, 1]) {
      const stPt = add(add(tip, scale(dir, -1.4)), scale(sideN, sgn * (r.width * 0.5 + 0.72)));
      if (
        !chk.isInDrivingLane(stPt, 0.05) &&
        !chk.isInWaterOrMoat(stPt) &&
        chk.isClearOfAllBuildings(stPt, 0.8) &&
        !chk.isNearDoorway(stPt, 1.4) &&
        !props.some((pr) => dist(stPt, pr.pos) < 1.8)
      ) {
        props.push({
          kind: 'stall',
          pos: stPt,
          w: 1.95,
          h: 1.0,
          angle: angleOf(dir) + rng.range(-0.14, 0.14),
          color: rng.pick(STALL_PALETTE),
        });
      }
    }
  }
}
