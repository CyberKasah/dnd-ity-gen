import './style.css';
import { generateCity } from './generators/city';
import { importWatabouGeoJSON } from './generators/watabou_import';
import { buildPreviewBuffer, exportCityPNG } from './render/renderer';
import {
  DEFAULT_CONFIG,
  DEFAULT_ENABLED_BUILDINGS,
  DEFAULT_LANDMARK_COUNTS,
  type CityConfig,
  type CityData,
  type ResidentialTier,
  type RoofMode,
  type RoomRole,
} from './types';
import { ControlsPanel, type ChangeKind } from './ui/controls';
import { Viewport, type SelectionInfo } from './ui/viewport';

const canvas = document.getElementById('map-canvas') as HTMLCanvasElement;
const viewportEl = document.getElementById('viewport')!;
const hudInfo = document.getElementById('hud-info')!;
const controlsRoot = document.getElementById('controls-root')!;
const btnFit = document.getElementById('btn-fit') as HTMLButtonElement;
const btnRegen = document.getElementById('btn-regen') as HTMLButtonElement;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement;

// Карточка инспектора района и здания — открывается ТОЛЬКО ПО КЛИКУ по карте!
const inspectorCard = document.createElement('div');
inspectorCard.id = 'hover-card';
inspectorCard.className = 'hidden';
viewportEl.appendChild(inspectorCard);

const ROOM_LABELS: Record<RoomRole, string> = {
  hall: 'Общая комната',
  living_room: 'Гостиная',
  corridor: 'Прихожая',
  bedroom: 'Спальня',
  kitchen: 'Кухня',
  bathroom: 'Ванная',
  workshop: 'Мастерская',
  storage: 'Кладовая / склад',
  tavern_main: 'Общий зал',
  tavern_lounge: 'Барная гостиная',
  shop: 'Торговый зал',
  barracks: 'Казарма',
  council: 'Зал совета',
  forge: 'Кузница',
  stall_bay: 'Стойла',
  throne: 'Тронный зал',
  armory: 'Оружейная',
  sanctuary: 'Главный неф',
  vestry: 'Ризница',
  rotunda: 'Ротонда',
  washroom: 'Уборная',
};

const TIER_LABELS: Record<ResidentialTier, string> = {
  slum: 'Беднота («6 в 1»)',
  common: 'Горожане / ремесленники',
  merchant: 'Зажиточный / купеческий',
  noble: 'Знать / богатый дом',
};

function wealthLabel(w: number): string {
  if (w >= 0.8) return 'Знатный (богатый)';
  if (w >= 0.62) return 'Зажиточный';
  if (w >= 0.35) return 'Средний достаток';
  return 'Бедный / нищий';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const config: CityConfig = {
  ...DEFAULT_CONFIG,
  enabledBuildings: { ...DEFAULT_ENABLED_BUILDINGS },
  landmarkCounts: { ...DEFAULT_LANDMARK_COUNTS },
};
let city: CityData = generateCity(config);
let debounceTimer = 0;

let viewport: Viewport;

function renderInspectorCard(info: SelectionInfo | null): void {
  if (!info || (!info.district && !info.building && !info.dryDock)) {
    inspectorCard.classList.add('hidden');
    return;
  }

  const parts: string[] = [];

  if (info.district) {
    const d = info.district;
    const pct = Math.round(d.wealth * 100);
    parts.push(`
      <div class="hc-district">
        <div class="hc-head">
          <div class="hc-title-wrap">
            <span class="hc-dot" style="background:${d.strokeColor}"></span>
            <strong>[${escapeHtml(d.code)}] ${escapeHtml(d.name)}</strong>
          </div>
          <button type="button" class="hc-close-btn" title="Закрыть (Esc)">×</button>
        </div>
        <div class="hc-meta">
          <span>Достаток: ${wealthLabel(d.wealth)} (${pct}%)</span>
          <span>•</span>
          <span>Домов: ${d.buildingIds.length}</span>
        </div>
        <div class="hc-desc">${escapeHtml(d.description)}</div>
      </div>
    `);
  }

  if (info.building) {
    const b = info.building;
    const rooms = b.floors[0]?.rooms ?? [];
    const roomCounts = new Map<string, number>();
    for (const r of rooms) {
      const label =
        b.type === 'house' && b.residentialTier === 'slum' && rooms.length === 1
          ? 'Общая («6 в 1»)'
          : ROOM_LABELS[r.role] ?? r.role;
      roomCounts.set(label, (roomCounts.get(label) ?? 0) + 1);
    }
    const roomTags = Array.from(roomCounts.entries())
      .map(
        ([lbl, cnt]) =>
          `<span class="hc-tag">${escapeHtml(cnt > 1 ? `${lbl} ×${cnt}` : lbl)}</span>`
      )
      .join('');

    const tierBadge = b.isLandmark
      ? 'Знаковое здание'
      : b.residentialTier
        ? TIER_LABELS[b.residentialTier]
        : 'Строение';

    const closeBtnHtml = info.district
      ? ''
      : '<button type="button" class="hc-close-btn" title="Закрыть (Esc)">×</button>';

    parts.push(`
      <div class="hc-building">
        <div class="hc-head">
          <div class="hc-btitle">
            <span class="hc-code">${escapeHtml(b.location.code)}</span>
            <strong>${escapeHtml(b.location.title)}</strong>
          </div>
          ${closeBtnHtml}
        </div>
        <div class="hc-bsub">${escapeHtml(tierBadge)} • Стены: ${b.wallStyle === 'stone' ? 'камень' : 'дерево'} • Комнат: ${rooms.length}</div>
        <div class="hc-tags">${roomTags}</div>
      </div>
    `);
  }

  if (info.dryDock) {
    const dd = info.dryDock;
    const closeBtnHtml = info.district
      ? ''
      : '<button type="button" class="hc-close-btn" title="Закрыть (Esc)">×</button>';
    const lenFt = Math.round(dd.length * 5);
    const widFt = Math.round(dd.width * 5);
    parts.push(`
      <div class="hc-building">
        <div class="hc-head">
          <div class="hc-btitle">
            <span class="hc-code">${escapeHtml(dd.code ?? 'ВФ-С')}</span>
            <strong>${escapeHtml(dd.title ?? 'Сухой док верфи')}</strong>
          </div>
          ${closeBtnHtml}
        </div>
        <div class="hc-bsub">Верфь-стапель • Габариты дока: ${lenFt}×${widFt} фт • 2 портовых крана</div>
        <div class="hc-tags">
          <span class="hc-tag">Строится: ${escapeHtml(dd.shipName ?? 'Корабль')}</span>
          <span class="hc-tag">${escapeHtml(dd.stage ?? 'Сборка корпуса')}</span>
        </div>
      </div>
    `);
  }

  parts.push('<div class="hc-hint">Клик по пустому месту или Esc — снять выделение</div>');

  inspectorCard.innerHTML = parts.join('');
  inspectorCard.classList.remove('hidden');

  const closeBtn = inspectorCard.querySelector('.hc-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      viewport.clearSelection();
    });
  }
}

