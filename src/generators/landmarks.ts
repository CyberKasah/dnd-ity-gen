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
import { ALL_LANDMARK_TYPES } from '../types';
import type {
  AuthoredRoomSpec,
  Bridge,
  Building,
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
import { assignDistrict, findHarborSubDistrict } from './districts';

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
  floorPattern?: Building['floorPattern'];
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
  const s = clamp(scaleF, 0.38, 1.55);
  const pt = (u: number, v: number) => toWorldUV(origin, dir, inward, u, v);
  const rect = (u0: number, v0: number, u1: number, v1: number) =>
    uvRect(origin, dir, inward, u0, v0, u1, v1);

  if (type === 'manor') {
    const style =
      forcedManorStyle ??
      rng.pick<ManorStyle>(['l_rotunda', 'courtyard_villa', 'townhouse_palace', 'twin_wing']);
    return buildManorByStyle(style, origin, dir, inward, rot, districtId, blockId, clamp(s * 1.12, 0.42, 1.6), rng);
  }

  if (type === 'temple') {
    const w = 13.4 * s;
    const d = 17.2 * s;
    const nw = 7.4 * s;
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

    // Чистая архитектура собора (без гигантских серых кубов-контрфорсов на окнах и апсиде!)
    const buttresses: Vec2[] = [];

    // Монументальные резные готические колонны-пилоны вдоль боковых нефов собора (видны и величественны!)
    const columns: Vec2[] = [
      pt(nx0 + 0.95 * s, 2.8 * s),
      pt(nx1 - 0.95 * s, 2.8 * s),
      pt(nx0 + 0.95 * s, 5.6 * s),
      pt(nx1 - 0.95 * s, 5.6 * s),
      pt(nx0 + 0.95 * s, 8.4 * s),
      pt(nx1 - 0.95 * s, 8.4 * s),
      pt(nx0 + 0.95 * s, 11.1 * s),
      pt(nx1 - 0.95 * s, 11.1 * s),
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
    const tavW = 14.2 * s;
    const d = 15.2 * s;
    const splitU = 8.0 * s;
    const kitchenEndV = 6.4 * s;
    const patioStartV = 11.6 * s;
    const washV0 = 5.6 * s;
    const washV1 = 7.6 * s;
    const washU1 = 2.8 * s;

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
            frontEdge: [pt(0.4 * s, 0.4 * s), pt(splitU - 0.2 * s, 0.4 * s)],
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
          frontEdge: [pt(0.4 * s, 0.4 * s), pt(splitU - 0.2 * s, 0.4 * s)],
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

  // === 23 ПОЛНОСТЬЮ УНИКАЛЬНЫХ ЗНАКОВЫХ ЗДАНИЯ С ИНДИВИДУАЛЬНОЙ АРХИТЕКТУРОЙ (v59) ===

  // 1-2. КОРОЛЕВСКИЙ ДВОРЕЦ и ОГРОМНОЕ ПОМЕСТЬЕ (П-образный дворец с колоннадой, башнями-контрфорсами и садом!)
  if (type === 'royal_palace' || type === 'grand_estate') {
    const isRoyal = type === 'royal_palace';
    const w = (isRoyal ? 18.6 : 17.0) * s;
    const d = (isRoyal ? 15.6 : 14.4) * s;
    const wingW = 4.8 * s;
    const bodyD = 7.6 * s;
    const footprint = ensurePositiveWinding([
      pt(0, 0.4 * s),
      pt(w, 0.4 * s),
      pt(w, d),
      pt(w - wingW, d),
      pt(w - wingW, bodyD),
      pt(wingW, bodyD),
      pt(wingW, d),
      pt(0, d),
    ]);
    const yardPoly = rect(wingW + 0.25 * s, bodyD + 0.25 * s, w - wingW - 0.25 * s, d);
    const buttresses = [pt(0, 0.4 * s), pt(w, 0.4 * s), pt(w, d), pt(0, d)];
    const columns = [
      pt(wingW + 0.9 * s, 0.25 * s),
      pt(w * 0.42, 0.25 * s),
      pt(w * 0.58, 0.25 * s),
      pt(w - wingW - 0.9 * s, 0.25 * s),
    ];
    return {
      lots: [{
        footprint,
        frontEdge: [pt(wingW, 0.4 * s), pt(w - wingW, 0.4 * s)],
        rotation: rot,
        type,
        wallStyle: 'stone',
        roofColor: isRoyal ? '#7d2424' : '#3a5470',
        districtId,
        blockId,
        isLandmark: true,
        yardPoly,
        yardKind: 'garden',
        columns,
        buttresses,
        floorPattern: isRoyal ? 'marble_mosaic' : 'checker_stone',
        authoredRooms: [
          { role: isRoyal ? 'throne' : 'council', polygon: rect(wingW, 0.4 * s, w - wingW, bodyD), floorMaterial: 'warm_tile' },
          { role: 'hall', polygon: rect(0, 0.4 * s, wingW, bodyD), floorMaterial: 'stone_tile' },
          { role: 'hall', polygon: rect(w - wingW, 0.4 * s, w, bodyD), floorMaterial: 'stone_tile' },
          { role: 'bedroom', polygon: rect(0, bodyD, wingW, d), floorMaterial: 'wood_light' },
          { role: 'living_room', polygon: rect(w - wingW, bodyD, w, d), floorMaterial: 'wood_light' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 3. ГЛАДИАТОРСКАЯ АРЕНА — ИДЕАЛЬНО КРУГЛЫЙ ОТКРЫТЫЙ КОЛИЗЕЙ (24 грани, без крыши и вытянутости! — v73)
  if (type === 'arena') {
    const diam = 16.6 * s;
    const w = diam;
    const d = diam;
    const cx = diam * 0.5;
    const cy = diam * 0.5;
    const r = diam * 0.48;
    const segs = 24;
    const outerPolyPts: Vec2[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2 - Math.PI * 0.5 + Math.PI / segs;
      outerPolyPts.push(pt(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
    }
    const footprint = ensurePositiveWinding(outerPolyPts);
    // Парадный арочный вход Колизея с широкой лестницей и колоннами со стороны фасада (v74)!
    const entA = outerPolyPts[segs - 2];
    const entB = outerPolyPts[1];
    const entStepA = pt(cx - 2.3 * s, cy - r - 0.15 * s);
    const entStepB = pt(cx + 2.3 * s, cy - r - 0.15 * s);
    return {
      lots: [{
        footprint,
        frontEdge: [entA, entB],
        stepsEdge: [entStepA, entStepB],
        columns: [
          pt(cx - 2.1 * s, cy - r - 0.25 * s),
          pt(cx + 2.1 * s, cy - r - 0.25 * s),
        ],
        rotation: rot,
        type: 'arena',
        wallStyle: 'stone',
        roofColor: '#9c6e3b',
        districtId,
        blockId,
        isLandmark: true,
        buttresses: [],
        floorPattern: 'arena_sand',
        rotundaCenter: pt(cx, cy),
        rotundaRadius: r * 0.52,
        authoredRooms: [{ role: 'rotunda', polygon: footprint, floorMaterial: 'dirt' }],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 4. КОРОЛЕВСКИЙ ТЕАТР — D-образный полукруглый амфитеатр с колонным фойе и сценой!
  if (type === 'theater') {
    const w = 14.8 * s;
    const d = 12.8 * s;
    const stageEndV = 4.6 * s;
    const cx = w * 0.5;
    const rx = w * 0.49;
    const ry = d - stageEndV;
    const arcPts: Vec2[] = [];
    const arcSegs = 8;
    for (let i = 0; i <= arcSegs; i++) {
      const a = (i / arcSegs) * Math.PI;
      arcPts.push(pt(cx + Math.cos(a) * rx, stageEndV + Math.sin(a) * ry));
    }
    const footprint = ensurePositiveWinding(
      cleanPoly([pt(0.15 * s, 0.4 * s), pt(w - 0.15 * s, 0.4 * s), ...arcPts], 0.08)
    );
    const auditoriumPoly = ensurePositiveWinding(
      cleanPoly([pt(w - 0.15 * s, stageEndV), ...arcPts, pt(0.15 * s, stageEndV)], 0.08)
    );
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0.6 * s, 0.4 * s), pt(w - 0.6 * s, 0.4 * s)],
        rotation: rot,
        type: 'theater',
        wallStyle: 'stone',
        roofColor: '#882b3b',
        districtId,
        blockId,
        isLandmark: true,
        floorPattern: 'theater_wood',
        columns: [pt(w * 0.2, 0.25 * s), pt(w * 0.4, 0.25 * s), pt(w * 0.6, 0.25 * s), pt(w * 0.8, 0.25 * s)],
        authoredRooms: [
          { role: 'hall', polygon: rect(0.15 * s, 0.4 * s, w - 0.15 * s, stageEndV), floorMaterial: 'wood_dark' },
          { role: 'sanctuary', polygon: auditoriumPoly, floorMaterial: 'wood_light' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 5. БАШНЯ МАГОВ / ГИЛЬДИЯ МАГОВ — ИДЕАЛЬНО КРУГЛАЯ КАМЕННАЯ БАШНЯ (24 грани, 0 угловатых квадратов! — v73)
  if (type === 'mages_guild') {
    const diam = 13.4 * s;
    const w = diam;
    const d = diam;
    const cx = diam * 0.5;
    const cy = diam * 0.5;
    const r = diam * 0.47;
    const segs = 24;
    const circlePts: Vec2[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2 - Math.PI * 0.5 + Math.PI / segs;
      circlePts.push(pt(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
    }
    const footprint = ensurePositiveWinding(circlePts);
    return {
      lots: [{
        footprint,
        frontEdge: [circlePts[segs - 1], circlePts[0]],
        rotation: rot,
        type: 'mages_guild',
        wallStyle: 'stone',
        roofColor: '#2e3e7a',
        districtId,
        blockId,
        isLandmark: true,
        buttresses: [],
        floorPattern: 'arcane_marble',
        rotundaCenter: pt(cx, cy),
        rotundaRadius: r * 0.62,
        authoredRooms: [{ role: 'rotunda', polygon: footprint, floorMaterial: 'stone_tile' }],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 6. АЛХИМИЧЕСКАЯ ЛАБОРАТОРИЯ
  if (type === 'alchemist_lab') {
    const w = 12.4 * s;
    const d = 10.6 * s;
    const splitU = 6.8 * s;
    const yardV = 6.4 * s;
    const footprint = ensurePositiveWinding([
      pt(0.6 * s, 0.3 * s),
      pt(splitU, 0.3 * s),
      pt(w, 0.3 * s),
      pt(w, yardV),
      pt(splitU, yardV),
      pt(splitU, d),
      pt(0.6 * s, d),
      pt(0, d - 1.2 * s),
      pt(0, 1.4 * s),
    ]);
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0.6 * s, 0.3 * s), pt(w, 0.3 * s)],
        rotation: rot,
        type: 'alchemist_lab',
        wallStyle: 'stone',
        roofColor: '#2f6356',
        districtId,
        blockId,
        isLandmark: true,
        yardPoly: rect(splitU + 0.25 * s, yardV + 0.25 * s, w, d),
        yardKind: 'garden',
        floorPattern: 'arcane_marble',
        authoredRooms: [
          {
            role: 'workshop',
            polygon: ensurePositiveWinding([
              pt(0.6 * s, 0.3 * s),
              pt(splitU, 0.3 * s),
              pt(splitU, d),
              pt(0.6 * s, d),
              pt(0, d - 1.2 * s),
              pt(0, 1.4 * s),
            ]),
            floorMaterial: 'stone_tile',
          },
          { role: 'storage', polygon: rect(splitU, 0.3 * s, w, yardV), floorMaterial: 'wood_dark' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 7. ГОРОДСКИЕ ТЕРМЫ / БАНИ
  if (type === 'bathhouse') {
    const w = 14.4 * s;
    const d = 11.4 * s;
    const colY = 0.75 * s;
    const splitU = w * 0.64;
    const splitV = colY + (d - colY) * 0.52;
    const footprint = rect(0, colY, w, d);
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0, colY), pt(w, colY)],
        rotation: rot,
        type: 'bathhouse',
        wallStyle: 'stone',
        roofColor: '#2c6f7c',
        districtId,
        blockId,
        isLandmark: true,
        floorPattern: 'bath_mosaic',
        columns: [
          pt(w * 0.14, colY - 0.18 * s),
          pt(w * 0.38, colY - 0.18 * s),
          pt(w * 0.62, colY - 0.18 * s),
          pt(w * 0.86, colY - 0.18 * s),
        ],
        authoredRooms: [
          { role: 'rotunda', polygon: rect(0, colY, splitU, d), floorMaterial: 'stone_tile' },
          { role: 'bathroom', polygon: rect(splitU, colY, w, splitV), floorMaterial: 'warm_tile' },
          { role: 'tavern_lounge', polygon: rect(splitU, splitV, w, d), floorMaterial: 'wood_light' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 8. ИГОРНЫЙ ДОМ / КАЗИНО
  if (type === 'casino') {
    const w = 13.8 * s;
    const d = 11.2 * s;
    const splitU = w * 0.62;
    const splitV = d * 0.56;
    const footprint = rect(0, 0.4 * s, w, d);
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0, 0.4 * s), pt(w, 0.4 * s)],
        rotation: rot,
        type: 'casino',
        wallStyle: 'stone',
        roofColor: '#7d1e36',
        districtId,
        blockId,
        isLandmark: true,
        floorPattern: 'casino_carpet',
        awningEdge: [pt(0.9 * s, 0.4 * s), pt(w - 0.9 * s, 0.4 * s)],
        awningColor: '#a31f34',
        columns: [pt(0.7 * s, 0.25 * s), pt(w - 0.7 * s, 0.25 * s)],
        authoredRooms: [
          { role: 'tavern_main', polygon: rect(0, 0.4 * s, splitU, d), floorMaterial: 'wood_dark' },
          { role: 'tavern_lounge', polygon: rect(splitU, 0.4 * s, w, splitV), floorMaterial: 'warm_tile' },
          { role: 'storage', polygon: rect(splitU, splitV, w, d), floorMaterial: 'stone_tile' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 9. ГИЛЬДИЯ ПРИКЛЮЧЕНЦЕВ (`fighters_guild`)
  if (type === 'fighters_guild') {
    const w = 15.2 * s;
    const d = 12.6 * s;
    const hallW = 9.2 * s;
    const armoryD = 6.8 * s;
    const footprint = ensurePositiveWinding([
      pt(0, 0.35 * s),
      pt(w, 0.35 * s),
      pt(w, armoryD),
      pt(hallW, armoryD),
      pt(hallW, d),
      pt(0, d),
    ]);
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0.4 * s, 0.35 * s), pt(hallW - 0.4 * s, 0.35 * s)],
        rotation: rot,
        type: 'fighters_guild',
        wallStyle: 'stone',
        roofColor: '#7a332a',
        districtId,
        blockId,
        isLandmark: true,
        awningEdge: [pt(0.8 * s, 0.35 * s), pt(hallW - 0.8 * s, 0.35 * s)],
        awningColor: '#9e3b2e',
        yardPoly: rect(hallW + 0.25 * s, armoryD + 0.25 * s, w, d),
        yardKind: 'patio',
        authoredRooms: [
          { role: 'tavern_main', polygon: rect(0, 0.35 * s, hallW, d * 0.68), floorMaterial: 'wood_dark' },
          { role: 'council', polygon: rect(0, d * 0.68, hallW, d), floorMaterial: 'wood_light' },
          { role: 'armory', polygon: rect(hallW, 0.35 * s, w, armoryD), floorMaterial: 'stone_tile' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 10-13. КОРОЛЕВСКИЙ БАНК, СУД, ВЕЛИКАЯ БИБЛИОТЕКА и АКАДЕМИЯ
  if (type === 'bank' || type === 'courthouse' || type === 'library' || type === 'academy') {
    const w = (type === 'academy' || type === 'library' ? 14.8 : 13.8) * s;
    const d = (type === 'academy' ? 11.2 : 10.4) * s;
    const colY = 0.78 * s;
    const footprint = rect(0, colY, w, d);
    const midU = w * 0.6;
    const midV = colY + (d - colY) * 0.54;
    const mainRole: AuthoredRoomSpec['role'] = type === 'courthouse' ? 'throne' : 'council';
    const sideRole: AuthoredRoomSpec['role'] =
      type === 'bank' ? 'armory' : type === 'library' || type === 'academy' ? 'living_room' : 'hall';
    const roofCol =
      type === 'bank' ? '#96722b' : type === 'courthouse' ? '#46546a' : type === 'library' ? '#3d6152' : '#344c73';
    const columns: Vec2[] = [];
    const colCount = type === 'bank' ? 6 : 4;
    for (let ci = 0; ci < colCount; ci++) {
      columns.push(pt(w * (0.1 + (0.8 * ci) / (colCount - 1)), colY - 0.2 * s));
    }
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0, colY), pt(w, colY)],
        rotation: rot,
        type,
        wallStyle: 'stone',
        roofColor: roofCol,
        districtId,
        blockId,
        isLandmark: true,
        columns,
        floorPattern: type === 'bank' || type === 'courthouse' ? 'checker_stone' : 'marble_mosaic',
        authoredRooms: [
          { role: mainRole, polygon: rect(0, colY, midU, d), floorMaterial: 'warm_tile' },
          { role: sideRole, polygon: rect(midU, colY, w, midV), floorMaterial: 'stone_tile' },
          { role: 'storage', polygon: rect(midU, midV, w, d), floorMaterial: 'stone_tile' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 14-16. КРЫТЫЙ БОЛЬШОЙ БАЗАР, ТОРГОВЫЙ ДОМ и АУКЦИОННЫЙ ДОМ
  if (type === 'grand_bazaar' || type === 'trading_house' || type === 'auction_house') {
    const isBazaar = type === 'grand_bazaar';
    const w = (isBazaar ? 16.0 : 13.0) * s;
    const d = (isBazaar ? 11.4 : 9.4) * s;
    const footprint = rect(0, 0.4 * s, w, d);
    const splitU = isBazaar ? w * 0.72 : w * 0.62;
    const splitV = d * 0.54;
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0, 0.4 * s), pt(w, 0.4 * s)],
        rotation: rot,
        type,
        wallStyle: isBazaar ? 'timber' : 'stone',
        roofColor: isBazaar ? '#a84b2c' : type === 'auction_house' ? '#6f3b5c' : '#446078',
        districtId,
        blockId,
        isLandmark: true,
        floorPattern: isBazaar ? 'checker_stone' : 'marble_mosaic',
        awningEdge: [pt(0.8 * s, 0.4 * s), pt(w - 0.8 * s, 0.4 * s)],
        awningColor: isBazaar ? '#b53a2f' : type === 'auction_house' ? '#7a3560' : '#2c5c85',
        columns: isBazaar ? [pt(w * 0.16, 0.25 * s), pt(w * 0.5, 0.25 * s), pt(w * 0.84, 0.25 * s)] : undefined,
        authoredRooms: [
          { role: type === 'auction_house' ? 'sanctuary' : 'shop', polygon: rect(0, 0.4 * s, splitU, d), floorMaterial: 'warm_tile' },
          { role: 'council', polygon: rect(splitU, 0.4 * s, w, splitV), floorMaterial: 'wood_light' },
          { role: 'storage', polygon: rect(splitU, splitV, w, d), floorMaterial: 'wood_dark' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 17-18. ШТАБ ГОРОДСКОЙ ГВАРДИИ и ТЮРЬМА
  if (type === 'guard_hq' || type === 'prison') {
    const isHQ = type === 'guard_hq';
    const w = (isHQ ? 14.0 : 13.2) * s;
    const bD = 7.8 * s;
    const yD = 4.0 * s;
    const totalD = bD + yD;
    const footprint = rect(0, 0.35 * s, w, bD);
    const buttresses = [pt(0, 0.35 * s), pt(w, 0.35 * s), pt(w, bD), pt(0, bD)];
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0, 0.35 * s), pt(w, 0.35 * s)],
        rotation: rot,
        type,
        wallStyle: 'stone',
        roofColor: isHQ ? '#35445c' : '#403e3c',
        districtId,
        blockId,
        isLandmark: true,
        buttresses,
        floorPattern: isHQ ? 'checker_stone' : 'prison_slate',
        yardPoly: rect(0.2 * s, bD, w - 0.2 * s, totalD),
        yardKind: 'patio',
        authoredRooms: [
          { role: isHQ ? 'council' : 'barracks', polygon: rect(0, 0.35 * s, w * 0.56, bD), floorMaterial: 'stone_tile' },
          { role: 'armory', polygon: rect(w * 0.56, 0.35 * s, w, bD * 0.52), floorMaterial: 'stone_tile' },
          { role: isHQ ? 'barracks' : 'council', polygon: rect(w * 0.56, bD * 0.52, w, bD), floorMaterial: 'wood_dark' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, totalD),
      widthUsed: w,
      depthUsed: totalD,
    };
  }

  // 19. ГОРОДСКАЯ ЛЕЧЕБНИЦА / ГОСПИТАЛЬ (палата с койками вдоль стен + операционная/аптека + карантин + аптекарский сад!)
  if (type === 'hospital') {
    const w = 14.6 * s;
    const d = 11.4 * s;
    const wardW = w * 0.58;
    const apothD = d * 0.56;
    const footprint = ensurePositiveWinding([
      pt(0, 0.35 * s),
      pt(w, 0.35 * s),
      pt(w, apothD),
      pt(wardW, apothD),
      pt(wardW, d),
      pt(0, d),
    ]);
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0, 0.35 * s), pt(wardW, 0.35 * s)],
        rotation: rot,
        type: 'hospital',
        wallStyle: 'stone',
        roofColor: '#487562',
        districtId,
        blockId,
        isLandmark: true,
        floorPattern: 'hospital_tile',
        yardPoly: rect(wardW + 0.22 * s, apothD + 0.22 * s, w, d),
        yardKind: 'garden',
        authoredRooms: [
          { role: 'barracks', polygon: rect(0, 0.35 * s, wardW, d), floorMaterial: 'stone_tile' },
          { role: 'workshop', polygon: rect(wardW, 0.35 * s, w, apothD), floorMaterial: 'warm_tile' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 20. МОНАСТЫРЬ / АББАТСТВО (П-образный клуатр с часовней, скрипторием и садом!)
  if (type === 'abbey') {
    const w = 14.8 * s;
    const d = 12.6 * s;
    const wingW = 4.2 * s;
    const chapD = 6.2 * s;
    const footprint = ensurePositiveWinding([
      pt(0, 0.35 * s),
      pt(w, 0.35 * s),
      pt(w, d),
      pt(w - wingW, d),
      pt(w - wingW, chapD),
      pt(wingW, chapD),
      pt(wingW, d),
      pt(0, d),
    ]);
    return {
      lots: [{
        footprint,
        frontEdge: [pt(wingW, 0.35 * s), pt(w - wingW, 0.35 * s)],
        rotation: rot,
        type: 'abbey',
        wallStyle: 'stone',
        roofColor: '#5c5750',
        districtId,
        blockId,
        isLandmark: true,
        yardPoly: rect(wingW + 0.25 * s, chapD + 0.25 * s, w - wingW - 0.25 * s, d),
        yardKind: 'garden',
        buttresses: [pt(0, 0.35 * s), pt(w, 0.35 * s), pt(w * 0.5, 0.2 * s)],
        authoredRooms: [
          { role: 'sanctuary', polygon: rect(wingW, 0.35 * s, w - wingW, chapD), floorMaterial: 'stone_tile' },
          { role: 'council', polygon: rect(0, 0.35 * s, wingW, d), floorMaterial: 'wood_dark' },
          { role: 'bedroom', polygon: rect(w - wingW, 0.35 * s, w, d), floorMaterial: 'wood_light' },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
    };
  }

  // 21-23. ГИЛЬДИЯ КУПЦОВ, ГИЛЬДИЯ РЕМЕСЛЕННИКОВ, ГИЛЬДИЯ ВОРОВ
  if (type === 'merchants_guild' || type === 'craftsmen_guild' || type === 'thieves_guild') {
    const w = 12.6 * s;
    const d = 10.2 * s;
    const wingW = w * 0.6;
    const wingD = d * 0.62;
    const footprint = ensurePositiveWinding([
      pt(0, 0.35 * s),
      pt(w, 0.35 * s),
      pt(w, wingD),
      pt(wingW, wingD),
      pt(wingW, d),
      pt(0, d),
    ]);
    const yardPoly = rect(wingW + 0.2 * s, wingD + 0.2 * s, w, d);
    return {
      lots: [{
        footprint,
        frontEdge: [pt(0, 0.35 * s), pt(wingW, 0.35 * s)],
        rotation: rot,
        type,
        wallStyle: type === 'thieves_guild' ? 'timber' : 'stone',
        roofColor: type === 'merchants_guild' ? '#8c642a' : type === 'craftsmen_guild' ? '#7a5436' : '#3a3844',
        districtId,
        blockId,
        isLandmark: true,
        floorPattern: type === 'merchants_guild' ? 'marble_mosaic' : undefined,
        awningEdge: type === 'merchants_guild' ? [pt(0.7 * s, 0.35 * s), pt(wingW - 0.7 * s, 0.35 * s)] : undefined,
        awningColor: type === 'merchants_guild' ? '#9e7528' : undefined,
        yardPoly,
        yardKind: type === 'craftsmen_guild' ? 'forge_yard' : 'patio',
        authoredRooms: [
          {
            role: type === 'craftsmen_guild' ? 'workshop' : type === 'thieves_guild' ? 'tavern_lounge' : 'council',
            polygon: rect(0, 0.35 * s, wingW, d),
            floorMaterial: type === 'thieves_guild' ? 'wood_dark' : 'warm_tile',
          },
          {
            role: type === 'craftsmen_guild' ? 'forge' : 'storage',
            polygon: rect(wingW, 0.35 * s, w, wingD),
            floorMaterial: 'stone_tile',
          },
        ],
      }],
      totalBoundsPoly: rect(0, 0, w, d),
      widthUsed: w,
      depthUsed: d,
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
  rng: RNG,
  bridges: Bridge[] = []
): LandmarksResult {
  const lots: BuildingLot[] = [];
  const occupiedByBlock = new Map<string, Polygon[]>();
  const en = config.enabledBuildings;
  const counts = config.landmarkCounts;
  const baseScale = clamp(config.landmarkScale, 0.72, 1.4);

  const placedCounts = Object.fromEntries(
    ALL_LANDMARK_TYPES.map((t) => [t, 0])
  ) as Record<LandmarkBuildingType, number>;
  const unplacedTypes: LandmarkBuildingType[] = [];

  const effCounts = Object.fromEntries(
    ALL_LANDMARK_TYPES.map((t) => [t, en[t] ? clamp(Math.round(counts[t] ?? 0), 0, 4) : 0])
  ) as Record<LandmarkBuildingType, number>;

  if (config.autoShuffleLandmarks) {
    for (const t of ALL_LANDMARK_TYPES) effCounts[t] = 0;
    const mapArea = config.gridWidth * config.gridHeight;
    const avgWealth =
      districts.length > 0
        ? districts.reduce((acc, d) => acc + d.wealth, 0) / districts.length
        : 0.55;
    const hasPort = sea !== null;
    const isHuge = mapArea >= 36000 || config.scale === 'huge';
    const isLarge = mapArea >= 26000 || config.scale === 'large';

    if (en.townhall) effCounts.townhall = 1;
    if (en.temple) effCounts.temple = 1;
    if (en.tavern) effCounts.tavern = isHuge ? 3 : isLarge ? 2 : 1;
    if (en.smithy) effCounts.smithy = 1;
    if (en.stables) effCounts.stables = 1;
    if (en.barracks) effCounts.barracks = 1;
    if (en.manor) effCounts.manor = isHuge ? 2 : 1;

    const rawWeightedPool: { type: LandmarkBuildingType; weight: number }[] = [
      { type: 'royal_palace', weight: isHuge && avgWealth > 0.52 ? 1.8 : isLarge ? 0.8 : 0.2 },
      { type: 'grand_estate', weight: avgWealth > 0.5 ? 1.5 : 0.6 },
      { type: 'guard_hq', weight: 1.5 },
      { type: 'prison', weight: 0.9 },
      { type: 'courthouse', weight: avgWealth > 0.45 ? 1.2 : 0.6 },
      { type: 'bank', weight: avgWealth > 0.48 || hasPort ? 1.7 : 0.7 },
      { type: 'trading_house', weight: hasPort ? 2.0 : 1.3 },
      { type: 'auction_house', weight: hasPort || avgWealth > 0.5 ? 1.2 : 0.5 },
      { type: 'grand_bazaar', weight: isLarge || hasPort ? 1.7 : 1.0 },
      { type: 'casino', weight: hasPort ? 1.4 : 0.9 },
      { type: 'arena', weight: isHuge ? 1.5 : isLarge ? 0.9 : 0.3 },
      { type: 'merchants_guild', weight: hasPort ? 1.9 : 1.4 },
      { type: 'mages_guild', weight: 1.3 },
      { type: 'fighters_guild', weight: 1.1 },
      { type: 'thieves_guild', weight: hasPort || avgWealth < 0.62 ? 1.1 : 0.6 },
      { type: 'craftsmen_guild', weight: 1.4 },
      { type: 'abbey', weight: 0.9 },
      { type: 'library', weight: avgWealth > 0.45 ? 1.3 : 0.7 },
      { type: 'academy', weight: isLarge && avgWealth > 0.5 ? 1.2 : 0.5 },
      { type: 'alchemist_lab', weight: 1.1 },
      { type: 'hospital', weight: 1.0 },
      { type: 'theater', weight: avgWealth > 0.48 ? 1.2 : 0.5 },
      { type: 'bathhouse', weight: avgWealth > 0.45 ? 1.1 : 0.5 },
    ];
    const weightedPool = rawWeightedPool.filter((item) => en[item.type]);

    const extraBudget = isHuge ? 15 : isLarge ? 10 : 6;
    const poolCopy = weightedPool.slice();
    for (let pick = 0; pick < extraBudget && poolCopy.length > 0; pick++) {
      const totalW = poolCopy.reduce((s, it) => s + it.weight, 0);
      let roll = rng.range(0, totalW);
      let chosenIdx = poolCopy.length - 1;
      for (let i = 0; i < poolCopy.length; i++) {
        roll -= poolCopy[i].weight;
        if (roll <= 0) {
          chosenIdx = i;
          break;
        }
      }
      const chosen = poolCopy.splice(chosenIdx, 1)[0];
      effCounts[chosen.type] = 1;
    }
  }

  let remainingStables = effCounts.stables;
  let remainingTaverns = effCounts.tavern;
  const totalWantedManors = effCounts.manor;
  const insideManorsWanted =
    config.manorPlacement === 'outside'
      ? 0
      : config.manorPlacement === 'inside'
        ? totalWantedManors
        : Math.ceil(totalWantedManors * 0.5);

  interface QueueReq {
    type: LandmarkBuildingType;
    prefer: 'plaza' | 'gate' | 'noble' | 'market' | 'craft' | 'any';
    attachStables?: boolean;
  }
  const queue: QueueReq[] = [];

  const pushN = (type: LandmarkBuildingType, n: number, prefer: QueueReq['prefer']) => {
    if (!en[type] || n <= 0) return;
    const clamped = clamp(Math.round(n), 0, 4);
    for (let i = 0; i < clamped; i++) {
      queue.push({ type, prefer: i === 0 ? prefer : 'any' });
    }
  };

  pushN('royal_palace', effCounts.royal_palace, 'noble');
  pushN('grand_estate', effCounts.grand_estate, 'noble');
  pushN('arena', effCounts.arena, 'gate');
  pushN('townhall', effCounts.townhall, 'plaza');
  pushN('temple', effCounts.temple, 'plaza');
  pushN('grand_bazaar', effCounts.grand_bazaar, 'market');
  pushN('academy', effCounts.academy, 'noble');
  pushN('manor', insideManorsWanted, 'noble');
  pushN('bank', effCounts.bank, 'market');
  pushN('trading_house', effCounts.trading_house, 'market');
  pushN('courthouse', effCounts.courthouse, 'plaza');
  pushN('theater', effCounts.theater, 'plaza');
  pushN('guard_hq', effCounts.guard_hq, 'gate');
  pushN('abbey', effCounts.abbey, 'any');
  pushN('hospital', effCounts.hospital, 'any');
  pushN('library', effCounts.library, 'noble');
  pushN('auction_house', effCounts.auction_house, 'market');
  pushN('casino', effCounts.casino, 'market');
  pushN('bathhouse', effCounts.bathhouse, 'noble');
  pushN('merchants_guild', effCounts.merchants_guild, 'market');
  pushN('mages_guild', effCounts.mages_guild, 'noble');
  pushN('fighters_guild', effCounts.fighters_guild, 'gate');
  pushN('craftsmen_guild', effCounts.craftsmen_guild, 'craft');
  pushN('thieves_guild', effCounts.thieves_guild, 'any');
  pushN('prison', effCounts.prison, 'gate');
  pushN('alchemist_lab', effCounts.alchemist_lab, 'craft');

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
  pushN('barracks', effCounts.barracks, 'gate');
  pushN('smithy', effCounts.smithy, 'craft');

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
        } else if (req.prefer === 'market') {
          score += distObj.type === 'market' ? 42 : distObj.wealth * 18;
        } else if (req.prefer === 'craft') {
          score += distObj.type === 'craft' ? 38 : 10;
        }
        return { blk, distObj, score };
      })
      .sort((a, b) => b.score - a.score);

    let placed = false;
    const preferredManorStyle =
      req.type === 'manor'
        ? manorStylesCycle[manorStyleCursor++ % manorStylesCycle.length]
        : undefined;

    const scalesToTry =
      req.type === 'tavern'
        ? [Math.max(baseScale, 1.05), baseScale * 0.94, 0.84, 0.78]
        : [baseScale, baseScale * 0.88, baseScale * 0.76, 0.66, 0.56, 0.48, 0.42];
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

            for (const f of [0.02, 0.14, 0.28, 0.42, 0.56, 0.70, 0.82]) {
              const d0 = len * f;
              if (d0 + 5.0 > len) continue;
              const p0 = sampleChain(chain, d0);
              const p1 = sampleChain(chain, Math.min(len, d0 + 9.0));
              if (dist(p0, p1) < 3.8) continue;

              const dir = norm(sub(p1, p0));
              // Определяем реальную внутреннюю нормаль квартала (чтобы здание ВСЕГДА росло внутрь квартала!)
              let inward = perp(dir);
              const testIn = add(lerp(p0, p1, 0.5), scale(inward, 0.65));
              if (!pointInPoly(testIn, blk.poly)) {
                inward = scale(inward, -1);
                if (!pointInPoly(add(lerp(p0, p1, 0.5), scale(inward, 0.65)), blk.poly)) continue;
              }
              const rot = normalizeAngle(angleOf(dir));
              // Сдвигаем origin на +0.32 кл. внутрь от кромки `blk.poly`, чтобы все фасадные вершины
              // гарантированно проходили `isStrictlyInside` и здание стояло РОВНО по красной линии улицы!
              const flushOrigin = add(p0, scale(inward, 0.32));

              const built = buildLandmarkTemplate(
                req.type,
                flushOrigin,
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
              if (bridges.length > 0) {
                const bCen = polyCentroid(built.totalBoundsPoly);
                const minBrDist = req.type === 'tavern' ? 16.5 : 8.5;
                const tooCloseBr = bridges.some(
                  (br) =>
                    dist(bCen, br.center) < minBrDist + br.length * 0.45 ||
                    built.totalBoundsPoly.some((vp) => dist(vp, br.center) < (req.type === 'tavern' ? 13.5 : 6.8))
                );
                if (tooCloseBr) continue;
              }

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

      const baseAngles = [
        0,
        Math.PI * 0.5,
        Math.PI,
        -Math.PI * 0.5,
        Math.PI * 0.25,
        -Math.PI * 0.25,
        Math.PI * 0.75,
        -Math.PI * 0.75,
      ];

      const p2Scales =
        req.type === 'tavern'
          ? [Math.max(baseScale, 1.0), baseScale * 0.9, 0.8]
          : [baseScale * 0.92, baseScale * 0.78, baseScale * 0.66, 0.56, 0.48, 0.41];
      for (const scaleF of p2Scales) {
        if (placed) break;
        for (const { blk, distObj } of largestBlocks) {
          if (placed) break;
          if (polyArea(blk.poly) < 28) continue;
          const occ = occupiedByBlock.get(blk.blockId) ?? [];
          const bb = polyBounds(blk.poly);
          const center0 = polyCentroid(blk.poly);

          // Вычисляем направление самого длинного ребра квартала, чтобы знаковое здание
          // идеально легло по геометрии диагонального/органического квартала!
          let bestEdgeAng = 0;
          let bestEdgeLen = 0;
          for (const [eA, eB] of polyEdges(blk.poly)) {
            const el = dist(eA, eB);
            if (el > bestEdgeLen) {
              bestEdgeLen = el;
              bestEdgeAng = angleOf(sub(eB, eA));
            }
          }
          const angles = [
            bestEdgeAng,
            bestEdgeAng + Math.PI * 0.5,
            bestEdgeAng + Math.PI,
            bestEdgeAng - Math.PI * 0.5,
            ...baseAngles,
          ];

          const testCenters: Vec2[] = [center0];
          for (const fx of [0.2, 0.35, 0.5, 0.65, 0.8]) {
            for (const fy of [0.2, 0.35, 0.5, 0.65, 0.8]) {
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
              if (bridges.length > 0) {
                const bCen = polyCentroid(built.totalBoundsPoly);
                const minBrDist = req.type === 'tavern' ? 16.5 : 8.5;
                const tooCloseBr = bridges.some(
                  (br) =>
                    dist(bCen, br.center) < minBrDist + br.length * 0.45 ||
                    built.totalBoundsPoly.some((vp) => dist(vp, br.center) < (req.type === 'tavern' ? 13.5 : 6.8))
                );
                if (tooCloseBr) continue;
              }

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
  rng: RNG,
  bridges: Bridge[] = []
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

  // Чистый внутренний контур каменной платформы порта (отступ 1.35 кл. от краёв платформы,
  // чтобы КАЖДОЕ портовое здание было со всех 4 сторон окружено ровной брусчаткой и не торчало в газон/ров!)
  const harborSafeQuay: Polygon =
    sea && sea.quayPoly.length >= 3 ? offsetPoly(sea.quayPoly, 1.05) : [];
  const wallExpandedForHarbor: Polygon =
    wallOuterPoly.length >= 3 ? offsetPoly(wallOuterPoly, -1.05) : [];
  const moatExpandedForHarbor: Polygon[] =
    moatPoly.map((mp) => {
      const ex = offsetPoly(mp.outer, -1.25);
      return ex.length >= 3 ? ex : mp.outer;
    });

  const isFreeOutside = (
    poly: Polygon,
    allowHarborQuayEdge = false,
    requireStrictlyOnQuay = false
  ): boolean => {
    const samplePts: Vec2[] = [...poly, polyCentroid(poly)];
    for (const [a, b] of polyEdges(poly)) samplePts.push(mid(a, b));

    for (const p of samplePts) {
      if (p.x < 1.8 || p.x > W - 1.8 || p.y < 1.8 || p.y > H - 1.8) return false;
      if (pointInPoly(p, wallOuterPoly)) return false;
      if (requireStrictlyOnQuay) {
        if (harborSafeQuay.length >= 3 && !pointInPoly(p, harborSafeQuay)) return false;
        if (wallExpandedForHarbor.length >= 3 && pointInPoly(p, wallExpandedForHarbor)) return false;
        if (moatExpandedForHarbor.some((mp) => pointInPoly(p, mp))) return false;
      }
      if (hitsWater(p)) return false;
      if (!allowHarborQuayEdge && sea && pointInPoly(p, sea.beachPoly)) return false;
      if (outerDefense && outerDefense.palisadeOutline.length >= 3) {
        if (pointInPoly(p, outerDefense.palisadeOutline)) return false;
      }
      for (const r of [...roads, ...suburbRoads]) {
        if (requireStrictlyOnQuay && sea && r.id.startsWith('r_port_')) {
          const rStart = r.points[0];
          const rEnd = r.points[r.points.length - 1];
          const isLongitudinal =
            rStart &&
            rEnd &&
            Math.abs(
              dot(
                norm(sub(rEnd, rStart)),
                sea.side === 'south' || sea.side === 'north' ? { x: 1, y: 0 } : { x: 0, y: 1 }
              )
            ) > 0.85 &&
            !pointInPoly(rStart, wallOuterPoly) &&
            !pointInPoly(rEnd, wallOuterPoly);
          if (isLongitudinal) continue;
        }
        const clearPad = requireStrictlyOnQuay ? 0.45 : 0.85;
        if (nearestOnPolyline(p, r.points).dist < r.width * 0.5 + clearPad) return false;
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
    // Запрещаем портовым складам и пригородным домам перекрывать мосты и предмостные съезды (v49)!
    if (bridges.length > 0) {
      for (const br of bridges) {
        const bDir: Vec2 = { x: Math.cos(br.angle), y: Math.sin(br.angle) };
        const bSide: Vec2 = { x: -bDir.y, y: bDir.x };
        const halfLen = br.length * 0.5 + 4.8;
        const halfWid = br.width * 0.5 + 2.2;
        const brZone = ensurePositiveWinding([
          add(add(br.center, scale(bDir, -halfLen)), scale(bSide, -halfWid)),
          add(add(br.center, scale(bDir, halfLen)), scale(bSide, -halfWid)),
          add(add(br.center, scale(bDir, halfLen)), scale(bSide, halfWid)),
          add(add(br.center, scale(bDir, -halfLen)), scale(bSide, halfWid)),
        ]);
        if (
          samplePts.some((sp) => pointInPoly(sp, brZone)) ||
          brZone.some((bp) => pointInPoly(bp, poly)) ||
          intersectPolys(poly, brZone).length > 0
        ) {
          return false;
        }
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

  // --- 0. СТРОГО УПОРЯДОЧЕННЫЙ ЗОНИРОВАННЫЙ ПОРТ НА КАМЕННОЙ ПЛАТФОРМЕ (v33):
  // КАЖДОЕ здание порта стоит СТРОГО ВНУТРИ каменной платформы (`requireStrictlyOnQuay = true`,
  // со всех 4 сторон окружено ровной брусчаткой!), выровнено по ровной оси набережной `alongCoast`
  // и приписано к своему подрайону ([ВФ] Верфи / [ДК] Доки / [МС] Матросская слобода)!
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
    const dryDocksList = config.hasShipyard !== false ? (sea.dryDocks ?? []) : [];

    const harborDistForPt = (pt: Vec2): string =>
      findHarborSubDistrict(pt, districts)?.id ?? harborDist.id;

    // 0а) ЗОНА ВЕРФИ: главная корабельная мастерская + склад леса/снастей строго позади каждого сухого дока!
    for (let ddIdx = 0; ddIdx < dryDocksList.length; ddIdx++) {
      const dd = dryDocksList[ddIdx];
      const swW = rng.range(8.8, 10.2);
      const swD = rng.range(5.2, 6.0);
      const wsDir = alongCoast;

      for (const backOff of [dd.length * 0.5 + 5.2, dd.length * 0.5 + 6.4, dd.length * 0.5 + 7.6]) {
        const baseCenter = add(dd.pos, scale(seaIn, backOff));
        const p0 = add(baseCenter, scale(wsDir, -swW * 0.5));
        const p1 = add(baseCenter, scale(wsDir, swW * 0.5));
        const p2 = add(p1, scale(seaIn, swD));
        const p3 = add(p0, scale(seaIn, swD));
        const poly = ensurePositiveWinding([p0, p1, p2, p3]);
        if (!isFreeOutside(poly, true, true)) continue;

        const midU = lerp(p0, p1, 0.58);
        const midBack = lerp(p3, p2, 0.58);
        const midSide = lerp(p1, p2, 0.5);
        const midDiv = lerp(midU, midBack, 0.5);

        const authoredRooms: AuthoredRoomSpec[] = [
          {
            role: 'workshop',
            polygon: ensurePositiveWinding([p0, midU, midBack, p3]),
            floorMaterial: 'wood_dark',
          },
          {
            role: 'forge',
            polygon: ensurePositiveWinding([midU, p1, midSide, midDiv]),
            floorMaterial: 'stone_tile',
          },
          {
            role: 'storage',
            polygon: ensurePositiveWinding([midDiv, midSide, p2, midBack]),
            floorMaterial: 'wood_dark',
          },
        ];

        subLots.push({
          footprint: poly,
          frontEdge: [p0, p1],
          rotation: normalizeAngle(angleOf(wsDir)),
          type: 'smithy',
          residentialTier: 'common',
          wallStyle: 'stone',
          roofColor: '#48525c',
          districtId: harborDistForPt(polyCentroid(poly)),
          blockId: 'harbor_shipwright',
          isLandmark: true,
          authoredRooms,
        });
        const pad = offsetPoly(poly, -1.1);
        occupied.push(pad.length >= 3 ? pad : poly);

        // Рядом с мастерской верфи — склад корабельного леса и снастей строго на каменной платформе!
        for (const sideSgn of [-1, 1]) {
          const stW = rng.range(6.2, 7.6);
          const stD = rng.range(4.6, 5.4);
          const stCenter = add(baseCenter, scale(wsDir, sideSgn * (swW * 0.5 + stW * 0.5 + 1.5)));
          const sp0 = add(stCenter, scale(wsDir, -stW * 0.5));
          const sp1 = add(stCenter, scale(wsDir, stW * 0.5));
          const sp2 = add(sp1, scale(seaIn, stD));
          const sp3 = add(sp0, scale(seaIn, stD));
          const spPoly = ensurePositiveWinding([sp0, sp1, sp2, sp3]);
          if (!isFreeOutside(spPoly, true, true)) continue;
          subLots.push({
            footprint: spPoly,
            frontEdge: [sp0, sp1],
            rotation: normalizeAngle(angleOf(wsDir)),
            type: config.enabledBuildings.warehouse ? 'warehouse' : 'shop',
            residentialTier: 'common',
            wallStyle: 'timber',
            roofColor: '#635342',
            districtId: harborDistForPt(polyCentroid(spPoly)),
            blockId: 'harbor_shipyard_store',
          });
          const sPad = offsetPoly(spPoly, -1.0);
          occupied.push(sPad.length >= 3 ? sPad : spPoly);
          break;
        }
        break;
      }
    }

    // 0а-бис) ГИГАНТСКАЯ ПОРТОВАЯ ТАВЕРНА МОРЯКОВ И БЕДНОТЫ (v57 — крупная, как городская или больше!):
    let placedDockTavern = false;
    if (config.enabledBuildings.tavern && sea.coastLine.length >= 10) {
      const qS = Math.floor(sea.coastLine.length * 0.14);
      const qE = Math.ceil(sea.coastLine.length * 0.86);
      const spanPts = sea.coastLine.slice(qS, qE + 1);
      const tavCands = spanPts
        .map((cp, idx) => {
          const subD = findHarborSubDistrict(add(cp, scale(seaIn, 9.5)), districts);
          return { cp, idx, prio: subD?.harborSubZone === 'sailors' ? 0 : 1 };
        })
        .sort((a, b) => a.prio - b.prio);

      for (const cand of tavCands) {
        if (placedDockTavern) break;
        const tavW = rng.range(13.8, 15.6);
        const tavD = rng.range(9.2, 10.6);
        for (const distIn of [6.2, 7.6, 9.2, 11.0]) {
          const p0 = add(cand.cp, scale(seaIn, distIn));
          const p1 = add(p0, scale(alongCoast, tavW));
          const p2 = add(p1, scale(seaIn, tavD));
          const p3 = add(p0, scale(seaIn, tavD));
          const poly = ensurePositiveWinding([p0, p1, p2, p3]);
          if (!isFreeOutside(poly, true, true)) continue;

          const uSplit = 0.62;
          const vSplit = 0.56;
          const midF = lerp(p0, p1, uSplit);
          const midB = lerp(p3, p2, uSplit);
          const midR = lerp(p1, p2, vSplit);
          const midC = lerp(midF, midB, vSplit);

          const authoredRooms: AuthoredRoomSpec[] = [
            { role: 'tavern_main', polygon: ensurePositiveWinding([p0, midF, midB, p3]), floorMaterial: 'wood_dark' },
            { role: 'tavern_lounge', polygon: ensurePositiveWinding([midF, p1, midR, midC]), floorMaterial: 'wood_light' },
            { role: 'kitchen', polygon: ensurePositiveWinding([midC, midR, p2, midB]), floorMaterial: 'warm_tile' },
          ];
          subLots.push({
            footprint: poly,
            frontEdge: [p0, p1],
            rotation: normalizeAngle(angleOf(alongCoast)),
            type: 'tavern',
            residentialTier: 'common',
            wallStyle: 'stone',
            roofColor: '#8c352a',
            districtId: harborDistForPt(polyCentroid(poly)),
            blockId: 'harbor_sailors',
            isLandmark: true,
            awningEdge: [lerp(p0, p1, 0.1), lerp(p0, p1, 0.62)],
            awningColor: '#9c2f27',
            authoredRooms,
          });
          const pad = offsetPoly(poly, -1.0);
          occupied.push(pad.length >= 3 ? pad : poly);
          placedDockTavern = true;
          break;
        }
      }
    }

    // 0б) РОВНЫЕ ПОРТОВЫЕ РЯДЫ НА КАМЕННОЙ ПЛАТФОРМЕ (строго выровнены по оси `alongCoast`,
    //     с чистым шагом и 100% на брусчатке со всех 4 сторон!)
    const qStart = Math.floor(sea.coastLine.length * 0.1);
    const qEnd = Math.ceil(sea.coastLine.length * 0.9);
    const harborSpan = sea.coastLine.slice(qStart, qEnd + 1);
    const cargoPiers = sea.piers.filter((p) => p.style === 'wood');

    let placedCustomsHouse = false;

    // Выбираем ровную базовую линию для 1-го и 2-го ряда (ровно параллельно береговой оси!)
    // 3 аккуратных ряда на каменной платформе (с 5.5-клеточным причальным променадом у воды и 2.5-кл. проездами между рядами!):
    // работает даже в узких местах прямо под рвом, чтобы Матросская слобода и Доки ВСЕГДА были живыми и плотными!
    const rowConfigs = [
      { distOptions: [6.4, 7.5, 8.8, 10.1, 11.4], isBackRow: false },
      { distOptions: [13.6, 14.9, 16.3, 17.8], isBackRow: true },
      { distOptions: [20.2, 21.7, 23.2], isBackRow: true },
    ];

    for (const rowCfg of rowConfigs) {
      let rowSeq = 0;
      for (let i = 0; i < harborSpan.length - 1; i++) {
        const coastPt = harborSpan[i];
        const nextCoastPt = harborSpan[Math.min(harborSpan.length - 1, i + 1)];
        const segTang = norm(sub(nextCoastPt, coastPt));
        // Выравниваем здания строго вдоль локальной касательной портовой улицы (как в городе — без кривого наклона!)
        const dir = dist(coastPt, nextCoastPt) > 0.5 ? segTang : alongCoast;

        // Каждые 3–4 здания оставляем чистый поперечный переулок порта (как кварталы в городе!)
        const isCornerSlot = rowSeq > 0 && rowSeq % 4 === 3;
        if (rowSeq > 0 && rowSeq % 4 === 0) {
          rowSeq++;
          continue;
        }

        const subD = findHarborSubDistrict(add(coastPt, scale(seaIn, 9.5)), districts);
        const inSailorsZone = subD?.harborSubZone === 'sailors';
        const inShipyardZone =
          subD?.harborSubZone === 'shipyard' || dryDocksList.some((dd) => dist(dd.pos, coastPt) < 16.0);
        const nearCargoPier = !inSailorsZone && cargoPiers.some((pr) => dist(pr.start, coastPt) < 14.0);

        const wantCustoms =
          !rowCfg.isBackRow && !placedCustomsHouse && nearCargoPier && !inShipyardZone && config.enabledBuildings.shop;
        const wantTavern =
          !wantCustoms && !placedDockTavern && inSailorsZone && config.enabledBuildings.tavern;
        const isWarehouse =
          !wantCustoms &&
          !wantTavern &&
          !inSailorsZone &&
          (rowCfg.isBackRow
            ? inShipyardZone && config.enabledBuildings.warehouse && rng.chance(0.45)
            : (inShipyardZone || nearCargoPier || rng.chance(0.48)));

        let w = wantCustoms
          ? rng.range(7.8, 9.0)
          : wantTavern
            ? rng.range(7.4, 8.6)
            : isWarehouse
              ? rng.range(6.8, 8.8)
              : inSailorsZone
                ? rng.range(4.6, 6.0)
                : rng.range(5.0, 6.4);
        let d = wantCustoms
          ? rng.range(4.8, 5.6)
          : wantTavern
            ? rng.range(4.8, 5.6)
            : isWarehouse
              ? rng.range(4.4, 5.4)
              : inSailorsZone
                ? rng.range(4.0, 4.8)
                : rng.range(4.2, 5.0);

        // На углу портового переулка поворачиваем здание на 90° (глубиной вдоль берега, фасадом в переулок — как в городе!)
        const turnNinety = isCornerSlot && !wantCustoms && !wantTavern && !isWarehouse;
        if (turnNinety) {
          const tmp = w;
          w = d;
          d = tmp;
        }

        let placedHere = false;
        for (const distIn of rowCfg.distOptions) {
          const p0 = add(coastPt, scale(seaIn, distIn));
          const p1 = add(p0, scale(dir, w));
          const p2 = add(p1, scale(seaIn, d));
          const p3 = add(p0, scale(seaIn, d));
          const poly = ensurePositiveWinding([p0, p1, p2, p3]);

          // ЖЕЛЕЗНОЕ ПРАВИЛО v33: здание ставится ТОЛЬКО если все 4 стороны целиком на каменной платформе!
          if (!isFreeOutside(poly, true, true)) continue;

          const bType: BuildingType = wantTavern
            ? 'tavern'
            : wantCustoms
              ? 'shop'
              : isWarehouse
                ? config.enabledBuildings.warehouse
                  ? 'warehouse'
                  : 'shop'
                : config.enabledBuildings.shop && rng.chance(rowCfg.isBackRow ? 0.28 : 0.58)
                  ? 'shop'
                  : 'house';

          // Ориентация фасада как в городе:
          // - 1-й ряд смотрит на причальный променад [p0, p1] (или в переулок [p1, p2] на углу);
          // - 2-й ряд смотрит на Портовый проспект [p3, p2] (или в переулок [p1, p2] на углу)!
          const frontEdge: Segment = turnNinety
            ? [p1, p2]
            : rowCfg.isBackRow
              ? [p3, p2]
              : [p0, p1];
          const rot = normalizeAngle(angleOf(sub(frontEdge[1], frontEdge[0])));

          const dId = harborDistForPt(polyCentroid(poly));
          subLots.push({
            footprint: poly,
            frontEdge,
            rotation: rot,
            type: bType,
            residentialTier: wantCustoms || bType === 'tavern' ? 'merchant' : rowCfg.isBackRow ? 'common' : 'common',
            wallStyle: wantCustoms || isWarehouse || bType === 'tavern' ? 'stone' : 'timber',
            roofColor:
              bType === 'tavern'
                ? '#8c3b2e'
                : wantCustoms
                  ? '#485a70'
                  : isWarehouse
                    ? '#4f5d6b'
                    : rng.pick(['#85583a', '#785038', '#685948']),
            districtId: dId,
            blockId: rowCfg.isBackRow
              ? inShipyardZone
                ? 'harbor_shipyard_homes'
                : 'harbor_sailors'
              : isWarehouse
                ? 'harbor_warehouses'
                : 'harbor_docks',
            isLandmark: bType === 'tavern' || wantCustoms,
            awningEdge:
              bType === 'shop' || bType === 'tavern'
                ? [lerp(frontEdge[0], frontEdge[1], 0.14), lerp(frontEdge[0], frontEdge[1], 0.86)]
                : undefined,
            awningColor:
              bType === 'tavern'
                ? '#9c352d'
                : wantCustoms
                  ? '#2f5d7c'
                  : rng.pick(['#2d5b7a', '#8c5a2b', '#4d7042', '#8f3b32']),
          });

          const pad = offsetPoly(poly, -0.82);
          occupied.push(pad.length >= 3 ? pad : poly);
          if (wantTavern) placedDockTavern = true;
          if (wantCustoms) placedCustomsHouse = true;
          rowSeq++;
          placedHere = true;
          break;
        }
        if (placedHere) i += 1;
      }
    }

    // ГАРАНТИРОВАННОЕ ЗАПОЛНЕНИЕ МАТРОССКОЙ СЛОБОДЫ (v37):
    // Если в подрайоне `[МС] Матросская слобода` оказалось меньше 5 зданий (например, из-за изгиба рва),
    // точечно дозаполняем её уютными домиками моряков, лавками снастей и Таверной моряков прямо внутри `zonePolys`!
    const sailorsDist = districts.find((d) => d.type === 'harbor' && d.harborSubZone === 'sailors');
    if (sailorsDist && sailorsDist.zonePolys && sailorsDist.zonePolys.length > 0) {
      let sailorsCount = subLots.filter((l) => l.districtId === sailorsDist.id).length;
      for (const zp of sailorsDist.zonePolys) {
        if (sailorsCount >= 7) break;
        const zb = polyBounds(zp);
        const stepX = 6.2;
        const stepY = 5.6;
        for (let y = zb.minY + 1.8; y <= zb.maxY - 5.2 && sailorsCount < 7; y += stepY) {
          for (let x = zb.minX + 1.8; x <= zb.maxX - 5.2 && sailorsCount < 7; x += stepX) {
            const wantTav = !placedDockTavern && config.enabledBuildings.tavern;
            const bw = wantTav ? 7.2 : rng.range(4.6, 5.8);
            const bd = wantTav ? 4.8 : rng.range(3.9, 4.7);
            const p0: Vec2 = { x, y };
            const p1 = add(p0, scale(alongCoast, bw));
            const p2 = add(p1, scale(seaIn, bd));
            const p3 = add(p0, scale(seaIn, bd));
            const poly = ensurePositiveWinding([p0, p1, p2, p3]);
            const pc = polyCentroid(poly);
            if (!pointInPoly(pc, zp)) continue;
            if (nearestOnPolyline(pc, sea.coastLine).dist < 5.2 + bd * 0.5) continue;
            if (!isFreeOutside(poly, true, true)) continue;

            const isShop = !wantTav && config.enabledBuildings.shop && rng.chance(0.35);
            const bType: BuildingType = wantTav ? 'tavern' : isShop ? 'shop' : 'house';
            subLots.push({
              footprint: poly,
              frontEdge: [p0, p1],
              rotation: normalizeAngle(angleOf(alongCoast)),
              type: bType,
              residentialTier: wantTav ? 'merchant' : rng.chance(0.6) ? 'common' : 'slum',
              wallStyle: wantTav || rng.chance(0.25) ? 'stone' : 'timber',
              roofColor: wantTav ? '#8c3b2e' : rng.pick(['#7a5438', '#6b4d35', '#876242', '#5c5852']),
              districtId: sailorsDist.id,
              blockId: 'harbor_sailors',
              isLandmark: wantTav,
              awningEdge:
                wantTav || isShop ? [lerp(p0, p1, 0.16), lerp(p0, p1, 0.84)] : undefined,
              awningColor: wantTav
                ? '#9c352d'
                : isShop
                  ? rng.pick(['#2d5b7a', '#8c5a2b', '#4d7042'])
                  : undefined,
            });
            const pad = offsetPoly(poly, -0.8);
            occupied.push(pad.length >= 3 ? pad : poly);
            if (wantTav) placedDockTavern = true;
            sailorsCount++;
          }
        }
      }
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

          // Прокладываем пригородную дорогу плавно от главного тракта мимо домов слободы
          // дальше в поля до края карты (убирает тупиковые «сосиски» у ворот!)
          if (laneLotsTemp.length >= 2) {
            const maxReach = Math.max(...laneLotsTemp.map((x) => x.reach));
            const lastHousePt = add(branchOrigin, scale(laneDir, maxReach));

            const outDir = norm(add(scale(laneDir, 0.82), scale(roadDir, 0.57)));
            const trackPts: Vec2[] = [branchOrigin, lastHousePt];
            let curPt = lastHousePt;
            let hitBorder = false;
            for (let stepIdx = 0; stepIdx < 48; stepIdx++) {
              const wobble = scale(perp(outDir), Math.sin(stepIdx * 0.45 + side) * 0.55);
              const nxt = add(add(curPt, scale(outDir, 3.2)), wobble);
              if (hitsWater(nxt) || pointInPoly(nxt, wallOuterPoly)) break;
              trackPts.push(nxt);
              curPt = nxt;
              if (nxt.x <= 0.5 || nxt.x >= W - 0.5 || nxt.y <= 0.5 || nxt.y >= H - 0.5) {
                hitBorder = true;
                break;
              }
            }

            const finalTrack = hitBorder ? trackPts : [branchOrigin, lastHousePt];
            const laneW = hitBorder ? 1.75 : 1.45;
            const laneRoad = addDirtRoad(finalTrack, laneW);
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
