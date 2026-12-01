import { DEFAULT_CONFIG, type CityConfig } from '../types';

export type ChangeKind = 'geometry' | 'render' | 'grid' | 'export_only';

export interface ControlsCallbacks {
  onChange: (kind: ChangeKind, refit?: boolean) => void;
}

interface PresetDef {
  label: string;
  patch: Partial<CityConfig>;
}

const PRESETS: PresetDef[] = [
  {
    label: 'TTS 2:1',
    patch: { gridWidth: 110, gridHeight: 60, pxPerCell: 64, hasWalls: true, plazaCount: 2, gateCount: 3 },
  },
  {
    label: 'Длинный',
    patch: { gridWidth: 140, gridHeight: 65, pxPerCell: 56, hasWalls: true, plazaCount: 3, gateCount: 4 },
  },
  {
    label: 'Квадрат',
    patch: { gridWidth: 90, gridHeight: 90, pxPerCell: 64, hasWalls: true, plazaCount: 2, gateCount: 4 },
  },
  {
    label: 'Квартал (без стен)',
    patch: { gridWidth: 70, gridHeight: 50, pxPerCell: 70, hasWalls: false, plazaCount: 1, gateCount: 3 },
  },
];

export class ControlsPanel {
  private root: HTMLElement;
  private config: CityConfig;
  private cb: ControlsCallbacks;
  private updaters: (() => void)[] = [];

  constructor(root: HTMLElement, config: CityConfig, cb: ControlsCallbacks) {
    this.root = root;
    this.config = config;
    this.cb = cb;
    this.build();
  }

  /** Синхронизирует все контролы с текущим объектом config (например, после смены сида или пресета) */
  sync(): void {
    for (const fn of this.updaters) fn();
  }

  private build(): void {
    this.root.innerHTML = '';
    this.updaters = [];

    // --- 1. Карта, сид и пресеты ---
    const gMap = this.makeGroup('Карта, сид и пресеты', true);
    this.addPresets(gMap);
    this.addSeedRow(gMap);
    this.addRange(gMap, 'Ширина (клеток)', 'gridWidth', 40, 180, 5, 'geometry', true);
    this.addRange(gMap, 'Высота (клеток)', 'gridHeight', 40, 150, 5, 'geometry', true);
    this.addSelect(
      gMap,
      'Масштаб PNG (px/клетка)',
      'pxPerCell',
      [
        { value: '48', label: '48 px (лёгкий для больших карт)' },
        { value: '56', label: '56 px (оптимум 140×65)' },
        { value: '64', label: '64 px (стандарт TTS)' },
        { value: '70', label: '70 px (Roll20 / детальный)' },
        { value: '96', label: '96 px (ультра — для малых карт)' },
      ],
      'export_only',
      true
    );
    this.addConfigActions(gMap);

    // --- 2. Городская стена и башни ---
    const gWall = this.makeGroup('Городская стена и башни', true);
    this.addCheckbox(gWall, 'Каменная стена вокруг города', 'hasWalls', 'geometry');
    this.addRange(gWall, 'Отступ от края карты', 'wallMargin', 3, 14, 0.5, 'geometry');
    this.addRange(gWall, 'Толщина стены', 'wallThickness', 1.4, 3.6, 0.2, 'geometry');
    this.addRange(gWall, 'Неровность контура', 'wallJitter', 0, 1, 0.05, 'geometry');
    this.addRange(gWall, 'Количество ворот', 'gateCount', 2, 4, 1, 'geometry');
    this.addRange(gWall, 'Количество башен', 'towerCount', 0, 18, 1, 'geometry');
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
    this.addRange(gWall, 'Размер башен', 'towerRadius', 1.8, 3.8, 0.1, 'geometry');

    // --- 3. Площади и дороги ---
    const gRoads = this.makeGroup('Площади и кривые дороги', false);
    this.addRange(gRoads, 'Количество площадей', 'plazaCount', 0, 3, 1, 'geometry');
    this.addSelect(
      gRoads,
      'Форма площадей',
      'plazaShape',
      [
        { value: 'mix', label: 'Микс (круг / трапеция / полигон)' },
        { value: 'circle', label: 'Круглые / овальные' },
        { value: 'trapezoid', label: 'Трапеции' },
        { value: 'polygon', label: 'Неправильные полигоны' },
      ],
      'geometry'
    );
    this.addRange(gRoads, 'Размер площадей', 'plazaScale', 0.6, 1.5, 0.05, 'geometry');
    this.addRange(gRoads, 'Извилистость дорог', 'roadCurviness', 0, 1, 0.05, 'geometry');
    this.addRange(gRoads, 'Ширина главных дорог', 'mainRoadWidth', 3.0, 6.0, 0.2, 'geometry');
    this.addRange(gRoads, 'Плотность улиц', 'streetDensity', 0, 1, 0.05, 'geometry');
    this.addRange(gRoads, 'Плотность узких переулков', 'alleyDensity', 0, 1, 0.05, 'geometry');

    // --- 4. Дома и застройка ---
    const gLots = this.makeGroup('Дома и застройка (Метод А / Б)', false);
    this.addRange(gLots, 'Плотность застройки', 'buildingDensity', 0.25, 1, 0.05, 'geometry');
    this.addRange(gLots, 'Доля повёрнутых (Метод Б)', 'rotatedHouseRatio', 0, 1, 0.05, 'geometry');
    this.addRange(gLots, 'Мин. размер дома', 'minHouseSize', 5, 10, 0.5, 'geometry');
    this.addRange(gLots, 'Макс. размер дома', 'maxHouseSize', 9, 18, 0.5, 'geometry');
    this.addRange(gLots, 'Зазор между домами', 'buildingGap', 0.6, 2.6, 0.1, 'geometry');
    this.addRange(gLots, 'Шанс Г-образных домов', 'lShapeChance', 0, 0.8, 0.05, 'geometry');

    // --- 5. Интерьеры и декор ---
    const gInt = this.makeGroup('Комнаты, двери и декор', false);
    this.addRange(gInt, 'Дробление на комнаты', 'roomSplitDetail', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Доп. кольцевые двери', 'extraDoorChance', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Плотность мебели внутри', 'furnitureDensity', 0, 1, 0.05, 'geometry');
    this.addRange(gInt, 'Уличный декор и деревья', 'streetPropsDensity', 0, 1, 0.05, 'geometry');

    // --- 6. Визуал и сетка TTS ---
    const gVis = this.makeGroup('Визуал и сетка D&D', true);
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

  private addPresets(parent: HTMLElement): void {
    const row = document.createElement('div');
    row.className = 'preset-row';
    for (const p of PRESETS) {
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
      Object.assign(this.config, DEFAULT_CONFIG, { seed: keepSeed });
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
          Object.assign(this.config, DEFAULT_CONFIG, parsed);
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
