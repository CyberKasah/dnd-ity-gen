import {
  DEFAULT_CONFIG,
  DEFAULT_ENABLED_BUILDINGS,
  DEFAULT_LANDMARK_COUNTS,
  type BuildingType,
  type CityConfig,
  type CityScale,
  type InnerWallType,
  type LandmarkBuildingType,
  type LandmarkCountsConfig,
  type MoatType,
  type RiverMode,
  type SeaSide,
  type WallType,
} from '../types';
import {
  BIOME_PALETTES,
  TEXTURE_CATALOG,
  getLoadedTextureState,
  loadCustomTexturesFromFiles,
} from '../render/textures';
import {
  SEASON_LABELS_RU,
  WEATHER_LABELS_RU,
  formatCalendarDate,
  formatTimeOfDay,
  getSeasonForConfig,
  resolveEffectiveWeather,
} from '../render/atmosphere';
import { GM_RUMORS_POOL, rollGmEncounterEvent } from '../generators/sewers';

export type ChangeKind = 'geometry' | 'render' | 'grid' | 'export_only';

export interface ControlsCallbacks {
  onChange: (kind: ChangeKind, refit?: boolean) => void;
  onImportWatabou?: (rawJson: string, fileName: string) => void;
  onToggleTimePlay?: () => boolean;
}

const SCALE_PROFILES: Record<CityScale, Partial<CityConfig>> = {
  village: {
    scale: 'village',
    cityShape: 'organic',
    layout: 'village_bl',
    buildingMode: 'frontage',
    gridWidth: 155,
    gridHeight: 115,
    pxPerCell: 60,
    wallType: 'none',
    hasWalls: false,
    innerWallType: 'none',
    hasInnerWall: false,
    outerDefense: 'none',
    seaSide: 'none',
    riverMode: 'none',
    riverStyle: 'meander',
    moatType: 'none',
    hasRingRoad: false,
    wallMargin: 12,
    hasCitadel: false,
    citadelCount: 0,
    plazaCount: 0,
    gateCount: 2,
    towerCount: 0,
    riverSplits: 0,
    riverTributaries: 0,
    streetDensity: 0.45,
    alleyDensity: 0.25,
    hasFields: true,
    fieldDensity: 0.85,
  },
  small: {
    scale: 'small',
    cityShape: 'oval',
    layout: 'mfcg_wards',
    buildingMode: 'frontage',
    gridWidth: 180,
    gridHeight: 122,
    pxPerCell: 56,
    wallType: 'stone',
    hasWalls: true,
    innerWallType: 'none',
    hasInnerWall: false,
    outerDefense: 'none',
    seaSide: 'none',
    riverMode: 'through',
    riverStyle: 'meander',
    moatType: 'none',
    hasRingRoad: false,
    wallMargin: 16,
    hasCitadel: true,
    citadelCount: 1,
    plazaCount: 1,
    gateCount: 3,
    towerCount: 8,
    riverSplits: 0,
    riverTributaries: 1,
    streetDensity: 0.5,
    alleyDensity: 0.3,
    hasFields: true,
    fieldDensity: 0.8,
  },
  large: {
    scale: 'large',
    cityShape: 'organic',
    layout: 'mfcg_wards',
    buildingMode: 'frontage',
    gridWidth: 220,
    gridHeight: 150,
    pxPerCell: 48,
    wallType: 'stone',
    hasWalls: true,
    innerWallType: 'none',
    hasInnerWall: false,
    outerDefense: 'none',
    seaSide: 'none',
    riverMode: 'through',
    riverStyle: 'meander',
    moatType: 'water',
    hasRingRoad: false,
    wallMargin: 19,
    hasCitadel: true,
    citadelCount: 1,
    plazaCount: 2,
    gateCount: 4,
    towerCount: 10,
    riverSplits: 1,
    riverTributaries: 1,
    streetDensity: 0.55,
    alleyDensity: 0.35,
    hasFields: true,
    fieldDensity: 0.78,
  },
  huge: {
    scale: 'huge',
    cityShape: 'octagon',
    layout: 'radial',
    buildingMode: 'dense_row',
    gridWidth: 265,
    gridHeight: 175,
    pxPerCell: 36,
    wallType: 'bastion',
    hasWalls: true,
    innerWallType: 'stone',
    hasInnerWall: true,
    outerDefense: 'ravelins',
    seaSide: 'south',
    pierCount: 5,
    riverMode: 'through',
    riverStyle: 'delta',
    moatType: 'water',
    hasRingRoad: false,
    wallMargin: 22,
    hasCitadel: true,
    citadelCount: 2,
    plazaCount: 3,
    gateCount: 4,
    towerCount: 14,
    riverSplits: 2,
    riverTributaries: 2,
    streetDensity: 0.6,
    alleyDensity: 0.4,
    hasFields: true,
    fieldDensity: 0.75,
  },
};

const FORM_PRESETS: { label: string; patch: Partial<CityConfig> }[] = [
  {
    label: 'Средний 180×122',
    patch: {
      layout: 'mfcg_wards',
      gridWidth: 180,
      gridHeight: 122,
      pxPerCell: 56,
      wallType: 'stone',
      hasWalls: true,
    },
  },
  {
    label: 'Большой 220×150',
    patch: {
      layout: 'mfcg_wards',
      gridWidth: 220,
      gridHeight: 150,
      pxPerCell: 48,
      wallType: 'stone',
      hasWalls: true,
    },
  },
  {
    label: 'Порт 230×160',
    patch: {
      layout: 'mfcg_wards',
      gridWidth: 230,
      gridHeight: 160,
      pxPerCell: 48,
      wallType: 'stone',
      hasWalls: true,
      seaSide: 'south',
      pierCount: 4,
      riverMode: 'through',
      riverStyle: 'meander',
      moatType: 'water',
    },
  },
];

const BACKGROUND_BUILDING_LABELS: { key: BuildingType; label: string }[] = [
  { key: 'house', label: 'Жилые дома' },
  { key: 'shop', label: 'Лавки / магазины' },
  { key: 'warehouse', label: 'Склады' },
  { key: 'castle', label: 'Замки / Цитадели' },
];

const LANDMARK_COUNTER_LABELS: {
  key: LandmarkBuildingType;
  label: string;
  cat: 'power' | 'noble' | 'trade' | 'guilds' | 'culture';
}[] = [
  { key: 'townhall', label: 'Ратуша / Магистрат', cat: 'power' },
  { key: 'royal_palace', label: 'Королевский дворец', cat: 'power' },
  { key: 'guard_hq', label: 'Штаб городской гвардии', cat: 'power' },
  { key: 'barracks', label: 'Казармы стражи', cat: 'power' },
  { key: 'prison', label: 'Тюрьма / Темница', cat: 'power' },

  { key: 'manor', label: 'Особняк знати', cat: 'noble' },
  { key: 'grand_estate', label: 'Огромное поместье', cat: 'noble' },
  { key: 'courthouse', label: 'Дворец правосудия / Суд', cat: 'noble' },

  { key: 'bank', label: 'Королевский банк', cat: 'trade' },
  { key: 'trading_house', label: 'Торговый дом / Фактория', cat: 'trade' },
  { key: 'auction_house', label: 'Аукционный дом / Биржа', cat: 'trade' },
  { key: 'grand_bazaar', label: 'Крытый базар / Пассаж', cat: 'trade' },
  { key: 'casino', label: 'Игорный дом / Казино', cat: 'trade' },
  { key: 'tavern', label: 'Большая таверна', cat: 'trade' },
  { key: 'arena', label: 'Гладиаторская арена', cat: 'trade' },

  { key: 'merchants_guild', label: 'Гильдия купцов', cat: 'guilds' },
  { key: 'mages_guild', label: 'Гильдия магов / Башня', cat: 'guilds' },
  { key: 'fighters_guild', label: 'Гильдия приключенцев / Воинов', cat: 'guilds' },
  { key: 'thieves_guild', label: 'Гильдия воров / Притон', cat: 'guilds' },
  { key: 'craftsmen_guild', label: 'Гильдия ремесленников', cat: 'guilds' },
  { key: 'smithy', label: 'Большая кузница', cat: 'guilds' },
  { key: 'stables', label: 'Конюшни / Почтовый двор', cat: 'guilds' },

  { key: 'temple', label: 'Храм / Главный собор', cat: 'culture' },
  { key: 'abbey', label: 'Монастырь / Аббатство', cat: 'culture' },
  { key: 'library', label: 'Великая библиотека', cat: 'culture' },
  { key: 'academy', label: 'Академия / Университет', cat: 'culture' },
  { key: 'alchemist_lab', label: 'Алхимическая лаборатория', cat: 'culture' },
  { key: 'hospital', label: 'Городская лечебница', cat: 'culture' },
  { key: 'theater', label: 'Театр / Амфитеатр', cat: 'culture' },
  { key: 'bathhouse', label: 'Городские термы / Бани', cat: 'culture' },
];

