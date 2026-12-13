import { RNG } from '../core/rng';
import { polyBounds, polyCentroid, polyEdges } from '../core/poly';
import { dist } from '../core/vec';
import type { Building, CityData, Floor, RoomRole, StaircaseSpec, Vec2 } from '../types';
import {
  createHandcraftedFloorPatterns,
  drawDoorAndWindowOpenings,
  drawHouseWallSegment,
  drawProp,
  drawSpecialFloorOverlay,
  drawStaircaseSpec,
  renderBuildingYard,
  renderLandmarkAccents,
} from './buildings';
import { tracePoly } from './terrain';
import { createTexturePack } from './textures';

export interface BuildingDetailOptions {
  floorLevel: number;
  showGrid: boolean;
  showLabels: boolean;
  showLighting: boolean;
  tacticalScale: number; // во сколько раз просторнее воспринимается тактическая сетка (по умолчанию 1.5×)
  hoveredStairIdx?: number;
  sheetMode?: boolean;
}

export const DETAIL_ROOM_LABELS: Record<RoomRole, string> = {
  hall: 'Главный зал',
  living_room: 'Гостиная',
  corridor: 'Прихожая / Коридор',
  bedroom: 'Покои / Спальня',
  kitchen: 'Кухня',
  bathroom: 'Ванная',
  workshop: 'Мастерская',
  storage: 'Кладовая / Склад',
  tavern_main: 'Общий зал таверны',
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
  rotunda: 'Центральный зал',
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

export interface BuildingDetailTransform {
  center: Vec2;
  unrotate: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
}

/** Вычисляет выровненный по горизонтали прямоугольник здания + двора в локальной системе координат */
export function computeBuildingDetailBounds(b: Building): BuildingDetailTransform {
  const pts: Vec2[] = [...b.footprint, ...(b.yardPoly ?? [])];
  const center = polyCentroid(b.footprint);
  const unrotate = -b.rotation;
  const cos = Math.cos(unrotate);
  const sin = Math.sin(unrotate);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const p of pts) {
    const dx = p.x - center.x;
    const dy = p.y - center.y;
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
  }

  const pad = 4.2;
  minX -= pad;
  maxX += pad;
  minY -= pad;
  maxY += pad;

  return {
    center,
    unrotate,
    minX,
    maxX,
    minY,
    maxY,
    width: Math.max(8, maxX - minX),
    height: Math.max(8, maxY - minY),
  };
}

/** Переводит точку из локальных координат вкладки (выровненных горизонтально) в мировые координаты здания */
export function detailLocalToWorld(pt: Vec2, tr: BuildingDetailTransform): Vec2 {
  const cos = Math.cos(-tr.unrotate);
  const sin = Math.sin(-tr.unrotate);
  return {
    x: tr.center.x + pt.x * cos - pt.y * sin,
    y: tr.center.y + pt.x * sin + pt.y * cos,
  };
}

export function worldToDetailLocal(pt: Vec2, tr: BuildingDetailTransform): Vec2 {
  const dx = pt.x - tr.center.x;
  const dy = pt.y - tr.center.y;
  const cos = Math.cos(tr.unrotate);
  const sin = Math.sin(tr.unrotate);
  return {
    x: dx * cos - dy * sin,
    y: dx * sin + dy * cos,
  };
}

function getFloor(b: Building, level: number): Floor {
  return b.floors.find((f) => f.level === level) ?? b.floors.find((f) => f.level === 0) ?? b.floors[0];
}

