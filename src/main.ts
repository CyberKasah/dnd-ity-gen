import './style.css';
import { generateCity } from './generators/city';
import { importWatabouGeoJSON } from './generators/watabou_import';
import { buildPreviewBuffer, exportCityPNG } from './render/renderer';
import { preloadBuiltinTextures } from './render/textures';
import {
  SEASON_LABELS_RU,
  WEATHER_LABELS_RU,
  clampDayOfYear,
  formatCalendarDate,
  formatTimeOfDay,
  getSeasonForConfig,
  resolveEffectiveWeather,
} from './render/atmosphere';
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
import { BuildingTabsManager } from './ui/building_tab';
import { Viewport, type SelectionInfo } from './ui/viewport';

const canvas = document.getElementById('map-canvas') as HTMLCanvasElement;
const viewportEl = document.getElementById('viewport')!;
const hudInfo = document.getElementById('hud-info')!;
const controlsRoot = document.getElementById('controls-root')!;
const themeDrawer = document.getElementById('theme-drawer')!;
const themeControlsRoot = document.getElementById('theme-controls-root')!;
const btnCloseThemeDrawer = document.getElementById('btn-close-theme-drawer') as HTMLButtonElement | null;
const btnFit = document.getElementById('btn-fit') as HTMLButtonElement;
const btnRegen = document.getElementById('btn-regen') as HTMLButtonElement;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement;

// Карточка инспектора района и здания — открывается ТОЛЬКО ПО КЛИКУ по карте!
const inspectorCard = document.createElement('div');
inspectorCard.id = 'hover-card';
inspectorCard.className = 'hidden';
viewportEl.appendChild(inspectorCard);

const NOTABLE_PROP_LABELS: Partial<Record<string, string>> = {
  bed_canopy: 'Кровать с балдахином',
  bed_slum: 'Тюфяк на настиле',
  bed_hospital: 'Железная госпитальная койка',
  surgical_table: 'Операционный цинковый стол',
  alembic: 'Медный алембик',
  telescope: 'Латунный телескоп',
  globe: 'Глобус / Армиллярная сфера',
  clock: 'Маятниковые часы',
  confessional: 'Резная исповедальня',
  lectern: 'Кафедра-аналой',
  folding_screen: 'Складная ширма',
  washstand: 'Мраморный умывальник',
  filing_cabinet: 'Архивная картотека',
  cast_iron_stove: 'Чугунная буржуйка',
  tiled_stove: 'Изразцовая печь',
  shop_counter: 'Витринный прилавок с весами',
  carpenter_bench: 'Столярный верстак',
  display_case: 'Витрина-кунсткамера',
  safe_vault: 'Клёпаный стальной сейф',
  negotiation_table: 'Стол переговоров',
  roulette_table: 'Рулетка',
  gaming_table: 'Игорный суконный стол',
  arcane_circle: 'Арканный рунический круг',
  thermal_pool: 'Мраморный термальный бассейн',
  stage_curtain: 'Сцена с бархатным занавесом',
  bathtub: 'Медная ванна на львиных лапах',
  chandelier: 'Люстра',
  throne: 'Готический трон',
  altar: 'Алтарь',
  desk: 'Письменный стол с сукном',
  workbench: 'Сланцевый алхимический верстак',
  toilet: 'Домашний ватерклозет',
  public_latrine: 'Общественная уборная',
  scaffold: 'Эшафот / Лобное место',
  herald_podium: 'Трибуна глашатая',
};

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
  negotiation: 'Зал переговоров',
  balcony: 'Балкон / Галерея',
  vault: 'Сокровищница / Сейф',
  archive: 'Архив / Библиотека',
  study: 'Кабинет',
  guardroom: 'Караульная',
  tower_room: 'Башенная зала',
  cellar: 'Погреб / Подвал',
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

