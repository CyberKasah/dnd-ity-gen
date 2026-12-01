import { add, angleOf, dist, norm, perp, scale, sub } from '../core/vec';
import type { CityData, Gate, Tower } from '../types';
import { tracePoly } from './terrain';
import type { TexturePack } from './textures';

/** Рисует зубцы (мерлоны) вдоль внешней стороны крепостной стены */
function drawWallBattlements(ctx: CanvasRenderingContext2D, city: CityData): void {
  const outline = city.wallOutline;
  const n = outline.length;
  const halfT = city.config.wallThickness * 0.5;
  const merlonW = 0.95;
  const merlonD = 0.42;
  const pitch = 1.65;

  ctx.fillStyle = '#aba69c';
  ctx.strokeStyle = '#2b2a28';
  ctx.lineWidth = 0.06;

  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    const segLen = dist(a, b);
    if (segLen < 2) continue;

    const dir = norm(sub(b, a));
    const outward = scale(perp(dir), -1); // положительный обход в Y-вниз -> -perp наружу
    const ang = angleOf(dir);

    for (let d = 0.8; d < segLen - 0.8; d += pitch) {
      const pt = add(a, scale(dir, d));

      // Пропускаем зубцы в зоне ворот и башен
      let blocked = false;
      for (const g of city.gates) {
        if (dist(pt, g.pos) < g.width * 0.65) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      for (const t of city.towers) {
        if (dist(pt, t.center) < t.radius + 0.5) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const mPos = add(pt, scale(outward, halfT - merlonD * 0.5));
      ctx.save();
      ctx.translate(mPos.x, mPos.y);
      ctx.rotate(ang);
      ctx.fillRect(-merlonW * 0.5, -merlonD * 0.5, merlonW, merlonD);
      ctx.strokeRect(-merlonW * 0.5, -merlonD * 0.5, merlonW, merlonD);
      ctx.restore();
    }
  }
}

function drawGatePassage(
  ctx: CanvasRenderingContext2D,
  gate: Gate,
  wallThickness: number
): void {
  ctx.save();
  ctx.translate(gate.pos.x, gate.pos.y);
  ctx.rotate(gate.angle);

  // Каменная мостовая проезда сквозь стену
  const depth = wallThickness * 1.35;
  ctx.fillStyle = '#9f988a';
  ctx.fillRect(-depth * 0.5, -gate.width * 0.5, depth, gate.width);

  // Решётка / открытые створки ворот (тёмное дерево с оковкой)
  ctx.fillStyle = '#5a3b20';
  ctx.strokeStyle = '#25170b';
  ctx.lineWidth = 0.08;
  // Левая и правая распахнутые створки внутрь города
  ctx.fillRect(-depth * 0.45, -gate.width * 0.48, gate.width * 0.36, 0.24);
  ctx.strokeRect(-depth * 0.45, -gate.width * 0.48, gate.width * 0.36, 0.24);
  ctx.fillRect(-depth * 0.45, gate.width * 0.48 - 0.24, gate.width * 0.36, 0.24);
  ctx.strokeRect(-depth * 0.45, gate.width * 0.48 - 0.24, gate.width * 0.36, 0.24);

  // Порог / каменная арка сверху (пунктиром, чтобы не мешать тактике)
  ctx.strokeStyle = 'rgba(42, 38, 34, 0.55)';
  ctx.lineWidth = 0.14;
  ctx.setLineDash([0.35, 0.25]);
  ctx.beginPath();
  ctx.moveTo(depth * 0.35, -gate.width * 0.5);
  ctx.lineTo(depth * 0.35, gate.width * 0.5);
  ctx.moveTo(-depth * 0.35, -gate.width * 0.5);
  ctx.lineTo(-depth * 0.35, gate.width * 0.5);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.restore();
}

function drawTower(
  ctx: CanvasRenderingContext2D,
  tower: Tower,
  textures: TexturePack,
  shadowIntensity: number
): void {
  const { center, radius, shape, angle } = tower;

  // Глубокая падающая тень от башни
  if (shadowIntensity > 0.02) {
    ctx.save();
    ctx.translate(center.x + 1.05, center.y + 1.15);
    ctx.rotate(angle);
    ctx.fillStyle = `rgba(10, 12, 16, ${0.42 * shadowIntensity})`;
    if (shape === 'round') {
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.03, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    }
    ctx.restore();
  }

  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(angle);

  // Наружное тело башни (толстая каменная стена)
  ctx.fillStyle = textures.stoneWall ?? '#8a867e';
  ctx.strokeStyle = '#252422';
  ctx.lineWidth = 0.14;

  if (shape === 'round') {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Внутренняя боевая площадка / этаж башни (без крыши!)
    const innerR = radius * 0.64;
    ctx.beginPath();
    ctx.arc(0, 0, innerR, 0, Math.PI * 2);
    ctx.fillStyle = textures.floors.stone_tile ?? '#a39e94';
    ctx.fill();
    ctx.strokeStyle = 'rgba(30, 28, 25, 0.7)';
    ctx.lineWidth = 0.12;
    ctx.stroke();

    // Люк / винтовая лестница внутри башни
    ctx.fillStyle = '#4e351e';
    ctx.fillRect(-0.55, -0.55, 1.1, 1.1);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.55, -0.55, 1.1, 1.1);
    for (let s = -0.35; s <= 0.35; s += 0.24) {
      ctx.beginPath();
      ctx.moveTo(-0.55, s);
      ctx.lineTo(0.55, s);
      ctx.stroke();
    }

    // Зубцы по окружности башни
    const merlons = 8;
    ctx.fillStyle = '#b4afa4';
    ctx.strokeStyle = '#2b2a28';
    ctx.lineWidth = 0.06;
    for (let i = 0; i < merlons; i++) {
      const a = (i / merlons) * Math.PI * 2;
      ctx.save();
      ctx.rotate(a);
      ctx.fillRect(radius - 0.42, -0.36, 0.42, 0.72);
      ctx.strokeRect(radius - 0.42, -0.36, 0.42, 0.72);
      ctx.restore();
    }
  } else {
    // Квадратная башня
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.strokeRect(-radius, -radius, radius * 2, radius * 2);

    const inner = radius * 0.65;
    ctx.fillStyle = textures.floors.stone_tile ?? '#a39e94';
    ctx.fillRect(-inner, -inner, inner * 2, inner * 2);
    ctx.strokeStyle = 'rgba(30, 28, 25, 0.7)';
    ctx.lineWidth = 0.12;
    ctx.strokeRect(-inner, -inner, inner * 2, inner * 2);

    // Лестница внутри
    ctx.fillStyle = '#4e351e';
    ctx.fillRect(-0.5, -0.65, 1.0, 1.3);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.5, -0.65, 1.0, 1.3);
    for (let s = -0.4; s <= 0.4; s += 0.26) {
      ctx.beginPath();
      ctx.moveTo(-0.5, s);
      ctx.lineTo(0.5, s);
      ctx.stroke();
    }

    // Угловые и боковые зубцы
    const mw = 0.62;
    const positions: [number, number][] = [
      [-radius, -radius],
      [radius - mw, -radius],
      [-radius, radius - mw],
      [radius - mw, radius - mw],
      [-mw * 0.5, -radius],
      [-mw * 0.5, radius - mw],
      [-radius, -mw * 0.5],
      [radius - mw, -mw * 0.5],
    ];
    ctx.fillStyle = '#b4afa4';
    ctx.strokeStyle = '#2b2a28';
    ctx.lineWidth = 0.06;
    for (const [mx, my] of positions) {
      ctx.fillRect(mx, my, mw, mw);
      ctx.strokeRect(mx, my, mw, mw);
    }
  }

  ctx.restore();
}

