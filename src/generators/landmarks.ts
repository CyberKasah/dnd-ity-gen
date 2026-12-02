import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  intersectPolys,
  offsetPoly,
  pointInPoly,
  pointInPolyWithHoles,
  polyArea,
  polyBounds,
  polyCentroid,
  polyEdges,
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
  dot,
  lerp,
  mid,
  norm,
  perp,
  scale,
  segmentIntersection,
  sub,
} from '../core/vec';
import type {
  AuthoredRoomSpec,
  BuildingType,
  ChurchRoofStyle,
  CityConfig,
  District,
  Gate,
  InnerWallData,
  LandmarkBuildingType,
  ManorStyle,
  OuterDefenseData,
  Plaza,
  Polygon,
  PolygonWithHoles,
  ResidentialTier,
  RiverData,
  Road,
  SeaData,
  Segment,
  Vec2,
} from '../types';
import { assignDistrict } from './districts';

export interface BuildingLot {
  footprint: Polygon;
  frontEdge: Segment;
  rotation: number;
  type: BuildingType;
  residentialTier?: ResidentialTier;
  wallStyle: 'stone' | 'timber';
  roofColor?: string;
  churchRoofStyle?: ChurchRoofStyle;
  manorStyle?: ManorStyle;
  rotundaCenter?: Vec2;
  rotundaRadius?: number;
  districtId: string;
  blockId: string;
  isLandmark?: boolean;
  yardPoly?: Polygon;
  yardKind?: 'paddock' | 'patio' | 'forge_yard' | 'garden';
  awningEdge?: Segment;
  awningColor?: string;
  columns?: Vec2[];
  stepsEdge?: Segment;
  stallDividers?: Segment[];
  buttresses?: Vec2[];
  floorPattern?: 'checker_stone' | 'marble_mosaic' | 'straw_dirt';
  authoredRooms?: AuthoredRoomSpec[];
}

export interface LandmarkBlockInfo {
  blockId: string;
  poly: Polygon;
  chains: Vec2[][];
}

export interface LandmarksResult {
  lots: BuildingLot[];
  occupiedByBlock: Map<string, Polygon[]>;
  placedCounts: Record<LandmarkBuildingType, number>;
  unplacedTypes: LandmarkBuildingType[];
}

export interface SuburbsResult {
  lots: BuildingLot[];
  suburbRoads: Road[];
}

function toWorldUV(origin: Vec2, dir: Vec2, inward: Vec2, u: number, v: number): Vec2 {
  return add(add(origin, scale(dir, u)), scale(inward, v));
}

function uvRect(
  origin: Vec2,
  dir: Vec2,
  inward: Vec2,
  u0: number,
  v0: number,
  u1: number,
  v1: number
): Polygon {
  return ensurePositiveWinding([
    toWorldUV(origin, dir, inward, u0, v0),
    toWorldUV(origin, dir, inward, u1, v0),
    toWorldUV(origin, dir, inward, u1, v1),
    toWorldUV(origin, dir, inward, u0, v1),
  ]);
}

