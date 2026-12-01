import { createNoise2D } from 'simplex-noise';
import { RNG } from '../core/rng';
import type { FloorMaterial } from '../types';

export interface TexturePack {
  grass: CanvasPattern | null;
  courtyard: CanvasPattern | null;
  floors: Record<FloorMaterial, CanvasPattern | null>;
  stoneWall: CanvasPattern | null;
}

function makeOffscreen(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

/** Генерирует тайловую текстуру травы/земли за стенами */
function createGrassCanvas(rng: RNG, size = 192): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  const noise = createNoise2D(() => rng.next());
  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Периодический 2D-шум через тор (приближение для мягких стыков)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = Math.cos((x / size) * Math.PI * 2);
      const ny = Math.sin((x / size) * Math.PI * 2);
      const nz = Math.cos((y / size) * Math.PI * 2);
      const nw = Math.sin((y / size) * Math.PI * 2);
      const n1 = noise(nx * 1.8 + nz * 0.7, ny * 1.8 + nw * 0.7);
      const n2 = noise(nx * 5.2 - nw * 2.1, ny * 5.2 + nz * 2.1);
      const v = n1 * 0.65 + n2 * 0.35;

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(76 + v * 16);
      data[idx + 1] = Math.round(92 + v * 19);
      data[idx + 2] = Math.round(62 + v * 11);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Мелкие травинки и камушки
  for (let i = 0; i < 240; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    ctx.fillStyle = rng.chance(0.55) ? 'rgba(48, 66, 38, 0.32)' : 'rgba(128, 145, 96, 0.25)';
    ctx.fillRect(x, y, rng.range(1.2, 2.8), rng.range(1.2, 2.8));
  }
  return c;
}

/** Текстура утоптанной земли и мха внутри городских дворов */
function createCourtyardCanvas(rng: RNG, size = 192): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  const noise = createNoise2D(() => rng.next());
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = (x / size) * Math.PI * 2;
      const b = (y / size) * Math.PI * 2;
      const n1 = noise(Math.cos(a) * 2.1 + Math.sin(b), Math.sin(a) * 2.1 + Math.cos(b));
      const n2 = noise(Math.cos(a * 2) * 3.5, Math.sin(b * 2) * 3.5);
      const v = n1 * 0.7 + n2 * 0.3;

      // Смесь серо-зелёного мха и вытоптанной земли как на референсах
      const moss = Math.max(0, v);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(108 - moss * 18 + n2 * 10);
      data[idx + 1] = Math.round(112 - moss * 6 + n2 * 10);
      data[idx + 2] = Math.round(92 - moss * 14 + n2 * 8);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  for (let i = 0; i < 280; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    ctx.fillStyle = rng.chance(0.5) ? 'rgba(65, 62, 54, 0.24)' : 'rgba(154, 150, 134, 0.22)';
    ctx.beginPath();
    ctx.arc(x, y, rng.range(0.8, 2.2), 0, Math.PI * 2);
    ctx.fill();
  }
  return c;
}

/** Текстура деревянных досок (светлых или тёмных) */
function createWoodCanvas(
  rng: RNG,
  baseR: number,
  baseG: number,
  baseB: number,
  size = 160
): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  const planks = 8;
  const plankH = size / planks;

  for (let row = 0; row < planks; row++) {
    const y = row * plankH;
    const tone = rng.range(-13, 13);
    ctx.fillStyle = `rgb(${Math.round(baseR + tone)}, ${Math.round(baseG + tone * 0.85)}, ${Math.round(baseB + tone * 0.65)})`;
    ctx.fillRect(0, y, size, plankH);

    // Волокна древесины
    ctx.strokeStyle = `rgba(55, 34, 16, 0.12)`;
    ctx.lineWidth = 1;
    for (let g = 0; g < 3; g++) {
      const gy = y + rng.range(2, plankH - 2);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(
        size * 0.33,
        gy + rng.range(-1.5, 1.5),
        size * 0.66,
        gy + rng.range(-1.5, 1.5),
        size,
        gy
      );
      ctx.stroke();
    }

    // Щель между досками
    ctx.fillStyle = 'rgba(42, 26, 12, 0.42)';
    ctx.fillRect(0, y, size, 1.2);

    // Поперечный стык и гвозди
    const jointX = ((row * 53 + rng.int(12, 36)) % (size - 16)) + 8;
    ctx.fillRect(jointX, y, 1.2, plankH);
    ctx.fillStyle = 'rgba(30, 18, 8, 0.45)';
    ctx.fillRect(jointX - 3, y + 3, 1.5, 1.5);
    ctx.fillRect(jointX - 3, y + plankH - 5, 1.5, 1.5);
    ctx.fillRect(jointX + 3, y + 3, 1.5, 1.5);
    ctx.fillRect(jointX + 3, y + plankH - 5, 1.5, 1.5);
  }
  return c;
}