/**
 * Генерирует абсолютно разнообразные типы городов при каждом запуске / нажатии «Новый сид»:
 * - Сухой степной/лесной город без реки и без рва,
 * - Открытый торговый город без стен (с грунтовыми или каменными дорогами),
 * - Прибрежный морской порт,
 * - Крепость на реке с бастионами или частоколом,
 * - Компактный город с сухим рвом и т.д.!
 */
function randomizeCityArchetype(cfg: CityConfig): void {
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];

  cfg.seed = Math.floor(Math.random() * 999999);
  cfg.dayOfYear = 1 + Math.floor(Math.random() * 365);
  cfg.timeOfDay = pick([10.5, 13.5, 15.0, 18.5, 6.5, 22.5]);
  cfg.weatherMode = 'auto';
  cfg.seasonMode = 'auto';

  type Archetype =
    | 'dry_walled_town'
    | 'unwalled_trade_hub'
    | 'coastal_port'
    | 'river_fortress'
    | 'frontier_palisade'
    | 'grand_citadel'
    | 'dry_moat_bastion';

  const arch = pick<Archetype>([
    'dry_walled_town',
    'unwalled_trade_hub',
    'coastal_port',
    'river_fortress',
    'frontier_palisade',
    'grand_citadel',
    'dry_moat_bastion',
  ]);

  const shapes = ['organic', 'oval', 'hexagon', 'octagon', 'pentagon', 'rectangle'] as const;
  const layouts = ['mfcg_wards', 'organic', 'grid', 'radial', 'chaotic', 'voronoi', 'desire_paths'] as const;

  cfg.cityShape = pick(shapes);
  cfg.layout = pick(layouts);
  cfg.scale = pick(['small', 'large', 'large', 'huge']);
  cfg.gridWidth = cfg.scale === 'small' ? 180 : cfg.scale === 'huge' ? 245 : 220;
  cfg.gridHeight = cfg.scale === 'small' ? 124 : cfg.scale === 'huge' ? 168 : 150;
  cfg.pxPerCell = cfg.scale === 'small' ? 56 : 48;
  cfg.biome = pick(['summer', 'summer', 'northern', 'steppe', 'swamp']);
  cfg.showContours = false;

  // Сброс базовых флагов перед настройкой архетипа
  cfg.hasInnerWall = false;
  cfg.innerWallType = 'none';
  cfg.outerDefense = 'none';
  cfg.seaSide = 'none';
  cfg.riverMode = 'none';
  cfg.moatType = 'none';
  cfg.hasWalls = true;
  cfg.wallType = 'stone';
  cfg.hasCitadel = true;
  cfg.citadelCount = 1;
  cfg.roadStyle = pick(['tactical_pavers', 'large_tiles', 'blocky_rocks']);

  if (arch === 'dry_walled_town') {
    // Сухой город БЕЗ реки и БЕЗ рва!
    cfg.riverMode = 'none';
    cfg.moatType = 'none';
    cfg.seaSide = 'none';
    cfg.wallType = pick(['stone', 'bastion']);
    cfg.citadelCount = pick([0, 1]);
    cfg.hasCitadel = cfg.citadelCount > 0;
  } else if (arch === 'unwalled_trade_hub') {
    // Открытый торговый город БЕЗ стен и БЕЗ рва!
    cfg.hasWalls = false;
    cfg.wallType = 'none';
    cfg.moatType = 'none';
    cfg.riverMode = pick(['none', 'none', 'edge']);
    cfg.citadelCount = 0;
    cfg.hasCitadel = false;
    cfg.roadStyle = pick(['tactical_pavers', 'dirt_roads', 'dirt_rocks_warm']);
  } else if (arch === 'coastal_port') {
    // Морской порт (с рекой или без реки)
    cfg.seaSide = pick(['south', 'west', 'east']);
    cfg.riverMode = pick(['none', 'through']);
    cfg.moatType = pick(['none', 'water']);
    cfg.wallType = pick(['stone', 'palisade', 'none']);
    cfg.hasWalls = cfg.wallType !== 'none';
    cfg.outerDefense = cfg.hasWalls ? pick(['none', 'outer_stone', 'outer_palisade']) : 'none';
    cfg.pierCount = pick([3, 4]);
  } else if (arch === 'river_fortress') {
    // Город на реке (без рва или со рвом)
    cfg.riverMode = pick(['through', 'edge']);
    cfg.riverStyle = pick(['meander', 'braided', 'anastomosing']);
    cfg.moatType = pick(['none', 'water']);
    cfg.wallType = 'stone';
  } else if (arch === 'frontier_palisade') {
    // Пограничный город с деревянным частоколом и грунтовыми дорогами!
    cfg.wallType = 'palisade';
    cfg.moatType = pick(['none', 'dry']);
    cfg.riverMode = pick(['none', 'edge']);
    cfg.roadStyle = pick(['dirt_roads', 'dirt_rocks_warm', 'dirt_rocks_dark']);
    cfg.citadelCount = pick([0, 1]);
    cfg.hasCitadel = cfg.citadelCount > 0;
  } else if (arch === 'grand_citadel') {
    // Имперская столица с двойными стенами без обязательной реки
    cfg.riverMode = pick(['none', 'through']);
    cfg.moatType = pick(['dry', 'water', 'none']);
    cfg.wallType = 'stone';
    cfg.hasInnerWall = true;
    cfg.innerWallType = 'stone';
    cfg.citadelCount = 1;
    cfg.hasCitadel = true;
  } else {
    // Бастионная крепость с сухим рвом без реки
    cfg.riverMode = 'none';
    cfg.moatType = 'dry';
    cfg.wallType = 'bastion';
    cfg.outerDefense = pick(['none', 'ravelins']);
  }
}

