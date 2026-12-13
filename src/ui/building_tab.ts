import type { Building, CityData, Floor, Vec2 } from '../types';
import {
  exportUndergroundPNG,
  hitTestUnderground,
  renderUndergroundBattlemap,
  type UndergroundHitResult,
  type UndergroundRenderOptions,
} from '../render/sewers';
import { createTexturePack } from '../render/textures';
import {
  computeBuildingDetailBounds,
  computeBuildingSheetGeometry,
  detailLocalToWorld,
  exportBuildingSheetPNG,
  findHitStairIndex,
  renderBuildingDetail,
  renderBuildingMultiFloorSheet,
  type BuildingDetailOptions,
  type BuildingDetailTransform,
  type BuildingSheetLayout,
} from '../render/building_detail';

interface OpenBuildingTab {
  buildingId: string;
  floorLevel: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
  fitted: boolean;
  showGrid: boolean;
  showLabels: boolean;
  showLighting: boolean;
  tacticalScale: number;
  hoveredStairIdx: number;
  viewLayout: BuildingSheetLayout;
}

/**
 * Менеджер верхних вкладок вьюпорта:
 * - «🗺️ Карта города» (основной холст)
 * - Индивидуальные детальные вкладки зданий, открываемые по 2× ПКМ (или кнопкой из карточки).
 */
export class BuildingTabsManager {
  private viewportEl: HTMLElement;
  private tabBarEl: HTMLElement;
  private detailOverlayEl: HTMLElement;
  private toolbarEl: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private ugCardEl: HTMLElement;
  private onToggleThemeDrawer?: () => boolean;
  private onJumpToSurface?: (pt: Vec2) => void;
  private onCityMutated?: () => void;
  private themeDrawerOpen = false;

  private city: CityData;
  private tabs: OpenBuildingTab[] = [];
  private activeTabId: string | null = null; // null = карта города, '__underground__' = карта подземелья
  private undergroundState = {
    zoom: 12,
    offsetX: 0,
    offsetY: 0,
    fitted: false,
    showSurfaceGhost: true,
    showGrid: true,
    showLabels: true,
    showLighting: true,
    selectedChamberId: null as string | null,
    selectedNodeId: null as string | null,
  };

  private isDragging = false;
  private didDrag = false;
  private lastX = 0;
  private lastY = 0;
  private downX = 0;
  private downY = 0;

  constructor(
    viewportEl: HTMLElement,
    city: CityData,
    hooks?: {
      onToggleThemeDrawer?: () => boolean;
      onJumpToSurface?: (pt: Vec2) => void;
      onCityMutated?: () => void;
    }
  ) {
    this.viewportEl = viewportEl;
    this.city = city;
    this.onToggleThemeDrawer = hooks?.onToggleThemeDrawer;
    this.onJumpToSurface = hooks?.onJumpToSurface;
    this.onCityMutated = hooks?.onCityMutated;

    // 1. Верхняя панель вкладок
    this.tabBarEl = document.createElement('div');
    this.tabBarEl.id = 'viewport-tabs';
    this.viewportEl.appendChild(this.tabBarEl);

    // 2. Полноразмерный контейнер детального плана дома
    this.detailOverlayEl = document.createElement('div');
    this.detailOverlayEl.id = 'building-detail-view';
    this.detailOverlayEl.className = 'hidden';

    this.toolbarEl = document.createElement('div');
    this.toolbarEl.className = 'bd-toolbar';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'bd-canvas';
    this.ctx = this.canvas.getContext('2d')!;

    this.ugCardEl = document.createElement('div');
    this.ugCardEl.className = 'ug-info-card hidden';
    this.detailOverlayEl.append(this.toolbarEl, this.canvas, this.ugCardEl);
    this.viewportEl.appendChild(this.detailOverlayEl);

    this.attachEvents();
    window.addEventListener('resize', () => {
      if (this.activeTabId) this.resizeAndDraw();
    });
    this.renderTabBar();
  }

