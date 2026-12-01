import type { CityData } from '../types';
import { renderBuildingsAndProps } from './buildings';
import { renderTerrain } from './terrain';
import { createTexturePack } from './textures';
import { renderCityWalls } from './walls';

/**
 * Рисует тактическую сетку D&D 5x5 футов в мировых координатах (1.0 = 1 клетка).
 */
export function renderTacticalGrid(
  ctx: CanvasRenderingContext2D,
  gridWidth: number,
  gridHeight: number,
  opacity: number,
  lineWidth = 0.032
): void {
  if (opacity <= 0.005) return;

  ctx.save();
  ctx.strokeStyle = `rgba(255, 255, 255, ${opacity})`;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();

  for (let x = 0; x <= gridWidth; x++) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, gridHeight);
  }
  for (let y = 0; y <= gridHeight; y++) {
    ctx.moveTo(0, y);
    ctx.lineTo(gridWidth, y);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Рендерит всю карту города на переданный CanvasRenderingContext2D
 * при условии, что контекст уже отмасштабирован в координаты сетки (1.0 = 1 клетка).
 */
export function renderCityToContext(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  includeGrid: boolean
): void {
  const textures = createTexturePack(ctx, city.config.seed);

  // Слой 1: Земля, дворы, кривые дороги с брусчаткой и площади
  renderTerrain(ctx, city, textures);

  // Слой 2: Дома (тени, полы, мебель, внутренние и наружные стены, двери, окна) + уличный декор
  renderBuildingsAndProps(ctx, city, textures);

  // Слой 3: Городская каменная стена, зубцы, ворота и башни
  renderCityWalls(ctx, city, textures);

  // Слой 4: Тактическая сетка (при экспорте)
  if (includeGrid && city.config.showGrid) {
    renderTacticalGrid(
      ctx,
      city.config.gridWidth,
      city.config.gridHeight,
      city.config.gridOpacity,
      0.032
    );
  }
}

/**
 * Создаёт кэшированный буфер предпросмотра для 60fps зума и перетаскивания.
 * Сетка рисуется отдельно поверх на основном экране, чтобы оставаться бритвенно-чёткой при любом зуме.
 */
export function buildPreviewBuffer(city: CityData): HTMLCanvasElement {
  const { gridWidth: W, gridHeight: H } = city.config;
  const maxDim = Math.max(W, H);
  // Подбираем разрешение буфера так, чтобы было чётко при зуме и быстро перерисовывалось
  const previewPxPerCell = Math.min(34, Math.max(18, Math.floor(3200 / maxDim)));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * previewPxPerCell);
  canvas.height = Math.round(H * previewPxPerCell);

  const ctx = canvas.getContext('2d')!;
  ctx.scale(previewPxPerCell, previewPxPerCell);
  renderCityToContext(ctx, city, false);

  return canvas;
}

/**
 * Экспорт цельного PNG в полном разрешении (gridWidth*pxPerCell x gridHeight*pxPerCell) под Tabletop Simulator.
 */
export async function exportCityPNG(city: CityData): Promise<void> {
  const { gridWidth: W, gridHeight: H, pxPerCell, seed } = city.config;
  const pixelW = Math.round(W * pxPerCell);
  const pixelH = Math.round(H * pxPerCell);

  const off = document.createElement('canvas');
  off.width = pixelW;
  off.height = pixelH;

  const ctx = off.getContext('2d');
  if (!ctx) {
    throw new Error('Браузер не смог выделить память под Canvas такого размера. Попробуй уменьшить px/клетка.');
  }

  ctx.scale(pxPerCell, pxPerCell);
  renderCityToContext(ctx, city, true);

  await new Promise<void>((resolve, reject) => {
    off.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Не удалось закодировать PNG (возможно, превышен лимит памяти браузера).'));
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `city_${W}x${H}_${pxPerCell}px_seed${seed}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      resolve();
    }, 'image/png');
  });
}