const config: CityConfig = {
  ...DEFAULT_CONFIG,
  enabledBuildings: { ...DEFAULT_ENABLED_BUILDINGS },
  landmarkCounts: { ...DEFAULT_LANDMARK_COUNTS },
};
// При каждом запуске собираем свежий случайный архетип города (с рекой или без, со рвом или без, порт или суша!)
if (config.randomizeArchetype !== false) {
  randomizeCityArchetype(config);
}
let city: CityData = generateCity(config);
let debounceTimer = 0;

let viewport: Viewport;
let buildingTabs: BuildingTabsManager;

function renderInspectorCard(info: SelectionInfo | null): void {
  if (!info || (!info.district && !info.building && !info.dryDock && !info.secretLocation)) {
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
        <div class="hc-bsub">${escapeHtml(tierBadge)} • Стены: ${b.wallStyle === 'stone' ? 'камень' : 'дерево'} • Этажей: ${b.floors.length} • Комнат: ${rooms.length}</div>
        <div class="hc-tags">${roomTags}</div>
        ${(() => {
          const seen = new Set<string>();
          for (const fl of b.floors) {
            for (const rm of fl.rooms) {
              for (const pr of rm.props) {
                const key = pr.kind === 'bed' && (pr.variant === 'canopy' || pr.variant === 'slum' || pr.variant === 'hospital')
                  ? `bed_${pr.variant}`
                  : pr.kind;
                const lbl = NOTABLE_PROP_LABELS[key];
                if (lbl) seen.add(lbl);
              }
            }
          }
          const arr = Array.from(seen).slice(0, 6);
          return arr.length > 0
            ? `<div class="hc-bsub" style="margin-top:4px">Обстановка: ${escapeHtml(arr.join(' • '))}</div>`
            : '';
        })()}
        <button type="button" class="hc-open-detail-btn" data-open-bld="${escapeHtml(b.id)}">🔍 Открыть детальный план (этажи / 2× ПКМ)</button>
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

  if (info.secretLocation) {
    const sl = info.secretLocation;
    const closeBtnHtml =
      info.district || info.building || info.dryDock
        ? ''
        : '<button type="button" class="hc-close-btn" title="Закрыть (Esc)">×</button>';
    const catNames: Record<string, string> = {
      black_market: 'Чёрный рынок',
      smuggler: 'Контрабандисты',
      cult: 'Тайный культ',
      underground: 'Подполье / Канализация',
      hidden: 'Скрытая локация',
    };
    parts.push(`
      <div class="hc-building hc-secret">
        <div class="hc-head">
          <div class="hc-btitle">
            <span class="hc-code hc-secret-code">${escapeHtml(sl.code)}</span>
            <strong>👁️ ${escapeHtml(sl.title)}</strong>
          </div>
          ${closeBtnHtml}
        </div>
        <div class="hc-bsub">${escapeHtml(catNames[sl.category] ?? 'Скрытая локация')} • ${sl.connectedToSewer ? '🕳️ Есть ход в канализацию' : '🔒 Скрытый вход с улицы'}</div>
        <div class="hc-desc"><b>Ключевой NPC:</b> ${escapeHtml(sl.npc)}</div>
        <div class="hc-desc"><b>Внутри:</b> ${escapeHtml(sl.inside)}</div>
        <div class="hc-desc"><b>Условие / Цена:</b> ${escapeHtml(sl.priceOrHook)}</div>
        ${sl.chamberId ? `<button type="button" class="hc-open-detail-btn hc-open-ug-btn">🕳️ Открыть зал в подземелье (карта)</button>` : ''}
        <label class="hc-secret-chk">
          <input type="checkbox" class="hc-secret-disc-input" ${sl.discovered ? 'checked' : ''} />
          <span>Отметить как открытую игроками</span>
        </label>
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
  const openDetailBtn = inspectorCard.querySelector('.hc-open-detail-btn');
  if (openDetailBtn && info.building) {
    const targetBld = info.building;
    openDetailBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      buildingTabs.openBuilding(targetBld);
    });
  }
  const secChk = inspectorCard.querySelector('.hc-secret-disc-input') as HTMLInputElement | null;
  if (secChk && info.secretLocation) {
    const targetSec = info.secretLocation;
    secChk.addEventListener('change', () => {
      targetSec.discovered = secChk.checked;
      runRebuild('render', false);
    });
  }
  const openUgBtn = inspectorCard.querySelector('.hc-open-ug-btn');
  if (openUgBtn && info.secretLocation?.chamberId) {
    const chId = info.secretLocation.chamberId;
    openUgBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      buildingTabs.openUnderground(chId);
    });
  }
}

const toggleThemeDrawer = (): boolean => {
  const isNowHidden = themeDrawer.classList.toggle('hidden');
  return !isNowHidden;
};

btnCloseThemeDrawer?.addEventListener('click', () => {
  themeDrawer.classList.add('hidden');
  buildingTabs.setThemeDrawerOpen(false);
});

buildingTabs = new BuildingTabsManager(viewportEl, city, {
  onToggleThemeDrawer: () => toggleThemeDrawer(),
  onJumpToSurface: (pt) => {
    viewport.focusWorldPoint(pt, 24);
  },
  onCityMutated: () => {
    runRebuild('render', false);
  },
});
viewport = new Viewport(
  canvas,
  config,
  (info) => renderInspectorCard(info),
  (building) => buildingTabs.openBuilding(building)
);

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
    const calTag = `${formatCalendarDate(config.dayOfYear)} (${SEASON_LABELS_RU[getSeasonForConfig(config)]}) ${formatTimeOfDay(config.timeOfDay)} • ${WEATHER_LABELS_RU[resolveEffectiveWeather(config)]}`;
    hudInfo.textContent =
      `${srcTag} • ${calTag} • ${W}×${H} кл.${citTag}${portTag} • Домов: ${city.buildings.length} • PNG: ${outW}×${outH}px${heavyWarn}`;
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
    city.config.biome = config.biome;
    city.config.roadStyle = config.roadStyle;
    city.config.groundTexture = config.groundTexture;
    city.config.dirtTexture = config.dirtTexture;
    city.config.textureScale = config.textureScale;
    city.config.activeFloorLevel = config.activeFloorLevel;
    city.config.dayOfYear = config.dayOfYear;
    city.config.timeOfDay = config.timeOfDay;
    city.config.weatherMode = config.weatherMode;
    city.config.seasonMode = config.seasonMode;
    city.config.weatherIntensity = config.weatherIntensity;
    city.config.windAngle = config.windAngle;
    city.config.timeSpeed = config.timeSpeed;
    city.config.showSewers = config.showSewers;
    city.config.showSecretLocations = config.showSecretLocations;
    city.config.shadowIntensity = config.shadowIntensity;
    city.config.cobbleDetail = config.cobbleDetail;
    city.config.showDistricts = config.showDistricts;
    city.config.showContours = config.showContours;
    city.config.roofMode = config.roofMode;
  }

  const buffer = buildPreviewBuffer(city);
  viewport.setData(buffer, config, refit, city);
  buildingTabs.setCity(city);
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

let timePlayTimer = 0;
let isTimePlaying = false;

function toggleTimePlay(): boolean {
  if (isTimePlaying) {
    isTimePlaying = false;
    window.clearInterval(timePlayTimer);
    timePlayTimer = 0;
    return false;
  }
  isTimePlaying = true;
  timePlayTimer = window.setInterval(() => {
    // Плавный шаг: +1.5 часа за тик (сутки сменяются за ~5 сек, а 365 дней прокручиваются с сезонами и погодой!)
    const spd = Math.max(0.25, config.timeSpeed ?? 1.0);
    const nextH = (config.timeOfDay ?? 13.5) + 1.2 * spd;
    if (nextH >= 24) {
      config.timeOfDay = nextH - 24;
      config.dayOfYear = clampDayOfYear((config.dayOfYear ?? 172) + Math.max(1, Math.round(3 * spd)));
    } else {
      config.timeOfDay = nextH;
    }
    controls.sync();
    runRebuild('render', false);
  }, 360);
  return true;
}

const controls = new ControlsPanel(controlsRoot, config, {
  onChange: (kind, refit) => scheduleRebuild(kind, refit),
  onToggleTimePlay: () => toggleTimePlay(),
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
}, themeControlsRoot);

btnFit.addEventListener('click', () => viewport.fit());

btnRegen.addEventListener('click', () => {
  if (config.randomizeArchetype !== false) {
    randomizeCityArchetype(config);
  } else {
    config.seed = Math.floor(Math.random() * 999999);
  }
  controls.sync();
  runRebuild('geometry', true);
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
    city.config.biome = config.biome;
    city.config.roadStyle = config.roadStyle;
    city.config.groundTexture = config.groundTexture;
    city.config.dirtTexture = config.dirtTexture;
    city.config.textureScale = config.textureScale;
    city.config.activeFloorLevel = config.activeFloorLevel;
    city.config.dayOfYear = config.dayOfYear;
    city.config.timeOfDay = config.timeOfDay;
    city.config.weatherMode = config.weatherMode;
    city.config.seasonMode = config.seasonMode;
    city.config.weatherIntensity = config.weatherIntensity;
    city.config.windAngle = config.windAngle;
    city.config.timeSpeed = config.timeSpeed;
    city.config.showSewers = config.showSewers;
    city.config.showSecretLocations = config.showSecretLocations;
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
    if (buildingTabs.isDetailOpen()) {
      buildingTabs.activateCityMap();
    } else {
      viewport.clearSelection();
    }
    return;
  }
  if (buildingTabs.isDetailOpen()) {
    if (e.key === ']' || e.key === 'PageUp') {
      buildingTabs.cycleFloor(1);
      return;
    }
    if (e.key === '[' || e.key === 'PageDown') {
      buildingTabs.cycleFloor(-1);
      return;
    }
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

// Асинхронно предзагружаем все 24 бесшовных WebP-текстуры (Grass / Dirt / Snow) и обновляем холст
preloadBuiltinTextures(() => {
  controls.refreshTextureStatus();
  runRebuild('render', false);
});