function isStrictlyInside(inner: Polygon, outer: Polygon): boolean {
  if (inner.length < 3 || outer.length < 3) return false;
  if (!pointInPoly(polyCentroid(inner), outer)) return false;
  for (const p of inner) {
    if (!pointInPoly(p, outer)) return false;
  }
  const eIn = polyEdges(inner);
  const eOut = polyEdges(outer);
  for (const [a1, a2] of eIn) {
    if (!pointInPoly(mid(a1, a2), outer)) return false;
    for (const [b1, b2] of eOut) {
      if (segmentIntersection(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

function overlapsExisting(poly: Polygon, occupied: Polygon[]): boolean {
  const b1 = polyBounds(poly);
  for (const other of occupied) {
    const b2 = polyBounds(other);
    if (
      b1.maxX < b2.minX - 0.05 ||
      b1.minX > b2.maxX + 0.05 ||
      b1.maxY < b2.minY - 0.05 ||
      b1.minY > b2.maxY + 0.05
    ) {
      continue;
    }
    const inter = intersectPolys(poly, other);
    for (const p of inter) {
      if (polyArea(p) > 0.05) return true;
    }
  }
  return false;
}

function chainLen(chain: Vec2[]): number {
  let l = 0;
  for (let i = 1; i < chain.length; i++) l += dist(chain[i - 1], chain[i]);
  return l;
}

function sampleChain(chain: Vec2[], d: number): Vec2 {
  if (d <= 0) return chain[0];
  let acc = 0;
  for (let i = 1; i < chain.length; i++) {
    const l = dist(chain[i - 1], chain[i]);
    if (acc + l >= d && l > 1e-6) return lerp(chain[i - 1], chain[i], (d - acc) / l);
    acc += l;
  }
  return chain[chain.length - 1];
}

function normalizeAngle(rad: number): number {
  let a = rad % (Math.PI * 0.5);
  if (a > Math.PI * 0.25) a -= Math.PI * 0.5;
  if (a < -Math.PI * 0.25) a += Math.PI * 0.5;
  return a;
}

interface BuiltLandmark {
  lots: BuildingLot[];
  totalBoundsPoly: Polygon;
  widthUsed: number;
  depthUsed: number;
}

/**
 * 4 разных архитектурных стиля богатых особняков — КАЖДЫЙ с логичной планировкой:
 * парадный зал / гостиная, спальни, кухня И отдельная ВНУТРЕННЯЯ ВАННАЯ КОМНАТА (`bathroom`)!
 */
function buildManorByStyle(
  style: ManorStyle,
  origin: Vec2,
  dir: Vec2,
  inward: Vec2,
  rot: number,
  districtId: string,
  blockId: string,
  s: number,
  rng: RNG
): BuiltLandmark {
  const pt = (u: number, v: number) => toWorldUV(origin, dir, inward, u, v);
  const rect = (u0: number, v0: number, u1: number, v1: number) =>
    uvRect(origin, dir, inward, u0, v0, u1, v1);
  const roofCol = rng.pick(['#732932', '#3a4f70', '#7a3f28', '#513761']);

  if (style === 'townhouse_palace') {
    const w = 9.8 * s;
    const d = 10.8 * s;
    const houseD = 7.0 * s;
    const footprint = rect(0, 0.55 * s, w, houseD);
    const yardPoly = rect(0.15 * s, houseD, w - 0.15 * s, d);

    const authoredRooms: AuthoredRoomSpec[] = [
      { role: 'living_room', polygon: rect(0, 0.55 * s, w * 0.52, houseD * 0.62), floorMaterial: 'stone_tile' },
      { role: 'kitchen', polygon: rect(0, houseD * 0.62, w * 0.52, houseD), floorMaterial: 'warm_tile' },
      { role: 'bedroom', polygon: rect(w * 0.52, 0.55 * s, w, houseD * 0.62), floorMaterial: 'wood_light' },
      { role: 'bathroom', polygon: rect(w * 0.52, houseD * 0.62, w, houseD), floorMaterial: 'stone_tile' },
    ];
    const columns: Vec2[] = [pt(w * 0.24, 0.36 * s), pt(w * 0.42, 0.36 * s), pt(w * 0.58, 0.36 * s)];

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(0, 0.55 * s), pt(w, 0.55 * s)],
          rotation: rot,
          type: 'manor',
          residentialTier: 'noble',
          manorStyle: style,
          wallStyle: 'stone',
          roofColor: roofCol,
          districtId,
          blockId,
          isLandmark: true,
          yardPoly,
          yardKind: 'garden',
          columns,
          stepsEdge: [pt(w * 0.2, 0.15 * s), pt(w * 0.62, 0.15 * s)],
          floorPattern: 'checker_stone',
          authoredRooms,
        },
      ],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  if (style === 'courtyard_villa') {
    const w = 13.0 * s;
    const d = 11.4 * s;
    const wingW = 3.7 * s;
    const frontD = 5.2 * s;

    const footprint = ensurePositiveWinding([
      pt(0, 0.7 * s),
      pt(w, 0.7 * s),
      pt(w, d),
      pt(w - wingW, d),
      pt(w - wingW, frontD),
      pt(wingW, frontD),
      pt(wingW, d),
      pt(0, d),
    ]);
    const yardPoly = rect(wingW, frontD, w - wingW, d);

    const authoredRooms: AuthoredRoomSpec[] = [
      { role: 'living_room', polygon: rect(wingW, 0.7 * s, w - wingW, frontD), floorMaterial: 'stone_tile' },
      { role: 'hall', polygon: rect(0, 0.7 * s, wingW, d * 0.55), floorMaterial: 'wood_dark' },
      { role: 'kitchen', polygon: rect(0, d * 0.55, wingW, d), floorMaterial: 'warm_tile' },
      { role: 'bedroom', polygon: rect(w - wingW, 0.7 * s, w, d * 0.62), floorMaterial: 'wood_light' },
      { role: 'bathroom', polygon: rect(w - wingW, d * 0.62, w, d), floorMaterial: 'stone_tile' },
    ];
    const columns: Vec2[] = [
      pt(w * 0.3, 0.45 * s),
      pt(w * 0.43, 0.45 * s),
      pt(w * 0.57, 0.45 * s),
      pt(w * 0.7, 0.45 * s),
    ];

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(0, 0.7 * s), pt(w, 0.7 * s)],
          rotation: rot,
          type: 'manor',
          residentialTier: 'noble',
          manorStyle: style,
          wallStyle: 'stone',
          roofColor: roofCol,
          districtId,
          blockId,
          isLandmark: true,
          yardPoly,
          yardKind: 'garden',
          columns,
          stepsEdge: [pt(w * 0.28, 0.18 * s), pt(w * 0.72, 0.18 * s)],
          floorPattern: 'checker_stone',
          authoredRooms,
        },
      ],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  if (style === 'twin_wing') {
    const w = 13.6 * s;
    const d = 11.8 * s;
    const topD = 6.0 * s;
    const stemU0 = 4.0 * s;
    const stemU1 = 9.6 * s;

    const footprint = ensurePositiveWinding([
      pt(0, 0.7 * s),
      pt(w, 0.7 * s),
      pt(w, topD),
      pt(stemU1, topD),
      pt(stemU1, d),
      pt(stemU0, d),
      pt(stemU0, topD),
      pt(0, topD),
    ]);
    const yardPoly = rect(stemU1, topD, w, d);

    const authoredRooms: AuthoredRoomSpec[] = [
      { role: 'living_room', polygon: rect(stemU0, 0.7 * s, stemU1, d * 0.66), floorMaterial: 'stone_tile' },
      { role: 'bathroom', polygon: rect(stemU0, d * 0.66, stemU1, d), floorMaterial: 'stone_tile' },
      { role: 'bedroom', polygon: rect(0, 0.7 * s, stemU0, topD), floorMaterial: 'wood_light' },
      { role: 'kitchen', polygon: rect(stemU1, 0.7 * s, w, topD), floorMaterial: 'warm_tile' },
    ];
    const columns: Vec2[] = [
      pt(stemU0 + 0.6 * s, 0.45 * s),
      pt(w * 0.5, 0.45 * s),
      pt(stemU1 - 0.6 * s, 0.45 * s),
    ];

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(0, 0.7 * s), pt(w, 0.7 * s)],
          rotation: rot,
          type: 'manor',
          residentialTier: 'noble',
          manorStyle: style,
          wallStyle: 'stone',
          roofColor: roofCol,
          districtId,
          blockId,
          isLandmark: true,
          yardPoly,
          yardKind: 'garden',
          columns,
          stepsEdge: [pt(stemU0, 0.18 * s), pt(stemU1, 0.18 * s)],
          floorPattern: 'checker_stone',
          authoredRooms,
        },
      ],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // l_rotunda
  const w = 13.4 * s;
  const d = 13.2 * s;
  const mainD = 7.4 * s;
  const wingW = 5.6 * s;
  const rotR = 2.1 * s;
  const rotCx = w - rotR;
  const rotCy = 0.7 * s + rotR;

  const rotArc: Vec2[] = [];
  for (let i = 0; i <= 7; i++) {
    const a = -Math.PI * 0.5 + (i / 7) * Math.PI;
    rotArc.push(pt(rotCx + Math.cos(a) * rotR, rotCy + Math.sin(a) * rotR));
  }

  const footprint = ensurePositiveWinding(
    cleanPoly(
      [
        pt(0, 0.7 * s),
        pt(rotCx, 0.7 * s),
        ...rotArc,
        pt(w, mainD),
        pt(wingW, mainD),
        pt(wingW, d),
        pt(0, d),
      ],
      0.08
    )
  );

  const hallU1 = 6.4 * s;
  const rotU0 = w - rotR * 2;
  const rotV1 = 0.7 * s + rotR * 2;

  const rotundaPoly = ensurePositiveWinding(
    cleanPoly([pt(rotU0, 0.7 * s), pt(rotCx, 0.7 * s), ...rotArc, pt(rotU0, rotV1)], 0.08)
  );
  const authoredRooms: AuthoredRoomSpec[] = [
    { role: 'living_room', polygon: rect(0, 0.7 * s, hallU1, mainD), floorMaterial: 'stone_tile' },
    { role: 'bathroom', polygon: rect(hallU1, 0.7 * s, rotU0, mainD), floorMaterial: 'stone_tile' },
    { role: 'rotunda', polygon: rotundaPoly, floorMaterial: 'warm_tile' },
    { role: 'bedroom', polygon: rect(0, mainD, wingW, mainD + (d - mainD) * 0.55), floorMaterial: 'wood_light' },
    { role: 'kitchen', polygon: rect(0, mainD + (d - mainD) * 0.55, wingW, d), floorMaterial: 'warm_tile' },
  ];

  const yardPoly = rect(wingW, mainD, w, d);
  const columns: Vec2[] = [
    pt(1.5 * s, 0.45 * s),
    pt(3.1 * s, 0.45 * s),
    pt(4.7 * s, 0.45 * s),
    pt(6.3 * s, 0.45 * s),
  ];

  return {
    lots: [
      {
        footprint,
        frontEdge: [pt(0, 0.7 * s), pt(rotCx, 0.7 * s)],
        rotation: rot,
        type: 'manor',
        residentialTier: 'noble',
        manorStyle: style,
        rotundaCenter: pt(rotCx, rotCy),
        rotundaRadius: rotR,
        wallStyle: 'stone',
        roofColor: roofCol,
        districtId,
        blockId,
        isLandmark: true,
        yardPoly,
        yardKind: 'garden',
        columns,
        stepsEdge: [pt(1.3 * s, 0.18 * s), pt(6.5 * s, 0.18 * s)],
        floorPattern: 'checker_stone',
        authoredRooms,
      },
    ],
    totalBoundsPoly: rect(0, 0, w, d),
    widthUsed: w,
    depthUsed: d,
  };
}

