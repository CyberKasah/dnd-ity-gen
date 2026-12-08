export interface Vec2 {
  x: number;
  y: number;
}

export type Segment = [Vec2, Vec2];
export type Polygon = Vec2[];

export interface PolygonWithHoles {
  outer: Polygon;
  holes: Polygon[];
}

export type CityShape =
  | 'organic'
  | 'oval'
  | 'hexagon'
  | 'octagon'
  | 'pentagon'
  | 'triangle'
  | 'rectangle';

export type CityLayout =
  | 'mfcg_wards'
  | 'organic'
  | 'grid'
  | 'radial'
  | 'linear'
  | 'chaotic'
  | 'voronoi'
  | 'desire_paths'
  | 'village_bl';

export type BuildingMode = 'frontage' | 'chaotic' | 'dense_row';
export type RoofMode = 'interiors_all' | 'landmarks_open' | 'roofs_all';
export type ManorPlacement = 'inside' | 'outside' | 'both';
export type ManorStyle = 'l_rotunda' | 'courtyard_villa' | 'townhouse_palace' | 'twin_wing';
export type ChurchRoofStyle = 'cruciform_dome' | 'basilica_spire' | 'chapel_belltower';
export type CitadelShape =
  | 'mix'
  | 'rectangle'
  | 'elongated'
  | 'l_shape'
  | 'pentagon'
  | 'hexagon'
  | 'organic';

export type CitadelEra =
  | 'mix'
  | 'romanesque'
  | 'medieval'
  | 'gothic'
  | 'late_medieval';

export type CitadelWallMode = 'auto' | 'walled' | 'unwalled';

export type ResidentialTier = 'slum' | 'common' | 'merchant' | 'noble';
export type CityScale = 'village' | 'small' | 'large' | 'huge';
export type WallType = 'none' | 'palisade' | 'stone' | 'bastion';
export type InnerWallType = 'none' | 'palisade' | 'stone' | 'bastion';
export type MoatType = 'none' | 'water' | 'dry';
export type OuterDefenseType =
  | 'none'
  | 'outer_palisade'
  | 'outer_stone'
  | 'earthwork_stakes'
  | 'ravelins';
export type OuterTowerShape = 'wood' | 'round' | 'square' | 'none';
export type RiverMode = 'none' | 'through' | 'edge';
export type RiverStyle = 'meander' | 'braided' | 'anastomosing' | 'delta' | 'canal';
export type SeaSide = 'none' | 'south' | 'north' | 'west' | 'east';
export type TowerShape = 'round' | 'square' | 'mix';
export type PlazaShape = 'circle' | 'trapezoid' | 'polygon' | 'mix';
export type DistrictType =
  | 'noble'
  | 'market'
  | 'craft'
  | 'residential'
  | 'slums'
  | 'military'
  | 'harbor';
export type LocationCategory = 'popular' | 'common' | 'hidden' | 'residential';

export type BuildingType =
  | 'house'
  | 'tavern'
  | 'shop'
  | 'barracks'
  | 'warehouse'
  | 'townhall'
  | 'smithy'
  | 'stables'
  | 'temple'
  | 'manor'
  | 'castle';

export type LandmarkBuildingType =
  | 'townhall'
  | 'temple'
  | 'tavern'
  | 'stables'
  | 'smithy'
  | 'barracks'
  | 'manor';

export type RoomRole =
  | 'hall'
  | 'living_room'
  | 'corridor'
  | 'bedroom'
  | 'kitchen'
  | 'bathroom'
  | 'workshop'
  | 'storage'
  | 'tavern_main'
  | 'tavern_lounge'
  | 'shop'
  | 'barracks'
  | 'council'
  | 'forge'
  | 'stall_bay'
  | 'throne'
  | 'armory'
  | 'sanctuary'
  | 'vestry'
  | 'rotunda'
  | 'washroom';

export type FloorMaterial = 'wood_light' | 'wood_dark' | 'stone_tile' | 'warm_tile' | 'dirt';

export interface HeightMapData {
  cols: number;
  rows: number;
  cellSize: number;
  values: number[];
  hillCenter: Vec2;
}

export interface LandmarkCountsConfig {
  townhall: number;
  temple: number;
  tavern: number;
  stables: number;
  smithy: number;
  barracks: number;
  manor: number;
}

