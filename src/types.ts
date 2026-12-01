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

export type CityLayout = 'chaotic' | 'organic' | 'radial' | 'linear' | 'grid';
export type BuildingMode = 'frontage' | 'chaotic' | 'dense_row';
export type CityScale = 'village' | 'small' | 'large' | 'huge';
export type WallType = 'none' | 'palisade' | 'stone' | 'bastion';
export type MoatType = 'none' | 'water' | 'dry';
export type RiverMode = 'none' | 'meander' | 'island' | 'confluence' | 'edge';
export type TowerShape = 'round' | 'square' | 'mix';
export type PlazaShape = 'circle' | 'trapezoid' | 'polygon' | 'mix';
export type DistrictType = 'noble' | 'market' | 'craft' | 'residential' | 'slums' | 'military';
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

export type RoomRole =
  | 'hall'
  | 'corridor'
  | 'bedroom'
  | 'kitchen'
  | 'storage'
  | 'tavern_main'
  | 'shop'
  | 'barracks'
  | 'council'
  | 'forge'
  | 'stall_bay'
  | 'throne'
  | 'armory'
  | 'sanctuary';

export type FloorMaterial = 'wood_light' | 'wood_dark' | 'stone_tile' | 'warm_tile' | 'dirt';

export interface CityConfig {
  // Карта, форма, масштаб и планировка
  seed: number;
  scale: CityScale;
  cityShape: CityShape;
  layout: CityLayout;
  gridWidth: number;
  gridHeight: number;
  pxPerCell: number;

  // Укрепления, стены и ров
  hasWalls: boolean;
  wallType: WallType;
  moatType: MoatType;
  wallMargin: number;
  wallThickness: number;
  wallJitter: number;
  moatWidth: number;
  towerCount: number;
  towerShape: TowerShape;
  towerRadius: number;
  gateCount: number;
  hasCitadel: boolean;
  citadelScale: number;

  // Река и поля
  riverMode: RiverMode;
  riverWidth: number;
  riverCurviness: number;
  maxBridges: number;
  hasFields: boolean;
  fieldDensity: number;

  // Площади и настройки улиц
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

  // Застройка и выбор зданий
  buildingMode: BuildingMode;
  buildingDensity: number;
  rotatedHouseRatio: number;
  minHouseSize: number;
  maxHouseSize: number;
  buildingGap: number;
  lShapeChance: number;
  courtyardFences: boolean;
  enabledBuildings: Record<BuildingType, boolean>;

  // Интерьеры, декор и зелень
  roomSplitDetail: number;
  extraDoorChance: number;
  furnitureDensity: number;
  streetPropsDensity: number;
  greeneryDensity: number;

  // Визуал, районы и TTS
  shadowIntensity: number;
  cobbleDetail: number;
  showGrid: boolean;
  gridOpacity: number;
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

export const DEFAULT_CONFIG: CityConfig = {
  seed: 42107,
  scale: 'large',
  cityShape: 'organic',
  layout: 'organic',
  gridWidth: 145,
  gridHeight: 90,
  pxPerCell: 64,

  hasWalls: true,
  wallType: 'stone',
  moatType: 'water',
  wallMargin: 11,
  wallThickness: 2.0,
  wallJitter: 0.35,
  moatWidth: 3.4,
  towerCount: 10,
  towerShape: 'mix',
  towerRadius: 2.2,
  gateCount: 4,
  hasCitadel: true,
  citadelScale: 0.9,

  riverMode: 'island',
  riverWidth: 5.4,
  riverCurviness: 0.65,
  maxBridges: 4,
  hasFields: true,
  fieldDensity: 0.78,

  plazaCount: 2,
  plazaShape: 'mix',
  plazaScale: 0.85,
  hasRingRoad: true,
  roadCurviness: 0.42,
  roadSmoothing: 0.72,
  mainRoadWidth: 3.2,
  streetWidth: 2.0,
  alleyWidth: 1.3,
  streetDensity: 0.58,
  alleyDensity: 0.38,

  buildingMode: 'frontage',
  buildingDensity: 0.9,
  rotatedHouseRatio: 0.35,
  minHouseSize: 5.0,
  maxHouseSize: 10.0,
  buildingGap: 0.75,
  lShapeChance: 0.32,
  courtyardFences: true,
  enabledBuildings: { ...DEFAULT_ENABLED_BUILDINGS },

  roomSplitDetail: 0.58,
  extraDoorChance: 0.35,
  furnitureDensity: 0.85,
  streetPropsDensity: 0.75,
  greeneryDensity: 0.82,

  shadowIntensity: 0.72,
  cobbleDetail: 0.85,
  showGrid: true,
  gridOpacity: 0.2,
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
}

export interface Gate {
  pos: Vec2;
  normal: Vec2;
  angle: number;
  width: number;
  leftTower: Tower;
  rightTower: Tower;
}

export interface Bridge {
  center: Vec2;
  angle: number;
  length: number;
  width: number;
  style: 'stone' | 'wood';
  polygon: Polygon;
}

export interface RiverBranch {
  centerline: Vec2[];
  widths: number[];
  waterPoly: Polygon;
  bankPoly: Polygon;
}

export interface RiverData {
  mode: RiverMode;
  branches: RiverBranch[];
  waterPolys: Polygon[];
  bankPolys: Polygon[];
  islandPolys: Polygon[];
  sandbars: Polygon[];
  embankmentPolys: Polygon[];
  watergates: { pos: Vec2; angle: number; width: number }[];
}

export interface FarmField {
  id: string;
  polygon: Polygon;
  crop: 'wheat' | 'plowed' | 'pasture' | 'orchard';
  furrowAngle: number;
  fenceEdges: Segment[];
}

export interface CitadelData {
  center: Vec2;
  wallOutline: Polygon;
  innerPoly: Polygon;
  outerPoly: Polygon;
  towers: Tower[];
  gate: Gate;
  keepFootprint: Polygon;
  keepFrontEdge: Segment;
  keepRotation: number;
}

export interface Plaza {
  id: string;
  center: Vec2;
  radius: number;
  shape: 'circle' | 'trapezoid' | 'polygon';
  polygon: Polygon;
  centerpiece: 'fountain' | 'well' | 'statue' | 'market' | 'none';
}

export interface RoadNode {
  id: string;
  pos: Vec2;
  kind: 'gate' | 'plaza' | 'junction';
  radius: number;
}

export interface Road {
  id: string;
  tier: 'main' | 'street' | 'alley';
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
  wealth: number;
  center: Vec2;
  color: string;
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
  | 'weapon_rack';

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
  footprint: Polygon;
  frontEdge: Segment;
  rotation: number;
  wallStyle: 'stone' | 'timber';
  districtId: string;
  location: LocationMeta;
  floors: Floor[];
}

export interface CityData {
  config: CityConfig;
  wallOutline: Polygon;
  wallInnerPoly: Polygon;
  wallOuterPoly: Polygon;
  towers: Tower[];
  bastions: Bastion[];
  gates: Gate[];
  moatPoly: PolygonWithHoles[];
  moatBridges: Bridge[];
  river: RiverData | null;
  riverBridges: Bridge[];
  citadel: CitadelData | null;
  fields: FarmField[];
  plazas: Plaza[];
  roadNodes: RoadNode[];
  roads: Road[];
  pavedSurface: PolygonWithHoles[];
  districts: District[];
  blocks: CityBlock[];
  buildings: Building[];
  streetProps: PropItem[];
}