  setCity(city: CityData): void {
    this.city = city;
    // Удаляем вкладки зданий, которых больше нет после новой генерации
    const existingIds = new Set(city.buildings.map((b) => b.id));
    this.tabs = this.tabs.filter((t) => existingIds.has(t.buildingId));
    this.undergroundState.fitted = false;
    this.undergroundState.selectedChamberId = null;
    if (this.activeTabId && this.activeTabId !== '__underground__' && !existingIds.has(this.activeTabId)) {
      this.activeTabId = null;
    }
    this.syncVisibility();
    this.renderTabBar();
    if (this.activeTabId) {
      this.renderToolbar();
      this.draw();
    }
  }

  isDetailOpen(): boolean {
    return this.activeTabId !== null;
  }

  openBuilding(building: Building): void {
    let tab = this.tabs.find((t) => t.buildingId === building.id);
    if (!tab) {
      tab = {
        buildingId: building.id,
        floorLevel: 0,
        zoom: 40,
        offsetX: 0,
        offsetY: 0,
        fitted: false,
        showGrid: true,
        showLabels: true,
        showLighting: true,
        tacticalScale: 1.5,
        hoveredStairIdx: -1,
        viewLayout: building.floors.length > 1 ? 'grid_2x2' : 'single',
      };
      this.tabs.push(tab);
    }
    this.activeTabId = building.id;
    this.syncVisibility();
    this.renderTabBar();
    this.renderToolbar();
    this.resizeAndDraw(true);
  }

  closeTab(buildingId: string): void {
    const idx = this.tabs.findIndex((t) => t.buildingId === buildingId);
    if (idx === -1) return;
    this.tabs.splice(idx, 1);
    if (this.activeTabId === buildingId) {
      this.activeTabId = this.tabs[idx]?.buildingId ?? this.tabs[idx - 1]?.buildingId ?? null;
    }
    this.syncVisibility();
    this.renderTabBar();
    if (this.activeTabId) {
      this.renderToolbar();
      this.resizeAndDraw(false);
    }
  }

  activateCityMap(): void {
    this.activeTabId = null;
    this.syncVisibility();
    this.renderTabBar();
  }

  openUnderground(focusChamberId?: string): void {
    this.activeTabId = '__underground__';
    this.undergroundState.selectedChamberId = focusChamberId ?? null;
    this.syncVisibility();
    this.renderTabBar();
    this.renderToolbar();
    if (focusChamberId) {
      this.resizeAndDraw(false);
      this.focusUndergroundChamber(focusChamberId);
    } else {
      this.resizeAndDraw(!this.undergroundState.fitted);
    }
  }

  private focusUndergroundChamber(chamberId: string): void {
    const ch = this.city.sewers?.chambers.find((c) => c.id === chamberId);
    if (!ch) {
      this.fitActive();
      return;
    }
    this.undergroundState.selectedChamberId = ch.id;
    const cw = this.canvas.clientWidth || 900;
    const chH = this.canvas.clientHeight || 650;
    const spanW = Math.max(20, ch.width + 10);
    const spanH = Math.max(16, ch.height + 10);
    const z = Math.min((cw - 48) / spanW, (chH - 48) / spanH);
    this.undergroundState.zoom = Math.max(12, Math.min(72, z));
    this.undergroundState.offsetX = cw * 0.5 - ch.center.x * this.undergroundState.zoom;
    this.undergroundState.offsetY = chH * 0.5 - ch.center.y * this.undergroundState.zoom;
    this.undergroundState.fitted = true;
    const sec = ch.secretId
      ? this.city.sewers?.secretLocations.find((s) => s.id === ch.secretId) ?? null
      : null;
    this.renderUndergroundInfoCard({ chamber: ch, secret: sec, node: null });
    this.draw();
  }

  cycleFloor(delta: number): void {
    const pair = this.getActiveTabAndBuilding();
    if (!pair) return;
    const { tab, building } = pair;
    const sorted = [...building.floors].sort((a, c) => a.level - c.level);
    const curIdx = sorted.findIndex((f) => f.level === tab.floorLevel);
    const nextIdx = Math.max(0, Math.min(sorted.length - 1, (curIdx === -1 ? 0 : curIdx) + delta));
    tab.floorLevel = sorted[nextIdx].level;
    this.renderToolbar();
    this.draw();
  }