export interface AuthoredRoomSpec {
  role: RoomRole;
  polygon: Polygon;
  floorMaterial: FloorMaterial;
}

export interface CityConfig {
  seed: number;
  scale: CityScale;
  cityShape: CityShape;
  layout: CityLayout;
  gridWidth: number;
  gridHeight: number;
  pxPerCell: number;

  hillStrength: number;
  showContours: boolean;

  hasWalls: boolean;
  wallType: WallType;
  moatType: MoatType;
  moatSmoothness: number;
  hasInnerWall: boolean;
  innerWallType: InnerWallType;
  innerWallTowerShape: TowerShape;
  outerDefense: OuterDefenseType;
  outerDefenseTowerShape: OuterTowerShape;
  wallMargin: number;
  wallThickness: number;
  wallJitter: number;
  moatWidth: number;
  towerCount: number;
  towerShape: TowerShape;
  towerRadius: number;
  gateCount: number;

  hasCitadel: boolean;
  citadelCount: number;
  citadelShape: CitadelShape;
  citadelEra: CitadelEra;
  citadelWalls: CitadelWallMode;
  citadelScale: number;

  seaSide: SeaSide;
  pierCount: number;
  hasLighthouse: boolean;
  hasShipyard: boolean;
  riverMode: RiverMode;
  riverStyle: RiverStyle;
  riverWidth: number;
  riverBends: number;
  riverCurviness: number;
  riverSplits: number;
  riverTributaries: number;
  riverAngle: number;
  riverSeedOffset?: number;
  maxBridges: number;
  extraRiverBridges: number;
  portBridgesEnabled: boolean;
  portBridgeStyle: 'stone' | 'wood';
  hasFields: boolean;
  fieldDensity: number;

  plazaCount: number;
  plazaShape: PlazaShape;
  plazaScale: number;
  hasRingRoad: boolean;
  roadCurviness: number;
  roadSmoothing: number;
  mainRoadWidth: number;
  streetWidth: number;
  alleyWidth: number;
  streetDensity: number;
  alleyDensity: number;

  buildingMode: BuildingMode;
  roofMode: RoofMode;
  manorPlacement: ManorPlacement;
  landmarkScale: number;
  buildingDensity: number;
  rotatedHouseRatio: number;
  minHouseSize: number;
  maxHouseSize: number;
  buildingGap: number;
  lShapeChance: number;
  courtyardFences: boolean;
  urbanizedPaving: boolean;
  enabledBuildings: Record<BuildingType, boolean>;
  landmarkCounts: LandmarkCountsConfig;

  roomSplitDetail: number;
  extraDoorChance: number;
  furnitureDensity: number;
  streetPropsDensity: number;
  greeneryDensity: number;

  shadowIntensity: number;
  cobbleDetail: number;
  showGrid: boolean;
  gridOpacity: number;
  riversOnlyMode: boolean;
  streetsOnlyMode: boolean;
  showDistricts: boolean;
}

export const DEFAULT_ENABLED_BUILDINGS: Record<BuildingType, boolean> = {
  house: true,
  tavern: true,
  shop: true,
  smithy: true,
  stables: true,
  townhall: true,
  temple: true,
  barracks: true,
  warehouse: true,
  manor: true,
  castle: true,
};

export const DEFAULT_LANDMARK_COUNTS: LandmarkCountsConfig = {
  townhall: 1,
  temple: 1,
  tavern: 2,
  stables: 1,
  smithy: 1,
  barracks: 1,
  manor: 1,
};

