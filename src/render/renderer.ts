import { RNG } from '../core/rng';
import { polyCentroid } from '../core/poly';
import type { Building, CityData, FloorMaterial } from '../types';
import { renderBuildingsAndProps } from './buildings';
import { renderTerrain, tracePoly } from './terrain';
import type { TexturePack } from './textures';
import { renderCityWalls } from './walls';

function buildLocalTexturePack(ctx: CanvasRenderingContext2D, seed: number): TexturePack {
  const makeStoneWall = (): CanvasPattern | null => {
    const size = 128;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d')!;
    const rng = new RNG(seed ^ 0x998123);

    g.fillStyle = '#524f49';
    g.fillRect(0, 0, size, size);

    const rows = 8;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      let x = (r % 2) * -10;
      while (x < size) {
        const bw = rng.range(16, 28);
        const sh = rng.int(-15, 16);
        g.fillStyle = `rgb(${138 + sh},${134 + sh},${126 + sh})`;
        g.fillRect(x + 1, r * rh + 1, bw - 2, rh - 2);
        x += bw;
      }
    }
    const pat = ctx.createPattern(c, 'repeat');
    if (pat) pat.setTransform(new DOMMatrix().scale(3.6 / size, 3.6 / size));
    return pat;
  };

  const makeSimpleFloor = (rgb: [number, number, number], sOff: number): CanvasPattern | null => {
    const size = 96;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d')!;
    const rng = new RNG(seed ^ sOff);

    g.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    g.fillRect(0, 0, size, size);

    for (let i = 0; i < 40; i++) {
      const sh = rng.int(-12, 12);
      g.fillStyle = `rgba(${rgb[0] + sh},${rgb[1] + sh},${rgb[2] + sh},0.35)`;
      g.fillRect(rng.range(0, size), rng.range(0, size), rng.range(8, 22), rng.range(6, 16));
    }
    const pat = ctx.createPattern(c, 'repeat');
    if (pat) pat.setTransform(new DOMMatrix().scale(3.5 / size, 3.5 / size));
    return pat;
  };

  const floors: Record<FloorMaterial, CanvasPattern | null> = {
    wood_light: makeSimpleFloor([194, 144, 88], 0x101),
    wood_dark: makeSimpleFloor([152, 104, 62], 0x202),
    stone_tile: makeSimpleFloor([170, 165, 155], 0x303),
    warm_tile: makeSimpleFloor([192, 172, 134], 0x404),
    dirt: makeSimpleFloor([134, 114, 84], 0x505),
  };

  return {
    grass: makeSimpleFloor([92, 125, 65], 0x606),
    courtyard: makeSimpleFloor([118, 130, 88], 0x707),
    stoneWall: makeStoneWall(),
    floors,
  } as TexturePack;
}

/**
 * Отрисовка границ районов (видна ТОЛЬКО когда включён showDistricts [D] или выбран район кликом!).
 */