const LANDMARK_CATEGORIES: { id: 'power' | 'noble' | 'trade' | 'guilds' | 'culture'; title: string }[] = [
  { id: 'power', title: 'Власть, корона и оборона' },
  { id: 'noble', title: 'Знать, поместья и суд' },
  { id: 'trade', title: 'Торговля, банки, азарт и зрелища' },
  { id: 'guilds', title: 'Гильдии и крупные ремёсла' },
  { id: 'culture', title: 'Вера, наука, магия и культура' },
];

export class ControlsPanel {
  private root: HTMLElement;
  private themeRoot: HTMLElement;
  private config: CityConfig;
  private cb: ControlsCallbacks;
  private updaters: (() => void)[] = [];

  constructor(root: HTMLElement, config: CityConfig, cb: ControlsCallbacks, themeRoot?: HTMLElement) {
    this.root = root;
    this.themeRoot = themeRoot ?? root;
    this.config = config;
    this.config.enabledBuildings = {
      ...DEFAULT_ENABLED_BUILDINGS,
      ...this.config.enabledBuildings,
    };
    this.config.landmarkCounts = {
      ...DEFAULT_LANDMARK_COUNTS,
      ...this.config.landmarkCounts,
    };
    this.cb = cb;
    this.build();
  }

  private textureStatusEl: HTMLElement | null = null;

  sync(): void {
    for (const fn of this.updaters) fn();
    this.refreshTextureStatus();
  }

  refreshTextureStatus(): void {
    if (!this.textureStatusEl) return;
    const st = getLoadedTextureState();
    const srcLbl = st.source === 'local' ? 'папка с ПК' : 'встроенные WebP';
    this.textureStatusEl.textContent =
      st.loaded > 0
        ? `Текстуры: ${st.loaded}/${st.total} (${srcLbl})`
        : 'Загрузка текстур...';
  }

  private mainPane!: HTMLElement;
  private landmarksPane!: HTMLElement;