function colLetter(idx: number): string {
  let n = idx;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Рендерит высокодетализированный тактический VTT-план одного здания (выровненный горизонтально,
 * с увеличенной тактической сеткой для переговоров и боёв, освещением, лестницами и подписями комнат).
 */
export function renderBuildingDetail(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  b: Building,
  tr: BuildingDetailTransform,
  opts: BuildingDetailOptions
): void {
  const floor = getFloor(b, opts.floorLevel);
  if (!floor) return;

  const textures = createTexturePack(ctx, city.config);
  const richFloors = createHandcraftedFloorPatterns(ctx, city.config.seed ^ 0x5521);
  const rng = new RNG(city.config.seed ^ (b.footprint.length * 919 + floor.level * 131));
  const biome = textures.biome;
  const isCellar = floor.level < 0;
  const isUpper = floor.level > 0;
  const shadow = Math.max(0.55, city.config.shadowIntensity);

  // 1. Фон вокруг здания (подвал = глубокий подземный камень; 1+ этажи = текстура земли биома + брусчатка подхода)
  ctx.save();
  if (opts.sheetMode) {
    // Чистый тёмно-сланцевый фон VTT-листа этажей (1-в-1 как на референсах 4-на-1 и Inn!)
    ctx.fillStyle = '#22262e';
    ctx.fillRect(tr.minX - 2, tr.minY - 2, tr.width + 4, tr.height + 4);
  } else if (isCellar) {
    ctx.fillStyle = '#1b1918';
    ctx.fillRect(tr.minX - 20, tr.minY - 20, tr.width + 40, tr.height + 40);
    ctx.fillStyle = textures.stoneWall ?? '#2a2623';
    ctx.globalAlpha = 0.22;
    ctx.fillRect(tr.minX - 20, tr.minY - 20, tr.width + 40, tr.height + 40);
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = textures.grass ?? biome.fallbackGroundHex;
    ctx.fillRect(tr.minX - 20, tr.minY - 20, tr.width + 40, tr.height + 40);
    if (isUpper) {
      // На верхних этажах приглушаем землю внизу, создавая ощущение высоты!
      ctx.fillStyle = 'rgba(14, 18, 24, 0.44)';
      ctx.fillRect(tr.minX - 20, tr.minY - 20, tr.width + 40, tr.height + 40);
    }
  }
  ctx.restore();

  // 2. Переходим в мировые координаты здания (выровненные строго по горизонтали!)
  ctx.save();
  ctx.rotate(tr.unrotate);
  ctx.translate(-tr.center.x, -tr.center.y);

  // На 1-м этаже рисуем каменную отмостку и прилегающий двор здания
  if (floor.level === 0) {
    ctx.save();
    tracePoly(ctx, b.footprint);
    ctx.strokeStyle = textures.dirt ?? 'rgba(130, 114, 86, 0.55)';
    ctx.lineWidth = 2.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = 'rgba(204, 194, 174, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    renderBuildingYard(ctx, b, textures);
  }

  // Глубокая архитектурная тень здания
  ctx.save();
  ctx.translate(isUpper ? 0.95 : 0.65, isUpper ? 1.05 : 0.75);
  tracePoly(ctx, b.footprint);
  ctx.fillStyle = isCellar ? 'rgba(0, 0, 0, 0.6)' : `rgba(8, 12, 18, ${(0.45 * shadow).toFixed(3)})`;
  ctx.fill();
  ctx.restore();

  // 3. Полы, интерьерный AO и вся мебель комнат
  for (const room of floor.rooms) {
    ctx.save();
    tracePoly(ctx, room.polygon);
    ctx.clip();

    if (
      floor.level === 0 &&
      b.floorPattern &&
      (room.role === 'sanctuary' ||
        room.role === 'council' ||
        room.role === 'living_room' ||
        room.role === 'stall_bay' ||
        room.role === 'rotunda' ||
        room.role === 'tavern_main' ||
        room.role === 'tavern_lounge' ||
        room.role === 'shop' ||
        room.role === 'barracks' ||
        room.role === 'throne' ||
        room.role === 'workshop')
    ) {
      drawSpecialFloorOverlay(ctx, b, room.center, textures);
    } else {
      const pat = textures.floors[room.floorMaterial] ?? richFloors[room.floorMaterial];
      if (pat) {
        ctx.save();
        if (b.rotation !== 0) {
          ctx.translate(room.center.x, room.center.y);
          ctx.rotate(b.rotation);
          ctx.translate(-room.center.x, -room.center.y);
        }
        ctx.fillStyle = pat;
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = '#c89b68';
        ctx.fill();
      }
    }

    // Тёплый внутренний ambient occlusion по периметру каждой комнаты
    tracePoly(ctx, room.polygon);
    ctx.strokeStyle = `rgba(18, 12, 6, ${(0.46 * shadow).toFixed(3)})`;
    ctx.lineWidth = 0.85;
    ctx.stroke();

    ctx.save();
    ctx.translate(0.2, 0.24);
    tracePoly(ctx, room.polygon);
    ctx.strokeStyle = `rgba(12, 8, 4, ${(0.24 * shadow).toFixed(3)})`;
    ctx.lineWidth = 0.55;
    ctx.stroke();
    ctx.restore();

    // Подвал чуть темнее и прохладнее
    if (isCellar) {
      ctx.fillStyle = 'rgba(18, 22, 34, 0.22)';
      ctx.fill();
    }

    for (const prop of room.props) {
      drawProp(ctx, prop, shadow, biome, textures);
    }

    ctx.restore();
  }

  // 4. Синхронизированные винтовые и маршевые лестницы этажа
  if (floor.stairs && floor.stairs.length > 0) {
    floor.stairs.forEach((st: StaircaseSpec, idx: number) => {
      drawStaircaseSpec(ctx, st, opts.hoveredStairIdx === idx, textures);
    });
  }

  // 5. Тёплое атмосферное освещение от очагов, канделябров, люстр и факелов!
  if (opts.showLighting) {
    ctx.save();
    tracePoly(ctx, b.footprint);
    ctx.clip();
    ctx.globalCompositeOperation = 'screen';
    for (const room of floor.rooms) {
      for (const prop of room.props) {
        if (
          prop.kind === 'hearth' ||
          prop.kind === 'chandelier' ||
          prop.kind === 'candelabra' ||
          prop.kind === 'lamp' ||
          prop.kind === 'arcane_circle'
        ) {
          const isArcane = prop.kind === 'arcane_circle';
          const lightR = prop.kind === 'hearth' ? 4.4 : prop.kind === 'chandelier' ? 5.2 : isArcane ? 4.6 : 3.1;
          const g = ctx.createRadialGradient(prop.pos.x, prop.pos.y, 0.1, prop.pos.x, prop.pos.y, lightR);
          if (isArcane) {
            g.addColorStop(0, 'rgba(105, 226, 255, 0.34)');
            g.addColorStop(0.55, 'rgba(84, 148, 255, 0.14)');
            g.addColorStop(1, 'rgba(60, 90, 220, 0)');
          } else {
            g.addColorStop(0, 'rgba(255, 214, 126, 0.36)');
            g.addColorStop(0.5, 'rgba(255, 168, 72, 0.15)');
            g.addColorStop(1, 'rgba(255, 136, 40, 0)');
          }
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(prop.pos.x, prop.pos.y, lightR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  // 6. Стены, угловые башенки, двери и окна
  const isCastle = b.type === 'castle';
  const isTemple = b.type === 'temple';
  const isMonument = isCastle || isTemple || b.type === 'townhall' || b.type === 'manor' || Boolean(b.isLighthouse) || Boolean(b.isLandmark);
  const outerWallT = isCastle || b.isLighthouse ? 0.78 : isMonument ? 0.60 : 0.48;
  const innerWallT = isCastle ? 0.36 : 0.28;

  for (const seg of floor.innerWalls) {
    drawHouseWallSegment(ctx, seg, innerWallT, isCastle || isCellar ? 'stone' : 'timber', rng, textures);
  }
  for (const seg of floor.outerWalls) {
    drawHouseWallSegment(ctx, seg, outerWallT, isCellar ? 'stone' : b.wallStyle, rng, textures);
  }

  // Аккуратные угловые стыки стен (круглые башенки только у замков и храмов!)
  for (const pt of b.footprint) {
    ctx.save();
    ctx.translate(pt.x, pt.y);
    ctx.rotate(b.rotation);
    if (isCastle || isTemple) {
      const rCorner = outerWallT * (isCastle ? 0.92 : 0.70);
      ctx.fillStyle = textures.stoneWall ?? '#8f8b82';
      ctx.beginPath();
      ctx.arc(0, 0, rCorner, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(30, 26, 22, 0.62)';
      ctx.lineWidth = 0.07;
      ctx.stroke();
    } else if (b.wallStyle === 'stone' || isCellar) {
      const q = outerWallT * 0.52;
      ctx.fillStyle = '#9e978b';
      ctx.beginPath();
      ctx.roundRect(-q, -q, q * 2, q * 2, 0.06);
      ctx.fill();
      ctx.strokeStyle = 'rgba(34, 30, 24, 0.54)';
      ctx.lineWidth = 0.055;
      ctx.stroke();
    } else {
      const q = outerWallT * 0.48;
      ctx.fillStyle = '#5c3c22';
      ctx.fillRect(-q, -q, q * 2, q * 2);
      ctx.strokeStyle = 'rgba(32, 20, 10, 0.52)';
      ctx.lineWidth = 0.05;
      ctx.strokeRect(-q, -q, q * 2, q * 2);
    }
    ctx.restore();
  }

  drawDoorAndWindowOpenings(ctx, floor, outerWallT, isTemple);
  if (floor.level === 0) {
    renderLandmarkAccents(ctx, b, shadow, textures);
  }

  ctx.restore(); // Выходим из мировых координат здания обратно в горизонтальные координаты вкладки!

  // 7. Тактическая VTT-сетка 5×5 фт (масштабирована через tacticalScale для комфортных переговоров и боёв!)
  if (opts.showGrid) {
    const cellStep = 1.0 / Math.max(1.0, opts.tacticalScale);
    const x0 = Math.floor(tr.minX / cellStep) * cellStep;
    const y0 = Math.floor(tr.minY / cellStep) * cellStep;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    for (let x = x0; x <= tr.maxX; x += cellStep) {
      ctx.moveTo(x, tr.minY);
      ctx.lineTo(x, tr.maxY);
    }
    for (let y = y0; y <= tr.maxY; y += cellStep) {
      ctx.moveTo(tr.minX, y);
      ctx.lineTo(tr.maxX, y);
    }
    ctx.stroke();

    // Координаты A, B, C... и 1, 2, 3... вдоль краёв тактической карты
    ctx.fillStyle = 'rgba(220, 230, 244, 0.52)';
    ctx.font = '600 0.34px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let ci = 0;
    for (let x = x0; x < tr.maxX - cellStep * 0.5; x += cellStep) {
      if (ci % 2 === 0) {
        ctx.fillText(colLetter(ci), x + cellStep * 0.5, tr.minY + 0.38);
      }
      ci++;
    }
    let ri = 1;
    for (let y = y0; y < tr.maxY - cellStep * 0.5; y += cellStep) {
      if (ri % 2 === 1) {
        ctx.fillText(String(ri), tr.minX + 0.38, y + cellStep * 0.5);
      }
      ri++;
    }
    ctx.restore();
  }

  // 8. Читаемые горизонтальные подписи комнат и меток лестниц!
  if (opts.showLabels) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const room of floor.rooms) {
      const bb = polyBounds(room.polygon);
      if (bb.w < 1.8 || bb.h < 1.8) continue;
      const pLocal = worldToDetailLocal(room.center, tr);
      const label = DETAIL_ROOM_LABELS[room.role] ?? room.role;
      ctx.font = '700 0.44px Inter, sans-serif';
      const tw = ctx.measureText(label).width + 0.52;

      ctx.fillStyle = 'rgba(14, 18, 26, 0.78)';
      ctx.beginPath();
      ctx.roundRect(pLocal.x - tw * 0.5, pLocal.y - 0.34, tw, 0.68, 0.16);
      ctx.fill();
      ctx.strokeStyle = 'rgba(235, 210, 148, 0.46)';
      ctx.lineWidth = 0.04;
      ctx.stroke();

      ctx.fillStyle = '#f8f3e4';
      ctx.fillText(label, pLocal.x, pLocal.y + 0.02);
    }

    // Бейджи на лестницах (подсказывают клик для перехода на другой этаж!)
    for (const st of floor.stairs ?? []) {
      const pLocal = worldToDetailLocal(st.pos, tr);
      const arrow = st.direction === 'up' ? '▲ Вверх' : st.direction === 'down' ? '▼ Вниз' : '▲▼ Этажи';
      ctx.font = '700 0.36px Inter, sans-serif';
      const tw = ctx.measureText(arrow).width + 0.4;
      ctx.fillStyle = 'rgba(186, 134, 42, 0.90)';
      ctx.beginPath();
      ctx.roundRect(pLocal.x - tw * 0.5, pLocal.y + st.radius + 0.14, tw, 0.52, 0.14);
      ctx.fill();
      ctx.fillStyle = '#181208';
      ctx.fillText(arrow, pLocal.x, pLocal.y + st.radius + 0.41);
    }

    ctx.restore();
  }
}

/** Экспорт выбранного этажа здания в отдельный высокодетализированный PNG для VTT (Foundry / Roll20 / TTS) */
export async function exportBuildingFloorPNG(
  city: CityData,
  b: Building,
  opts: BuildingDetailOptions
): Promise<void> {
  const tr = computeBuildingDetailBounds(b);
  const pxPerWorld = 96; // высочайшая детализация под тактическую карту боя/переговоров!
  const outW = Math.min(4096, Math.max(512, Math.round(tr.width * pxPerWorld)));
  const outH = Math.min(4096, Math.max(512, Math.round(tr.height * pxPerWorld)));
  const scale = Math.min(outW / tr.width, outH / tr.height);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-tr.minX, -tr.minY);
  renderBuildingDetail(ctx, city, b, tr, opts);
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((bl) => resolve(bl), 'image/png'));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeCode = b.location.code.replace(/[^a-zA-Z0-9А-Яа-я_-]+/g, '_');
  const flTag = opts.floorLevel < 0 ? 'cellar' : `floor${opts.floorLevel + 1}`;
  a.href = url;
  a.download = `dnd_interior_${safeCode}_${flTag}_seed${city.config.seed}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function findHitStairIndex(
  worldPt: Vec2,
  floor: Floor
): number {
  const stairs = floor.stairs ?? [];
  for (let i = 0; i < stairs.length; i++) {
    const st = stairs[i];
    const hitR = Math.max(st.radius, st.length * 0.5) + 0.35;
    if (dist(worldPt, st.pos) <= hitR) return i;
  }
  return -1;
}

export function checkUnusedImportsHelper(poly: Vec2[]): number {
  return polyEdges(poly).length;
}


export type BuildingSheetLayout = 'single' | 'grid_2x2' | 'row_all';

export interface SheetCellLayout {
  floor: Floor;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BuildingSheetGeometry {
  totalW: number;
  totalH: number;
  cells: SheetCellLayout[];
  tr: BuildingDetailTransform;
}

export function computeBuildingSheetGeometry(
  b: Building,
  layout: BuildingSheetLayout
): BuildingSheetGeometry {
  const tr = computeBuildingDetailBounds(b);
  const sorted = [...b.floors].sort((a, c) => a.level - c.level);
  if (layout === 'single' || sorted.length <= 1) {
    return {
      totalW: tr.width,
      totalH: tr.height,
      cells: [{ floor: sorted[0] ?? b.floors[0], x: 0, y: 0, w: tr.width, h: tr.height }],
      tr,
    };
  }

  const gap = 1.6;
  const headerH = 1.5;
  const cols = layout === 'grid_2x2' ? 2 : sorted.length;
  const rows = Math.ceil(sorted.length / cols);
  const cellW = tr.width;
  const cellH = tr.height + headerH;

  const cells: SheetCellLayout[] = sorted.map((fl, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    return {
      floor: fl,
      x: col * (cellW + gap),
      y: row * (cellH + gap),
      w: cellW,
      h: cellH,
    };
  });

  return {
    totalW: cols * cellW + (cols - 1) * gap,
    totalH: rows * cellH + (rows - 1) * gap,
    cells,
    tr,
  };
}

/**
 * Рендерит единый VTT-лист всех этажей здания (2×2 «4 на 1» или «В ряд») на тёмной тактической сетке
 * с аккуратными заголовками каждого этажа (1-в-1 в стиле референсов башни и таверны!).
 */
export function renderBuildingMultiFloorSheet(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  b: Building,
  geom: BuildingSheetGeometry,
  opts: BuildingDetailOptions
): void {
  const headerH = 1.5;

  // 1. Общий тёмно-сланцевый фон + тонкая сквозная тактическая VTT-сетка
  ctx.save();
  ctx.fillStyle = '#1e222a';
  ctx.fillRect(-12, -12, geom.totalW + 24, geom.totalH + 24);

  if (opts.showGrid) {
    const step = 1.0 / Math.max(1.0, opts.tacticalScale);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    for (let x = -8; x <= geom.totalW + 8; x += step) {
      ctx.moveTo(x, -8);
      ctx.lineTo(x, geom.totalH + 8);
    }
    for (let y = -8; y <= geom.totalH + 8; y += step) {
      ctx.moveTo(-8, y);
      ctx.lineTo(geom.totalW + 8, y);
    }
    ctx.stroke();
  }
  ctx.restore();

  // 2. Отрисовка каждого этажа в своей ячейке листа!
  for (const cell of geom.cells) {
    ctx.save();
    ctx.translate(cell.x, cell.y);

    // Рамка ячейки этажа
    ctx.fillStyle = '#22262e';
    ctx.strokeStyle =
      cell.floor.level === opts.floorLevel
        ? 'rgba(232, 192, 92, 0.72)'
        : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = cell.floor.level === opts.floorLevel ? 0.12 : 0.06;
    ctx.beginPath();
    ctx.roundRect(0, 0, cell.w, cell.h, 0.35);
    ctx.fill();
    ctx.stroke();

    // Заголовок этажа сверху (как GROUND FLOOR / 2ND FLOOR / 3RD FLOOR!)
    const lvlTitle =
      cell.floor.floorLabel ??
      (cell.floor.level < 0 ? 'ПОДВАЛ' : `${cell.floor.level + 1} ЭТАЖ`);
    ctx.fillStyle = 'rgba(14, 17, 23, 0.72)';
    ctx.fillRect(0.06, 0.06, cell.w - 0.12, headerH - 0.08);
    ctx.fillStyle = cell.floor.level === opts.floorLevel ? '#f6d884' : '#e2e8f0';
    ctx.font = '700 0.62px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(lvlTitle.toUpperCase(), cell.w * 0.5, headerH * 0.5);

    // Клип и рендер самого этажа
    ctx.save();
    ctx.beginPath();
    ctx.rect(0.08, headerH, cell.w - 0.16, cell.h - headerH - 0.08);
    ctx.clip();
    ctx.translate(-geom.tr.minX, headerH - geom.tr.minY);
    renderBuildingDetail(ctx, city, b, geom.tr, {
      ...opts,
      floorLevel: cell.floor.level,
      sheetMode: true,
    });
    ctx.restore();

    ctx.restore();
  }
}

export async function exportBuildingSheetPNG(
  city: CityData,
  b: Building,
  layout: BuildingSheetLayout,
  opts: BuildingDetailOptions
): Promise<void> {
  if (layout === 'single') {
    await exportBuildingFloorPNG(city, b, opts);
    return;
  }
  const geom = computeBuildingSheetGeometry(b, layout);
  const pxPerWorld = 64;
  const maxDim = 4096;
  const scale = Math.min(pxPerWorld, maxDim / Math.max(geom.totalW, geom.totalH));
  const outW = Math.max(512, Math.round((geom.totalW + 2) * scale));
  const outH = Math.max(512, Math.round((geom.totalH + 2) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(1, 1);
  renderBuildingMultiFloorSheet(ctx, city, b, geom, opts);
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((bl) => resolve(bl), 'image/png'));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeCode = b.location.code.replace(/[^a-zA-Z0-9А-Яа-я_-]+/g, '_');
  a.href = url;
  a.download = `dnd_floorsheet_${safeCode}_${layout}_seed${city.config.seed}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
