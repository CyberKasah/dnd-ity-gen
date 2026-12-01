import { add, angleOf, dist, norm, perp, scale, sub } from '../core/vec';
import type {
  Bastion,
  CitadelData,
  CityData,
  Gate,
  Polygon,
  Tower,
  Vec2,
} from '../types';
import { tracePoly } from './terrain';
import type { TexturePack } from './textures';

/** Рисует зубцы (мерлоны) вдоль внешней стороны каменной стены */
function drawWallBattlements(
  ctx: CanvasRenderingContext2D,
  outline: Polygon,
  thickness: number,
  gates: Gate[],
  towers: Tower[],
  bastions: Bastion[],
  watergates: { pos: Vec2; width: number }[]
): void {
  const n = outline.length;
  const halfT = thickness * 0.5;
  const merlonW = Math.min(0.95, thickness * 0.45);
  const merlonD = Math.min(0.42, thickness * 0.22);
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
    const outward = scale(perp(dir), -1);
    const ang = angleOf(dir);

    for (let d = 0.8; d < segLen - 0.8; d += pitch) {
      const pt = add(a, scale(dir, d));

      let blocked = false;
      for (const g of gates) {
        if (dist(pt, g.pos) < g.width * 0.65) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      for (const wg of watergates) {
        if (dist(pt, wg.pos) < wg.width * 0.62) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      for (const t of towers) {
        if (dist(pt, t.center) < t.radius + 0.5) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      for (const bs of bastions) {
        if (dist(pt, bs.center) < 3.5) {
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

/** Отрисовка деревянного частокола (брёвна вплотную + деревянный помост изнутри) */
function drawPalisadeWall(
  ctx: CanvasRenderingContext2D,
  city: CityData
): void {
  const outline = city.wallOutline;
  const n = outline.length;
  const shadow = city.config.shadowIntensity;
  const watergates = city.river?.watergates ?? [];

  // Тень частокола
  if (shadow > 0.02) {
    ctx.save();
    ctx.translate(0.65, 0.72);
    tracePoly(ctx, outline);
    ctx.strokeStyle = `rgba(10, 12, 14, ${0.38 * shadow})`;
    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  // Внутренний деревянный помост для лучников
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    const segLen = dist(a, b);
    if (segLen < 0.5) continue;

    const dir = norm(sub(b, a));
    const inward = perp(dir);
    const ang = angleOf(dir);

    // Помост с внутренней стороны
    const step = 0.6;
    for (let d = 0.25; d < segLen - 0.25; d += step) {
      const pt = add(a, scale(dir, d));
      if (city.gates.some((g) => dist(pt, g.pos) < g.width * 0.55)) continue;
      if (watergates.some((wg) => dist(pt, wg.pos) < wg.width * 0.55)) continue;
      if (city.towers.some((t) => dist(pt, t.center) < t.radius + 0.1)) continue;

      const deckPt = add(pt, scale(inward, 0.55));
      ctx.save();
      ctx.translate(deckPt.x, deckPt.y);
      ctx.rotate(ang);
      ctx.fillStyle = '#7e5a34';
      ctx.fillRect(-step * 0.5, -0.35, step + 0.04, 0.7);
      ctx.strokeStyle = 'rgba(42, 26, 12, 0.45)';
      ctx.lineWidth = 0.05;
      ctx.strokeRect(-step * 0.5, -0.35, step, 0.7);
      ctx.restore();
    }

    // Ряд вертикальных заострённых брёвен (вид сверху — плотные кружки)
    const logR = 0.28;
    const logStep = logR * 1.72;
    let idx = 0;
    for (let d = 0; d <= segLen; d += logStep) {
      const pt = add(a, scale(dir, Math.min(d, segLen)));
      if (city.gates.some((g) => dist(pt, g.pos) < g.width * 0.52)) continue;
      if (watergates.some((wg) => dist(pt, wg.pos) < wg.width * 0.52)) continue;
      if (city.towers.some((t) => dist(pt, t.center) < t.radius - 0.1)) continue;

      const jitter = ((idx++ % 3) - 1) * 0.04;
      const lp = add(pt, scale(inward, jitter));

      ctx.beginPath();
      ctx.arc(lp.x, lp.y, logR, 0, Math.PI * 2);
      ctx.fillStyle = idx % 2 === 0 ? '#6e4a28' : '#7d5631';
      ctx.fill();
      ctx.strokeStyle = '#2c1a0b';
      ctx.lineWidth = 0.06;
      ctx.stroke();

      // Светлый срез сердцевины бревна
      ctx.beginPath();
      ctx.arc(lp.x - 0.03, lp.y - 0.03, logR * 0.52, 0, Math.PI * 2);
      ctx.fillStyle = '#a88254';
      ctx.fill();
    }
  }
}

/** Рисует водные ворота (каменная арка с решёткой над рекой в месте прохода через стену) */
function drawWatergate(
  ctx: CanvasRenderingContext2D,
  pos: Vec2,
  angle: number,
  width: number,
  wallThickness: number,
  isPalisade: boolean
): void {
  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.rotate(angle);

  const hw = width * 0.5;
  const ht = wallThickness * 0.52;

  // Опорные каменные/деревянные быки по берегам
  const pierW = 0.95;
  ctx.fillStyle = isPalisade ? '#5c3c1e' : '#7f7b72';
  ctx.strokeStyle = '#252422';
  ctx.lineWidth = 0.1;
  ctx.fillRect(-hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);
  ctx.strokeRect(-hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);
  ctx.fillRect(hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);
  ctx.strokeRect(hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);

  // Решётка-герса в воде (пунктир / прутья)
  ctx.strokeStyle = '#2a2d32';
  ctx.lineWidth = 0.14;
  ctx.beginPath();
  ctx.moveTo(-hw, 0);
  ctx.lineTo(hw, 0);
  ctx.stroke();

  ctx.fillStyle = '#3a3e46';
  for (let x = -hw + 0.5; x < hw - 0.3; x += 0.65) {
    ctx.beginPath();
    ctx.arc(x, 0, 0.11, 0, Math.PI * 2);
    ctx.fill();
  }

  // Надводный каменный свод/переход сверху (полупрозрачный, чтобы было видно реку под аркой)
  ctx.fillStyle = isPalisade ? 'rgba(116, 82, 46, 0.68)' : 'rgba(148, 144, 134, 0.72)';
  ctx.fillRect(-hw, -ht * 0.72, width, ht * 1.44);
  ctx.strokeStyle = '#2b2a28';
  ctx.lineWidth = 0.08;
  ctx.strokeRect(-hw, -ht * 0.72, width, ht * 1.44);

  ctx.restore();
}

function drawGatePassage(
  ctx: CanvasRenderingContext2D,
  gate: Gate,
  wallThickness: number,
  isPalisade: boolean
): void {
  ctx.save();
  ctx.translate(gate.pos.x, gate.pos.y);
  ctx.rotate(gate.angle);

  const depth = Math.max(1.8, wallThickness * 1.35);
  ctx.fillStyle = '#9f988a';
  ctx.fillRect(-depth * 0.5, -gate.width * 0.5, depth, gate.width);

  // Распахнутые внутрь города створки ворот
  ctx.fillStyle = isPalisade ? '#6c4724' : '#5a3b20';
  ctx.strokeStyle = '#25170b';
  ctx.lineWidth = 0.08;
  const leafLen = gate.width * 0.38;
  ctx.fillRect(-depth * 0.45, -gate.width * 0.48, leafLen, 0.24);
  ctx.strokeRect(-depth * 0.45, -gate.width * 0.48, leafLen, 0.24);
  ctx.fillRect(-depth * 0.45, gate.width * 0.48 - 0.24, leafLen, 0.24);
  ctx.strokeRect(-depth * 0.45, gate.width * 0.48 - 0.24, leafLen, 0.24);

  // Проекция арки / герсы над проездом
  ctx.strokeStyle = 'rgba(42, 38, 34, 0.58)';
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

/** Отрисовка пятиугольного бастиона (бастионная крепость) */
function drawBastion(
  ctx: CanvasRenderingContext2D,
  bastion: Bastion,
  textures: TexturePack,
  shadowIntensity: number
): void {
  if (bastion.polygon.length < 3) return;

  // Глубокая тень бастиона
  if (shadowIntensity > 0.02) {
    ctx.save();
    ctx.translate(1.1, 1.2);
    tracePoly(ctx, bastion.polygon);
    ctx.fillStyle = `rgba(10, 12, 16, ${0.44 * shadowIntensity})`;
    ctx.fill();
    ctx.restore();
  }

  // Мощный каменный эскарп (наружное тело бастиона)
  ctx.save();
  tracePoly(ctx, bastion.polygon);
  ctx.fillStyle = textures.stoneWall ?? '#848078';
  ctx.fill();
  ctx.strokeStyle = '#252422';
  ctx.lineWidth = 0.16;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  // Внутренняя артиллерийская площадка
  if (bastion.innerPoly.length >= 3) {
    tracePoly(ctx, bastion.innerPoly);
    ctx.fillStyle = textures.floors.stone_tile ?? '#a6a196';
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 32, 28, 0.65)';
    ctx.lineWidth = 0.12;
    ctx.stroke();
  }

  // Маленькая караульная будка / лестница в центре бастиона
  ctx.translate(bastion.center.x, bastion.center.y);
  ctx.rotate(bastion.angle);
  ctx.fillStyle = '#5c4026';
  ctx.fillRect(-0.55, -0.55, 1.1, 1.1);
  ctx.strokeStyle = '#26170a';
  ctx.lineWidth = 0.06;
  ctx.strokeRect(-0.55, -0.55, 1.1, 1.1);

  // Амбразуры (бойницы для орудий) на передних фасах
  ctx.fillStyle = '#302e2b';
  ctx.fillRect(1.1, -0.15, 0.7, 0.3);
  ctx.restore();
}

function drawTower(
  ctx: CanvasRenderingContext2D,
  tower: Tower,
  textures: TexturePack,
  shadowIntensity: number,
  isPalisade: boolean
): void {
  const { center, radius, shape, angle } = tower;

  if (shadowIntensity > 0.02) {
    ctx.save();
    ctx.translate(center.x + (isPalisade ? 0.7 : 1.05), center.y + (isPalisade ? 0.78 : 1.15));
    ctx.rotate(angle);
    ctx.fillStyle = `rgba(10, 12, 16, ${0.42 * shadowIntensity})`;
    if (shape === 'round' && !isPalisade) {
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

  if (isPalisade) {
    // Деревянная сторожевая башня-сруб
    ctx.fillStyle = '#6b4928';
    ctx.strokeStyle = '#2a190a';
    ctx.lineWidth = 0.12;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.strokeRect(-radius, -radius, radius * 2, radius * 2);

    const inner = radius * 0.74;
    ctx.fillStyle = textures.floors.wood_dark ?? '#966d42';
    ctx.fillRect(-inner, -inner, inner * 2, inner * 2);
    ctx.strokeStyle = '#3c2511';
    ctx.lineWidth = 0.09;
    ctx.strokeRect(-inner, -inner, inner * 2, inner * 2);

    // 4 угловых бревна
    ctx.fillStyle = '#472c14';
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(sx * (radius - 0.16), sy * (radius - 0.16), 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Приставная лестница
    ctx.fillStyle = '#4e351e';
    ctx.fillRect(-0.42, -0.55, 0.84, 1.1);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.42, -0.55, 0.84, 1.1);
    ctx.restore();
    return;
  }

  // Каменная башня (круглая или квадратная)
  ctx.fillStyle = textures.stoneWall ?? '#8a867e';
  ctx.strokeStyle = '#252422';
  ctx.lineWidth = 0.14;

  if (shape === 'round') {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const innerR = radius * 0.64;
    ctx.beginPath();
    ctx.arc(0, 0, innerR, 0, Math.PI * 2);
    ctx.fillStyle = textures.floors.stone_tile ?? '#a39e94';
    ctx.fill();
    ctx.strokeStyle = 'rgba(30, 28, 25, 0.7)';
    ctx.lineWidth = 0.12;
    ctx.stroke();

    ctx.fillStyle = '#4e351e';
    ctx.fillRect(-0.52, -0.52, 1.04, 1.04);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.52, -0.52, 1.04, 1.04);
    for (let s = -0.32; s <= 0.32; s += 0.22) {
      ctx.beginPath();
      ctx.moveTo(-0.52, s);
      ctx.lineTo(0.52, s);
      ctx.stroke();
    }

    const merlons = 8;
    ctx.fillStyle = '#b4afa4';
    ctx.strokeStyle = '#2b2a28';
    ctx.lineWidth = 0.06;
    for (let i = 0; i < merlons; i++) {
      const a = (i / merlons) * Math.PI * 2;
      ctx.save();
      ctx.rotate(a);
      ctx.fillRect(radius - 0.42, -0.34, 0.42, 0.68);
      ctx.strokeRect(radius - 0.42, -0.34, 0.42, 0.68);
      ctx.restore();
    }
  } else {
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.strokeRect(-radius, -radius, radius * 2, radius * 2);

    const inner = radius * 0.65;
    ctx.fillStyle = textures.floors.stone_tile ?? '#a39e94';
    ctx.fillRect(-inner, -inner, inner * 2, inner * 2);
    ctx.strokeStyle = 'rgba(30, 28, 25, 0.7)';
    ctx.lineWidth = 0.12;
    ctx.strokeRect(-inner, -inner, inner * 2, inner * 2);

    ctx.fillStyle = '#4e351e';
    ctx.fillRect(-0.48, -0.62, 0.96, 1.24);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.48, -0.62, 0.96, 1.24);
    for (let s = -0.38; s <= 0.38; s += 0.25) {
      ctx.beginPath();
      ctx.moveTo(-0.48, s);
      ctx.lineTo(0.48, s);
      ctx.stroke();
    }

    const mw = 0.58;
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

/** Отрисовка внутренней каменной стены цитадели с башнями и воротами */
function renderCitadelWalls(
  ctx: CanvasRenderingContext2D,
  citadel: CitadelData,
  textures: TexturePack,
  shadow: number
): void {
  const t = 1.6;

  if (shadow > 0.02) {
    ctx.save();
    ctx.translate(0.85, 0.95);
    tracePoly(ctx, citadel.wallOutline);
    ctx.strokeStyle = `rgba(10, 12, 16, ${0.42 * shadow})`;
    ctx.lineWidth = t * 1.05;
    ctx.lineJoin = 'miter';
    ctx.stroke();
    ctx.restore();
  }

  tracePoly(ctx, citadel.wallOutline);
  ctx.strokeStyle = '#262523';
  ctx.lineWidth = t + 0.2;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  tracePoly(ctx, citadel.wallOutline);
  ctx.strokeStyle = textures.stoneWall ?? '#848078';
  ctx.lineWidth = t;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  tracePoly(ctx, citadel.wallOutline);
  ctx.strokeStyle = 'rgba(192, 186, 174, 0.55)';
  ctx.lineWidth = Math.max(0.4, t * 0.45);
  ctx.lineJoin = 'miter';
  ctx.stroke();

  drawWallBattlements(ctx, citadel.wallOutline, t, [citadel.gate], citadel.towers, [], []);
  drawGatePassage(ctx, citadel.gate, t, false);

  for (const tower of citadel.towers) {
    drawTower(ctx, tower, textures, shadow, false);
  }
}

export function renderCityWalls(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const wallType = city.config.hasWalls ? city.config.wallType : 'none';
  const shadow = city.config.shadowIntensity;

  // Сначала рисуем внутреннюю стену цитадели (если есть)
  if (city.citadel) {
    renderCitadelWalls(ctx, city.citadel, textures, shadow);
  }

  if (wallType === 'none' || city.wallOutline.length < 3) return;

  const isPalisade = wallType === 'palisade';
  const t = isPalisade
    ? Math.min(1.1, city.config.wallThickness * 0.55)
    : wallType === 'bastion'
      ? Math.max(2.4, city.config.wallThickness * 1.15)
      : city.config.wallThickness;

  const watergates = city.river?.watergates ?? [];

  if (isPalisade) {
    drawPalisadeWall(ctx, city);
  } else {
    // 1. Падающая тень каменной стены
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

    // 2. Тёмный контур
    tracePoly(ctx, city.wallOutline);
    ctx.strokeStyle = '#292826';
    ctx.lineWidth = t + 0.22;
    ctx.lineJoin = 'miter';
    ctx.stroke();

    // 3. Тело стены
    tracePoly(ctx, city.wallOutline);
    ctx.strokeStyle = textures.stoneWall ?? '#848078';
    ctx.lineWidth = t;
    ctx.lineJoin = 'miter';
    ctx.stroke();

    // 4. Боевой ход поверху стены
    tracePoly(ctx, city.wallOutline);
    ctx.strokeStyle = 'rgba(186, 180, 168, 0.52)';
    ctx.lineWidth = Math.max(0.45, t * 0.48);
    ctx.lineJoin = 'miter';
    ctx.stroke();

    // 5. Зубцы вдоль внешней кромки
    drawWallBattlements(
      ctx,
      city.wallOutline,
      t,
      city.gates,
      city.towers,
      city.bastions,
      watergates
    );
  }

  // 6. Водные ворота в местах пересечения стены с рекой
  for (const wg of watergates) {
    drawWatergate(ctx, wg.pos, wg.angle, wg.width, t, isPalisade);
  }

  // 7. Проёмы ворот
  for (const gate of city.gates) {
    drawGatePassage(ctx, gate, t, isPalisade);
  }

  // 8. Пятиугольные бастионы (если выбран режим бастионной крепости)
  for (const bs of city.bastions) {
    drawBastion(ctx, bs, textures, shadow);
  }

  // 9. Башни (каменные или деревянные срубы для частокола)
  for (const tower of city.towers) {
    drawTower(ctx, tower, textures, shadow, isPalisade);
  }
}