  private build(): void {
    this.root.innerHTML = '';
    this.updaters = [];

    // Вкладки боковой панели (v57): «Город и карта» и отдельная вкладка «Знаковые (30)»
    const tabBar = document.createElement('div');
    tabBar.className = 'sidebar-tabs';
    const btnMainTab = document.createElement('button');
    btnMainTab.type = 'button';
    btnMainTab.className = 'sidebar-tab-btn active';
    btnMainTab.textContent = '⚙️ Город и карта';

    const btnLmTab = document.createElement('button');
    btnLmTab.type = 'button';
    btnLmTab.className = 'sidebar-tab-btn';
    const updateLmTabTitle = () => {
      const total = LANDMARK_COUNTER_LABELS.reduce(
        (acc, it) => acc + (this.config.landmarkCounts[it.key] ?? 0),
        0
      );
      btnLmTab.textContent = this.config.autoShuffleLandmarks
        ? '🏛 Знаковые (Авто / 30)'
        : `🏛 Знаковые (${total} / 30)`;
    };
    updateLmTabTitle();
    this.updaters.push(updateLmTabTitle);

    this.mainPane = document.createElement('div');
    this.mainPane.className = 'sidebar-tab-pane';
    this.landmarksPane = document.createElement('div');
    this.landmarksPane.className = 'sidebar-tab-pane hidden';

    const switchTab = (tab: 'main' | 'landmarks') => {
      btnMainTab.classList.toggle('active', tab === 'main');
      btnLmTab.classList.toggle('active', tab === 'landmarks');
      this.mainPane.classList.toggle('hidden', tab !== 'main');
      this.landmarksPane.classList.toggle('hidden', tab !== 'landmarks');
    };
    btnMainTab.addEventListener('click', () => switchTab('main'));
    btnLmTab.addEventListener('click', () => switchTab('landmarks'));

    tabBar.append(btnMainTab, btnLmTab);
    this.root.append(tabBar, this.mainPane, this.landmarksPane);

    this.buildLandmarksTab(this.landmarksPane);

    // --- 1. Масштаб, форма, алгоритм улиц и рельеф ---
    const gMap = this.makeGroup('Масштаб, форма и алгоритм улиц', true);
    this.addCheckbox(
      gMap,
      'Только рельеф, море и реки (без стен, дорог и домов, W)',
      'riversOnlyMode',
      'geometry'
    );
    this.addCheckbox(
      gMap,
      'Режим планировки: рельеф, вода, улицы и районы (U)',
      'streetsOnlyMode',
      'geometry'
    );
    this.addCheckbox(gMap, '🎲 Случайный тип города при старте и «Новый сид» (река/ров/стены/порт)', 'randomizeArchetype', 'export_only');
    this.addScaleSelect(gMap);
    this.addSelect(
      gMap,
      'Форма города (силуэт)',
      'cityShape',
      [
        { value: 'organic', label: 'Органический (исторический)' },
        { value: 'oval', label: 'Овал / круг' },
        { value: 'hexagon', label: 'Шестиугольник' },
        { value: 'octagon', label: 'Восьмиугольник' },
        { value: 'pentagon', label: 'Пятиугольник' },
        { value: 'triangle', label: 'Треугольник' },
        { value: 'rectangle', label: 'Прямоугольник' },
      ],
      'geometry'
    );
    this.addSelect(
      gMap,
      'Алгоритм планировки и улиц',
      'layout',
      [
        { value: 'mfcg_wards', label: 'Средневековые кварталы (Watabou MFCG + переулки)' },
        { value: 'organic', label: 'Органическая (главные оси + Т-ветви)' },
        { value: 'grid', label: 'Регулярная (ортогональная сетка)' },
        { value: 'radial', label: 'Радиально-кольцевая (исторические кольца)' },
        { value: 'linear', label: 'Линейная (ось + перпендикуляры)' },
        { value: 'voronoi', label: 'Диаграммы Вороного (кварталы)' },
        { value: 'desire_paths', label: 'Протоптанные тропы (A* + рельеф)' },
        { value: 'chaotic', label: 'Хаотичная (кривые улочки + тупики)' },
      ],
      'geometry'
    );
    this.addCheckbox(gMap, 'Кольцевая дорога вдоль стен', 'hasRingRoad', 'geometry');
    this.addRange(gMap, 'Ширина улицы (клеток)', 'streetWidth', 1.0, 3.2, 0.1, 'geometry');
    this.addRange(gMap, 'Ширина переулка (клеток)', 'alleyWidth', 0.7, 2.0, 0.1, 'geometry');
    this.addRange(gMap, 'Высота холмов (влияет на A*)', 'hillStrength', 0, 1, 0.05, 'geometry');
    this.addCheckbox(gMap, 'Показать изолинии рельефа (H)', 'showContours', 'render');
    this.addPresets(gMap);
    this.addSeedRow(gMap);
    this.addRange(gMap, 'Ширина (клеток)', 'gridWidth', 90, 280, 5, 'geometry', true);
    this.addRange(gMap, 'Высота (клеток)', 'gridHeight', 60, 200, 5, 'geometry', true);
    this.addSelect(
      gMap,
      'Масштаб PNG (px/клетка)',
      'pxPerCell',
      [
        { value: '36', label: '36 px (для гигантских 220–280 кл.)' },
        { value: '48', label: '48 px (для больших 170–220 кл.)' },
        { value: '56', label: '56 px (оптимум 135–175 кл.)' },
        { value: '64', label: '64 px (стандарт TTS)' },
        { value: '70', label: '70 px (детальный)' },
        { value: '96', label: '96 px (ультра)' },
      ],
      'export_only',
      true
    );
    this.addConfigActions(gMap);

    // --- 2. Порт, море, гладкие реки (острова, притоки) и поля ---
    const gEnv = this.makeGroup('Порт / море, реки и поля', true);
    this.addSeaSideSelect(gEnv);
    this.addRange(gEnv, 'Количество грузовых пирсов в гавани', 'pierCount', 1, 5, 1, 'geometry');
    this.addCheckbox(gEnv, 'Большой Маяк (входимое знаковое здание)', 'hasLighthouse', 'geometry');
    this.addCheckbox(gEnv, 'Корабельная верфь (отдельная зона стройки)', 'hasShipyard', 'geometry');
    this.addCheckbox(
      gEnv,
      'Портовые мосты через устье (отдельно от городских)',
      'portBridgesEnabled',
      'geometry'
    );
    this.addSelect(
      gEnv,
      'Стиль портовых мостов',
      'portBridgeStyle',
      [
        { value: 'stone', label: 'Каменный (в тон набережной)' },
        { value: 'wood', label: 'Деревянный (портовый настил)' },
      ],
      'geometry'
    );
    this.addRiverModeSelect(gEnv);
    this.addSelect(
      gEnv,
      'Вид реки',
      'riverStyle',
      [
        { value: 'meander', label: 'Извилистая равнинная (меандры)' },
        { value: 'anastomosing', label: 'Архипелаг речных островов' },
        { value: 'delta', label: 'Дельта (веер рукавов / устье в море)' },
        { value: 'braided', label: 'Горные каскады и водопады' },
        { value: 'canal', label: 'Судоходный канал (прямой)' },
      ],
      'geometry'
    );
    const rerollRiverRow = document.createElement('div');
    rerollRiverRow.className = 'preset-row';
    const btnNewRiver = document.createElement('button');
    btnNewRiver.textContent = '🎲 Новая случайная река';
    btnNewRiver.style.width = '100%';
    btnNewRiver.addEventListener('click', () => {
      this.config.riverSeedOffset = ((this.config.riverSeedOffset ?? 0) + 1 + Math.floor(Math.random() * 97)) % 100000;
      this.cb.onChange('geometry', false);
    });
    rerollRiverRow.appendChild(btnNewRiver);
    gEnv.appendChild(rerollRiverRow);

    this.addRange(gEnv, 'Ширина русла реки', 'riverWidth', 3.6, 16.0, 0.4, 'geometry');
    this.addRange(gEnv, 'Островов в реке (0 = без островов)', 'riverSplits', 0, 3, 1, 'geometry');
    this.addRange(gEnv, 'Количество притоков (0–3)', 'riverTributaries', 0, 3, 1, 'geometry');
    this.addRange(gEnv, 'Сила изгибов (извилистость)', 'riverCurviness', 0.05, 1.0, 0.05, 'geometry');
    this.addRange(gEnv, 'Поворот реки (0 = авто)', 'riverAngle', -90, 90, 5, 'geometry');
    this.addRange(
      gEnv,
      'Доп. городские мосты (0 = по 1 на пару берегов)',
      'extraRiverBridges',
      0,
      4,
      1,
      'geometry'
    );
    this.addRange(gEnv, 'Макс. количество мостов города', 'maxBridges', 0, 10, 1, 'geometry');
    this.addCheckbox(gEnv, 'Поля и сады за стенами', 'hasFields', 'geometry');
    this.addRange(gEnv, 'Плотность полей', 'fieldDensity', 0, 1, 0.05, 'geometry');

    // --- 3. Замки (0–2, 6 форм) и многослойные укрепления ---
    const gWall = this.makeGroup('Замки, стены (внутр./внеш.) и ров', true);
    this.addCitadelCountSelect(gWall);
    this.addSelect(
      gWall,
      'Эпоха / стиль замков',
      'citadelEra',
      [
        { value: 'mix', label: 'Микс (случайная эпоха)' },
        { value: 'romanesque', label: 'Романский (массивный донжон-крепость)' },
        { value: 'medieval', label: 'Средневековый (плотная цитадель + флигели)' },
        { value: 'gothic', label: 'Готический (крестообразный дворец + шпили)' },
        { value: 'late_medieval', label: 'Позднее средневековье (Шато / дворец-каре)' },
      ],
      'geometry'
    );
    this.addSelect(
      gWall,
      'Стены вокруг замков',
      'citadelWalls',
      [
        { value: 'auto', label: 'Авто по эпохе (шато без стен, крепости со стенами)' },
        { value: 'walled', label: 'Всегда с крепостной стеной' },
        { value: 'unwalled', label: 'Без стен (открытый замок / дворец)' },
      ],
      'geometry'
    );
    this.addSelect(
      gWall,
      'Форма замков / цитаделей',
      'citadelShape',
      [
        { value: 'mix', label: 'Микс (случайная форма)' },
        { value: 'elongated', label: 'Вытянутый (горный / речной)' },
        { value: 'l_shape', label: 'Г-образный (два крыла + двор)' },
        { value: 'pentagon', label: 'Пятиугольная крепость' },
        { value: 'hexagon', label: 'Шестиугольная цитадель' },
        { value: 'organic', label: 'Органический холмовой детинец' },
        { value: 'rectangle', label: 'Классический прямоугольник' },
      ],
      'geometry'
    );
    this.addRange(gWall, 'Размер замков', 'citadelScale', 0.7, 1.35, 0.05, 'geometry');
    this.addWallTypeSelect(gWall);
    this.addSelect(
      gWall,
      'Башни основной стены',
      'towerShape',
      [
        { value: 'mix', label: 'Микс (круглые на углах)' },
        { value: 'round', label: 'Только круглые' },
        { value: 'square', label: 'Только квадратные' },
      ],
      'geometry'
    );
    this.addInnerWallTypeSelect(gWall);
    this.addSelect(
      gWall,
      'Башни внутренней стены',
      'innerWallTowerShape',
      [
        { value: 'mix', label: 'Микс (круглые на углах)' },
        { value: 'round', label: 'Только круглые' },
        { value: 'square', label: 'Только квадратные' },
      ],
      'geometry'
    );
    this.addMoatTypeSelect(gWall);
    this.addRange(gWall, 'Ширина рва', 'moatWidth', 2.2, 7.0, 0.2, 'geometry');
    this.addRange(gWall, 'Плавность берегов рва', 'moatSmoothness', 0.5, 1, 0.05, 'geometry');
    this.addSelect(
      gWall,
      'Передовая защита ЗА рвом',
      'outerDefense',
      [
        { value: 'none', label: 'Нет (только ров и слободы)' },
        { value: 'outer_palisade', label: 'Внешний частокол на валу' },
        { value: 'outer_stone', label: 'Внешняя каменная стена (форбург)' },
        { value: 'earthwork_stakes', label: 'Земляной вал с кольями / надолбами' },
        { value: 'ravelins', label: 'Равелины Вобана (внутри рва + пушки)' },
      ],
      'geometry'
    );
    this.addSelect(
      gWall,
      'Башни внешней линии за рвом',
      'outerDefenseTowerShape',
      [
        { value: 'wood', label: 'Деревянные сторожевые вышки' },
        { value: 'round', label: 'Круглые каменные башни' },
        { value: 'square', label: 'Квадратные каменные башни' },
        { value: 'none', label: 'Без башен' },
      ],
      'geometry'
    );
    this.addRange(gWall, 'Отступ стен от края (под слободы)', 'wallMargin', 8, 28, 0.5, 'geometry');
    this.addRange(gWall, 'Толщина основной стены', 'wallThickness', 1.4, 3.6, 0.2, 'geometry');
    this.addRange(gWall, 'Неровность контура', 'wallJitter', 0, 1, 0.05, 'geometry');
    this.addRange(gWall, 'Количество ворот', 'gateCount', 2, 4, 1, 'geometry');
    this.addRange(gWall, 'Башен / бастионов', 'towerCount', 0, 18, 1, 'geometry');
    this.addRange(gWall, 'Размер башен', 'towerRadius', 1.8, 3.6, 0.1, 'geometry');

    // --- 4. Знаковые здания (счётчики, масштаб, особняк) и крыши ---
    const gLots = this.makeGroup('Знаковые здания, особняки и крыши', true);
    this.addSelect(
      gLots,
      'Отображение крыш / интерьеров (T)',
      'roofMode',
      [
        { value: 'interiors_all', label: 'Открытые интерьеры всех зданий' },
        { value: 'landmarks_open', label: 'Знаковые открыты, дома под крышами' },
        { value: 'roofs_all', label: 'Все под крышами (замки/храмы уникальны)' },
      ],
      'render'
    );
    this.addSelect(
      gLots,
      'Где строить особняки знати',
      'manorPlacement',
      [
        { value: 'inside', label: 'Только внутри городских стен' },
        { value: 'outside', label: 'Снаружи за стенами (усадьба с аллеей)' },
        { value: 'both', label: 'И внутри, и за стенами' },
      ],
      'geometry'
    );
    this.addRange(gLots, 'Масштаб знаковых зданий', 'landmarkScale', 0.72, 1.4, 0.05, 'geometry');
    const openLmBtn = document.createElement('button');
    openLmBtn.type = 'button';
    openLmBtn.className = 'watabou-btn';
    openLmBtn.textContent = '🏛 Настроить 30 знаковых зданий (отдельная вкладка)';
    openLmBtn.addEventListener('click', () => {
      const tabs = this.root.querySelectorAll('.sidebar-tab-btn');
      if (tabs[1] instanceof HTMLButtonElement) tabs[1].click();
    });
    gLots.appendChild(openLmBtn);
    this.addBackgroundBuildingPicker(gLots);
    this.addSelect(
      gLots,
      'Тип фоновой застройки',
      'buildingMode',
      [
        { value: 'frontage', label: 'Фасадная (бургажи вдоль улиц)' },
        { value: 'chaotic', label: 'Хаотичная (разные углы и проулки)' },
        { value: 'dense_row', label: 'Плотная рядная (вплотную)' },
      ],
      'geometry'
    );
    this.addRange(gLots, 'Плотность застройки', 'buildingDensity', 0.35, 1, 0.05, 'geometry');
    this.addRange(gLots, 'Мин. размер дома', 'minHouseSize', 4.5, 9.5, 0.5, 'geometry');
    this.addRange(gLots, 'Макс. размер дома', 'maxHouseSize', 8.5, 14.5, 0.5, 'geometry');
    this.addRange(gLots, 'Зазор между домами', 'buildingGap', 0.3, 2.2, 0.05, 'geometry');
    this.addRange(gLots, 'Шанс Г-образных домов', 'lShapeChance', 0, 0.75, 0.05, 'geometry');
    this.addCheckbox(gLots, 'Заборы внутренних дворов', 'courtyardFences', 'geometry');
    this.addCheckbox(
      gLots,
      'Город полностью в плитке (100% от стены до стены + рынки/обозы)',
      'urbanizedPaving',
      'geometry'
    );
    this.addCheckbox(
      gLots,
      'Личные сады и фермочки (огороды вдоль домов + плодовые сады)',
      'privateGardensMode',
      'geometry'
    );
    this.addCheckbox(
      gLots,
      'Городские парки, скверы (фонтаны/клумбы) и зелёные бульвары',
      'cityParksMode',
      'geometry'
    );

    // --- 5. Улицы и площади ---
    const gRoads = this.makeGroup('Улицы, переулки и площади', false);
    this.addRange(gRoads, 'Ширина главных трактов', 'mainRoadWidth', 1.6, 3.8, 0.1, 'geometry');
    this.addRange(gRoads, 'Извилистость улиц', 'roadCurviness', 0, 1, 0.05, 'geometry');
    this.addRange(gRoads, 'Плотность улиц', 'streetDensity', 0.1, 1, 0.05, 'geometry');
    this.addRange(gRoads, 'Плотность переулков', 'alleyDensity', 0, 1, 0.05, 'geometry');
    this.addRange(gRoads, 'Количество площадей', 'plazaCount', 0, 3, 1, 'geometry');
    this.addSelect(
      gRoads,
      'Форма площадей',
      'plazaShape',
      [
        { value: 'mix', label: 'Микс (круг / трапеция / полигон)' },
        { value: 'circle', label: 'Круглые / овальные' },
        { value: 'trapezoid', label: 'Скруглённые трапеции' },
        { value: 'polygon', label: 'Скруглённые полигоны' },
      ],
      'geometry'
    );
    this.addRange(gRoads, 'Размер площадей', 'plazaScale', 0.6, 1.35, 0.05, 'geometry');
    this.addRange(gRoads, 'Скругление площадей', 'roadSmoothing', 0, 1, 0.05, 'geometry');

    // --- 6. Интерьеры, мебель и живая среда ---
    const gInt = this.makeGroup('Комнаты, мебель и живая среда', false);
    this.addRange(gInt, 'Дробление на комнаты', 'roomSplitDetail', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Доп. кольцевые двери', 'extraDoorChance', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Плотность мебели внутри', 'furnitureDensity', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Уличный декор и фонари', 'streetPropsDensity', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Зелень (деревья, кусты, огороды)', 'greeneryDensity', 0, 1, 0.05, 'geometry');

    // --- 6.3. Канализация, Скрытые локации и Песочница Мастера (Справочник Ч.1 & Ч.7, v74) ---
    const gGm = this.makeGroup('🕳️ Канализация, Скрытые локации и ГМ', true, this.themeRoot);
    this.addCheckbox(gGm, '🕳️ Показать городскую канализацию и тайные ходы', 'showSewers', 'render');
    this.addCheckbox(gGm, '👁️ Показать скрытые локации (ГМ-слой)', 'showSecretLocations', 'render');
    this.addGmSandboxTools(gGm);

    // --- 6.4. Календарь (365 дн.), сезоны, погода и время суток (v69) ---
    const gCal = this.makeGroup('📅 Календарь (365 дн.), погода и ночь', true, this.themeRoot);
    this.addCalendarStatusAndPlay(gCal);
    this.addSeasonQuickButtons(gCal);
    this.addRange(gCal, 'День года (1–365)', 'dayOfYear', 1, 365, 1, 'render');
    this.addDayStepButtons(gCal);
    this.addRange(gCal, 'Время суток (часы)', 'timeOfDay', 0, 23.75, 0.25, 'render');
    this.addTimeQuickButtons(gCal);
    this.addRange(gCal, 'Интенсивность погоды', 'weatherIntensity', 0.1, 1.0, 0.05, 'render');
    this.addRange(gCal, 'Направление ветра (°)', 'windAngle', -45, 45, 3, 'render');
    this.addRange(gCal, 'Скорость течения времени', 'timeSpeed', 0.25, 4.0, 0.25, 'export_only');
    this.addSelect(
      gCal,
      'Сезон',
      'seasonMode',
      [
        { value: 'auto', label: 'Авто (по календарю 365 дней)' },
        { value: 'spring', label: 'Весна' },
        { value: 'summer', label: 'Лето' },
        { value: 'autumn', label: 'Осень (золотая листва)' },
        { value: 'winter', label: 'Зима (снежный покров)' },
      ],
      'render'
    );
    this.addSelect(
      gCal,
      'Погода',
      'weatherMode',
      [
        { value: 'auto', label: 'Авто (меняется по дням года)' },
        { value: 'clear', label: 'Ясно' },
        { value: 'rain', label: 'Дождь' },
        { value: 'storm', label: 'Гроза / Ливень' },
        { value: 'snow', label: 'Снегопад' },
        { value: 'fog', label: 'Туман над рекой' },
      ],
      'render'
    );

    // --- 6.5. Биом и текстуры земли (Dirt / Grass / Snow, v60) ---
    const gTex = this.makeGroup('🌍 Биом, плитка и текстуры земли', true, this.themeRoot);
    this.addSelect(
      gTex,
      'Биом и палитра карты',
      'biome',
      (Object.keys(BIOME_PALETTES) as (keyof typeof BIOME_PALETTES)[]).map((k) => ({
        value: k,
        label: BIOME_PALETTES[k].label,
      })),
      'render'
    );
    this.addSelect(
      gTex,
      'Плитка и покрытие улиц (v66)',
      'roadStyle',
      [
        { value: 'tactical_pavers', label: 'Светлая мостовая (TacticalMap — рекомендуется)' },
        { value: 'large_tiles', label: 'Крупные квадратные плиты (гладкие, без травы)' },
        { value: 'dirt_roads', label: 'Чистая грунтовка (спокойный Dirt по биому)' },
        { value: 'blocky_rocks', label: 'Каменная кладка (road_rocks_blocky, мягкий контраст)' },
        { value: 'medieval_cobble', label: 'Средневековая брусчатка (мягкая с мхом/снегом)' },
        { value: 'dirt_rocks_warm', label: 'Грунт + камни тёплый (floor 19, мягкий)' },
        { value: 'dirt_rocks_dark', label: 'Грунт + камни тёмный (floor 13, мягкий)' },
      ],
      'render'
    );
    this.addSelect(
      gTex,
      'Текстура земли / травы / снега',
      'groundTexture',
      [
        { value: 'auto', label: 'Авто (по выбранному биому)' },
        ...TEXTURE_CATALOG.filter(
          (t) =>
            t.group === 'grass' ||
            t.group === 'snow' ||
            ['dirt_normal', 'dirt_lighted', 'dirt_desatured', 'dirt_overdesatured', 'dirt_clay'].includes(t.id)
        ).map((t) => ({ value: t.id, label: t.label })),
      ],
      'render'
    );
    this.addSelect(
      gTex,
      'Текстура грунтовых дорог',
      'dirtTexture',
      [
        { value: 'auto', label: 'Авто (по выбранному биому)' },
        ...TEXTURE_CATALOG.filter(
          (t) => t.group === 'dirt' || t.id === 'snow_dark' || t.id === 'snow_super_dark'
        ).map((t) => ({ value: t.id, label: t.label })),
      ],
      'render'
    );
    this.addRange(gTex, 'Масштаб тайла текстур', 'textureScale', 0.5, 2.2, 0.05, 'render');
    this.addLocalTexturesFolderPicker(gTex);

    // --- 7. Визуал, районы и сетка TTS ---
    const gVis = this.makeGroup('👁️ Визуал, этажи, крыши и сетка D&D', true, this.themeRoot);
    this.addCheckbox(gVis, 'Показать ВСЕ районы и коды (D; клик — 1 район)', 'showDistricts', 'render');
    this.addSelect(
      gVis,
      'Этаж зданий на карте города',
      'activeFloorLevel',
      [
        { value: '-2', label: '🕳️ Канализация и коллекторы (-2)' },
        { value: '-1', label: 'Подвал / Хранилища (-1)' },
        { value: '0', label: '1 этаж (Главный)' },
        { value: '1', label: '2 этаж (Переговоры и покои)' },
        { value: '2', label: '3 этаж (Башни и архив)' },
        { value: '3', label: '4 этаж (Верхний ярус башен)' },
      ],
      'render',
      true
    );
    this.addRange(gVis, 'Интенсивность теней', 'shadowIntensity', 0, 1, 0.05, 'render');
    this.addRange(gVis, 'Детализация брусчатки', 'cobbleDetail', 0, 1, 0.05, 'render');
    this.addCheckbox(gVis, 'Показывать сетку 5×5 фт (G)', 'showGrid', 'grid');
    this.addRange(gVis, 'Прозрачность сетки', 'gridOpacity', 0.05, 0.55, 0.02, 'grid');
  }