/** Текстура каменной или тёплой терракотовой плитки */
function createTileCanvas(
  rng: RNG,
  baseR: number,
  baseG: number,
  baseB: number,
  gridCount = 4,
  size = 160
): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  ctx.fillStyle = 'rgb(62, 56, 50)';
  ctx.fillRect(0, 0, size, size);

  const cell = size / gridCount;
  const gap = 2.2;

  for (let gy = 0; gy < gridCount; gy++) {
    for (let gx = 0; gx < gridCount; gx++) {
      const tone = rng.range(-12, 12);
      const x = gx * cell + gap * 0.5;
      const y = gy * cell + gap * 0.5;
      const w = cell - gap;
      const h = cell - gap;

      ctx.fillStyle = `rgb(${Math.round(baseR + tone)}, ${Math.round(baseG + tone * 0.9)}, ${Math.round(baseB + tone * 0.85)})`;
      ctx.fillRect(x, y, w, h);

      // Лёгкий скос света по краю плитки
      ctx.fillStyle = 'rgba(255, 245, 225, 0.14)';
      ctx.fillRect(x, y, w, 1.8);
      ctx.fillRect(x, y, 1.8, h);
      ctx.fillStyle = 'rgba(20, 16, 12, 0.18)';
      ctx.fillRect(x, y + h - 1.8, w, 1.8);
      ctx.fillRect(x + w - 1.8, y, 1.8, h);
    }
  }
  return c;
}

/** Текстура земляного пола (склады, сараи) */
function createDirtFloorCanvas(rng: RNG, size = 128): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  ctx.fillStyle = '#8b775c';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 360; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const r = rng.range(0.8, 3.2);
    ctx.fillStyle = rng.chance(0.5) ? 'rgba(64, 52, 38, 0.22)' : 'rgba(166, 146, 114, 0.22)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return c;
}

/** Текстура каменной кладки для городских стен и башен */
function createStoneWallCanvas(rng: RNG, size = 128): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  ctx.fillStyle = '#5c5b57';
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const rh = size / rows;
  for (let r = 0; r < rows; r++) {
    let x = (r % 2) * -12;
    while (x < size) {
      const bw = rng.range(16, 28);
      const tone = rng.range(-14, 16);
      ctx.fillStyle = `rgb(${Math.round(126 + tone)}, ${Math.round(124 + tone)}, ${Math.round(118 + tone)})`;
      ctx.fillRect(x + 1, r * rh + 1, bw - 2, rh - 2);
      x += bw;
    }
  }
  return c;
}

/**
 * Создаёт набор процедурных паттернов, масштабированных под мировые координаты (1.0 = 1 клетка).
 */
export function createTexturePack(
  ctx: CanvasRenderingContext2D,
  seed: number
): TexturePack {
  const rng = new RNG(seed ^ 0x51a9c3);

  const makeScaledPattern = (
    canvas: HTMLCanvasElement,
    worldTileSize: number
  ): CanvasPattern | null => {
    const pat = ctx.createPattern(canvas, 'repeat');
    if (!pat) return null;
    const s = worldTileSize / canvas.width;
    const mat = new DOMMatrix().scale(s, s);
    pat.setTransform(mat);
    return pat;
  };

  return {
    grass: makeScaledPattern(createGrassCanvas(rng.fork(1)), 9),
    courtyard: makeScaledPattern(createCourtyardCanvas(rng.fork(2)), 8),
    floors: {
      wood_light: makeScaledPattern(createWoodCanvas(rng.fork(3), 204, 174, 128), 3.2),
      wood_dark: makeScaledPattern(createWoodCanvas(rng.fork(4), 156, 122, 84), 3.2),
      stone_tile: makeScaledPattern(createTileCanvas(rng.fork(5), 146, 142, 134, 4), 3.6),
      warm_tile: makeScaledPattern(createTileCanvas(rng.fork(6), 178, 124, 92, 4), 3.4),
      dirt: makeScaledPattern(createDirtFloorCanvas(rng.fork(7)), 4.0),
    },
    stoneWall: makeScaledPattern(createStoneWallCanvas(rng.fork(8)), 3.2),
  };
}
