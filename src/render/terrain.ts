import { RNG } from '../core/rng';
import { polyBounds } from '../core/poly';
import { add, angleOf, dist, norm, perp, scale, sub } from '../core/vec';
import type { CityData, Plaza, Polygon, Road } from '../types';
import type { TexturePack } from './textures';

export function tracePoly(ctx: CanvasRenderingContext2D, poly: Polygon): void {
  if (poly.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) {
    ctx.lineTo(poly[i].x, poly[i].y);
  }
  ctx.closePath();
}

/**
 * Рисует ряды брусчатки строго вдоль изгиба кривой дороги (как на референсах TacticalMap).
 */
function drawCobblesAlongRoad(
  ctx: CanvasRenderingContext2D,
  road: Road,
  detail: number,
  rng: RNG
): void {
  if (road.points.length < 2 || detail <= 0.05) return;

  const isMain = road.tier === 'main';
  const isAlley = road.tier === 'alley';

  // Размер одного камня в клетках D&D
  const stoneLen = isAlley ? 0.56 : isMain ? 0.48 : 0.52;
  const stoneWid = isAlley ? 0.36 : isMain ? 0.32 : 0.34;
  const stepAlong = stoneLen * (detail < 0.45 ? 1.45 : 1.04);
  const acrossCount = Math.max(2, Math.floor((road.width - 0.35) / (stoneWid * 1.12)));

  // Подложка раствора / швов между камнями
  ctx.save();
  tracePoly(ctx, road.polygon);
  ctx.clip();

  let rowIndex = 0;
  let carry = 0;

  for (let i = 0; i < road.points.length - 1; i++) {
    const pA = road.points[i];
    const pB = road.points[i + 1];
    const segLen = dist(pA, pB);
    if (segLen < 0.05) continue;

    const tangent = norm(sub(pB, pA));
    const normal = perp(tangent);
    const ang = angleOf(tangent);

    let d = carry;
    while (d < segLen) {
      const center = add(pA, scale(tangent, d));
      const stagger = (rowIndex % 2) * stoneWid * 0.5;
      const totalSpan = acrossCount * stoneWid * 1.08;
      const startOff = -totalSpan * 0.5 + stoneWid * 0.5 + stagger;

      for (let col = 0; col < acrossCount; col++) {
        // Для переулков оставляем часть камней пропущенными — выглядит старее и живее
        if (isAlley && rng.chance(0.28)) continue;

        const lateral = startOff + col * stoneWid * 1.08;
        if (Math.abs(lateral) > road.width * 0.48) continue;

        const pt = add(center, scale(normal, lateral));
        const jx = rng.range(-0.03, 0.03);
        const jy = rng.range(-0.03, 0.03);
        const shade = rng.int(-16, 18);
        const base = isMain ? 174 : isAlley ? 136 : 158;
        const r = base + shade;
        const g = base - 4 + shade;
        const b = base - 13 + shade;

        ctx.save();
        ctx.translate(pt.x + jx, pt.y + jy);
        ctx.rotate(ang + rng.range(-0.05, 0.05));

        const sw = stoneLen * rng.range(0.84, 0.96);
        const sh = stoneWid * rng.range(0.82, 0.95);

        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.beginPath();
        ctx.roundRect(-sw * 0.5, -sh * 0.5, sw, sh, 0.06);
        ctx.fill();

        if (detail > 0.55) {
          ctx.fillStyle = 'rgba(255,250,238,0.16)';
          ctx.fillRect(-sw * 0.44, -sh * 0.44, sw * 0.88, sh * 0.24);
        }
        ctx.restore();
      }

      d += stepAlong;
      rowIndex++;
    }
    carry = d - segLen;
  }

  // Тёмные колеи от телег на главных магистралях
  if (isMain && detail > 0.3) {
    ctx.strokeStyle = 'rgba(72, 62, 48, 0.22)';
    ctx.lineWidth = 0.28;
    for (const offset of [-0.75, 0.75]) {
      ctx.beginPath();
      for (let i = 0; i < road.points.length; i++) {
        const prev = road.points[Math.max(0, i - 1)];
        const next = road.points[Math.min(road.points.length - 1, i + 1)];
        const n = perp(norm(sub(next, prev)));
        const pt = add(road.points[i], scale(n, offset));
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }
  }

  ctx.restore();
}

/** Отрисовка мощёной площади: для круглых — концентрические кольца, для остальных — каменные плиты */
function drawPlaza(
  ctx: CanvasRenderingContext2D,
  plaza: Plaza,
  detail: number,
  rng: RNG
): void {
  ctx.save();
  tracePoly(ctx, plaza.polygon);

  // Базовый раствор + мягкая окантовка бордюром
  ctx.fillStyle = '#8b8477';
  ctx.fill();
  ctx.clip();

  if (plaza.shape === 'circle' && detail > 0.15) {
    const ringStep = 0.72;
    const maxR = plaza.radius * 1.25;
    for (let r = ringStep; r <= maxR; r += ringStep) {
      const circ = Math.PI * 2 * r;
      const count = Math.max(8, Math.round(circ / 0.72));
      const arcLen = circ / count;

      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const pt = {
          x: plaza.center.x + Math.cos(a) * r,
          y: plaza.center.y + Math.sin(a) * r,
        };
        const shade = rng.int(-14, 16);
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(a + Math.PI * 0.5);
        ctx.fillStyle = `rgb(${176 + shade}, ${170 + shade}, ${156 + shade})`;
        ctx.beginPath();
        ctx.roundRect(-arcLen * 0.44, -ringStep * 0.43, arcLen * 0.88, ringStep * 0.86, 0.07);
        ctx.fill();
        ctx.restore();
      }
    }
  } else if (detail > 0.15) {
    const b = polyBounds(plaza.polygon);
    const tile = 0.88;
    for (let y = b.minY - 0.5; y < b.maxY + 0.5; y += tile) {
      const rowOff = (Math.floor(y / tile) % 2) * tile * 0.5;
      for (let x = b.minX - 1; x < b.maxX + 1; x += tile) {
        const shade = rng.int(-14, 15);
        ctx.fillStyle = `rgb(${172 + shade}, ${166 + shade}, ${153 + shade})`;
        ctx.fillRect(x + rowOff + 0.05, y + 0.05, tile - 0.1, tile - 0.1);
        ctx.fillStyle = 'rgba(255,250,235,0.13)';
        ctx.fillRect(x + rowOff + 0.06, y + 0.06, tile - 0.12, 0.12);
      }
    }
  }

  ctx.restore();

  // Каменный бордюр по периметру площади
  tracePoly(ctx, plaza.polygon);
  ctx.strokeStyle = 'rgba(72, 66, 56, 0.65)';
  ctx.lineWidth = 0.28;
  ctx.stroke();
}

