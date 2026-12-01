import { polyCentroid } from '../core/poly';
import type { CityData, District } from '../types';
import { renderBuildingsAndProps } from './buildings';
import { renderTerrain, tracePoly } from './terrain';
import { createTexturePack } from './textures';
import { renderCityWalls } from './walls';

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

function renderDistrictTints(ctx: CanvasRenderingContext2D, city: CityData): void {
  const distMap = new Map<string, District>(city.districts.map((d) => [d.id, d]));
  ctx.save();
  for (const blk of city.blocks) {
    const d = distMap.get(blk.districtId);
    if (!d) continue;
    tracePoly(ctx, blk.polygon);
    ctx.fillStyle = d.color;
    ctx.fill();
    ctx.strokeStyle = d.color.replace(/0\.\d+\)/, '0.55)');
    ctx.lineWidth = 0.24;
    ctx.stroke();
  }
  ctx.restore();
}

function renderDistrictLabels(ctx: CanvasRenderingContext2D, city: CityData): void {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.font = '700 0.95px Inter, sans-serif';
  for (const b of city.buildings) {
    if (b.location.category === 'residential') continue;
    const c = polyCentroid(b.footprint);
    const badgeColor =
      b.location.category === 'popular'
        ? '#e5b94c'
        : b.location.category === 'hidden'
          ? '#d66b6b'
          : '#7db4e8';

    ctx.fillStyle = 'rgba(18, 22, 28, 0.85)';
    ctx.beginPath();
    ctx.roundRect(c.x - 1.35, c.y - 0.72, 2.7, 1.44, 0.35);
    ctx.fill();
    ctx.strokeStyle = badgeColor;
    ctx.lineWidth = 0.1;
    ctx.stroke();

    ctx.fillStyle = badgeColor;
    ctx.fillText(b.location.code, c.x, c.y + 0.04);
  }

  ctx.font = '700 2.0px Inter, sans-serif';
  for (const d of city.districts) {
    const label = `[${d.code}] ${d.name}`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(15, 18, 24, 0.82)';
    ctx.beginPath();
    ctx.roundRect(d.center.x - tw * 0.5 - 0.9, d.center.y - 1.45, tw + 1.8, 2.9, 0.6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 0.12;
    ctx.stroke();

    ctx.fillStyle = '#f2f5fa';
    ctx.fillText(label, d.center.x, d.center.y + 0.05);
  }
  ctx.restore();
}

export function renderCityToContext(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  includeGrid: boolean
): void {
  const textures = createTexturePack(ctx, city.config.seed);

  renderTerrain(ctx, city, textures);

  if (city.config.showDistricts) {
    renderDistrictTints(ctx, city);
  }

  renderBuildingsAndProps(ctx, city, textures);
  renderCityWalls(ctx, city, textures);

  if (city.config.showDistricts) {
    renderDistrictLabels(ctx, city);
  }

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

export function buildPreviewBuffer(city: CityData): HTMLCanvasElement {
  const { gridWidth: W, gridHeight: H } = city.config;
  const maxDim = Math.max(W, H);
  const previewPxPerCell = Math.min(34, Math.max(16, Math.floor(3200 / maxDim)));

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * previewPxPerCell);
  canvas.height = Math.round(H * previewPxPerCell);

  const ctx = canvas.getContext('2d')!;
  ctx.scale(previewPxPerCell, previewPxPerCell);
  renderCityToContext(ctx, city, false);

  return canvas;
}

export async function exportCityPNG(city: CityData): Promise<void> {
  const { gridWidth: W, gridHeight: H, pxPerCell, seed, layout } = city.config;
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
      a.download = `city_${layout}_${W}x${H}_${pxPerCell}px_seed${seed}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      resolve();
    }, 'image/png');
  });
}
