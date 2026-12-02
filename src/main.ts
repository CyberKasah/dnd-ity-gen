import './style.css';
import { generateCity } from './generators/city';
import { buildPreviewBuffer, exportCityPNG } from './render/renderer';
import {
  DEFAULT_CONFIG,
  DEFAULT_ENABLED_BUILDINGS,
  DEFAULT_LANDMARK_COUNTS,
  type CityConfig,
  type CityData,
  type RoofMode,
} from './types';
import { ControlsPanel, type ChangeKind } from './ui/controls';
import { Viewport } from './ui/viewport';

const canvas = document.getElementById('map-canvas') as HTMLCanvasElement;
const hudInfo = document.getElementById('hud-info')!;
const controlsRoot = document.getElementById('controls-root')!;
const btnFit = document.getElementById('btn-fit') as HTMLButtonElement;
const btnRegen = document.getElementById('btn-regen') as HTMLButtonElement;
const btnExport = document.getElementById('btn-export') as HTMLButtonElement;

const config: CityConfig = {
  ...DEFAULT_CONFIG,
  enabledBuildings: { ...DEFAULT_ENABLED_BUILDINGS },
  landmarkCounts: { ...DEFAULT_LANDMARK_COUNTS },
};
let city: CityData = generateCity(config);
let debounceTimer = 0;

const viewport = new Viewport(canvas, config);

function updateHud(): void {
  const { gridWidth: W, gridHeight: H, pxPerCell, seed } = config;
  const totalRooms = city.buildings.reduce(
    (acc, b) => acc + (b.floors[0]?.rooms.length ?? 0),
    0
  );
  const landmarksCount = city.buildings.filter((b) => b.isLandmark).length;
  const manorsCount = city.buildings.filter((b) => b.type === 'manor').length;
  const portTag = city.sea ? ` • Порт (${city.sea.piers.length} пирс., ${city.sea.ships.length} суд.)` : '';
  const citTag = city.citadels.length > 0 ? ` • Замков: ${city.citadels.length}` : '';
  const outW = W * pxPerCell;
  const outH = H * pxPerCell;
  const heavyWarn = outW * outH > 9600 * 7200 ? ' ⚠ тяжёлый PNG' : '';
  hudInfo.textContent =
    `Сид ${seed} • ${W}×${H} кл.${citTag}${portTag} • Домов: ${city.buildings.length} (знаковых: ${landmarksCount}, особн.: ${manorsCount}, комн.: ${totalRooms}) • PNG: ${outW}×${outH}px${heavyWarn}`;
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
  viewport.setData(buffer, config, refit);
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