export function renderDistrictsOverlay(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  selectedDistrictId: string | null = null,
  selectedBuilding: Building | null = null
): void {
  const showAll = city.config.showDistricts;
  const isStreetsOnly = Boolean(city.config.streetsOnlyMode);
  if (!showAll && !selectedDistrictId && !selectedBuilding) return;

  const districtById = new Map(city.districts.map((d) => [d.id, d]));

  for (const blk of city.blocks) {
    const d = districtById.get(blk.districtId);
    if (!d) continue;
    const isHot = selectedDistrictId === d.id;
    if (!showAll && !isHot) continue;

    ctx.save();
    tracePoly(ctx, blk.polygon);
    ctx.fillStyle = d.color;
    ctx.globalAlpha = isHot ? 1.0 : isStreetsOnly ? 0.95 : 0.72;
    ctx.fill();

    ctx.strokeStyle = d.strokeColor;
    ctx.lineWidth = isHot ? 0.58 : isStreetsOnly ? 0.34 : 0.28;
    ctx.globalAlpha = isHot ? 0.98 : isStreetsOnly ? 0.85 : 0.65;
    ctx.stroke();
    ctx.restore();
  }

  // Подсветка портовых подрайонов строго по их обрезанным `zonePolys` (0 перекрытия городских районов!)
  for (const d of city.districts) {
    if (d.type !== 'harbor' || !d.zonePolys || d.zonePolys.length === 0) continue;
    const isHot = selectedDistrictId === d.id;
    if (!showAll && !isHot) continue;
    ctx.save();
    ctx.fillStyle = d.color;
    ctx.globalAlpha = isHot ? 0.9 : 0.52;
    ctx.strokeStyle = d.strokeColor;
    ctx.lineWidth = isHot ? 0.55 : 0.3;
    for (const zp of d.zonePolys) {
      if (zp.length < 3) continue;
      tracePoly(ctx, zp);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  if (selectedBuilding) {
    ctx.save();
    tracePoly(ctx, selectedBuilding.footprint);
    ctx.fillStyle = 'rgba(255, 232, 128, 0.24)';
    ctx.fill();
    ctx.strokeStyle = '#ffe478';
    ctx.lineWidth = 0.42;
    ctx.stroke();
    ctx.restore();
  }

  if (showAll) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.font = '700 1.45px Inter, sans-serif';
    for (const b of city.buildings) {
      if (!b.isLandmark && b.location.category === 'residential') continue;
      const c = polyCentroid(b.footprint);
      const label = b.location.code;
      const tw = ctx.measureText(label).width + 0.9;

      ctx.fillStyle =
        b.location.category === 'popular'
          ? 'rgba(166, 46, 38, 0.9)'
          : b.location.category === 'hidden'
            ? 'rgba(84, 52, 128, 0.88)'
            : 'rgba(32, 48, 72, 0.86)';
      ctx.beginPath();
      ctx.roundRect(c.x - tw * 0.5, c.y - 0.95, tw, 1.9, 0.35);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 245, 220, 0.72)';
      ctx.lineWidth = 0.1;
      ctx.stroke();

      ctx.fillStyle = '#fff9ec';
      ctx.fillText(label, c.x, c.y + 0.05);
    }

    // Авто-раздвижка подписей районов (таблички [ЗН], [НК] и т.д. больше НИКОГДА не ложатся друг на друга!)
    ctx.font = '700 2.15px Inter, sans-serif';
    interface LabelBox {
      x: number;
      y: number;
      w: number;
      h: number;
      title: string;
      strokeColor: string;
    }
    const boxes: LabelBox[] = [];
    for (const d of city.districts) {
      if (d.buildingIds.length === 0 && d.blockIds.length === 0 && (!d.zonePolys || d.zonePolys.length === 0)) continue;
      const title = `[${d.code}] ${d.name}`;
      const tw = ctx.measureText(title).width + 2.2;
      boxes.push({
        x: d.center.x,
        y: d.center.y,
        w: tw,
        h: 3.2,
        title,
        strokeColor: d.strokeColor,
      });
    }

    const { gridWidth: W, gridHeight: H } = city.config;
    const padGap = 0.9;
    for (let iter = 0; iter < 18; iter++) {
      let moved = false;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const ox = (a.w + b.w) * 0.5 + padGap - Math.abs(a.x - b.x);
          const oy = (a.h + b.h) * 0.5 + padGap - Math.abs(a.y - b.y);
          if (ox > 0 && oy > 0) {
            moved = true;
            // Раздвигаем по оси минимального перекрытия (обычно по вертикали — чище читается!)
            if (oy <= ox * 0.85) {
              const sgn = a.y <= b.y ? -1 : 1;
              const push = oy * 0.52;
              a.y += sgn * push;
              b.y -= sgn * push;
            } else {
              const sgn = a.x <= b.x ? -1 : 1;
              const push = ox * 0.52;
              a.x += sgn * push;
              b.x -= sgn * push;
            }
            a.x = Math.max(a.w * 0.5 + 1.5, Math.min(W - a.w * 0.5 - 1.5, a.x));
            a.y = Math.max(a.h * 0.5 + 1.5, Math.min(H - a.h * 0.5 - 1.5, a.y));
            b.x = Math.max(b.w * 0.5 + 1.5, Math.min(W - b.w * 0.5 - 1.5, b.x));
            b.y = Math.max(b.h * 0.5 + 1.5, Math.min(H - b.h * 0.5 - 1.5, b.y));
          }
        }
      }
      if (!moved) break;
    }

    for (const lb of boxes) {
      ctx.fillStyle = 'rgba(18, 22, 28, 0.9)';
      ctx.beginPath();
      ctx.roundRect(lb.x - lb.w * 0.5, lb.y - lb.h * 0.5, lb.w, lb.h, 0.55);
      ctx.fill();

      ctx.strokeStyle = lb.strokeColor;
      ctx.lineWidth = 0.22;
      ctx.stroke();

      ctx.fillStyle = '#f4f6fa';
      ctx.fillText(lb.title, lb.x, lb.y + 0.1);
    }

    ctx.restore();
  }
}