  private makeGroup(title: string, open: boolean, host?: HTMLElement): HTMLElement {
    const details = document.createElement('details');
    details.className = 'ctrl-group';
    details.open = open;

    const summary = document.createElement('summary');
    summary.textContent = title;
    const body = document.createElement('div');
    body.className = 'ctrl-body';

    details.append(summary, body);
    (host ?? this.mainPane ?? this.root).appendChild(details);
    return body;
  }

  private addCitadelCountSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Количество замков (цитаделей)</span>';

    const select = document.createElement('select');
    const opts = [
      { value: '0', label: '0 — Без замка' },
      { value: '1', label: '1 — Главный замок / Цитадель' },
      { value: '2', label: '2 — Главный замок + малый форт на другом краю' },
    ];
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      select.value = String(this.config.citadelCount);
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const n = parseInt(select.value, 10);
      this.config.citadelCount = n;
      this.config.hasCitadel = n > 0;
      this.config.enabledBuildings.castle = n > 0;
      this.sync();
      this.cb.onChange('geometry', false);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private addInnerWallTypeSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Внутренний пояс стен</span>';

    const select = document.createElement('select');
    const opts: { value: InnerWallType; label: string }[] = [
      { value: 'none', label: 'Нет внутренней стены' },
      { value: 'palisade', label: 'Деревянный частокол' },
      { value: 'stone', label: 'Каменная внутренняя стена' },
      { value: 'bastion', label: 'Бастионная внутренняя стена' },
    ];
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      select.value = this.config.innerWallType;
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const iw = select.value as InnerWallType;
      this.config.innerWallType = iw;
      this.config.hasInnerWall = iw !== 'none';
      this.sync();
      this.cb.onChange('geometry', false);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private addSeaSideSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Море и портовая гавань (пирсы + корабли)</span>';