  private getActiveTabAndBuilding(): { tab: OpenBuildingTab; building: Building; tr: BuildingDetailTransform } | null {
    if (!this.activeTabId) return null;
    const tab = this.tabs.find((t) => t.buildingId === this.activeTabId);
    if (!tab) return null;
    const building = this.city.buildings.find((b) => b.id === tab.buildingId);
    if (!building) return null;
    return { tab, building, tr: computeBuildingDetailBounds(building) };
  }

  setThemeDrawerOpen(isOpen: boolean): void {
    this.themeDrawerOpen = isOpen;
    this.renderTabBar();
  }

  private syncVisibility(): void {
    this.detailOverlayEl.classList.toggle('hidden', this.activeTabId === null);
    this.tabBarEl.classList.toggle('has-building-tabs', this.tabs.length > 0);
    if (this.activeTabId !== '__underground__') {
      this.ugCardEl.classList.add('hidden');
    }
  }

  private renderTabBar(): void {
    this.tabBarEl.innerHTML = '';

    const cityBtn = document.createElement('button');
    cityBtn.type = 'button';
    cityBtn.className = `vp-tab ${this.activeTabId === null ? 'active' : ''}`;
    cityBtn.textContent = '🗺️ Карта города';
    cityBtn.addEventListener('click', () => this.activateCityMap());
    this.tabBarEl.appendChild(cityBtn);

    const swCount = this.city.sewers?.chambers.length ?? 0;
    const ugBtn = document.createElement('button');
    ugBtn.type = 'button';
    ugBtn.className = `vp-tab vp-tab-underground ${this.activeTabId === '__underground__' ? 'active' : ''}`;
    ugBtn.textContent = `🕳️ Канализация и Подземелья (${swCount})`;
    ugBtn.title = 'Отдельная игровая тактическая карта канализации, чёрного рынка и тайных убежищ';
    ugBtn.addEventListener('click', () => this.openUnderground());
    this.tabBarEl.appendChild(ugBtn);

    for (const t of this.tabs) {
      const b = this.city.buildings.find((x) => x.id === t.buildingId);
      if (!b) continue;
      const item = document.createElement('div');
      item.className = `vp-tab ${this.activeTabId === t.buildingId ? 'active' : ''}`;

      const lbl = document.createElement('span');
      lbl.className = 'vp-tab-label';
      lbl.textContent = `🏛️ [${b.location.code}] ${b.location.title}`;
      lbl.addEventListener('click', () => {
        this.activeTabId = t.buildingId;
        this.syncVisibility();
        this.renderTabBar();
        this.renderToolbar();
        this.resizeAndDraw(!t.fitted);
      });

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'vp-tab-close';
      close.textContent = '×';
      close.title = 'Закрыть вкладку';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeTab(t.buildingId);
      });