export function renderTerrain(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const { gridWidth: W, gridHeight: H, cobbleDetail, seed } = city.config;
  const rng = new RNG(seed ^ 0x1942ab);

  // 1. Внешняя трава/земля по всей карте
  ctx.fillStyle = textures.grass ?? '#4a5a3d';
  ctx.fillRect(0, 0, W, H);

  // 2. Внутренняя земля дворов внутри городских стен
  if (city.wallInnerPoly.length >= 3) {
    tracePoly(ctx, city.wallInnerPoly);
    ctx.fillStyle = textures.courtyard ?? '#696c5a';
    ctx.fill();
  }

  // 3. Мягкие грязевые обочины под дорогами (чтобы мостовая естественно переходила в землю)
  const orderedRoads = [
    ...city.roads.filter((r) => r.tier === 'alley'),
    ...city.roads.filter((r) => r.tier === 'street'),
    ...city.roads.filter((r) => r.tier === 'main'),
  ];

  for (const r of orderedRoads) {
    if (r.polygon.length < 3) continue;
    tracePoly(ctx, r.polygon);
    ctx.strokeStyle = 'rgba(70, 62, 48, 0.42)';
    ctx.lineWidth = r.tier === 'main' ? 0.65 : 0.42;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.fillStyle = r.tier === 'main' ? '#8c8577' : r.tier === 'street' ? '#7f796c' : '#736d61';
    ctx.fill();
  }

  // 4. Детальная брусчатка вдоль кривых дорог
  for (const r of orderedRoads) {
    drawCobblesAlongRoad(ctx, r, cobbleDetail, rng.fork(r.points.length * 31 + 7));
  }

  // 5. Площади поверх стыков дорог (выглядят как единый архитектурный центр)
  for (const pl of city.plazas) {
    drawPlaza(ctx, pl, cobbleDetail, rng.fork(pl.polygon.length * 19 + 3));
  }
}