viewport = new Viewport(canvas, config, (info) => renderInspectorCard(info));

function updateHud(): void {
  const { gridWidth: W, gridHeight: H, pxPerCell, seed } = config;
  const totalRooms = city.buildings.reduce(
    (acc, b) => acc + (b.floors[0]?.rooms.length ?? 0),
    0
  );
  const landmarksCount = city.buildings.filter((b) => b.isLandmark).length;
  const manorsCount = city.buildings.filter((b) => b.type === 'manor').length;
  const dryDockCount = city.sea?.dryDocks?.length ?? city.sea?.shipyardSlots.length ?? 0;
  const portBrCount = city.portBridges?.length ?? 0;
  const portBrLabel = portBrCount > 0 ? `, мостов: ${portBrCount}` : '';
  const portTag = city.sea
    ? ` • Порт (${city.sea.piers.length} пирс., ${city.sea.ships.length} суд., доки: ${dryDockCount}${portBrLabel})`
    : '';
  const citTag = city.citadels.length > 0 ? ` • Замков: ${city.citadels.length}` : '';
  const srcTag = city.importedSourceName
    ? `Watabou: ${city.importedSourceName}`
    : city.isVillageStyle
      ? `Деревня • Сид ${seed}`
      : `Сид ${seed}`;
  const outW = W * pxPerCell;
  const outH = H * pxPerCell;
  const heavyWarn = outW * outH > 9600 * 7200 ? ' ⚠ тяжёлый PNG' : '';
  if (config.riversOnlyMode) {
    const styleNames: Record<string, string> = {
      braided: 'Каскады и водопады',
      anastomosing: 'Архипелаг островов',
      delta: 'Многорукавная дельта',
      meander: 'Извилистая долина',
      canal: 'Канал',
    };
    const islC = city.river?.islandPolys.length ?? 0;
    const wfC = city.river?.waterfalls?.length ?? 0;
    const seaTag = city.sea ? ` • Море (${city.sea.side})` : '';
    const wfTag = wfC > 0 ? ` • Водопадов: ${wfC}` : '';
    hudInfo.textContent =
      `[РЕЛЬЕФ И ВОДА] Сид ${seed} • ${W}×${H} кл.${seaTag} • ${styleNames[config.riverStyle] ?? config.riverStyle} • Островов: ${islC} • Притоков: ${config.riverTributaries}${wfTag}`;
  } else if (config.streetsOnlyMode) {
    const mainC = city.roads.filter((r) => r.tier === 'main').length;
    const strC = city.roads.filter((r) => r.tier === 'street').length;
    const alC = city.roads.filter((r) => r.tier === 'alley').length;
    const dirtC = city.roads.filter((r) => r.tier === 'dirt').length;
    const riverBrC = city.riverBridges.length;
    const moatBrC = city.moatBridges.length;
    const bridgesStr =
      portBrCount > 0
        ? `Мостов: ${riverBrC + moatBrC} (река: ${riverBrC}, ров: ${moatBrC}) + порт: ${portBrCount}`
        : `Мостов: ${riverBrC + moatBrC} (река: ${riverBrC}, ров: ${moatBrC})`;
    hudInfo.textContent =
      `[РЕЖИМ УЛИЦ] ${srcTag} • ${W}×${H} кл. • Улиц: ${city.roads.length} (главн: ${mainC}, ул: ${strC}, переул: ${alC}, просёлк: ${dirtC}) • ${bridgesStr} • Кварталов: ${city.blocks.length} • Районов: ${city.districts.length}`;
  } else {
    hudInfo.textContent =
      `${srcTag} • ${W}×${H} кл.${citTag}${portTag} • Домов: ${city.buildings.length} (знаковых: ${landmarksCount}, особн.: ${manorsCount}, комн.: ${totalRooms}) • PNG: ${outW}×${outH}px${heavyWarn}`;
  }
}

