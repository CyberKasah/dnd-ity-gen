import {
  DEFAULT_CONFIG,
  DEFAULT_ENABLED_BUILDINGS,
  type BuildingType,
  type CityConfig,
  type CityScale,
  type WallType,
} from '../types';

export type ChangeKind = 'geometry' | 'render' | 'grid' | 'export_only';

export interface ControlsCallbacks {
  onChange: (kind: ChangeKind, refit?: boolean) => void;
}

const SCALE_PROFILES: Record<CityScale, Partial<CityConfig>> = {
  village: {
    scale: 'village',
    cityShape: 'organic',
    layout: 'chaotic',
    buildingMode: 'chaotic',
    gridWidth: 90,
    gridHeight: 60,
    pxPerCell: 70,
    wallType: 'palisade',
    hasWalls: true,
    moatType: 'dry',
    wallMargin: 9,
    hasCitadel: false,
    plazaCount: 1,
    gateCount: 2,
    towerCount: 4,
    streetDensity: 0.42,
    alleyDensity: 0.22,
    hasFields: true,
    fieldDensity: 0.86,
  },
  small: {
    scale: 'small',
    cityShape: 'oval',
    layout: 'organic',
    buildingMode: 'frontage',
    gridWidth: 115,
    gridHeight: 72,
    pxPerCell: 64,
    wallType: 'stone',
    hasWalls: true,
    moatType: 'none',
    wallMargin: 9.5,
    hasCitadel: false,
    plazaCount: 1,
    gateCount: 3,
    towerCount: 8,
    streetDensity: 0.55,
    alleyDensity: 0.35,
    hasFields: true,
    fieldDensity: 0.8,
  },
  large: {
    scale: 'large',
    cityShape: 'organic',
    layout: 'organic',
    buildingMode: 'frontage',
    gridWidth: 145,
    gridHeight: 90,
    pxPerCell: 64,
    wallType: 'stone',
    hasWalls: true,
    moatType: 'water',
    wallMargin: 11,
    hasCitadel: true,
    plazaCount: 2,
    gateCount: 4,
    towerCount: 10,
    streetDensity: 0.58,
    alleyDensity: 0.38,
    hasFields: true,
    fieldDensity: 0.78,
  },
  huge: {
    scale: 'huge',
    cityShape: 'octagon',
    layout: 'radial',
    buildingMode: 'dense_row',
    gridWidth: 175,
    gridHeight: 105,
    pxPerCell: 48,
    wallType: 'bastion',
    hasWalls: true,
    moatType: 'water',
    wallMargin: 12,
    hasCitadel: true,
    plazaCount: 3,
    gateCount: 4,
    towerCount: 14,
    streetDensity: 0.72,
    alleyDensity: 0.55,
    hasFields: true,
    fieldDensity: 0.75,
  },
};

const FORM_PRESETS: { label: string; patch: Partial<CityConfig> }[] = [
  { label: 'TTS 2:1', patch: { gridWidth: 145, gridHeight: 75, pxPerCell: 56 } },
  { label: 'Длинный', patch: { gridWidth: 170, gridHeight: 75, pxPerCell: 48 } },
  { label: 'Квадрат', patch: { gridWidth: 115, gridHeight: 115, pxPerCell: 56 } },
];

const BUILDING_LABELS: { key: BuildingType; label: string }[] = [
  { key: 'house', label: 'Жилые дома' },
  { key: 'tavern', label: 'Таверны' },
  { key: 'shop', label: 'Лавки / магазины' },
  { key: 'smithy', label: 'Кузницы' },
  { key: 'stables', label: 'Конюшни' },
  { key: 'townhall', label: 'Ратуша' },
  { key: 'temple', label: 'Храмы' },
  { key: 'barracks', label: 'Казармы' },
  { key: 'warehouse', label: 'Склады' },
  { key: 'manor', label: 'Особняки' },
  { key: 'castle', label: 'Замок / Цитадель' },
];

export class ControlsPanel {
  private root: HTMLElement;
  private config: CityConfig;
  private cb: ControlsCallbacks;
  private updaters: (() => void)[] = [];