function renderExportGrid(ctx: CanvasRenderingContext2D, city: CityData): void {
  const { gridWidth: W, gridHeight: H, showGrid, gridOpacity } = city.config;
  if (!showGrid || gridOpacity <= 0.005) return;

  ctx.save();
  ctx.strokeStyle = `rgba(255, 255, 255, ${gridOpacity.toFixed(3)})`;
  ctx.lineWidth = 0.04;
  ctx.beginPath();
  for (let x = 0; x <= W; x++) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
  }
  for (let y = 0; y <= H; y++) {
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
  }
  ctx.stroke();
  ctx.restore();
}

export function renderCityToContext(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  pxPerCell: number,
  includeGrid = false
): void {
  const textures = buildLocalTexturePack(ctx, city.config.seed);

  ctx.save();
  ctx.scale(pxPerCell, pxPerCell);

  renderTerrain(ctx, city, textures);
  renderBuildingsAndProps(ctx, city, textures);
  renderCityWalls(ctx, city, textures);
  renderDistrictsOverlay(ctx, city, null, null);

  if (includeGrid) {
    renderExportGrid(ctx, city);
  }

  ctx.restore();
}

/**
 * ЧЁТКИЙ ВЕКТОРНЫЙ HD-РЕНДЕР ВИДИМОЙ ОБЛАСТИ ЭКРАНА ПРИ ПРИБЛИЖЕНИИ:
 * Рисует карту с нативным разрешением текущего зума (`zoom * dpr`),
 * полностью устраняя мыло и «шакализацию» интерьеров, мебели и брусчатки при зуме!
 */
export function renderCityViewportHD(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  offsetX: number,
  offsetY: number,
  zoom: number,
  dpr: number
): void {
  const textures = buildLocalTexturePack(ctx, city.config.seed);
  const { gridWidth: W, gridHeight: H } = city.config;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.translate(offsetX, offsetY);
  ctx.scale(zoom, zoom);

  // Обрезаем ровно по границам карты
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();

  renderTerrain(ctx, city, textures);
  renderBuildingsAndProps(ctx, city, textures);
  renderCityWalls(ctx, city, textures);
  renderDistrictsOverlay(ctx, city, null, null);

  ctx.restore();
}

/** Строит обзорный буфер превью (до 3200px) для мгновенного панорамирования и зума 60 FPS */
export function buildPreviewBuffer(city: CityData): HTMLCanvasElement {
  const { gridWidth: W, gridHeight: H } = city.config;
  const maxDim = 3200;
  const scale = Math.min(28, maxDim / Math.max(W, H));

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(64, Math.round(W * scale));
  canvas.height = Math.max(64, Math.round(H * scale));
  const ctx = canvas.getContext('2d')!;

  renderCityToContext(ctx, city, scale, false);
  return canvas;
}

export async function exportCityPNG(city: CityData): Promise<void> {
  const { gridWidth: W, gridHeight: H, pxPerCell, seed } = city.config;
  const outW = Math.round(W * pxPerCell);
  const outH = Math.round(H * pxPerCell);

  if (outW > 16384 || outH > 16384 || outW * outH > 160_000_000) {
    throw new Error(
      `Слишком большой размер PNG (${outW}×${outH}px). Уменьши масштаб px/клетка (например, до 36 или 48 px).`
    );
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось создать контекст для экспорта PNG.');

  renderCityToContext(ctx, city, pxPerCell, true);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );
  if (!blob) throw new Error('Ошибка кодирования PNG.');

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dnd_city_seed${seed}_${W}x${H}_${pxPerCell}px.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