    const select = document.createElement('select');
    const opts: { value: SeaSide; label: string }[] = [
      { value: 'none', label: 'Сухопутный город (без моря)' },
      { value: 'south', label: 'Порт на юге (море внизу карты)' },
      { value: 'north', label: 'Порт на севере (море сверху)' },
      { value: 'east', label: 'Порт на востоке (море справа)' },
      { value: 'west', label: 'Порт на западе (море слева)' },
    ];
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      select.value = this.config.seaSide;
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const ss = select.value as SeaSide;
      this.config.seaSide = ss;
      if (this.config.riverMode === 'none' && this.config.moatType === 'water') {
        this.config.moatType = 'dry';
      }
      this.sync();
      this.cb.onChange('geometry', false);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private addMoatTypeSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Крепостной ров (связан с водой)</span>';

    const select = document.createElement('select');
    const opts: { value: MoatType; label: string }[] = [
      { value: 'none', label: 'Без рва' },
      { value: 'water', label: 'Водный ров (питается от реки)' },
      { value: 'dry', label: 'Сухой ров с кольями (без реки)' },
    ];
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      select.value = this.config.moatType;
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const mt = select.value as MoatType;
      this.config.moatType = mt;
      if (mt === 'water' && this.config.riverMode === 'none') {
        this.config.riverMode = 'edge';
      } else if (mt === 'dry') {
        this.config.riverMode = 'none';
      }
      this.sync();
      this.cb.onChange('geometry', false);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private addRiverModeSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Положение реки</span>';