  constructor(root: HTMLElement, config: CityConfig, cb: ControlsCallbacks) {
    this.root = root;
    this.config = config;
    // Отвязываем вложенный объект enabledBuildings от DEFAULT_CONFIG
    this.config.enabledBuildings = {
      ...DEFAULT_ENABLED_BUILDINGS,
      ...this.config.enabledBuildings,
    };
    this.cb = cb;
    this.build();
  }

  sync(): void {
    for (const fn of this.updaters) fn();
  }

  private build(): void {
    this.root.innerHTML = '';
    this.updaters = [];

    // --- 1. Масштаб, форма, планировка и сид ---
    const gMap = this.makeGroup('Масштаб, форма и планировка', true);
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
      'Планировка улиц',
      'layout',
      [
        { value: 'chaotic', label: 'Хаотичная (средневековый лабиринт)' },
        { value: 'organic', label: 'Органическая (Т-кварталы)' },
        { value: 'radial', label: 'Радиально-кольцевая' },
        { value: 'linear', label: 'Линейная (вдоль тракта)' },
        { value: 'grid', label: 'Регулярная (сетка)' },
      ],
      'geometry'
    );
    this.addPresets(gMap);
    this.addSeedRow(gMap);
    this.addRange(gMap, 'Ширина (клеток)', 'gridWidth', 60, 200, 5, 'geometry', true);
    this.addRange(gMap, 'Высота (клеток)', 'gridHeight', 45, 160, 5, 'geometry', true);
    this.addSelect(
      gMap,
      'Масштаб PNG (px/клетка)',
      'pxPerCell',
      [
        { value: '48', label: '48 px (для огромных карт)' },
        { value: '56', label: '56 px (оптимум 135–175 кл.)' },
        { value: '64', label: '64 px (стандарт TTS)' },
        { value: '70', label: '70 px (детальный)' },
        { value: '96', label: '96 px (ультра)' },
      ],
      'export_only',
      true
    );
    this.addConfigActions(gMap);

    // --- 2. Застройка и выбор зданий ---
    const gLots = this.makeGroup('Застройка и выбор зданий', true);
    this.addSelect(
      gLots,
      'Тип застройки кварталов',
      'buildingMode',
      [
        { value: 'frontage', label: 'Фасадная вдоль улиц (с дворами)' },
        { value: 'chaotic', label: 'Хаотичная (разные углы и проулки)' },
        { value: 'dense_row', label: 'Плотная рядная (вплотную)' },
      ],
      'geometry'
    );
    this.addBuildingPicker(gLots);
    this.addRange(gLots, 'Плотность застройки', 'buildingDensity', 0.35, 1, 0.05, 'geometry');
    this.addRange(gLots, 'Мин. размер дома', 'minHouseSize', 4.5, 9, 0.5, 'geometry');
    this.addRange(gLots, 'Макс. размер дома', 'maxHouseSize', 8.0, 14.5, 0.5, 'geometry');
    this.addRange(gLots, 'Зазор между домами', 'buildingGap', 0.3, 2.2, 0.05, 'geometry');
    this.addRange(gLots, 'Повёрнутые дома вдоль улиц', 'rotatedHouseRatio', 0, 1, 0.05, 'geometry');
    this.addRange(gLots, 'Шанс Г-образных домов', 'lShapeChance', 0, 0.75, 0.05, 'geometry');
    this.addCheckbox(gLots, 'Заборы внутренних дворов', 'courtyardFences', 'geometry');

