import { RNG } from '../core/rng';
import { polyBounds } from '../core/poly';
import { clamp, dist } from '../core/vec';
import type { CityConfig, District, DistrictType, Gate, Plaza, Polygon, Vec2 } from '../types';

interface DistrictTemplate {
  type: DistrictType;
  code: string;
  name: string;
  wealth: number;
  color: string;
}

const TEMPLATES: Record<DistrictType, DistrictTemplate[]> = {
  market: [
    { type: 'market', code: 'ТК', name: 'Торговый квартал', wealth: 0.72, color: 'rgba(214, 165, 58, 0.16)' },
    { type: 'market', code: 'РП', name: 'Рыночная слобода', wealth: 0.68, color: 'rgba(214, 165, 58, 0.16)' },
  ],
  noble: [
    { type: 'noble', code: 'ЗК', name: 'Верхний квартал', wealth: 0.92, color: 'rgba(136, 98, 214, 0.16)' },
    { type: 'noble', code: 'МД', name: 'Дворцовый район', wealth: 0.95, color: 'rgba(136, 98, 214, 0.16)' },
  ],
  craft: [
    { type: 'craft', code: 'РМ', name: 'Ремесленный посад', wealth: 0.55, color: 'rgba(196, 108, 56, 0.16)' },
    { type: 'craft', code: 'КЗ', name: 'Кузнечный ряд', wealth: 0.52, color: 'rgba(196, 108, 56, 0.16)' },
  ],
  military: [
    { type: 'military', code: 'ГВ', name: 'Гарнизонный квартал', wealth: 0.62, color: 'rgba(84, 134, 198, 0.16)' },
  ],
  residential: [
    { type: 'residential', code: 'ЖК', name: 'Жилой посад', wealth: 0.48, color: 'rgba(84, 168, 108, 0.16)' },
    { type: 'residential', code: 'СГ', name: 'Старый город', wealth: 0.5, color: 'rgba(84, 168, 108, 0.16)' },
  ],
  slums: [
    { type: 'slums', code: 'НК', name: 'Нижний квартал', wealth: 0.22, color: 'rgba(148, 86, 86, 0.18)' },
  ],
};

export function generateDistricts(
  config: CityConfig,
  wallInnerPoly: Polygon,
  plazas: Plaza[],
  gates: Gate[],
  rng: RNG
): District[] {
  const b = polyBounds(wallInnerPoly);
  const cx = b.minX + b.w * 0.5;
  const cy = b.minY + b.h * 0.5;

  const targetCount =
    config.scale === 'village'
      ? 2
      : config.scale === 'small'
        ? 3
        : config.scale === 'large'
          ? 5
          : 6;

  const districts: District[] = [];
  const usedCodes = new Set<string>();

  const pushDistrict = (type: DistrictType, preferred: Vec2) => {
    const pool = TEMPLATES[type];
    const tpl = rng.pick(pool);
    let code = tpl.code;
    if (usedCodes.has(code)) {
      code = `${code}${districts.length + 1}`;
    }
    usedCodes.add(code);
    districts.push({
      id: `dist_${districts.length}`,
      code,
      name: tpl.name,
      type: tpl.type,
      wealth: tpl.wealth,
      center: {
        x: clamp(preferred.x, b.minX + b.w * 0.18, b.maxX - b.w * 0.18),
        y: clamp(preferred.y, b.minY + b.h * 0.18, b.maxY - b.h * 0.18),
      },
      color: tpl.color,
    });
  };

  pushDistrict('market', plazas[0] ? plazas[0].center : { x: cx, y: cy });

  const typesOrder: DistrictType[] =
    targetCount === 2
      ? ['residential']
      : targetCount === 3
        ? ['craft', 'residential']
        : targetCount === 5
          ? ['noble', 'craft', 'military', 'slums']
          : ['noble', 'craft', 'military', 'residential', 'slums'];

  const startAngle = rng.range(0, Math.PI * 2);
  for (let i = 0; i < typesOrder.length; i++) {
    const t = typesOrder[i];
    let center: Vec2;
    if (t === 'military' && gates.length > 0) {
      const g = gates[0];
      center = { x: g.pos.x * 0.65 + cx * 0.35, y: g.pos.y * 0.65 + cy * 0.35 };
    } else if (t === 'noble' && plazas.length >= 2) {
      center = plazas[1].center;
    } else {
      const a = startAngle + (i / typesOrder.length) * Math.PI * 2;
      center = {
        x: cx + Math.cos(a) * b.w * 0.34,
        y: cy + Math.sin(a) * b.h * 0.34,
      };
    }
    pushDistrict(t, center);
  }

  // Жёсткое расталкивание центров районов, чтобы широкие плашки названий НИКОГДА не перекрывались
  const minDx = Math.max(26, b.w * 0.25);
  const minDy = Math.max(10, b.h * 0.16);
  const padX = b.w * 0.16;
  const padY = b.h * 0.15;

  for (let iter = 0; iter < 30; iter++) {
    let anyPush = false;
    for (let i = 0; i < districts.length; i++) {
      for (let j = i + 1; j < districts.length; j++) {
        const a = districts[i].center;
        const c = districts[j].center;
        const dx = c.x - a.x;
        const dy = c.y - a.y;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);

        if (absX < minDx && absY < minDy) {
          anyPush = true;
          const penX = minDx - absX;
          const penY = minDy - absY;
          // Разводим вдоль той оси, где меньше перекрытие (быстрее расходится по вертикали!)
          if (penY * 1.4 <= penX) {
            const sy = dy >= 0 ? 1 : -1;
            const shift = penY * 0.55 + 0.5;
            a.y -= sy * shift;
            c.y += sy * shift;
          } else {
            const sx = dx >= 0 ? 1 : -1;
            const shift = penX * 0.55 + 0.5;
            a.x -= sx * shift;
            c.x += sx * shift;
          }
          a.x = clamp(a.x, b.minX + padX, b.maxX - padX);
          a.y = clamp(a.y, b.minY + padY, b.maxY - padY);
          c.x = clamp(c.x, b.minX + padX, b.maxX - padX);
          c.y = clamp(c.y, b.minY + padY, b.maxY - padY);
        }
      }
    }
    if (!anyPush) break;
  }

  return districts;
}

export function assignDistrict(pt: Vec2, districts: District[]): District {
  let best = districts[0];
  let bestD = Infinity;
  for (const d of districts) {
    const dd = dist(pt, d.center);
    if (dd < bestD) {
      bestD = dd;
      best = d;
    }
  }
  return best;
}