function buildLandmarkTemplate(
  type: LandmarkBuildingType,
  origin: Vec2,
  dir: Vec2,
  inward: Vec2,
  rot: number,
  districtId: string,
  blockId: string,
  scaleF: number,
  attachStablesToTavern: boolean,
  rng: RNG,
  forcedManorStyle?: ManorStyle
): BuiltLandmark | null {
  const s = clamp(scaleF, 0.58, 1.45);
  const pt = (u: number, v: number) => toWorldUV(origin, dir, inward, u, v);
  const rect = (u0: number, v0: number, u1: number, v1: number) =>
    uvRect(origin, dir, inward, u0, v0, u1, v1);

  if (type === 'manor') {
    const style =
      forcedManorStyle ??
      rng.pick<ManorStyle>(['l_rotunda', 'courtyard_villa', 'townhouse_palace', 'twin_wing']);
    return buildManorByStyle(style, origin, dir, inward, rot, districtId, blockId, s, rng);
  }

  if (type === 'temple') {
    const w = 11.2 * s;
    const d = 16.0 * s;
    const nw = 6.0 * s;
    const nx0 = (w - nw) * 0.5;
    const nx1 = nx0 + nw;
    const naveStart = 1.0 * s;
    const sideStart = 6.8 * s;
    const sideEnd = 11.4 * s;

    const apseR = nw * 0.5;
    const apseCx = w * 0.5;
    const apseCy = sideEnd + 0.45 * s;
    const apseArc: Vec2[] = [];
    const arcSegs = 8;
    for (let i = 1; i < arcSegs; i++) {
      const theta = (i / arcSegs) * Math.PI;
      apseArc.push(
        pt(apseCx + Math.cos(theta) * apseR, apseCy + Math.sin(theta) * (d - apseCy))
      );
    }

    const footprint = ensurePositiveWinding(
      cleanPoly(
        [
          pt(nx0, naveStart),
          pt(nx1, naveStart),
          pt(nx1, sideStart),
          pt(w, sideStart),
          pt(w, sideEnd),
          pt(nx1, sideEnd),
          ...apseArc,
          pt(nx0, sideEnd),
          pt(0, sideEnd),
          pt(0, sideStart),
          pt(nx0, sideStart),
        ],
        0.08
      )
    );

    const navePoly = ensurePositiveWinding(
      cleanPoly(
        [
          pt(nx0, naveStart),
          pt(nx1, naveStart),
          pt(nx1, sideEnd),
          ...apseArc,
          pt(nx0, sideEnd),
        ],
        0.08
      )
    );

    const authoredRooms: AuthoredRoomSpec[] = [
      { role: 'sanctuary', polygon: navePoly, floorMaterial: 'stone_tile' },
      { role: 'hall', polygon: rect(0, sideStart, nx0, sideEnd), floorMaterial: 'stone_tile' },
      { role: 'vestry', polygon: rect(nx1, sideStart, w, sideEnd), floorMaterial: 'wood_dark' },
    ];

    const buttresses: Vec2[] = [];
    for (const v of [2.5, 4.3, 6.0]) {
      buttresses.push(pt(nx0 - 0.34 * s, v * s), pt(nx1 + 0.34 * s, v * s));
    }
    for (const theta of [Math.PI * 0.2, Math.PI * 0.5, Math.PI * 0.8]) {
      buttresses.push(
        pt(
          apseCx + Math.cos(theta) * (apseR + 0.34 * s),
          apseCy + Math.sin(theta) * (d - apseCy + 0.34 * s)
        )
      );
    }

    const columns: Vec2[] = [
      pt(nx0 + 0.6 * s, 0.65 * s),
      pt(nx1 - 0.6 * s, 0.65 * s),
      pt(nx0 + 0.85 * s, 3.4 * s),
      pt(nx1 - 0.85 * s, 3.4 * s),
      pt(nx0 + 0.85 * s, 6.0 * s),
      pt(nx1 - 0.85 * s, 6.0 * s),
      pt(nx0 + 0.85 * s, 8.8 * s),
      pt(nx1 - 0.85 * s, 8.8 * s),
      pt(nx0 + 0.85 * s, 11.2 * s),
      pt(nx1 - 0.85 * s, 11.2 * s),
    ];

    const churchRoofStyle = rng.pick<ChurchRoofStyle>([
      'cruciform_dome',
      'basilica_spire',
      'chapel_belltower',
    ]);

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(nx0, naveStart), pt(nx1, naveStart)],
          rotation: rot,
          type: 'temple',
          churchRoofStyle,
          wallStyle: 'stone',
          roofColor: rng.pick(['#46586e', '#594652', '#3d5c54']),
          districtId,
          blockId,
          isLandmark: true,
          columns,
          buttresses,
          stepsEdge: [pt(nx0 + 0.45 * s, 0.24 * s), pt(nx1 - 0.45 * s, 0.24 * s)],
          floorPattern: 'marble_mosaic',
          authoredRooms,
        },
      ],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  if (type === 'tavern') {
    const tavW = 12.0 * s;
    const d = 13.6 * s;
    const splitU = 6.6 * s;
    const kitchenEndV = 5.7 * s;
    const patioStartV = 10.5 * s;
    const washV0 = 5.0 * s;
    const washV1 = 6.8 * s;
    const washU1 = 2.4 * s;

    const tavFootprint = ensurePositiveWinding([
      pt(0, 0.4 * s),
      pt(tavW, 0.4 * s),
      pt(tavW, patioStartV),
      pt(splitU, patioStartV),
      pt(splitU, d),
      pt(0, d),
    ]);

    const mainUpper = ensurePositiveWinding([
      pt(0, 0.4 * s),
      pt(splitU, 0.4 * s),
      pt(splitU, washV1),
      pt(washU1, washV1),
      pt(washU1, washV0),
      pt(0, washV0),
    ]);

    const authoredRooms: AuthoredRoomSpec[] = [
      { role: 'tavern_main', polygon: mainUpper, floorMaterial: 'wood_dark' },
      { role: 'washroom', polygon: rect(0, washV0, washU1, washV1), floorMaterial: 'stone_tile' },
      { role: 'tavern_main', polygon: rect(0, washV1, splitU, d), floorMaterial: 'wood_dark' },
      { role: 'kitchen', polygon: rect(splitU, 0.4 * s, tavW, kitchenEndV), floorMaterial: 'warm_tile' },
      { role: 'tavern_lounge', polygon: rect(splitU, kitchenEndV, tavW, patioStartV), floorMaterial: 'wood_light' },
    ];

    if (attachStablesToTavern) {
      const yardW = 5.0 * s;
      const stabW = 4.6 * s;
      const totalW = tavW + yardW + stabW;

      const sharedYard = ensurePositiveWinding([
        pt(tavW, 0.5 * s),
        pt(tavW + yardW, 0.5 * s),
        pt(tavW + yardW, d),
        pt(splitU, d),
        pt(splitU, patioStartV),
        pt(tavW, patioStartV),
      ]);

      const stabFoot = rect(tavW + yardW, 0.5 * s, totalW, d);
      const stallDividers: Segment[] = [];
      for (let i = 1; i < 5; i++) {
        const v = 0.5 * s + ((d - 0.5 * s) * i) / 5;
        stallDividers.push([pt(tavW + yardW + stabW * 0.42, v), pt(totalW, v)]);
      }

      return {
        lots: [
          {
            footprint: tavFootprint,
            frontEdge: [pt(0, 0.4 * s), pt(tavW, 0.4 * s)],
            rotation: rot,
            type: 'tavern',
            wallStyle: 'stone',
            roofColor: '#8c3b2e',
            districtId,
            blockId,
            isLandmark: true,
            yardPoly: sharedYard,
            yardKind: 'patio',
            awningEdge: [pt(0.8 * s, 0.4 * s), pt(splitU - 0.5 * s, 0.4 * s)],
            awningColor: rng.pick(['#9c352d', '#335c85', '#8c6928']),
            authoredRooms,
          },
          {
            footprint: stabFoot,
            frontEdge: [pt(tavW + yardW, 0.5 * s), pt(totalW, 0.5 * s)],
            rotation: rot,
            type: 'stables',
            wallStyle: 'timber',
            roofColor: '#7a5734',
            districtId,
            blockId,
            isLandmark: true,
            stallDividers,
            floorPattern: 'straw_dirt',
            authoredRooms: [{ role: 'stall_bay', polygon: stabFoot, floorMaterial: 'dirt' }],
          },
        ],
        totalBoundsPoly: rect(0, 0, totalW, d),
        widthUsed: totalW,
        depthUsed: d,
      };
    }

    return {
      lots: [
        {
          footprint: tavFootprint,
          frontEdge: [pt(0, 0.4 * s), pt(tavW, 0.4 * s)],
          rotation: rot,
          type: 'tavern',
          wallStyle: 'stone',
          roofColor: '#8c3b2e',
          districtId,
          blockId,
          isLandmark: true,
          yardPoly: rect(splitU, patioStartV, tavW, d),
          yardKind: 'patio',
          awningEdge: [pt(0.8 * s, 0.4 * s), pt(splitU - 0.5 * s, 0.4 * s)],
          awningColor: rng.pick(['#9c352d', '#335c85', '#8c6928']),
          authoredRooms,
        },
      ],
      totalBoundsPoly: rect(0, 0, tavW, d),
      widthUsed: tavW,
      depthUsed: d,
    };
  }

  if (type === 'townhall') {
    const w = 12.4 * s;
    const d = 10.4 * s;
    const wingW = 3.7 * s;
    const courtD = 3.4 * s;

    const footprint = ensurePositiveWinding([
      pt(0, 0.9 * s),
      pt(w, 0.9 * s),
      pt(w, d),
      pt(w - wingW, d),
      pt(w - wingW, d - courtD),
      pt(wingW, d - courtD),
      pt(wingW, d),
      pt(0, d),
    ]);
    const yardPoly = rect(wingW, d - courtD, w - wingW, d);

    const authoredRooms: AuthoredRoomSpec[] = [
      { role: 'council', polygon: rect(wingW, 0.9 * s, w - wingW, d - courtD), floorMaterial: 'stone_tile' },
      { role: 'hall', polygon: rect(0, 0.9 * s, wingW, d), floorMaterial: 'wood_dark' },
      { role: 'storage', polygon: rect(w - wingW, 0.9 * s, w, d), floorMaterial: 'stone_tile' },
    ];

    const columns: Vec2[] = [
      pt(w * 0.22, 0.55 * s),
      pt(w * 0.36, 0.55 * s),
      pt(w * 0.5, 0.55 * s),
      pt(w * 0.64, 0.55 * s),
      pt(w * 0.78, 0.55 * s),
    ];

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(0, 0.9 * s), pt(w, 0.9 * s)],
          rotation: rot,
          type: 'townhall',
          wallStyle: 'stone',
          roofColor: '#3e546b',
          districtId,
          blockId,
          isLandmark: true,
          yardPoly,
          yardKind: 'patio',
          columns,
          stepsEdge: [pt(w * 0.2, 0.22 * s), pt(w * 0.8, 0.22 * s)],
          floorPattern: 'checker_stone',
          authoredRooms,
        },
      ],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  if (type === 'stables') {
    const w = 10.6 * s;
    const barnD = 5.0 * s;
    const yardD = 4.8 * s;
    const totalD = barnD + yardD;
    const footprint = rect(0, 0.3 * s, w, barnD);
    const stallDividers: Segment[] = [];
    for (let i = 1; i < 5; i++) {
      const u = (w * i) / 5;
      stallDividers.push([pt(u, barnD - 2.4 * s), pt(u, barnD)]);
    }

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(0, 0.3 * s), pt(w, 0.3 * s)],
          rotation: rot,
          type: 'stables',
          wallStyle: 'timber',
          roofColor: '#7a5734',
          districtId,
          blockId,
          isLandmark: true,
          yardPoly: rect(0.2 * s, barnD, w - 0.2 * s, totalD),
          yardKind: 'paddock',
          stallDividers,
          floorPattern: 'straw_dirt',
          authoredRooms: [{ role: 'stall_bay', polygon: footprint, floorMaterial: 'dirt' }],
        },
      ],
      totalBoundsPoly: rect(0, 0, w, totalD),
      widthUsed: w,
      depthUsed: totalD,
    };
  }

  if (type === 'smithy') {
    const shopW = 6.2 * s;
    const yardW = 4.2 * s;
    const totalW = shopW + yardW;
    const d = 6.6 * s;
    const footprint = rect(0, 0.3 * s, shopW, d);

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(0, 0.3 * s), pt(shopW, 0.3 * s)],
          rotation: rot,
          type: 'smithy',
          wallStyle: 'stone',
          roofColor: '#4a4a4d',
          districtId,
          blockId,
          isLandmark: true,
          yardPoly: rect(shopW, 0.4 * s, totalW, d),
          yardKind: 'forge_yard',
          authoredRooms: [
            { role: 'forge', polygon: rect(0, 0.3 * s, shopW, d * 0.68), floorMaterial: 'stone_tile' },
            { role: 'storage', polygon: rect(0, d * 0.68, shopW, d), floorMaterial: 'dirt' },
          ],
        },
      ],
      totalBoundsPoly: rect(0, 0, totalW, d),
      widthUsed: totalW,
      depthUsed: d,
    };
  }

  if (type === 'barracks') {
    const w = 10.6 * s;
    const bD = 5.6 * s;
    const yD = 3.8 * s;
    const totalD = bD + yD;
    const footprint = rect(0, 0.3 * s, w, bD);

    return {
      lots: [
        {
          footprint,
          frontEdge: [pt(0, 0.3 * s), pt(w, 0.3 * s)],
          rotation: rot,
          type: 'barracks',
          wallStyle: 'stone',
          roofColor: '#485261',
          districtId,
          blockId,
          isLandmark: true,
          yardPoly: rect(0.2 * s, bD, w - 0.2 * s, totalD),
          yardKind: 'patio',
          authoredRooms: [
            { role: 'barracks', polygon: rect(0, 0.3 * s, w * 0.68, bD), floorMaterial: 'wood_dark' },
            { role: 'armory', polygon: rect(w * 0.68, 0.3 * s, w, bD), floorMaterial: 'stone_tile' },
          ],
        },
      ],
      totalBoundsPoly: rect(0, 0, w, totalD),
      widthUsed: w,
      depthUsed: totalD,
    };
  }

  return null;
}