function runRebuild(kind: ChangeKind, refit = false): void {
  if (kind === 'export_only') {
    city.config.pxPerCell = config.pxPerCell;
    updateHud();
    return;
  }

  if (kind === 'grid') {
    city.config.showGrid = config.showGrid;
    city.config.gridOpacity = config.gridOpacity;
    viewport.updateVisualConfig(config);
    return;
  }

  if (kind === 'geometry') {
    city = generateCity(config);
  } else if (kind === 'render') {
    city.config.shadowIntensity = config.shadowIntensity;
    city.config.cobbleDetail = config.cobbleDetail;
    city.config.showDistricts = config.showDistricts;
    city.config.showContours = config.showContours;
    city.config.roofMode = config.roofMode;
  }

  const buffer = buildPreviewBuffer(city);
  viewport.setData(buffer, config, refit, city);
  updateHud();
}

function scheduleRebuild(kind: ChangeKind, refit = false): void {
  if (kind === 'grid' || kind === 'export_only') {
    runRebuild(kind, refit);
    return;
  }
  window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => runRebuild(kind, refit), 50);
}

const controls = new ControlsPanel(controlsRoot, config, {
  onChange: (kind, refit) => scheduleRebuild(kind, refit),
  onImportWatabou: (rawJson, fileName) => {
    try {
      const imported = importWatabouGeoJSON(rawJson, fileName, config);
      city = imported;
      // Синхронизируем размеры и базовые флаги в панели настроек под импортированную карту
      config.gridWidth = imported.config.gridWidth;
      config.gridHeight = imported.config.gridHeight;
      config.wallType = imported.config.wallType;
      config.hasWalls = imported.config.hasWalls;
      config.riverMode = imported.config.riverMode;
      config.seaSide = imported.config.seaSide;
      config.showContours = imported.config.showContours;
      config.hillStrength = imported.config.hillStrength;
      controls.sync();

      const buffer = buildPreviewBuffer(city);
      viewport.setData(buffer, config, true, city);
      updateHud();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Не удалось импортировать Watabou GeoJSON.');
    }
  },
});

btnFit.addEventListener('click', () => viewport.fit());

btnRegen.addEventListener('click', () => {
  config.seed = Math.floor(Math.random() * 999999);
  controls.sync();
  runRebuild('geometry', false);
});

btnExport.addEventListener('click', async () => {
  const prevText = btnExport.textContent;
  btnExport.disabled = true;
  btnExport.textContent = 'Рендер PNG...';
  await new Promise((r) => setTimeout(r, 30));
  try {
    city.config.pxPerCell = config.pxPerCell;
    city.config.showGrid = config.showGrid;
    city.config.gridOpacity = config.gridOpacity;
    city.config.showDistricts = config.showDistricts;
    city.config.showContours = config.showContours;
    city.config.roofMode = config.roofMode;
    await exportCityPNG(city);
  } catch (err) {
    alert(err instanceof Error ? err.message : 'Ошибка экспорта PNG');
  } finally {
    btnExport.disabled = false;
    btnExport.textContent = prevText;
  }
});

const ROOF_CYCLE: RoofMode[] = ['interiors_all', 'landmarks_open', 'roofs_all'];

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    viewport.clearSelection();
    return;
  }
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  const k = e.key.toLowerCase();
  if (k === 'r') {
    btnRegen.click();
  } else if (k === 'f') {
    viewport.fit();
  } else if (k === 'g') {
    config.showGrid = !config.showGrid;
    controls.sync();
    runRebuild('grid', false);
  } else if (k === 'w') {
    config.riversOnlyMode = !config.riversOnlyMode;
    controls.sync();
    runRebuild('geometry', false);
  } else if (k === 'u') {
    config.streetsOnlyMode = !config.streetsOnlyMode;
    controls.sync();
    runRebuild('geometry', false);
  } else if (k === 'd') {
    config.showDistricts = !config.showDistricts;
    controls.sync();
    runRebuild('render', false);
  } else if (k === 'h') {
    config.showContours = !config.showContours;
    controls.sync();
    runRebuild('render', false);
  } else if (k === 't') {
    const idx = ROOF_CYCLE.indexOf(config.roofMode);
    config.roofMode = ROOF_CYCLE[(idx + 1) % ROOF_CYCLE.length];
    controls.sync();
    runRebuild('render', false);
  }
});

runRebuild('geometry', true);