export const DEFAULT_CONFIG: CityConfig = {
  seed: 42107,
  scale: 'large',
  cityShape: 'organic',
  layout: 'mfcg_wards',
  gridWidth: 220,
  gridHeight: 150,
  pxPerCell: 48,

  hillStrength: 0.58,
  showContours: true,

  hasWalls: true,
  wallType: 'stone',
  moatType: 'water',
  moatSmoothness: 0.85,
  hasInnerWall: false,
  innerWallType: 'none',
  innerWallTowerShape: 'mix',
  outerDefense: 'none',
  outerDefenseTowerShape: 'wood',
  wallMargin: 19,
  wallThickness: 2.2,
  wallJitter: 0.3,
  moatWidth: 4.4,
  towerCount: 10,
  towerShape: 'mix',
  towerRadius: 2.5,
  gateCount: 4,

  hasCitadel: true,
  citadelCount: 1,
  citadelShape: 'mix',
  citadelEra: 'mix',
  citadelWalls: 'auto',
  citadelScale: 1.0,

  seaSide: 'none',
  pierCount: 3,
  hasLighthouse: true,
  hasShipyard: true,
  riverMode: 'through',
  riverStyle: 'meander',
  riverWidth: 7.6,
  riverBends: 2,
  riverCurviness: 0.55,
  riverSplits: 0,
  riverTributaries: 1,
  riverAngle: 0,
  maxBridges: 4,
  extraRiverBridges: 0,
  portBridgesEnabled: true,
  portBridgeStyle: 'stone',
  hasFields: true,
  fieldDensity: 0.78,

  plazaCount: 2,
  plazaShape: 'mix',
  plazaScale: 0.88,
  hasRingRoad: false,
  roadCurviness: 0.36,
  roadSmoothing: 0.72,
  mainRoadWidth: 2.4,
  streetWidth: 1.7,
  alleyWidth: 1.0,
  streetDensity: 0.55,
  alleyDensity: 0.35,

  buildingMode: 'frontage',
  roofMode: 'interiors_all',
  manorPlacement: 'inside',
  landmarkScale: 1.05,
  buildingDensity: 0.9,
  rotatedHouseRatio: 0.32,
  minHouseSize: 5.5,
  maxHouseSize: 10.5,
  buildingGap: 0.75,
  lShapeChance: 0.35,
  courtyardFences: true,
  urbanizedPaving: false,
  enabledBuildings: { ...DEFAULT_ENABLED_BUILDINGS },
  landmarkCounts: { ...DEFAULT_LANDMARK_COUNTS },

  roomSplitDetail: 0.58,
  extraDoorChance: 0.35,
  furnitureDensity: 0.9,
  streetPropsDensity: 0.82,
  greeneryDensity: 0.86,

  shadowIntensity: 0.75,
  cobbleDetail: 0.9,
  showGrid: true,
  gridOpacity: 0.16,
  riversOnlyMode: false,
  streetsOnlyMode: false,
  showDistricts: false,
};

export interface Tower {
  center: Vec2;
  radius: number;
  shape: 'round' | 'square';
  angle: number;
  isGatehouse: boolean;
}

export interface Bastion {
  center: Vec2;
  polygon: Polygon;
  innerPoly: Polygon;
  angle: number;
  glacisPoly?: Polygon;
  ditchOuterPoly?: Polygon;
  bridge?: Bridge;
}

export interface Gate {
  pos: Vec2;
  normal: Vec2;
  angle: number;
  width: number;
  leftTower: Tower;
  rightTower: Tower;
}

export interface InnerWallData {
  wallType: InnerWallType;
  towerShape: TowerShape;
  outline: Polygon;
  innerPoly: Polygon;
  outerPoly: Polygon;
  thickness: number;
  towers: Tower[];
  bastions: Bastion[];
  gates: Gate[];
}

export interface OuterDefenseData {
  type: OuterDefenseType;
  towerShape: OuterTowerShape;
  palisadeOutline: Polygon;
  watchtowers: Tower[];
  ravelins: Bastion[];
  gateGaps: { pos: Vec2; width: number }[];
}

export interface Bridge {
  center: Vec2;
  angle: number;
  length: number;
  width: number;
  style: 'stone' | 'wood';
  polygon: Polygon;
}

export interface Pier {
  start: Vec2;
  end: Vec2;
  width: number;
  angle: number;
  style: 'wood' | 'stone';
  polygon: Polygon;
  bollards: Vec2[];
}

export interface Ship {
  pos: Vec2;
  angle: number;
  length: number;
  width: number;
  kind: 'galley' | 'cog' | 'boat';
  sailColor: string;
}

export interface ShipyardSlot {
  pos: Vec2;
  angle: number;
  length: number;
  width: number;
}

export interface DryDockSlot {
  id?: string;
  code?: string;
  title?: string;
  shipName?: string;
  stage?: string;
  districtId?: string;
  pos: Vec2;
  angle: number;
  length: number;
  width: number;
  basinPoly: Polygon;
  wallPoly: Polygon;
  hasHull: boolean;
}