export function generateLandmarks(
  config: CityConfig,
  blocks: LandmarkBlockInfo[],
  plazas: Plaza[],
  gates: Gate[],
  districts: District[],
  sea: SeaData | null,
  innerWall: InnerWallData | null,
  river: RiverData | null,
  rng: RNG
): LandmarksResult {
  const lots: BuildingLot[] = [];
  const occupiedByBlock = new Map<string, Polygon[]>();
  const en = config.enabledBuildings;
  const counts = config.landmarkCounts;
  const baseScale = clamp(config.landmarkScale, 0.72, 1.4);

  const placedCounts: Record<LandmarkBuildingType, number> = {
    townhall: 0,
    temple: 0,
    tavern: 0,
    stables: 0,
    smithy: 0,
    barracks: 0,
    manor: 0,
  };
  const unplacedTypes: LandmarkBuildingType[] = [];

  let remainingStables = en.stables ? clamp(Math.round(counts.stables), 0, 6) : 0;
  let remainingTaverns = en.tavern ? clamp(Math.round(counts.tavern), 0, 6) : 0;

  const totalWantedManors = en.manor ? clamp(Math.round(counts.manor), 0, 6) : 0;
  const insideManorsWanted =
    config.manorPlacement === 'outside'
      ? 0
      : config.manorPlacement === 'inside'
        ? totalWantedManors
        : Math.ceil(totalWantedManors * 0.5);

  interface QueueReq {
    type: LandmarkBuildingType;
    prefer: 'plaza' | 'gate' | 'noble' | 'any';
    attachStables?: boolean;
  }
  const queue: QueueReq[] = [];

  const pushN = (type: LandmarkBuildingType, n: number, prefer: QueueReq['prefer']) => {
    if (!en[type]) return;
    const clamped = clamp(Math.round(n), 0, 6);
    for (let i = 0; i < clamped; i++) {
      queue.push({ type, prefer: i === 0 ? prefer : 'any' });
    }
  };

  pushN('townhall', counts.townhall, 'plaza');
  pushN('manor', insideManorsWanted, 'noble');
  pushN('temple', counts.temple, 'plaza');

  if (remainingTaverns > 0 && remainingStables > 0) {
    queue.push({ type: 'tavern', prefer: 'gate', attachStables: true });
    remainingTaverns--;
    remainingStables--;
  }
  for (let i = 0; i < remainingTaverns; i++) {
    queue.push({ type: 'tavern', prefer: i === 0 ? 'plaza' : 'gate' });
  }
  for (let i = 0; i < remainingStables; i++) {
    queue.push({ type: 'stables', prefer: 'gate' });
  }

  pushN('barracks', counts.barracks, 'gate');
  pushN('smithy', counts.smithy, 'any');

  const mainPlazaCenter = plazas[0]?.center;
  const manorStylesCycle: ManorStyle[] = rng.shuffle([
    'l_rotunda',
    'courtyard_villa',
    'twin_wing',
    'townhouse_palace',
  ]);
  let manorStyleCursor = 0;

  for (const req of queue) {
    const scoredBlocks = blocks
      .map((blk) => {
        const c = polyCentroid(blk.poly);
        const distObj = assignDistrict(c, districts, sea, innerWall, river);
        let score = rng.range(0, 4) + Math.min(45, polyArea(blk.poly) * 0.06);
        if (req.prefer === 'plaza' && mainPlazaCenter) {
          score += Math.max(0, 52 - dist(c, mainPlazaCenter));
        } else if (req.prefer === 'gate' && gates.length > 0) {
          const minGD = Math.min(...gates.map((g) => dist(c, g.pos)));
          score += Math.max(0, 38 - minGD);
        } else if (req.prefer === 'noble') {
          score += distObj.wealth * 44;
        }
        return { blk, distObj, score };
      })
      .sort((a, b) => b.score - a.score);

    let placed = false;
    const preferredManorStyle =
      req.type === 'manor'
        ? manorStylesCycle[manorStyleCursor++ % manorStylesCycle.length]
        : undefined;

    const scalesToTry = [baseScale, baseScale * 0.86, baseScale * 0.74, 0.65];
    const manorTryOrder: (ManorStyle | undefined)[] =
      req.type === 'manor' ? [preferredManorStyle, 'townhouse_palace'] : [undefined];

    // ФАЗА 1: Фасадная посадка вдоль улиц
    for (const mStyle of manorTryOrder) {
      if (placed) break;
      for (const scaleF of scalesToTry) {
        if (placed) break;
        for (const { blk, distObj } of scoredBlocks) {
          if (placed) break;
          const occ = occupiedByBlock.get(blk.blockId) ?? [];

          for (const chain of blk.chains) {
            if (placed) break;
            const len = chainLen(chain);
            if (len < 6.0) continue;

            for (const f of [0.03, 0.2, 0.4, 0.6, 0.78]) {
              const d0 = len * f;
              if (d0 + 6.0 > len) continue;
              const p0 = sampleChain(chain, d0);
              const p1 = sampleChain(chain, Math.min(len, d0 + 10.0));
              if (dist(p0, p1) < 4.5) continue;

              const dir = norm(sub(p1, p0));
              const inward = perp(dir);
              const rot = normalizeAngle(angleOf(dir));

              const built = buildLandmarkTemplate(
                req.type,
                p0,
                dir,
                inward,
                rot,
                distObj.id,
                blk.blockId,
                scaleF,
                Boolean(req.attachStables),
                rng,
                mStyle
              );
              if (!built) continue;

              if (!isStrictlyInside(built.totalBoundsPoly, blk.poly)) continue;
              if (overlapsExisting(built.totalBoundsPoly, occ)) continue;

              for (const l of built.lots) {
                lots.push(l);
                if (l.type in placedCounts) placedCounts[l.type as LandmarkBuildingType]++;
              }
              const pad = offsetPoly(built.totalBoundsPoly, -0.7);
              occ.push(pad.length >= 3 ? pad : built.totalBoundsPoly);
              occupiedByBlock.set(blk.blockId, occ);
              placed = true;
              break;
            }
          }
        }
      }
    }

    // ФАЗА 2 & 3 (РЕЗЕРВ): Поиск по сетке точек внутри крупнейших кварталов
    if (!placed && !req.attachStables) {
      const largestBlocks = scoredBlocks
        .slice()
        .sort((a, b) => polyArea(b.blk.poly) - polyArea(a.blk.poly));

      const angles = [
        0,
        Math.PI * 0.5,
        Math.PI,
        -Math.PI * 0.5,
        Math.PI * 0.25,
        -Math.PI * 0.25,
        Math.PI * 0.75,
        -Math.PI * 0.75,
      ];

      for (const scaleF of [baseScale * 0.85, baseScale * 0.72, 0.6]) {
        if (placed) break;
        for (const { blk, distObj } of largestBlocks) {
          if (placed) break;
          if (polyArea(blk.poly) < 62) continue;
          const occ = occupiedByBlock.get(blk.blockId) ?? [];
          const bb = polyBounds(blk.poly);
          const center0 = polyCentroid(blk.poly);

          const testCenters: Vec2[] = [center0];
          for (const fx of [0.3, 0.5, 0.7]) {
            for (const fy of [0.3, 0.5, 0.7]) {
              const p: Vec2 = { x: bb.minX + bb.w * fx, y: bb.minY + bb.h * fy };
              if (pointInPoly(p, blk.poly)) testCenters.push(p);
            }
          }

          for (const tc of testCenters) {
            if (placed) break;
            for (const ang of angles) {
              const dir: Vec2 = { x: Math.cos(ang), y: Math.sin(ang) };
              const inward = perp(dir);
              const probe = buildLandmarkTemplate(
                req.type,
                tc,
                dir,
                inward,
                normalizeAngle(ang),
                distObj.id,
                blk.blockId,
                scaleF,
                false,
                rng,
                req.type === 'manor' ? 'townhouse_palace' : undefined
              );
              if (!probe) continue;

              const centeredOrigin = add(
                add(tc, scale(dir, -probe.widthUsed * 0.5)),
                scale(inward, -probe.depthUsed * 0.5)
              );
              const built = buildLandmarkTemplate(
                req.type,
                centeredOrigin,
                dir,
                inward,
                normalizeAngle(ang),
                distObj.id,
                blk.blockId,
                scaleF,
                false,
                rng,
                req.type === 'manor' ? 'townhouse_palace' : undefined
              );
              if (!built) continue;
              if (!isStrictlyInside(built.totalBoundsPoly, blk.poly)) continue;
              if (overlapsExisting(built.totalBoundsPoly, occ)) continue;

              for (const l of built.lots) {
                lots.push(l);
                if (l.type in placedCounts) placedCounts[l.type as LandmarkBuildingType]++;
              }
              const pad = offsetPoly(built.totalBoundsPoly, -0.7);
              occ.push(pad.length >= 3 ? pad : built.totalBoundsPoly);
              occupiedByBlock.set(blk.blockId, occ);
              placed = true;
              break;
            }
          }
        }
      }
    }

    if (!placed) {
      if (req.attachStables) {
        queue.push({ type: 'tavern', prefer: 'gate', attachStables: false });
        queue.push({ type: 'stables', prefer: 'gate', attachStables: false });
      } else {
        unplacedTypes.push(req.type);
      }
    }
  }

  return { lots, occupiedByBlock, placedCounts, unplacedTypes };
}