    const select = document.createElement('select');
    const opts: { value: RiverMode; label: string }[] = [
      { value: 'through', label: 'Через город (набережные + мосты)' },
      { value: 'edge', label: 'Вдоль города (ров уходит в реку)' },
      { value: 'none', label: 'Без реки' },
    ];
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      select.value = this.config.riverMode;
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const rm = select.value as RiverMode;
      this.config.riverMode = rm;
      if (rm === 'none' && this.config.moatType === 'water') {
        this.config.moatType = 'dry';
      } else if (rm !== 'none' && this.config.moatType === 'dry') {
        this.config.moatType = 'water';
      }
      this.sync();
      this.cb.onChange('geometry', false);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private buildLandmarksTab(parent: HTMLElement): void {
    const gTop = this.makeGroup('Режим и пресеты знаковых мест (30 типов)', true, parent);

    this.addCheckbox(
      gTop,
      'Авто-тасование по сиду, масштабу и достатку города',
      'autoShuffleLandmarks',
      'geometry'
    );

    const note = document.createElement('div');
    note.className = 'lm-note';
    note.textContent =
      'При включённом «Авто-тасовании» каждый сид сам подбирает живой набор из 30 знаковых зданий по масштабу и богатству районов (от гильдий, банков и казино до королевских дворцов). Можно также задать точное количество вручную!';
    gTop.appendChild(note);

    this.addRange(gTop, 'Масштаб знаковых зданий', 'landmarkScale', 0.72, 1.4, 0.05, 'geometry');

    const quick = document.createElement('div');
    quick.className = 'preset-row';

    const setPreset = (counts: Partial<LandmarkCountsConfig>, autoMode = false) => {
      this.config.autoShuffleLandmarks = autoMode;
      for (const item of LANDMARK_COUNTER_LABELS) {
        const v = counts[item.key] ?? 0;
        this.config.landmarkCounts[item.key] = v;
        this.config.enabledBuildings[item.key] = autoMode ? true : v > 0;
      }
      this.sync();
      this.cb.onChange('geometry', false);
    };

    const btnAuto = document.createElement('button');
    btnAuto.textContent = 'Авто-микс';
    btnAuto.addEventListener('click', () => {
      this.config.autoShuffleLandmarks = true;
      for (const item of LANDMARK_COUNTER_LABELS) {
        this.config.enabledBuildings[item.key] = true;
      }
      this.sync();
      this.cb.onChange('geometry', false);
    });

    const btnCapital = document.createElement('button');
    btnCapital.textContent = 'Столица';
    btnCapital.addEventListener('click', () =>
      setPreset({
        townhall: 1,
        royal_palace: 1,
        guard_hq: 1,
        barracks: 1,
        prison: 1,
        manor: 2,
        grand_estate: 1,
        courthouse: 1,
        bank: 1,
        trading_house: 1,
        auction_house: 1,
        grand_bazaar: 1,
        casino: 1,
        tavern: 2,
        arena: 1,
        merchants_guild: 1,
        mages_guild: 1,
        fighters_guild: 1,
        craftsmen_guild: 1,
        smithy: 1,
        stables: 1,
        temple: 1,
        library: 1,
        academy: 1,
        hospital: 1,
        theater: 1,
        bathhouse: 1,
      })
    );

    const btnTrade = document.createElement('button');
    btnTrade.textContent = 'Торговый полис';
    btnTrade.addEventListener('click', () =>
      setPreset({
        townhall: 1,
        guard_hq: 1,
        bank: 1,
        trading_house: 2,
        auction_house: 1,
        grand_bazaar: 1,
        casino: 1,
        tavern: 3,
        merchants_guild: 1,
        thieves_guild: 1,
        craftsmen_guild: 1,
        smithy: 2,
        stables: 1,
        temple: 1,
        alchemist_lab: 1,
        bathhouse: 1,
      })
    );

    const btnAllOne = document.createElement('button');
    btnAllOne.textContent = 'Все 30 по 1';
    btnAllOne.addEventListener('click', () => {
      const allOne: Partial<LandmarkCountsConfig> = {};
      for (const item of LANDMARK_COUNTER_LABELS) allOne[item.key] = 1;
      setPreset(allOne);
    });

    const btnZero = document.createElement('button');
    btnZero.textContent = 'Обнулить';
    btnZero.addEventListener('click', () => setPreset({}));

    quick.append(btnAuto, btnCapital, btnTrade, btnAllOne, btnZero);
    gTop.appendChild(quick);

    const gList = this.makeGroup('Выбор знаковых зданий (0–4 шт.)', true, parent);
    for (const cat of LANDMARK_CATEGORIES) {
      const catTitle = document.createElement('div');
      catTitle.className = 'lm-cat-title';
      catTitle.textContent = cat.title;
      gList.appendChild(catTitle);

      const list = document.createElement('div');
      list.className = 'counter-list';

      for (const item of LANDMARK_COUNTER_LABELS.filter((x) => x.cat === cat.id)) {
        const row = document.createElement('div');
        row.className = 'counter-row';

        const name = document.createElement('span');
        name.textContent = item.label;

        const stepper = document.createElement('div');
        stepper.className = 'stepper';

        const btnMinus = document.createElement('button');
        btnMinus.textContent = '−';

        const valSpan = document.createElement('strong');

        const btnPlus = document.createElement('button');
        btnPlus.textContent = '+';

        const syncRow = () => {
          const v = this.config.landmarkCounts[item.key] ?? 0;
          valSpan.textContent = String(v);
          row.classList.toggle('dim', v === 0 && !this.config.autoShuffleLandmarks);
        };
        syncRow();
        this.updaters.push(syncRow);

        btnMinus.addEventListener('click', () => {
          const next = Math.max(0, (this.config.landmarkCounts[item.key] ?? 0) - 1);
          this.config.landmarkCounts[item.key] = next;
          this.config.enabledBuildings[item.key] = next > 0;
          this.config.autoShuffleLandmarks = false;
          this.sync();
          this.cb.onChange('geometry', false);
        });

        btnPlus.addEventListener('click', () => {
          const next = Math.min(4, (this.config.landmarkCounts[item.key] ?? 0) + 1);
          this.config.landmarkCounts[item.key] = next;
          this.config.enabledBuildings[item.key] = next > 0;
          this.config.autoShuffleLandmarks = false;
          this.sync();
          this.cb.onChange('geometry', false);
        });

        stepper.append(btnMinus, valSpan, btnPlus);
        row.append(name, stepper);
        list.appendChild(row);
      }

      gList.appendChild(list);
    }
  }

