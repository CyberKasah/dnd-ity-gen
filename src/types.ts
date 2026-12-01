export interface Vec2 {
  x: number; // В координатах сетки (1.0 = 1 клетка D&D = 5 футов)
  y: number;
}

export type Segment = [Vec2, Vec2];
export type Polygon = Vec2[];

export type TowerShape = 'round' | 'square' | 'mix';
export type PlazaShape = 'circle' | 'trapezoid' | 'polygon' | 'mix';
export type BuildingType = 'house' | 'tavern' | 'shop' | 'barracks' | 'warehouse';
export type RoomRole = 'hall' | 'bedroom' | 'kitchen' | 'storage' | 'tavern_main' | 'shop' | 'barracks';
export type FloorMaterial = 'wood_light' | 'wood_dark' | 'stone_tile' | 'warm_tile' | 'dirt';

export interface CityConfig {
  // Карта и сид
  seed: number;
  gridWidth: number;
  gridHeight: number;
  pxPerCell: number;

  // Городская стена
  hasWalls: boolean;
  wallMargin: number;       // отступ стены от края карты (клеток)
  wallThickness: number;    // толщина каменной стены (клеток)
  wallJitter: number;       // 0..1 неровность контура стены
  towerCount: number;       // кол-во башен (помимо воротных)
  towerShape: TowerShape;
  towerRadius: number;      // радиус башен (клеток)
  gateCount: number;        // 2..4 ворот

  // Площади и дороги
  plazaCount: number;       // 0..3
  plazaShape: PlazaShape;
  plazaScale: number;       // 0.6..1.6 множитель размера
  roadCurviness: number;    // 0..1 извилистость
  mainRoadWidth: number;    // ширина главных магистралей (клеток)
  streetDensity: number;    // 0..1 плотность вторичных улиц
  alleyDensity: number;     // 0..1 плотность узких переулков

  // Дома и застройка
  buildingDensity: number;    // 0.2..1.0 заполненность кварталов
  rotatedHouseRatio: number;  // 0..1 доля домов по Методу Б (повёрнутых)
  minHouseSize: number;       // мин. сторона дома (клеток)
  maxHouseSize: number;       // макс. сторона дома (клеток)
  buildingGap: number;        // зазор между домами / от дорог
  lShapeChance: number;       // 0..0.8 шанс Г-образного дома

  // Интерьеры и наполнение
  roomSplitDetail: number;    // 0..1 глубина нарезки на комнаты
  extraDoorChance: number;    // 0..1 шанс кольцевых доп. дверей
  furnitureDensity: number;   // 0..1 плотность мебели
  streetPropsDensity: number; // 0..1 телеги, бочки, колодцы, деревья

  // Визуал и TTS
  shadowIntensity: number;    // 0..1 сила падающих теней
  cobbleDetail: number;       // 0..1 детализация брусчатки
  showGrid: boolean;
  gridOpacity: number;        // 0.05..0.6
}

export const DEFAULT_CONFIG: CityConfig = {
  seed: 42107,
  gridWidth: 110,
  gridHeight: 60,
  pxPerCell: 64,

  hasWalls: true,
  wallMargin: 5,
  wallThickness: 2.2,
  wallJitter: 0.35,
  towerCount: 8,
  towerShape: 'mix',
  towerRadius: 2.6,
  gateCount: 3,

  plazaCount: 2,
  plazaShape: 'mix',
  plazaScale: 1.0,
  roadCurviness: 0.45,
  mainRoadWidth: 4.4,
  streetDensity: 0.65,
  alleyDensity: 0.55,

  buildingDensity: 0.85,
  rotatedHouseRatio: 0.2,
  minHouseSize: 6,
  maxHouseSize: 13,
  buildingGap: 1.1,
  lShapeChance: 0.3,

  roomSplitDetail: 0.6,
  extraDoorChance: 0.35,
  furnitureDensity: 0.75,
  streetPropsDensity: 0.6,

  shadowIntensity: 0.7,
  cobbleDetail: 0.8,
  showGrid: true,
  gridOpacity: 0.22,
};

export interface Tower {
  center: Vec2;
  radius: number;
  shape: 'round' | 'square';
  angle: number;
  isGatehouse: boolean;
}

export interface Gate {
  pos: Vec2;
  normal: Vec2; // единичный вектор наружу
  angle: number;
  width: number;
  leftTower: Tower;
  rightTower: Tower;
}

export interface Plaza {
  id: string;
  center: Vec2;
  radius: number;
  shape: 'circle' | 'trapezoid' | 'polygon';
  polygon: Polygon;
  centerpiece: 'fountain' | 'well' | 'statue' | 'market' | 'none';
}

export interface Road {
  id: string;
  tier: 'main' | 'street' | 'alley';
  width: number;
  points: Vec2[];    // равномерно сэмплированная осевая линия
  polygon: Polygon;  // полигон дорожного полотна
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
  | 'tree'
  | 'stall';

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
  level: number; // 0 = 1-й этаж; задел под level 1, 2
  rooms: Room[];
  outerWalls: Segment[];
  innerWalls: Segment[];
  doors: Door[];
  windows: WindowOpening[];
}

export interface Building {
  id: string;
  type: BuildingType;
  footprint: Polygon;
  rotation: number; // 0 для Метода А, угол дороги для Метода Б
  wallStyle: 'stone' | 'timber';
  floors: Floor[];
}

export interface CityData {
  config: CityConfig;
  wallOutline: Polygon;        // осевая линия городской стены
  wallInnerPoly: Polygon;      // внутренний контур города (внутри стен)
  wallOuterPoly: Polygon;      // внешний контур стены
  towers: Tower[];
  gates: Gate[];
  plazas: Plaza[];
  roads: Road[];
  buildings: Building[];
  streetProps: PropItem[];
}