export interface BoardwalkSegment {
  polygon: Polygon;
  angle: number;
  stairsEdge?: Segment;
}

export interface SeaData {
  side: SeaSide;
  waterPoly: Polygon;
  beachPoly: Polygon;
  quayPoly: Polygon;
  harborZonePoly: Polygon;
  coastLine: Vec2[];
  piers: Pier[];
  ships: Ship[];
  shipyardSlots: ShipyardSlot[];
  dryDocks?: DryDockSlot[];
  boardwalks?: BoardwalkSegment[];
  craneSpots: { pos: Vec2; angle: number }[];
  harborBeacons: Tower[];
}

export interface RiverRock {
  pos: Vec2;
  rx: number;
  ry: number;
  angle: number;
  flowAngle: number;
  inWater: boolean;
}

export interface RiverBranch {
  centerline: Vec2[];
  widths: number[];
  waterPoly: Polygon;
  bankPoly: Polygon;
}

export interface WaterfallSpec {
  pos: Vec2;
  flowDir: Vec2;
  width: number;
  dropLen: number;
  poolCenter: Vec2;
  poolRadius: number;
}

export interface RiverRapidSpec {
  pos: Vec2;
  flowDir: Vec2;
  width: number;
}

export interface CliffLedgeSpec {
  points: Vec2[];
  downSide: 1 | -1;
  height: number;
  closed?: boolean;
}

export interface RiverDepthField {
  cols: number;
  rows: number;
  cellSize: number;
  /** > 0 = глубина воды, <= 0 = расстояние до суши */
  depth: Float32Array;
  /** 0..1 маска локальных песчаных пляжей и отмелей */
  sandMask: Float32Array;
  /** 0..1 маска просвечивающих под водой песчаных отмелей (shoals) */
  shoalMask: Float32Array;
}

export interface RiverData {
  mode: RiverMode;
  branches: RiverBranch[];
  waterPolys: Polygon[];
  bankPolys: Polygon[];
  islandPolys: Polygon[];
  sandbars: Polygon[];
  midstreamBars?: Polygon[];
  oxbowPolys?: Polygon[];
  oxbowBanks?: Polygon[];
  cutbanks?: Vec2[][];
  waterfalls?: WaterfallSpec[];
  rapids?: RiverRapidSpec[];
  cliffs?: CliffLedgeSpec[];
  depthField?: RiverDepthField;
  midWaterPolys?: Polygon[];
  deepWaterPolys?: Polygon[];
  rocks: RiverRock[];
  embankmentPolys: Polygon[];
  watergates: { pos: Vec2; angle: number; width: number }[];
  moatFeederPolys: Polygon[];
}

export interface FarmField {
  id: string;
  polygon: Polygon;
  crop: 'wheat' | 'plowed' | 'pasture' | 'orchard';
  furrowAngle: number;
  fenceEdges: Segment[];
}

export interface CitadelWing {
  footprint: Polygon;
  frontEdge: Segment;
  role: 'great_hall' | 'barracks' | 'kitchen';
  authoredRooms?: AuthoredRoomSpec[];
}

export interface CitadelData {
  id: string;
  isPrimary: boolean;
  shape: CitadelShape;
  era?: Exclude<CitadelEra, 'mix'>;
  hasWalls?: boolean;
  center: Vec2;
  wallOutline: Polygon;
  innerPoly: Polygon;
  outerPoly: Polygon;
  towers: Tower[];
  gate: Gate;
  keepFootprint: Polygon;
  keepFrontEdge: Segment;
  keepRotation: number;
  keepRooms: AuthoredRoomSpec[];
  wings: CitadelWing[];
}

export interface Plaza {
  id: string;
  center: Vec2;
  radius: number;
  shape: 'circle' | 'trapezoid' | 'polygon';
  polygon: Polygon;
  centerpiece: 'fountain' | 'well' | 'statue' | 'market' | 'none';
  isMainCivic?: boolean;
}

export interface RoadNode {
  id: string;
  pos: Vec2;
  kind: 'gate' | 'plaza' | 'junction';
  radius: number;
}

export interface Road {
  id: string;
  tier: 'main' | 'street' | 'alley' | 'dirt';
  width: number;
  points: Vec2[];
  polygon: Polygon;
  fromNodeId: string;
  toNodeId: string;
}