/**
 * ВНЕШНИЕ РАЙОНЫ ГОРОДА:
 * 1) БОЛЬШОЙ ПОРТОВЫЙ КВАРТАЛ (`sea.harborZonePoly` между крепостью и каменной набережной):
 *    большие товарные склады, таможня/портовая лавка и прибрежная таверна моряков вдоль портового проспекта!
 * 2) ЗАГОРОДНЫЕ ОСОБНЯКИ ЛОРДОВ (если manorPlacement === 'outside' | 'both') с подъездной аллеей.
 * 3) ПРИГОРОДНЫЕ СЛОБОДЫ У ВОРОТ (работают даже для городов без стен вдоль выездных трактов!) +
 *    пристыкованные грунтовые улочки.
 */
export function generateSuburbsAndEstates(
  config: CityConfig,
  wallOuterPoly: Polygon,
  moatPoly: PolygonWithHoles[],
  unifiedWater: PolygonWithHoles[],
  outerDefense: OuterDefenseData | null,
  sea: SeaData | null,
  gates: Gate[],
  roads: Road[],
  river: RiverData | null,
  districts: District[],
  existingPlacedManors: number,
  rng: RNG
): SuburbsResult {
  const W = config.gridWidth;
  const H = config.gridHeight;
  const subLots: BuildingLot[] = [];
  const suburbRoads: Road[] = [];
  const occupied: Polygon[] = [];
  const defaultDist =
    districts.find((d) => d.type === 'slums') ?? districts[districts.length - 1] ?? districts[0];
  const harborDist = districts.find((d) => d.type === 'harbor') ?? defaultDist;
  let subRoadSeq = 0;

  const hitsWater = (pt: Vec2): boolean => {
    if (sea && pointInPoly(pt, sea.waterPoly)) return true;
    if (unifiedWater.some((w) => pointInPolyWithHoles(pt, w))) return true;
    if (moatPoly.some((m) => pointInPolyWithHoles(pt, m))) return true;
    if (river && river.bankPolys.some((bp) => pointInPoly(pt, bp))) return true;
    return false;
  };

  const isFreeOutside = (poly: Polygon, allowHarborQuayEdge = false): boolean => {
    const samplePts: Vec2[] = [...poly, polyCentroid(poly)];
    for (const [a, b] of polyEdges(poly)) samplePts.push(mid(a, b));

    for (const p of samplePts) {
      if (p.x < 1.8 || p.x > W - 1.8 || p.y < 1.8 || p.y > H - 1.8) return false;
      if (config.hasWalls && config.wallType !== 'none' && pointInPoly(p, wallOuterPoly)) {
        return false;
      }
      if (!config.hasWalls || config.wallType === 'none') {
        if (pointInPoly(p, wallOuterPoly)) return false;
      }
      if (hitsWater(p)) return false;
      if (!allowHarborQuayEdge && sea && pointInPoly(p, sea.beachPoly)) return false;
      if (outerDefense && outerDefense.palisadeOutline.length >= 3) {
        if (pointInPoly(p, outerDefense.palisadeOutline)) return false;
      }
      for (const r of [...roads, ...suburbRoads]) {
        if (nearestOnPolyline(p, r.points).dist < r.width * 0.5 + 0.85) return false;
      }
    }
    if (outerDefense) {
      for (const rav of outerDefense.ravelins) {
        const ravZone = rav.glacisPoly ?? rav.polygon;
        if (intersectPolys(poly, ravZone).length > 0) return false;
      }
    }
    if (sea) {
      for (const dd of sea.dryDocks ?? []) {
        if (
          intersectPolys(poly, dd.basinPoly).length > 0 ||
          intersectPolys(poly, dd.wallPoly).length > 0 ||
          dist(polyCentroid(poly), dd.pos) < Math.max(dd.length, dd.width) * 0.65
        ) {
          return false;
        }
      }
      for (const bw of sea.boardwalks ?? []) {
        if (intersectPolys(poly, bw.polygon).length > 0) return false;
      }
      for (const slot of sea.shipyardSlots) {
        if (dist(polyCentroid(poly), slot.pos) < slot.length * 0.72) return false;
      }
      for (const cr of sea.craneSpots) {
        if (dist(polyCentroid(poly), cr.pos) < 3.4) return false;
      }
    }
    return !overlapsExisting(poly, occupied);
  };

  const addDirtRoad = (ctrl: Vec2[], width: number): Road | null => {
    const pts = resamplePolyline(sampleCatmullRom(ctrl, 8), 1.3);
    if (pts.length < 2) return null;
    for (const p of pts) {
      if (p.x < 1 || p.x > W - 1 || p.y < 1 || p.y > H - 1) return null;
      if (pointInPoly(p, wallOuterPoly)) return null;
      if (hitsWater(p)) return null;
    }
    const r: Road = {
      id: `sub_road_${subRoadSeq++}`,
      tier: 'dirt',
      width,
      points: pts,
      polygon: polylineToRibbon(pts, width * 0.5),
      fromNodeId: 'sub_a',
      toNodeId: 'sub_b',
    };
    suburbRoads.push(r);
    return r;
  };

  // --- 0. ПЛОТНЫЙ ПОРТОВЫЙ РАЙОН: склады, верфь-мастерские, доковые лавки и таверна моряков ---
  if (sea && sea.coastLine.length >= 8) {
    const seaOut: Vec2 =
      sea.side === 'south'
        ? { x: 0, y: 1 }
        : sea.side === 'north'
          ? { x: 0, y: -1 }
          : sea.side === 'east'
            ? { x: 1, y: 0 }
            : { x: -1, y: 0 };
    const seaIn = scale(seaOut, -1);
    const alongCoast = perp(seaOut);

    const qStart = Math.floor(sea.coastLine.length * 0.11);
    const qEnd = Math.ceil(sea.coastLine.length * 0.89);
    const harborSpan = sea.coastLine.slice(qStart, qEnd + 1);

    let dockSeq = 0;
    let placedDockTavern = false;

    for (let i = 1; i < harborSpan.length - 1; i++) {
      const coastPt = harborSpan[i];
      const nextPt = harborSpan[Math.min(harborSpan.length - 1, i + 1)];
      const tang = norm(sub(nextPt, coastPt));
      const dir = dot(tang, alongCoast) >= 0 ? tang : scale(tang, -1);

      const nearDryDock = (sea.dryDocks ?? []).some((dd) => dist(dd.pos, coastPt) < 12.5);
      const wantTavern =
        !placedDockTavern && dockSeq >= 2 && config.enabledBuildings.tavern && !nearDryDock;
      const isWarehouse = !wantTavern && (nearDryDock || dockSeq % 3 !== 2);

      const w = wantTavern
        ? rng.range(7.8, 9.2)
        : isWarehouse
          ? rng.range(7.2, 9.8)
          : rng.range(5.0, 6.8);
      const d = wantTavern
        ? rng.range(5.4, 6.4)
        : isWarehouse
          ? rng.range(4.6, 6.0)
          : rng.range(4.4, 5.4);

      // Плотная посадка прямо за Портовым проспектом (~11.0..12.6 кл. от кромки воды)
      let placedDock = false;
      for (const distIn of [11.0, 11.7, 12.5]) {
        const p0 = add(coastPt, scale(seaIn, distIn));
        const p1 = add(p0, scale(dir, w));
        const p2 = add(p1, scale(seaIn, d));
        const p3 = add(p0, scale(seaIn, d));
        const poly = ensurePositiveWinding([p0, p1, p2, p3]);

        if (!isFreeOutside(poly, true)) continue;

        const bType: BuildingType = wantTavern
          ? 'tavern'
          : isWarehouse
            ? config.enabledBuildings.warehouse
              ? 'warehouse'
              : 'shop'
            : config.enabledBuildings.shop
              ? 'shop'
              : 'house';

        subLots.push({
          footprint: poly,
          frontEdge: [p0, p1],
          rotation: normalizeAngle(angleOf(dir)),
          type: bType,
          residentialTier: bType === 'tavern' ? 'merchant' : 'common',
          wallStyle: isWarehouse || bType === 'tavern' ? 'stone' : 'timber',
          roofColor:
            bType === 'tavern'
              ? '#8c3b2e'
              : isWarehouse
                ? '#4b5a6b'
                : rng.pick(['#85583a', '#785038', '#5e656e']),
          districtId: harborDist.id,
          blockId: 'harbor_docks',
          isLandmark: bType === 'tavern',
          awningEdge:
            bType === 'shop' || bType === 'tavern'
              ? [lerp(p0, p1, 0.14), lerp(p0, p1, 0.86)]
              : undefined,
          awningColor:
            bType === 'tavern'
              ? '#9c352d'
              : bType === 'shop'
                ? rng.pick(['#355f8f', '#a63b32', '#b0862e'])
                : undefined,
        });
        // Компактный зазор между портовыми складами (0.45 кл.) — единый плотный портовый фасад!
        const pad = offsetPoly(poly, -0.45);
        occupied.push(pad.length >= 3 ? pad : poly);
        if (bType === 'tavern') placedDockTavern = true;
        dockSeq++;
        placedDock = true;
        break;
      }
      if (placedDock && w > 7.5) i++;
    }
  }

  // --- 1. ЗАГОРОДНЫЕ ОСОБНЯКИ ЛОРДОВ ---
  const totalWantedManors = config.enabledBuildings.manor
    ? clamp(Math.round(config.landmarkCounts.manor), 0, 6)
    : 0;
  const outsideManorsWanted =
    config.manorPlacement === 'inside'
      ? 0
      : config.manorPlacement === 'outside'
        ? totalWantedManors
        : Math.max(0, totalWantedManors - existingPlacedManors);

  if (outsideManorsWanted > 0) {
    const nobleDist = districts.find((d) => d.type === 'noble') ?? districts[0];
    const mScale = clamp(config.landmarkScale * 0.92, 0.78, 1.25);
    const styles: ManorStyle[] = rng.shuffle([
      'l_rotunda',
      'courtyard_villa',
      'twin_wing',
      'townhouse_palace',
    ]);

    const anchors: Vec2[] = [];
    for (let y = 3; y <= H - 14; y += 10) {
      for (let x = 3; x <= W - 14; x += 12) {
        const c = { x: x + 6.5, y: y + 6.5 };
        if (pointInPoly(c, wallOuterPoly) || hitsWater(c)) continue;
        if (sea && pointInPoly(c, sea.harborZonePoly)) continue;
        anchors.push({ x, y });
      }
    }
    const shuffledAnchors = rng.shuffle(anchors);

    let placedOut = 0;
    for (const sc of [mScale, mScale * 0.82, 0.7]) {
      for (const anc of shuffledAnchors) {
        if (placedOut >= outsideManorsWanted) break;
        const st = styles[placedOut % styles.length];

        const toCity = norm(sub({ x: W * 0.5, y: H * 0.5 }, { x: anc.x + 7, y: anc.y + 7 }));
        let dir: Vec2 = { x: 1, y: 0 };
        if (Math.abs(toCity.x) > Math.abs(toCity.y)) {
          dir = toCity.x > 0 ? { x: 0, y: -1 } : { x: 0, y: 1 };
        } else {
          dir = toCity.y > 0 ? { x: 1, y: 0 } : { x: -1, y: 0 };
        }
        const inward = perp(dir);

        const built = buildLandmarkTemplate(
          'manor',
          anc,
          dir,
          inward,
          0,
          nobleDist.id,
          `suburb_estate_${placedOut}`,
          sc,
          false,
          rng,
          st
        );
        if (!built) continue;
        if (!isFreeOutside(built.totalBoundsPoly)) continue;

        for (const l of built.lots) subLots.push(l);
        const pad = offsetPoly(built.totalBoundsPoly, -2.4);
        occupied.push(pad.length >= 3 ? pad : built.totalBoundsPoly);

        const frontMid = mid(built.lots[0].frontEdge[0], built.lots[0].frontEdge[1]);
        const outFront = scale(
          perp(norm(sub(built.lots[0].frontEdge[1], built.lots[0].frontEdge[0]))),
          -1
        );
        const startDrive = add(frontMid, scale(outFront, 1.3));

        let bestRoadPt: Vec2 | null = null;
        let bestD = 85;
        for (const r of roads) {
          if (r.tier !== 'main') continue;
          for (const rp of r.points) {
            if (pointInPoly(rp, wallOuterPoly) || hitsWater(rp)) continue;
            const d = dist(startDrive, rp);
            if (d < bestD) {
              bestD = d;
              bestRoadPt = rp;
            }
          }
        }
        if (bestRoadPt) {
          const midDrive = add(
            lerp(startDrive, bestRoadPt, 0.5),
            scale(perp(norm(sub(bestRoadPt, startDrive))), rng.range(-2.2, 2.2))
          );
          addDirtRoad([startDrive, midDrive, bestRoadPt], 2.0);
        }

        placedOut++;
      }
    }
  }

  // --- 2. ПРИГОРОДНЫЕ СЛОБОДЫ У ВОРОТ (дома вдоль тракта + чистые обжитые боковые улочки!) ---
  const findRealExitRoadAnchor = (
    gate: Gate,
    distFromGate: number
  ): { pt: Vec2; dir: Vec2 } | null => {
    const approx = add(gate.pos, scale(gate.normal, distFromGate));
    let bestPt: Vec2 | null = null;
    let bestDir: Vec2 = gate.normal;
    let bestD = 12;

    for (const r of roads) {
      if (r.tier !== 'main') continue;
      const hit = nearestOnPolyline(approx, r.points);
      if (hit.dist < bestD && !pointInPoly(hit.point, wallOuterPoly) && !hitsWater(hit.point)) {
        bestD = hit.dist;
        bestPt = hit.point;
        bestDir = dot(hit.tangent, gate.normal) >= 0 ? hit.tangent : scale(hit.tangent, -1);
      }
    }
    return bestPt ? { pt: bestPt, dir: norm(bestDir) } : null;
  };

  if (config.enabledBuildings.house && config.wallMargin >= 11 && gates.length > 0) {
    const hasMoat = moatPoly.length > 0;
    const baseDist =
      config.wallThickness * 0.5 +
      (hasMoat ? config.moatWidth + 3.6 : 3.0) +
      (outerDefense ? 4.4 : 0);

    for (const g of gates) {
      if (sea && pointInPoly(add(g.pos, scale(g.normal, baseDist + 2)), sea.harborZonePoly)) {
        continue;
      }

      const anchorInfo = findRealExitRoadAnchor(g, baseDist + 4.8);
      const roadDir = anchorInfo?.dir ?? g.normal;
      const sideDir = perp(roadDir);
      const branchOrigin = anchorInfo?.pt ?? null;

      for (const side of [-1, 1]) {
        // Сначала строим 1-й эшелон вдоль главного выездного тракта (с просветом на месте будущей развилки!)
        for (let step = 0; step < 3; step++) {
          if (step === 1 && branchOrigin) continue; // оставляем чистый перекрёсток для боковой улочки
          if (!rng.chance(0.78)) continue;
          const along = baseDist + 1.4 + step * 6.5;
          const baseRoadPt =
            findRealExitRoadAnchor(g, along)?.pt ?? add(g.pos, scale(roadDir, along));
          const origin = add(baseRoadPt, scale(sideDir, side * (g.width * 0.5 + 1.15)));

          const w = rng.range(4.4, 5.6);
          const d = rng.range(4.0, 5.0);
          const inward = scale(sideDir, side);
          const p0 = origin;
          const p1 = add(p0, scale(roadDir, w));
          const p2 = add(p1, scale(inward, d));
          const p3 = add(p0, scale(inward, d));
          const poly = ensurePositiveWinding([p0, p1, p2, p3]);

          if (!isFreeOutside(poly)) continue;
          subLots.push({
            footprint: poly,
            frontEdge: [p0, p1],
            rotation: normalizeAngle(angleOf(roadDir)),
            type:
              step === 0 && config.enabledBuildings.shop && rng.chance(0.35) ? 'shop' : 'house',
            residentialTier: 'slum',
            wallStyle: 'timber',
            roofColor: rng.pick(['#7a5c3d', '#6e563c', '#856544']),
            districtId: defaultDist.id,
            blockId: 'suburb_gate',
          });
          const pad = offsetPoly(poly, -0.8);
          occupied.push(pad.length >= 3 ? pad : poly);
        }

        // 2-й эшелон: прямая аккуратная боковая улочка слободы —
        // сперва пробуем поставить дома вдоль неё и добавляем саму дорогу ТОЛЬКО до последнего дома!
        if (branchOrigin) {
          const laneDir = scale(sideDir, side);
          const laneLotsTemp: { lot: BuildingLot; pad: Polygon; reach: number }[] = [];
          const laneHalfW = 0.95;

          for (let k = 0; k < 3; k++) {
            const alongLane = 4.2 + k * 5.8;
            const laneCenter = add(branchOrigin, scale(laneDir, alongLane));
            if (
              laneCenter.x < 3 ||
              laneCenter.x > W - 3 ||
              laneCenter.y < 3 ||
              laneCenter.y > H - 3 ||
              hitsWater(laneCenter) ||
              pointInPoly(laneCenter, wallOuterPoly)
            ) {
              break;
            }

            for (const rowSide of [-1, 1]) {
              if (!rng.chance(0.76)) continue;
              const w = rng.range(4.3, 5.2);
              const d = rng.range(3.9, 4.7);
              const p0 = add(laneCenter, scale(roadDir, rowSide * (laneHalfW + 0.55)));
              const inward = scale(roadDir, rowSide);
              const p1 = add(p0, scale(laneDir, w));
              const p2 = add(p1, scale(inward, d));
              const p3 = add(p0, scale(inward, d));
              const poly = ensurePositiveWinding([p0, p1, p2, p3]);

              if (!isFreeOutside(poly)) continue;
              const tempOcc = laneLotsTemp.map((x) => x.pad);
              if (overlapsExisting(poly, tempOcc)) continue;

              const pad = offsetPoly(poly, -0.75);
              laneLotsTemp.push({
                lot: {
                  footprint: poly,
                  frontEdge: [p0, p1],
                  rotation: normalizeAngle(angleOf(laneDir)),
                  type: 'house',
                  residentialTier: 'slum',
                  wallStyle: 'timber',
                  roofColor: rng.pick(['#7a5c3d', '#6b5338', '#876846']),
                  districtId: defaultDist.id,
                  blockId: 'suburb_lane',
                },
                pad: pad.length >= 3 ? pad : poly,
                reach: alongLane + w * 0.65,
              });
            }
          }

          // Улочка появляется ТОЛЬКО если вдоль неё реально встали минимум 2 дома,
          // и обрывается ровно у последнего дома (никаких пустых «червяков» в поле!)
          if (laneLotsTemp.length >= 2) {
            const maxReach = Math.max(...laneLotsTemp.map((x) => x.reach));
            const laneEnd = add(branchOrigin, scale(laneDir, maxReach));
            const laneRoad = addDirtRoad([branchOrigin, laneEnd], laneHalfW * 2);
            if (laneRoad) {
              for (const item of laneLotsTemp) {
                subLots.push(item.lot);
                occupied.push(item.pad);
              }
            }
          }
        }
      }
    }
  }

  return { lots: subLots, suburbRoads };
}