    // --- 3. Укрепления, ров и цитадель ---
    const gWall = this.makeGroup('Укрепления, ров и цитадель', true);
    this.addWallTypeSelect(gWall);
    this.addSelect(
      gWall,
      'Крепостной ров',
      'moatType',
      [
        { value: 'none', label: 'Без рва' },
        { value: 'water', label: 'Ров с водой + мосты' },
        { value: 'dry', label: 'Сухой земляной ров с кольями' },
      ],
      'geometry'
    );
    this.addRange(gWall, 'Ширина рва', 'moatWidth', 2.0, 6.2, 0.2, 'geometry');
    this.addRange(gWall, 'Отступ стен от края карты', 'wallMargin', 4, 20, 0.5, 'geometry');
    this.addRange(gWall, 'Толщина стены', 'wallThickness', 1.4, 3.4, 0.2, 'geometry');
    this.addRange(gWall, 'Неровность контура', 'wallJitter', 0, 1, 0.05, 'geometry');
    this.addRange(gWall, 'Количество ворот', 'gateCount', 2, 4, 1, 'geometry');
    this.addRange(gWall, 'Башен / бастионов', 'towerCount', 0, 18, 1, 'geometry');
    this.addSelect(
      gWall,
      'Форма башен',
      'towerShape',
      [
        { value: 'mix', label: 'Микс (круглые на углах)' },
        { value: 'round', label: 'Только круглые' },
        { value: 'square', label: 'Только квадратные' },
      ],
      'geometry'
    );
    this.addRange(gWall, 'Размер башен', 'towerRadius', 1.7, 3.4, 0.1, 'geometry');
    this.addCheckbox(gWall, 'Внутренняя цитадель (замок)', 'hasCitadel', 'geometry');
    this.addRange(gWall, 'Размер цитадели', 'citadelScale', 0.65, 1.35, 0.05, 'geometry');

    // --- 4. Река, русла, мосты и поля ---
    const gEnv = this.makeGroup('Река, русла, мосты и поля', true);
    this.addSelect(
      gEnv,
      'Река и русла',
      'riverMode',
      [
        { value: 'island', label: 'Раздвоение на 2 русла + остров' },
        { value: 'confluence', label: 'Слияние двух рек (приток)' },
        { value: 'meander', label: 'Извилистое русло (меандры + косы)' },
        { value: 'edge', label: 'Вдоль окраины города' },
        { value: 'none', label: 'Без реки' },
      ],
      'geometry'
    );
    this.addRange(gEnv, 'Ширина русла', 'riverWidth', 3.0, 9.5, 0.2, 'geometry');
    this.addRange(gEnv, 'Извилистость реки', 'riverCurviness', 0.1, 1.0, 0.05, 'geometry');
    this.addRange(gEnv, 'Макс. количество мостов', 'maxBridges', 1, 8, 1, 'geometry');
    this.addCheckbox(gEnv, 'Поля и сады за стенами', 'hasFields', 'geometry');
    this.addRange(gEnv, 'Плотность полей', 'fieldDensity', 0, 1, 0.05, 'geometry');

    // --- 5. Улицы и площади ---
    const gRoads = this.makeGroup('Улицы, переулки и площади', false);
    this.addCheckbox(gRoads, 'Кольцевая дорога вдоль стен', 'hasRingRoad', 'geometry');
    this.addRange(gRoads, 'Ширина главных трактов', 'mainRoadWidth', 2.2, 5.0, 0.2, 'geometry');
    this.addRange(gRoads, 'Ширина обычных улиц', 'streetWidth', 1.4, 3.4, 0.1, 'geometry');
    this.addRange(gRoads, 'Ширина переулков', 'alleyWidth', 1.0, 2.2, 0.1, 'geometry');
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

    // --- 6. Интерьеры, мебель и зелень ---
    const gInt = this.makeGroup('Комнаты, мебель и зелень', false);
    this.addRange(gInt, 'Дробление на комнаты', 'roomSplitDetail', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Доп. кольцевые двери', 'extraDoorChance', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Плотность мебели внутри', 'furnitureDensity', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Уличный декор и фонари', 'streetPropsDensity', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Зелень (деревья, кусты, сады)', 'greeneryDensity', 0, 1, 0.05, 'geometry');