export interface District {
  id: string;
  code: string;
  name: string;
  type: DistrictType;
  harborSubZone?: 'shipyard' | 'docks' | 'sailors';
  wealth: number;
  center: Vec2;
  color: string;
  strokeColor: string;
  description: string;
  blockIds: string[];
  buildingIds: string[];
  zonePolys?: Polygon[];
}

export interface CityBlock {
  id: string;
  districtId: string;
  polygon: Polygon;
  courtyardPoly: Polygon;
  paths: Segment[];
  fences: Segment[];
  gardenBeds: Polygon[];
}

export interface Door {
  a: Vec2;
  b: Vec2;
  isEntrance: boolean;
}

export interface WindowOpening {
  a: Vec2;
  b: Vec2;
}

export type PropKind =
  | 'bed'
  | 'table'
  | 'round_table'
  | 'rug'
  | 'counter'
  | 'barrel'
  | 'crate'
  | 'hearth'
  | 'bookshelf'
  | 'bench'
  | 'cart'
  | 'well'
  | 'fountain'
  | 'statue'
  | 'tree'
  | 'bush'
  | 'hedge'
  | 'lamp'
  | 'stall'
  | 'throne'
  | 'altar'
  | 'anvil'
  | 'hay'
  | 'weapon_rack'
  | 'water_trough'
  | 'coal_pile'
  | 'hitching_post'
  | 'pew'
  | 'flowerbed'
  | 'feast_table'
  | 'prep_table'
  | 'handcart'
  | 'boulder'
  | 'bathtub'
  | 'outhouse'
  | 'workbench'
  | 'chest'
  | 'wardrobe'
  | 'crane'
  | 'shipyard_hull'
  | 'timber_pile';

export interface PropItem {
  kind: PropKind;
  pos: Vec2;
  w: number;
  h: number;
  angle: number;
  color?: string;
}

export interface Room {
  id: string;
  role: RoomRole;
  polygon: Polygon;
  center: Vec2;
  floorMaterial: FloorMaterial;
  props: PropItem[];
}

export interface Floor {
  level: number;
  rooms: Room[];
  outerWalls: Segment[];
  innerWalls: Segment[];
  doors: Door[];
  windows: WindowOpening[];
}

export interface LocationMeta {
  category: LocationCategory;
  code: string;
  title: string;
  districtId: string;
}

export interface Building {
  id: string;
  type: BuildingType;
  residentialTier?: ResidentialTier;
  footprint: Polygon;
  frontEdge: Segment;
  rotation: number;
  wallStyle: 'stone' | 'timber';
  roofColor?: string;
  churchRoofStyle?: ChurchRoofStyle;
  manorStyle?: ManorStyle;
  castleEra?: Exclude<CitadelEra, 'mix'>;
  isLighthouse?: boolean;
  lighthouseBeamAngle?: number;
  rotundaCenter?: Vec2;
  rotundaRadius?: number;
  districtId: string;
  location: LocationMeta;
  floors: Floor[];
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

export interface CityData {
  config: CityConfig;
  heightMap: HeightMapData;
  wallOutline: Polygon;
  wallInnerPoly: Polygon;
  wallOuterPoly: Polygon;
  towers: Tower[];
  bastions: Bastion[];
  gates: Gate[];
  moatPoly: PolygonWithHoles[];
  moatBridges: Bridge[];
  unifiedWater: PolygonWithHoles[];
  unifiedWaterBanks: PolygonWithHoles[];
  innerWall: InnerWallData | null;
  outerDefense: OuterDefenseData | null;
  sea: SeaData | null;
  river: RiverData | null;
  riverBridges: Bridge[];
  portBridges?: Bridge[];
  citadel: CitadelData | null;
  citadels: CitadelData[];
  fields: FarmField[];
  plazas: Plaza[];
  roadNodes: RoadNode[];
  roads: Road[];
  suburbRoads: Road[];
  pavedSurface: PolygonWithHoles[];
  alleyPaving?: PolygonWithHoles[];
  districts: District[];
  blocks: CityBlock[];
  buildings: Building[];
  streetProps: PropItem[];
  isVillageStyle?: boolean;
  importedSourceName?: string;
}