      item.append(lbl, close);
      this.tabBarEl.appendChild(item);
    }

    const rightCluster = document.createElement('div');
    rightCluster.className = 'vp-tab-right';

    if (this.tabs.length === 0 && this.activeTabId === null) {
      const hint = document.createElement('span');
      hint.className = 'vp-tab-hint';
      hint.textContent = '2× ПКМ по дому — план этажей';
      rightCluster.appendChild(hint);
    }

    const themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.className = `vp-tab vp-tab-theme ${this.themeDrawerOpen ? 'active' : ''}`;
    themeBtn.textContent = '🎨 Темы и Атмосфера';
    themeBtn.title = 'Открыть выдвижную панель: Сезоны 365 дн., Погода, Ночь, Биомы, Текстуры, Крыши и ГМ';
    themeBtn.addEventListener('click', () => {
      if (this.onToggleThemeDrawer) {
        this.themeDrawerOpen = this.onToggleThemeDrawer();
        this.renderTabBar();
      }
    });
    rightCluster.appendChild(themeBtn);
    this.tabBarEl.appendChild(rightCluster);
  }

  private renderUndergroundToolbar(): void {
    const ug = this.undergroundState;
    const chambers = this.city.sewers?.chambers ?? [];
    this.toolbarEl.innerHTML = '';

    const titleBox = document.createElement('div');
    titleBox.className = 'bd-title-box';
    const hydro = this.city.sewers?.hydrologyNote ?? 'Клик по залу или люку открывает детали';
    titleBox.innerHTML = `<strong>🕳️ Подземелья и Канализация</strong><span>${hydro}</span>`;
    this.toolbarEl.appendChild(titleBox);

    // Быстрый переход к любому подземному залу (Чёрный рынок, Синдикат, Причал контрабандистов, Культ, Цистерны!)
    if (chambers.length > 0) {
      const sel = document.createElement('select');
      sel.className = 'bd-select';
      const optAll = document.createElement('option');
      optAll.value = '';
      optAll.textContent = '📍 Перейти к подземному залу...';
      sel.appendChild(optAll);
      for (const ch of chambers) {
        const opt = document.createElement('option');
        opt.value = ch.id;
        opt.textContent = `[${ch.code}] ${ch.title}`;
        if (ug.selectedChamberId === ch.id) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        if (sel.value) {
          this.focusUndergroundChamber(sel.value);
        } else {
          ug.selectedChamberId = null;
          this.fitActive();
        }
      });
      this.toolbarEl.appendChild(sel);
    }

    const makeToggle = (label: string, val: boolean, onToggle: (v: boolean) => void) => {
      const el = document.createElement('label');
      el.className = 'bd-toggle';
      const inp = document.createElement('input');
      inp.type = 'checkbox';
      inp.checked = val;
      inp.addEventListener('change', () => {
        onToggle(inp.checked);
        this.draw();
      });
      el.append(inp, document.createTextNode(label));
      this.toolbarEl.appendChild(el);
    };
    makeToggle('Призрак города', ug.showSurfaceGhost, (v) => (ug.showSurfaceGhost = v));
    makeToggle('Названия залов', ug.showLabels, (v) => (ug.showLabels = v));
    makeToggle('Факелы', ug.showLighting, (v) => (ug.showLighting = v));
    makeToggle('Сетка 5 фт', ug.showGrid, (v) => (ug.showGrid = v));

    const actions = document.createElement('div');
    actions.className = 'bd-actions';

    const btnFit = document.createElement('button');
    btnFit.type = 'button';
    btnFit.textContent = 'Вся карта';
    btnFit.addEventListener('click', () => {
      ug.selectedChamberId = null;
      this.renderUndergroundToolbar();
      this.fitActive();
    });

    const btnExp = document.createElement('button');
    btnExp.type = 'button';
    btnExp.className = 'accent';
    btnExp.textContent = 'PNG Подземелья (VTT)';
    btnExp.addEventListener('click', async () => {
      btnExp.disabled = true;
      const old = btnExp.textContent;
      btnExp.textContent = 'Рендер...';
      try {
        await exportUndergroundPNG(this.city, this.makeUndergroundOpts());
      } finally {
        btnExp.disabled = false;
        btnExp.textContent = old;
      }
    });

    actions.append(btnFit, btnExp);
    this.toolbarEl.appendChild(actions);
  }

  private makeUndergroundOpts(): UndergroundRenderOptions {
    const ug = this.undergroundState;
    return {
      showSurfaceGhost: ug.showSurfaceGhost,
      showGrid: ug.showGrid,
      showLabels: ug.showLabels,
      showLighting: ug.showLighting,
      selectedChamberId: ug.selectedChamberId,
      selectedNodeId: ug.selectedNodeId,
    };
  }

  private renderToolbar(): void {
    if (this.activeTabId === '__underground__') {
      this.renderUndergroundToolbar();
      return;
    }
    const pair = this.getActiveTabAndBuilding();
    if (!pair) return;
    const { tab, building } = pair;
    this.toolbarEl.innerHTML = '';

    // 1. Заголовок и мета здания
    const titleBox = document.createElement('div');
    titleBox.className = 'bd-title-box';
    titleBox.innerHTML = `<strong>${building.location.title}</strong><span>Этажей: ${building.floors.length} • 1 кл. = 5 фт</span>`;
    this.toolbarEl.appendChild(titleBox);

    // 2. Переключатель этажей (Подвал / 1 / 2 / 3...)
    const floorGroup = document.createElement('div');
    floorGroup.className = 'bd-floor-pills';
    const sortedFloors = [...building.floors].sort((a, c) => a.level - c.level);
    for (const fl of sortedFloors) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `bd-pill ${fl.level === tab.floorLevel ? 'active' : ''}`;
      btn.textContent = fl.level < 0 ? 'Подвал' : `${fl.level + 1} этаж`;
      btn.title = fl.floorLabel ?? btn.textContent;
      btn.addEventListener('click', () => {
        tab.floorLevel = fl.level;
        this.renderToolbar();
        this.draw();
      });
      floorGroup.appendChild(btn);
    }
    this.toolbarEl.appendChild(floorGroup);

    // 2.5. Переключатель раскладки этажей: 1×1 / 2×2 (4 на 1) / Все в ряд!
    if (building.floors.length > 1) {
      const layGroup = document.createElement('div');
      layGroup.className = 'bd-floor-pills';
      const modes: { id: BuildingSheetLayout; label: string; title: string }[] = [
        { id: 'single', label: '1×1', title: 'Один выбранный этаж на весь экран' },
        { id: 'grid_2x2', label: '2×2 (4 на 1)', title: 'Все этажи сеткой 2×2 на одном VTT-листе' },
        { id: 'row_all', label: 'В ряд', title: 'Все этажи рядом в одну строку' },
      ];
      for (const m of modes) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `bd-pill ${tab.viewLayout === m.id ? 'active' : ''}`;
        b.textContent = m.label;
        b.title = m.title;
        b.addEventListener('click', () => {
          tab.viewLayout = m.id;
          this.renderToolbar();
          this.fitActive();
        });
        layGroup.appendChild(b);
      }
      this.toolbarEl.appendChild(layGroup);
    }

    // 3. Тактический масштаб (простор для переговоров / боёв)
    const scaleWrap = document.createElement('label');
    scaleWrap.className = 'bd-toggle';
    scaleWrap.innerHTML = `<span>Масштаб сетки: <strong>${tab.tacticalScale.toFixed(1)}×</strong></span>`;
    const scaleInput = document.createElement('input');
    scaleInput.type = 'range';
    scaleInput.min = '1.0';
    scaleInput.max = '2.2';
    scaleInput.step = '0.1';
    scaleInput.value = String(tab.tacticalScale);
    scaleInput.style.width = '78px';
    scaleInput.addEventListener('input', () => {
      tab.tacticalScale = parseFloat(scaleInput.value);
      const st = scaleWrap.querySelector('strong');
      if (st) st.textContent = `${tab.tacticalScale.toFixed(1)}×`;
      this.draw();
    });
    scaleWrap.appendChild(scaleInput);
    this.toolbarEl.appendChild(scaleWrap);

    // 4. Чекбоксы (Подписи / Свет / Сетка)
    const makeToggle = (label: string, val: boolean, onToggle: (v: boolean) => void) => {
      const el = document.createElement('label');
      el.className = 'bd-toggle';
      const inp = document.createElement('input');
      inp.type = 'checkbox';
      inp.checked = val;
      inp.addEventListener('change', () => {
        onToggle(inp.checked);
        this.draw();
      });
      el.append(inp, document.createTextNode(label));
      this.toolbarEl.appendChild(el);
    };
    makeToggle('Комнаты', tab.showLabels, (v) => (tab.showLabels = v));
    makeToggle('Свет', tab.showLighting, (v) => (tab.showLighting = v));
    makeToggle('Сетка 5 фт', tab.showGrid, (v) => (tab.showGrid = v));

    // 5. Кнопки Вписать и Скачать PNG этажа
    const actions = document.createElement('div');
    actions.className = 'bd-actions';

    const btnFit = document.createElement('button');
    btnFit.type = 'button';
    btnFit.textContent = 'Вписать';
    btnFit.addEventListener('click', () => this.fitActive());

    const btnExp = document.createElement('button');
    btnExp.type = 'button';
    btnExp.className = 'accent';
    btnExp.textContent = 'PNG этажа (VTT)';
    btnExp.addEventListener('click', async () => {
      btnExp.disabled = true;
      const old = btnExp.textContent;
      btnExp.textContent = 'Рендер...';
      try {
        await exportBuildingSheetPNG(this.city, building, tab.viewLayout, this.makeOpts(tab));
      } finally {
        btnExp.disabled = false;
        btnExp.textContent = old;
      }
    });

    actions.append(btnFit, btnExp);
    this.toolbarEl.appendChild(actions);
  }

  private makeOpts(tab: OpenBuildingTab): BuildingDetailOptions {
    return {
      floorLevel: tab.floorLevel,
      showGrid: tab.showGrid,
      showLabels: tab.showLabels,
      showLighting: tab.showLighting,
      tacticalScale: tab.tacticalScale,
      hoveredStairIdx: tab.hoveredStairIdx,
    };
  }

  private fitActive(): void {
    if (this.activeTabId === '__underground__') {
      const cw = this.canvas.clientWidth || 900;
      const ch = this.canvas.clientHeight || 650;
      const W = this.city.config.gridWidth;
      const H = this.city.config.gridHeight;
      const z = Math.min((cw - 32) / W, (ch - 32) / H);
      this.undergroundState.zoom = Math.max(2, Math.min(80, z));
      this.undergroundState.offsetX = cw * 0.5 - W * 0.5 * this.undergroundState.zoom;
      this.undergroundState.offsetY = ch * 0.5 - H * 0.5 * this.undergroundState.zoom;
      this.undergroundState.fitted = true;
      this.draw();
      return;
    }
    const pair = this.getActiveTabAndBuilding();
    if (!pair) return;
    const { tab, building, tr } = pair;
    const cw = this.canvas.clientWidth || 900;
    const ch = this.canvas.clientHeight || 650;
    const pad = 28;
    if (tab.viewLayout === 'single' || building.floors.length <= 1) {
      const z = Math.min((cw - pad * 2) / tr.width, (ch - pad * 2) / tr.height);
      tab.zoom = Math.max(8, Math.min(180, z));
      tab.offsetX = cw * 0.5 - ((tr.minX + tr.maxX) * 0.5) * tab.zoom;
      tab.offsetY = ch * 0.5 - ((tr.minY + tr.maxY) * 0.5) * tab.zoom;
    } else {
      const geom = computeBuildingSheetGeometry(building, tab.viewLayout);
      const z = Math.min((cw - pad * 2) / geom.totalW, (ch - pad * 2) / geom.totalH);
      tab.zoom = Math.max(5, Math.min(140, z));
      tab.offsetX = cw * 0.5 - (geom.totalW * 0.5) * tab.zoom;
      tab.offsetY = ch * 0.5 - (geom.totalH * 0.5) * tab.zoom;
    }
    tab.fitted = true;
    this.draw();
  }

  private resizeAndDraw(refit = false): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = this.canvas.clientWidth || 900;
    const ch = this.canvas.clientHeight || 650;
    this.canvas.width = Math.max(1, Math.round(cw * dpr));
    this.canvas.height = Math.max(1, Math.round(ch * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (refit) {
      this.fitActive();
    } else {
      this.draw();
    }
  }

  private screenToDetailLocal(sx: number, sy: number, tab: OpenBuildingTab): Vec2 {
    return {
      x: (sx - tab.offsetX) / tab.zoom,
      y: (sy - tab.offsetY) / tab.zoom,
    };
  }

  private getCurrentFloor(b: Building, level: number): Floor {
    return b.floors.find((f) => f.level === level) ?? b.floors[0];
  }

  private attachEvents(): void {
    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      this.isDragging = true;
      this.didDrag = false;
      this.downX = e.clientX;
      this.downY = e.clientY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    });

    window.addEventListener('mousemove', (e) => {
      if (this.activeTabId === '__underground__') {
        if (this.isDragging) {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 4) this.didDrag = true;
          this.lastX = e.clientX;
          this.lastY = e.clientY;
          this.undergroundState.offsetX += dx;
          this.undergroundState.offsetY += dy;
          this.draw();
          return;
        }
        const ug = this.undergroundState;
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
          const wpt = { x: (sx - ug.offsetX) / ug.zoom, y: (sy - ug.offsetY) / ug.zoom };
          const h = hitTestUnderground(wpt, this.city);
          this.canvas.style.cursor = (h.chamber || h.node) ? 'pointer' : 'grab';
        }
        return;
      }
      const pair = this.getActiveTabAndBuilding();
      if (!pair) return;
      const { tab, building, tr } = pair;

      if (this.isDragging) {
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 4) {
          this.didDrag = true;
        }
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        tab.offsetX += dx;
        tab.offsetY += dy;
        this.draw();
        return;
      }

      // Подсветка винтовых/маршевых лестниц при наведении (клик переводит на другой этаж!)
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) return;
      const localPt = this.screenToDetailLocal(sx, sy, tab);
      const worldPt = detailLocalToWorld(localPt, tr);
      const floor = this.getCurrentFloor(building, tab.floorLevel);
      const hitIdx = findHitStairIndex(worldPt, floor);
      if (hitIdx !== tab.hoveredStairIdx) {
        tab.hoveredStairIdx = hitIdx;
        this.canvas.style.cursor = hitIdx >= 0 ? 'pointer' : 'grab';
        this.draw();
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.isDragging) return;
      const wasDrag = this.didDrag;
      this.isDragging = false;
      this.didDrag = false;
      if (wasDrag || e.button !== 0) return;

      if (this.activeTabId === '__underground__') {
        const ug = this.undergroundState;
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) return;
        const worldPt: Vec2 = {
          x: (sx - ug.offsetX) / ug.zoom,
          y: (sy - ug.offsetY) / ug.zoom,
        };
        const hit = hitTestUnderground(worldPt, this.city);
        ug.selectedChamberId = hit.chamber?.id ?? null;
        ug.selectedNodeId = hit.node?.id ?? null;
        this.renderUndergroundInfoCard(hit);
        this.draw();
        return;
      }

      const pair = this.getActiveTabAndBuilding();
      if (!pair) return;
      const { tab, building, tr } = pair;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) return;

      const localPt = this.screenToDetailLocal(sx, sy, tab);
      const worldPt = detailLocalToWorld(localPt, tr);
      const floor = this.getCurrentFloor(building, tab.floorLevel);
      const hitIdx = findHitStairIndex(worldPt, floor);
      if (hitIdx >= 0 && building.floors.length > 1) {
        const sorted = [...building.floors].sort((a, c) => a.level - c.level);
        const curIdx = sorted.findIndex((f) => f.level === tab.floorLevel);
        const nextIdx = (curIdx + 1) % sorted.length;
        tab.floorLevel = sorted[nextIdx].level;
        this.renderToolbar();
        this.draw();
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.activeTabId === '__underground__') {
          const ug = this.undergroundState;
          const rect = this.canvas.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          const bx = (mx - ug.offsetX) / ug.zoom;
          const by = (my - ug.offsetY) / ug.zoom;
          const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
          ug.zoom = Math.max(2, Math.min(110, ug.zoom * factor));
          ug.offsetX = mx - bx * ug.zoom;
          ug.offsetY = my - by * ug.zoom;
          this.draw();
          return;
        }
        const pair = this.getActiveTabAndBuilding();
        if (!pair) return;
        const { tab } = pair;
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const before = this.screenToDetailLocal(mx, my, tab);
        const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
        tab.zoom = Math.max(8, Math.min(260, tab.zoom * factor));
        tab.offsetX = mx - before.x * tab.zoom;
        tab.offsetY = my - before.y * tab.zoom;
        this.draw();
      },
      { passive: false }
    );
  }


  private renderUndergroundInfoCard(hit: UndergroundHitResult): void {
    if (!hit.chamber && !hit.node && !hit.secret) {
      this.ugCardEl.classList.add('hidden');
      return;
    }

    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const title = hit.secret?.title ?? hit.chamber?.title ?? hit.node?.label ?? 'Подземный объект';
    const code = hit.secret?.code ?? hit.chamber?.code ?? (hit.node?.kind === 'manhole' ? 'ЛЮК' : hit.node?.kind === 'outfall' ? 'СТОК' : 'ХОД');
    const focusPt = hit.node?.pos ?? hit.chamber?.center ?? hit.secret?.pos ?? null;

    let bodyHtml = '';
    if (hit.secret) {
      bodyHtml += `<div class="ug-row"><b>Ключевой NPC:</b> ${esc(hit.secret.npc)}</div>`;
      bodyHtml += `<div class="ug-row"><b>Внутри зала:</b> ${esc(hit.secret.inside)}</div>`;
      bodyHtml += `<div class="ug-row"><b>Условие / Цена:</b> ${esc(hit.secret.priceOrHook)}</div>`;
      bodyHtml += `<label class="ug-chk"><input type="checkbox" class="ug-disc-cb" ${hit.secret.discovered ? 'checked' : ''}/><span>Отметить локацию открытой</span></label>`;
    } else if (hit.chamber) {
      const szFt = `${Math.round(hit.chamber.width * 5)}×${Math.round(hit.chamber.height * 5)} фт`;
      bodyHtml += `<div class="ug-row"><b>Размер зала:</b> ${szFt} • Колонн: ${hit.chamber.pillars.length} • Факелов: ${hit.chamber.torches.length}</div>`;
      bodyHtml += `<div class="ug-row">${esc(this.city.sewers?.hydrologyNote ?? 'Сводчатый узел городской канализации.')}</div>`;
    } else if (hit.node) {
      const kindDesc =
        hit.node.kind === 'manhole'
          ? 'Чугунный уличный люк с железной лестницей наверх на мостовую.'
          : hit.node.kind === 'outfall'
            ? 'Массивная железная решётка сброса коллектора в воду (можно взломать или пролезть контрабандистам).'
            : 'Скрытый потайной лаз, ведущий в подвал здания сверху.';
      bodyHtml += `<div class="ug-row">${kindDesc}</div>`;
    }

    this.ugCardEl.innerHTML = `
      <div class="ug-head">
        <div class="ug-title-wrap">
          <span class="ug-code">${esc(code)}</span>
          <strong>${esc(title)}</strong>
        </div>
        <button type="button" class="ug-close" title="Закрыть">×</button>
      </div>
      ${bodyHtml}
      ${focusPt ? '<button type="button" class="ug-surface-btn">🪜 Подняться на поверхность (к этому месту)</button>' : ''}
    `;
    this.ugCardEl.classList.remove('hidden');

    const closeBtn = this.ugCardEl.querySelector('.ug-close');
    closeBtn?.addEventListener('click', () => {
      this.undergroundState.selectedChamberId = null;
      this.undergroundState.selectedNodeId = null;
      this.ugCardEl.classList.add('hidden');
      this.draw();
    });

    const discCb = this.ugCardEl.querySelector('.ug-disc-cb') as HTMLInputElement | null;
    if (discCb && hit.secret) {
      const secObj = hit.secret;
      discCb.addEventListener('change', () => {
        secObj.discovered = discCb.checked;
        this.onCityMutated?.();
        this.draw();
      });
    }

    const surfBtn = this.ugCardEl.querySelector('.ug-surface-btn');
    if (surfBtn && focusPt) {
      surfBtn.addEventListener('click', () => {
        this.activateCityMap();
        this.onJumpToSurface?.(focusPt);
      });
    }
  }

  private draw(): void {
    if (this.activeTabId === '__underground__') {
      const ug = this.undergroundState;
      const cw = this.canvas.clientWidth || 900;
      const ch = this.canvas.clientHeight || 650;
      const ctx = this.ctx;
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = '#0c0f15';
      ctx.fillRect(0, 0, cw, ch);

      const textures = createTexturePack(ctx, this.city.config);
      ctx.save();
      ctx.translate(ug.offsetX, ug.offsetY);
      ctx.scale(ug.zoom, ug.zoom);
      renderUndergroundBattlemap(ctx, this.city, textures, this.makeUndergroundOpts());
      ctx.restore();
      return;
    }
    const pair = this.getActiveTabAndBuilding();
    if (!pair) return;
    const { tab, building, tr } = pair;
    const cw = this.canvas.clientWidth || 900;
    const ch = this.canvas.clientHeight || 650;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#0e1116';
    ctx.fillRect(0, 0, cw, ch);

    ctx.save();
    ctx.translate(tab.offsetX, tab.offsetY);
    ctx.scale(tab.zoom, tab.zoom);
    if (tab.viewLayout === 'single' || building.floors.length <= 1) {
      renderBuildingDetail(ctx, this.city, building, tr, this.makeOpts(tab));
    } else {
      const geom = computeBuildingSheetGeometry(building, tab.viewLayout);
      renderBuildingMultiFloorSheet(ctx, this.city, building, geom, this.makeOpts(tab));
    }
    ctx.restore();
  }
}