    // --- 7. Визуал, районы и сетка TTS ---
    const gVis = this.makeGroup('Визуал, районы и сетка D&D', true);
    this.addCheckbox(gVis, 'Показать районы и коды локаций', 'showDistricts', 'render');
    this.addRange(gVis, 'Интенсивность теней', 'shadowIntensity', 0, 1, 0.05, 'render');
    this.addRange(gVis, 'Детализация брусчатки', 'cobbleDetail', 0, 1, 0.05, 'render');
    this.addCheckbox(gVis, 'Показывать сетку 5×5 фт', 'showGrid', 'grid');
    this.addRange(gVis, 'Прозрачность сетки', 'gridOpacity', 0.05, 0.55, 0.02, 'grid');
  }

  private makeGroup(title: string, open: boolean): HTMLElement {
    const details = document.createElement('details');
    details.className = 'ctrl-group';
    details.open = open;

    const summary = document.createElement('summary');
    summary.textContent = title;
    const body = document.createElement('div');
    body.className = 'ctrl-body';

    details.append(summary, body);
    this.root.appendChild(details);
    return body;
  }

  private addBuildingPicker(parent: HTMLElement): void {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl-row';

    const header = document.createElement('div');
    header.className = 'ctrl-label';
    header.innerHTML = '<span>Какие здания строить</span>';

    const quick = document.createElement('div');
    quick.className = 'preset-row';

    const btnAll = document.createElement('button');
    btnAll.textContent = 'Все';
    btnAll.addEventListener('click', () => {
      for (const b of BUILDING_LABELS) this.config.enabledBuildings[b.key] = true;
      this.config.hasCitadel = true;
      this.sync();
      this.cb.onChange('geometry', false);
    });

    const btnHousesOnly = document.createElement('button');
    btnHousesOnly.textContent = 'Только дома';
    btnHousesOnly.addEventListener('click', () => {
      for (const b of BUILDING_LABELS) {
        this.config.enabledBuildings[b.key] = b.key === 'house';
      }
      this.config.hasCitadel = false;
      this.sync();
      this.cb.onChange('geometry', false);
    });

    const btnTrade = document.createElement('button');
    btnTrade.textContent = 'Торговый';
    btnTrade.addEventListener('click', () => {
      const set = new Set<BuildingType>(['house', 'shop', 'tavern', 'warehouse', 'stables', 'townhall']);
      for (const b of BUILDING_LABELS) {
        this.config.enabledBuildings[b.key] = set.has(b.key);
      }
      this.config.hasCitadel = false;
      this.sync();
      this.cb.onChange('geometry', false);
    });

    quick.append(btnAll, btnHousesOnly, btnTrade);

    const grid = document.createElement('div');
    grid.className = 'building-grid';

    for (const item of BUILDING_LABELS) {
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
          this.sync();
        }
        this.cb.onChange('geometry', false);
      });

      chip.append(cb, span);
      grid.appendChild(chip);
    }

    wrap.append(header, quick, grid);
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
      { value: 'village', label: 'Деревня / Острог (90×60)' },
      { value: 'small', label: 'Малый город (115×72)' },
      { value: 'large', label: 'Большой город (145×90)' },
      { value: 'huge', label: 'Огромная крепость (175×105)' },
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
    lbl.innerHTML = '<span>Тип городских стен</span>';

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
      const v = this.config[key] as number;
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
      if (key === 'hasCitadel') {
        this.config.enabledBuildings.castle = input.checked;
        this.sync();
      }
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
      select.value = String(this.config[key]);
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
    btnLoad.textContent = 'Загрузить JSON';
    btnLoad.addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.json';
      inp.addEventListener('change', async () => {
        const file = inp.files?.[0];
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text()) as Partial<CityConfig>;
          Object.assign(this.config, DEFAULT_CONFIG, parsed, {
            enabledBuildings: {
              ...DEFAULT_ENABLED_BUILDINGS,
              ...(parsed.enabledBuildings ?? {}),
            },
          });
          this.config.hasWalls = this.config.wallType !== 'none';
          this.sync();
          this.cb.onChange('geometry', true);
        } catch {
          alert('Не удалось прочитать JSON-конфиг.');
        }
      });
      inp.click();
    });

    row.append(btnReset, btnSave, btnLoad);
    parent.appendChild(row);
  }
}