  private addBackgroundBuildingPicker(parent: HTMLElement): void {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl-row';

    const header = document.createElement('div');
    header.className = 'ctrl-label';
    header.innerHTML = '<span>Фоновая застройка и замки</span>';

    const grid = document.createElement('div');
    grid.className = 'building-grid';

    for (const item of BACKGROUND_BUILDING_LABELS) {
      const chip = document.createElement('label');
      chip.className = 'building-chip';

      const cb = document.createElement('input');
      cb.type = 'checkbox';

      const span = document.createElement('span');
      span.textContent = item.label;

      const syncCb = () => {
        cb.checked = Boolean(this.config.enabledBuildings[item.key]);
      };
      syncCb();
      this.updaters.push(syncCb);

      cb.addEventListener('change', () => {
        this.config.enabledBuildings[item.key] = cb.checked;
        if (item.key === 'castle') {
          this.config.hasCitadel = cb.checked;
          this.config.citadelCount = cb.checked ? Math.max(1, this.config.citadelCount) : 0;
          this.sync();
        }
        this.cb.onChange('geometry', false);
      });

      chip.append(cb, span);
      grid.appendChild(chip);
    }

    wrap.append(header, grid);
    parent.appendChild(wrap);
  }

  private addScaleSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Масштаб поселения</span>';

    const select = document.createElement('select');
    const opts: { value: CityScale; label: string }[] = [
      { value: 'small', label: 'Малый город (180×122)' },
      { value: 'large', label: 'Большой город (220×150)' },
      { value: 'huge', label: 'Огромный порт-крепость (265×175)' },
    ];
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      select.value = this.config.scale;
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const sc = select.value as CityScale;
      Object.assign(this.config, SCALE_PROFILES[sc]);
      this.config.enabledBuildings.castle = this.config.citadelCount > 0;
      this.sync();
      this.cb.onChange('geometry', true);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private addWallTypeSelect(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Тип основных стен</span>';

    const select = document.createElement('select');
    const opts: { value: WallType; label: string }[] = [
      { value: 'none', label: 'Без стен (открытый город)' },
      { value: 'palisade', label: 'Деревянный частокол + срубы' },
      { value: 'stone', label: 'Каменная стена + башни' },
      { value: 'bastion', label: 'Бастионная крепость' },
    ];
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      select.value = this.config.wallType;
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const wt = select.value as WallType;
      this.config.wallType = wt;
      this.config.hasWalls = wt !== 'none';
      this.cb.onChange('geometry', false);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private addPresets(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'preset-row';
    for (const p of FORM_PRESETS) {
      const btn = document.createElement('button');
      btn.textContent = p.label;
      btn.addEventListener('click', () => {
        Object.assign(this.config, p.patch);
        this.sync();
        this.cb.onChange('geometry', true);
      });
      row.appendChild(btn);
    }
    parent.appendChild(row);
  }

  private addSeedRow(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';

    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = '<span>Seed (сид мира)</span>';

    const wrap = document.createElement('div');
    wrap.className = 'seed-row';

    const input = document.createElement('input');
    input.type = 'number';
    input.value = String(this.config.seed);
    input.addEventListener('change', () => {
      const n = parseInt(input.value, 10);
      if (!Number.isNaN(n)) {
        this.config.seed = n;
        this.cb.onChange('geometry', false);
      }
    });

    const btnDice = document.createElement('button');
    btnDice.textContent = '🎲';
    btnDice.title = 'Случайный сид';
    btnDice.addEventListener('click', () => {
      this.config.seed = Math.floor(Math.random() * 999999);
      this.sync();
      this.cb.onChange('geometry', false);
    });

    this.updaters.push(() => {
      input.value = String(this.config.seed);
    });

    wrap.append(input, btnDice);
    row.append(lbl, wrap);
    parent.appendChild(row);
  }

  private addRange(
    parent: HTMLElement,
    label: string,
    key: keyof CityConfig,
    min: number,
    max: number,
    step: number,
    kind: ChangeKind,
    refit = false
  ): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';

    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    const text = document.createElement('span');
    text.textContent = label;
    const val = document.createElement('strong');
    lbl.append(text, val);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);

    const fmt = (v: number) => (step < 1 ? v.toFixed(step < 0.1 ? 2 : 1) : String(Math.round(v)));