export function renderCityWalls(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  if (!city.config.hasWalls || city.wallOutline.length < 3) return;

  const t = city.config.wallThickness;
  const shadow = city.config.shadowIntensity;

  // 1. Глубокая падающая тень от крепостной стены
  if (shadow > 0.02) {
    ctx.save();
    ctx.translate(0.95, 1.05);
    tracePoly(ctx, city.wallOutline);
    ctx.strokeStyle = `rgba(10, 12, 16, ${0.4 * shadow})`;
    ctx.lineWidth = t * 1.05;
    ctx.lineJoin = 'miter';
    ctx.stroke();
    ctx.restore();
  }

  // 2. Тёмный контур-основание стены
  tracePoly(ctx, city.wallOutline);
  ctx.strokeStyle = '#292826';
  ctx.lineWidth = t + 0.22;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  // 3. Тело стены с каменной кладкой
  tracePoly(ctx, city.wallOutline);
  ctx.strokeStyle = textures.stoneWall ?? '#848078';
  ctx.lineWidth = t;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  // 4. Боевой ход (дорожка защитников поверху стены)
  tracePoly(ctx, city.wallOutline);
  ctx.strokeStyle = 'rgba(186, 180, 168, 0.52)';
  ctx.lineWidth = Math.max(0.45, t * 0.48);
  ctx.lineJoin = 'miter';
  ctx.stroke();

  // 5. Зубцы вдоль внешней кромки
  drawWallBattlements(ctx, city);

  // 6. Проёмы ворот (перекрывают стену дорогой)
  for (const gate of city.gates) {
    drawGatePassage(ctx, gate, t);
  }

  // 7. Башни (поверх стыков стены и по бокам от ворот)
  for (const tower of city.towers) {
    drawTower(ctx, tower, textures, shadow);
  }
}