    const syncVal = () => {
      const raw = this.config[key] as number | undefined;
      const v = typeof raw === 'number' && !Number.isNaN(raw) ? raw : min;
      input.value = String(v);
      val.textContent = fmt(v);
    };
    syncVal();
    this.updaters.push(syncVal);

    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      (this.config as unknown as Record<string, number>)[key] = v;
      val.textContent = fmt(v);
      this.cb.onChange(kind, refit);
    });

    row.append(lbl, input);
    parent.appendChild(row);
  }

  private addCheckbox(
    parent: HTMLElement,
    label: string,
    key: keyof CityConfig,
    kind: ChangeKind
  ): void {
    const row = document.createElement('label');
    row.className = 'ctrl-row inline';
    row.style.cursor = 'pointer';

    const span = document.createElement('span');
    span.textContent = label;
    span.style.color = 'var(--text)';
    span.style.fontSize = '12px';

    const input = document.createElement('input');
    input.type = 'checkbox';

    const syncVal = () => {
      input.checked = Boolean(this.config[key]);
    };
    syncVal();
    this.updaters.push(syncVal);

    input.addEventListener('change', () => {
      (this.config as unknown as Record<string, boolean>)[key] = input.checked;
      this.cb.onChange(kind, false);
    });

    row.append(span, input);
    parent.appendChild(row);
  }

  private addSelect(
    parent: HTMLElement,
    label: string,
    key: keyof CityConfig,
    options: { value: string; label: string }[],
    kind: ChangeKind,
    asNumber = false
  ): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';

    const lbl = document.createElement('div');
    lbl.className = 'ctrl-label';
    lbl.innerHTML = `<span>${label}</span>`;

    const select = document.createElement('select');
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }

    const syncVal = () => {
      const raw = this.config[key];
      select.value = raw !== undefined ? String(raw) : (options[0]?.value ?? '');
    };
    syncVal();
    this.updaters.push(syncVal);

    select.addEventListener('change', () => {
      const val = asNumber ? parseFloat(select.value) : select.value;
      (this.config as unknown as Record<string, string | number>)[key] = val;
      this.cb.onChange(kind, false);
    });

    row.append(lbl, select);
    parent.appendChild(row);
  }

  private addConfigActions(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'preset-row';

    const btnReset = document.createElement('button');
    btnReset.textContent = 'Сброс';
    btnReset.addEventListener('click', () => {
      const keepSeed = this.config.seed;
      Object.assign(this.config, DEFAULT_CONFIG, {
        seed: keepSeed,
        enabledBuildings: { ...DEFAULT_ENABLED_BUILDINGS },
        landmarkCounts: { ...DEFAULT_LANDMARK_COUNTS },
      });
      this.sync();
      this.cb.onChange('geometry', true);
    });

    const btnSave = document.createElement('button');
    btnSave.textContent = 'Сохранить JSON';
    btnSave.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(this.config, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `city_config_seed${this.config.seed}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    const btnLoad = document.createElement('button');
    btnLoad.textContent = 'Загрузить конфиг';
    btnLoad.addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.json,.geojson';
      inp.addEventListener('change', async () => {
        const file = inp.files?.[0];
        if (!file) return;
        try {
          const rawText = await file.text();
          const parsed = JSON.parse(rawText) as Record<string, unknown>;
          // Авто-распознавание Watabou GeoJSON (feywall.json / blood_lodge.json)
          if (parsed && parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
            if (this.cb.onImportWatabou) {
              this.cb.onImportWatabou(rawText, file.name);
              return;
            }
          }
          const cfg = parsed as Partial<CityConfig>;
          Object.assign(this.config, DEFAULT_CONFIG, cfg, {
            enabledBuildings: {
              ...DEFAULT_ENABLED_BUILDINGS,
              ...(cfg.enabledBuildings ?? {}),
            },
            landmarkCounts: {
              ...DEFAULT_LANDMARK_COUNTS,
              ...(cfg.landmarkCounts ?? {}),
            },
          });
          this.config.hasWalls = this.config.wallType !== 'none';
          this.config.hasInnerWall = this.config.innerWallType !== 'none';
          this.config.hasCitadel = this.config.citadelCount > 0;
          this.sync();
          this.cb.onChange('geometry', true);
        } catch {
          alert('Не удалось прочитать JSON-файл.');
        }
      });
      inp.click();
    });

    const btnWatabou = document.createElement('button');
    btnWatabou.className = 'watabou-btn';
    btnWatabou.textContent = 'Импорт Watabou JSON';
    btnWatabou.title = 'Загрузить GeoJSON из Watabou MFCG (feywall.json) или Village Generator (blood_lodge.json)';
    btnWatabou.addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.json,.geojson';
      inp.addEventListener('change', async () => {
        const file = inp.files?.[0];
        if (!file) return;
        try {
          const rawText = await file.text();
          if (this.cb.onImportWatabou) {
            this.cb.onImportWatabou(rawText, file.name);
          }
        } catch (err) {
          alert(err instanceof Error ? err.message : 'Ошибка импорта Watabou JSON.');
        }
      });
      inp.click();
    });

    row.append(btnReset, btnSave, btnLoad, btnWatabou);
    parent.appendChild(row);
  }

  private addLocalTexturesFolderPicker(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';

    const status = document.createElement('div');
    status.className = 'tex-status-badge';
    this.textureStatusEl = status;
    this.refreshTextureStatus();

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ctrl-action-btn';
    btn.textContent = '📁 Подхватить папку Textures с ПК (PNG)';
    btn.title = 'Выбери C:\\Users\\bulba\\Downloads\\Textures — файлы _step_ и .meta игнорируются автоматически';

    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.png,.webp,.jpg,.jpeg';
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.style.display = 'none';

    btn.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      if (!input.files || input.files.length === 0) return;
      status.textContent = 'Загружаем текстуры из папки...';
      const st = await loadCustomTexturesFromFiles(input.files);
      this.refreshTextureStatus();
      if (st.loaded > 0) {
        this.cb.onChange('render', false);
      }
      input.value = '';
    });

    row.append(status, btn, input);
    parent.appendChild(row);
  }


  private addCalendarStatusAndPlay(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';

    const badge = document.createElement('div');
    badge.className = 'cal-status-badge';

    const updateBadge = () => {
      const dt = formatCalendarDate(this.config.dayOfYear);
      const tm = formatTimeOfDay(this.config.timeOfDay);
      const s = SEASON_LABELS_RU[getSeasonForConfig(this.config)];
      const w = WEATHER_LABELS_RU[resolveEffectiveWeather(this.config)];
      badge.textContent = `${dt} (${s}) • ${tm} • ${w}`;
    };
    updateBadge();
    this.updaters.push(updateBadge);

    const btnPlay = document.createElement('button');
    btnPlay.type = 'button';
    btnPlay.className = 'ctrl-action-btn';
    btnPlay.textContent = '▶ Запустить ход времени (365 дней / день-ночь)';
    btnPlay.addEventListener('click', () => {
      const playing = this.cb.onToggleTimePlay?.() ?? false;
      btnPlay.textContent = playing
        ? '⏸ Пауза хода времени'
        : '▶ Запустить ход времени (365 дней / день-ночь)';
    });

    row.append(badge, btnPlay);
    parent.appendChild(row);
  }

  private addTimeQuickButtons(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row preset-grid';
    const presets: { label: string; hour: number }[] = [
      { label: '🌅 Утро', hour: 6.5 },
      { label: '☀️ День', hour: 13.5 },
      { label: '🌇 Закат', hour: 18.75 },
      { label: '🌙 Ночь', hour: 23.0 },
    ];
    for (const p of presets) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'preset-btn';
      b.textContent = p.label;
      b.addEventListener('click', () => {
        this.config.timeOfDay = p.hour;
        this.sync();
        this.cb.onChange('render', false);
      });
      row.appendChild(b);
    }
    parent.appendChild(row);
  }


  private addSeasonQuickButtons(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row preset-grid';
    const seasons: { label: string; day: number }[] = [
      { label: '🌱 Весна', day: 105 },
      { label: '☀️ Лето', day: 195 },
      { label: '🍂 Осень', day: 285 },
      { label: '❄️ Зима', day: 15 },
    ];
    for (const s of seasons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'preset-btn';
      b.textContent = s.label;
      b.addEventListener('click', () => {
        this.config.seasonMode = 'auto';
        this.config.dayOfYear = s.day;
        this.sync();
        this.cb.onChange('render', false);
      });
      row.appendChild(b);
    }
    parent.appendChild(row);
  }

  private addDayStepButtons(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row preset-grid';
    const steps: { label: string; delta: number }[] = [
      { label: '−7 дн', delta: -7 },
      { label: '−1 дн', delta: -1 },
      { label: '+1 дн', delta: 1 },
      { label: '+7 дн', delta: 7 },
      { label: '+30 дн', delta: 30 },
    ];
    for (const st of steps) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'preset-btn';
      b.textContent = st.label;
      b.addEventListener('click', () => {
        const cur = this.config.dayOfYear ?? 172;
        this.config.dayOfYear = ((cur - 1 + st.delta + 3650) % 365) + 1;
        this.sync();
        this.cb.onChange('render', false);
      });
      row.appendChild(b);
    }
    parent.appendChild(row);
  }


  private addGmSandboxTools(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'ctrl-row';

    const btnGrid = document.createElement('div');
    btnGrid.className = 'preset-grid';

    const outBox = document.createElement('div');
    outBox.className = 'gm-roll-box hidden';

    const btnRumor = document.createElement('button');
    btnRumor.type = 'button';
    btnRumor.className = 'preset-btn';
    btnRumor.textContent = '🗣️ Случайный слух';
    btnRumor.addEventListener('click', () => {
      const rum = GM_RUMORS_POOL[Math.floor(Math.random() * GM_RUMORS_POOL.length)];
      outBox.classList.remove('hidden');
      outBox.innerHTML = `<strong>🗣️ Городской слух:</strong><br>${rum}`;
    });

    const btnEnc = document.createElement('button');
    btnEnc.type = 'button';
    btnEnc.className = 'preset-btn';
    btnEnc.textContent = '⚔️ Столкновение (d6/2d6)';
    btnEnc.addEventListener('click', () => {
      const ev = rollGmEncounterEvent();
      outBox.classList.remove('hidden');
      outBox.innerHTML =
        `<strong>⚔️ Городское столкновение:</strong><br>${ev.text}` +
        `<div class="gm-roll-meta">Дистанция (d6=${ev.distRoll}): <b>${ev.distLabel}</b><br>` +
        `Реакция (2d6=${ev.reactRoll}): <b>${ev.reactLabel}</b></div>`;
    });

    btnGrid.append(btnRumor, btnEnc);
    row.append(btnGrid, outBox);
    parent.appendChild(row);
  }

}
