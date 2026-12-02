import { pointInPoly } from '../core/poly';
import { add, angleOf, dist, norm, perp, scale, segmentIntersection, sub } from '../core/vec';
import type {
  Bastion,
  CitadelData,
  CityData,
  Gate,
  InnerWallData,
  OuterDefenseData,
  Polygon,
  Tower,
  Vec2,
} from '../types';
import { tracePoly } from './terrain';
import type { TexturePack } from './textures';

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

      if (gates.some((g) => dist(pt, g.pos) < g.width * 0.65)) continue;
      if (watergates.some((wg) => dist(pt, wg.pos) < wg.width * 0.62)) continue;
      if (towers.some((t) => dist(pt, t.center) < t.radius + 0.5)) continue;
      if (bastions.some((bs) => dist(pt, bs.center) < 3.5)) continue;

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

/**
 * Чёткая, хорошо читаемая линия деревянного частокола:
 * - Под брёвнами рисуется плотный земляной вал и тень (чтобы частокол НЕ терялся на траве и был отчётливо виден!)
 * - Опциональный боевой помост с внутренней стороны
 */
function drawPalisadeOutline(
  ctx: CanvasRenderingContext2D,
  outline: Polygon,
  gaps: { pos: Vec2; width: number }[],
  towers: Tower[],
  shadow: number,
  withWalkway: boolean,
  logRadius = 0.34,
  seaWaterPoly: Polygon | null = null
): void {
  const n = outline.length;
  if (n < 3) return;

  const isGapOrSea = (pt: Vec2): boolean => {
    if (seaWaterPoly && pointInPoly(pt, seaWaterPoly)) return true;
    if (gaps.some((g) => dist(pt, g.pos) < g.width * 0.56)) return true;
    return false;
  };

  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    const segLen = dist(a, b);
    if (segLen < 0.5) continue;

    const dir = norm(sub(b, a));
    const inward = perp(dir);
    const ang = angleOf(dir);

    // 1. Земляной вал + тень под частоколом (делает линию сплошной и читаемой!)
    const bermStep = 0.65;
    for (let d = 0.25; d < segLen - 0.25; d += bermStep) {
      const pt = add(a, scale(dir, d));
      if (isGapOrSea(pt)) continue;
      if (towers.some((t) => dist(pt, t.center) < t.radius + 0.05)) continue;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(ang);
      if (shadow > 0.02) {
        ctx.fillStyle = `rgba(12, 10, 8, ${0.36 * shadow})`;
        ctx.fillRect(-bermStep * 0.55, -logRadius * 1.4, bermStep * 1.12, logRadius * 3.6);
      }
      ctx.fillStyle = '#574630';
      ctx.fillRect(-bermStep * 0.55, -logRadius * 1.45, bermStep * 1.12, logRadius * 2.9);
      ctx.restore();
    }

    // 2. Внутренний дощатый помост (если включён)
    if (withWalkway) {
      const step = 0.6;
      for (let d = 0.25; d < segLen - 0.25; d += step) {
        const pt = add(a, scale(dir, d));
        if (isGapOrSea(pt)) continue;
        if (towers.some((t) => dist(pt, t.center) < t.radius + 0.1)) continue;

        const deckPt = add(pt, scale(inward, 0.58));
        ctx.save();
        ctx.translate(deckPt.x, deckPt.y);
        ctx.rotate(ang);
        ctx.fillStyle = '#855f38';
        ctx.fillRect(-step * 0.5, -0.36, step + 0.04, 0.72);
        ctx.strokeStyle = 'rgba(38, 22, 10, 0.5)';
        ctx.lineWidth = 0.055;
        ctx.strokeRect(-step * 0.5, -0.36, step, 0.72);
        ctx.restore();
      }
    }

    // 3. Сплошной ряд толстых брёвен частокола
    const logStep = logRadius * 1.62;
    let idx = 0;
    for (let d = 0; d <= segLen; d += logStep) {
      const pt = add(a, scale(dir, Math.min(d, segLen)));
      if (isGapOrSea(pt)) continue;
      if (towers.some((t) => dist(pt, t.center) < t.radius - 0.1)) continue;

      const jitter = ((idx++ % 3) - 1) * 0.04;
      const lp = add(pt, scale(inward, jitter));

      ctx.beginPath();
      ctx.arc(lp.x, lp.y, logRadius, 0, Math.PI * 2);
      ctx.fillStyle = idx % 2 === 0 ? '#694322' : '#7d542e';
      ctx.fill();
      ctx.strokeStyle = '#241408';
      ctx.lineWidth = 0.065;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(lp.x - 0.03, lp.y - 0.03, logRadius * 0.52, 0, Math.PI * 2);
      ctx.fillStyle = '#b58d5c';
      ctx.fill();
    }
  }
}

/** Сплошная внешняя каменная стена (форбург) за рвом с разрывами на ворота, реки и море */
function drawGappedStoneCurtain(
  ctx: CanvasRenderingContext2D,
  outline: Polygon,
  thickness: number,
  gaps: { pos: Vec2; width: number }[],
  towers: Tower[],
  textures: TexturePack,
  shadow: number,
  seaWaterPoly: Polygon | null = null
): void {
  const n = outline.length;
  if (n < 3) return;

  const isSkip = (pt: Vec2): boolean => {
    if (seaWaterPoly && pointInPoly(pt, seaWaterPoly)) return true;
    if (gaps.some((g) => dist(pt, g.pos) < g.width * 0.58)) return true;
    return false;
  };

  const step = 0.75;
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    const segLen = dist(a, b);
    if (segLen < 0.6) continue;
    const dir = norm(sub(b, a));
    const ang = angleOf(dir);

    for (let d = 0.3; d < segLen - 0.3; d += step) {
      const pt = add(a, scale(dir, d));
      if (isSkip(pt)) continue;
      if (towers.some((t) => dist(pt, t.center) < t.radius - 0.1)) continue;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(ang);
      if (shadow > 0.02) {
        ctx.fillStyle = `rgba(10, 12, 16, ${0.38 * shadow})`;
        ctx.fillRect(-step * 0.55 + 0.35, -thickness * 0.5 + 0.4, step * 1.15, thickness);
      }
      ctx.fillStyle = '#262422';
      ctx.fillRect(-step * 0.56, -thickness * 0.58, step * 1.14, thickness * 1.16);
      ctx.fillStyle = textures.stoneWall ?? '#8a857c';
      ctx.fillRect(-step * 0.56, -thickness * 0.46, step * 1.14, thickness * 0.92);
      ctx.fillStyle = 'rgba(200, 194, 182, 0.52)';
      ctx.fillRect(-step * 0.56, -thickness * 0.2, step * 1.14, thickness * 0.4);
      ctx.restore();
    }
  }
}

function drawEarthworkStakes(
  ctx: CanvasRenderingContext2D,
  outline: Polygon,
  gaps: { pos: Vec2; width: number }[],
  shadow: number,
  seaWaterPoly: Polygon | null = null
): void {
  const n = outline.length;
  if (n < 3) return;

  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    const segLen = dist(a, b);
    if (segLen < 0.6) continue;

    const dir = norm(sub(b, a));
    const ang = angleOf(dir);

    const step = 0.9;
    for (let d = 0.35; d < segLen - 0.35; d += step) {
      const pt = add(a, scale(dir, d));
      if (seaWaterPoly && pointInPoly(pt, seaWaterPoly)) continue;
      if (gaps.some((g) => dist(pt, g.pos) < g.width * 0.58)) continue;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(ang);

      if (shadow > 0.02) {
        ctx.fillStyle = `rgba(18, 16, 12, ${0.3 * shadow})`;
        ctx.fillRect(-step * 0.55, -0.62, step * 1.12, 1.45);
      }
      ctx.fillStyle = '#6b5a40';
      ctx.fillRect(-step * 0.55, -0.56, step * 1.12, 1.12);
      ctx.fillStyle = '#8a7858';
      ctx.fillRect(-step * 0.55, -0.24, step * 1.12, 0.48);

      for (const sx of [-0.26, 0.24]) {
        ctx.strokeStyle = '#36200d';
        ctx.lineWidth = 0.15;
        ctx.beginPath();
        ctx.moveTo(sx, 0.12);
        ctx.lineTo(sx, -0.88);
        ctx.stroke();

        ctx.strokeStyle = '#a88252';
        ctx.lineWidth = 0.075;
        ctx.beginPath();
        ctx.moveTo(sx, -0.45);
        ctx.lineTo(sx, -0.88);
        ctx.stroke();
      }

      ctx.restore();
    }
  }
}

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

  const pierW = 0.95;
  ctx.fillStyle = isPalisade ? '#5c3c1e' : '#7f7b72';
  ctx.strokeStyle = '#252422';
  ctx.lineWidth = 0.1;
  ctx.fillRect(-hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);
  ctx.strokeRect(-hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);
  ctx.fillRect(hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);
  ctx.strokeRect(hw - pierW * 0.5, -ht * 1.2, pierW, ht * 2.4);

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

  ctx.fillStyle = isPalisade ? '#6c4724' : '#5a3b20';
  ctx.strokeStyle = '#25170b';
  ctx.lineWidth = 0.08;
  const leafLen = gate.width * 0.38;
  ctx.fillRect(-depth * 0.45, -gate.width * 0.48, leafLen, 0.24);
  ctx.strokeRect(-depth * 0.45, -gate.width * 0.48, leafLen, 0.24);
  ctx.fillRect(-depth * 0.45, gate.width * 0.48 - 0.24, leafLen, 0.24);
  ctx.strokeRect(-depth * 0.45, gate.width * 0.48 - 0.24, leafLen, 0.24);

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

function drawBastion(
  ctx: CanvasRenderingContext2D,
  bastion: Bastion,
  textures: TexturePack,
  shadowIntensity: number,
  isRavelin = false
): void {
  if (bastion.polygon.length < 3) return;

  if (shadowIntensity > 0.02) {
    ctx.save();
    ctx.translate(1.1, 1.2);
    tracePoly(ctx, bastion.polygon);
    ctx.fillStyle = `rgba(10, 12, 16, ${0.46 * shadowIntensity})`;
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  tracePoly(ctx, bastion.polygon);
  ctx.fillStyle = textures.stoneWall ?? '#848078';
  ctx.fill();
  ctx.strokeStyle = '#201e1b';
  ctx.lineWidth = 0.2;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  if (bastion.innerPoly.length >= 3) {
    tracePoly(ctx, bastion.innerPoly);
    ctx.fillStyle = isRavelin ? '#948d7e' : (textures.floors.stone_tile ?? '#a6a196');
    ctx.fill();
    ctx.strokeStyle = 'rgba(30, 28, 24, 0.72)';
    ctx.lineWidth = 0.14;
    ctx.stroke();
  }

  ctx.translate(bastion.center.x, bastion.center.y);
  ctx.rotate(bastion.angle);

  if (isRavelin) {
    // Массивный равелин Вобана: 4 орудийные площадки (2 на каждом фасе), каменный редут-каземат, зубчатый бруствер!
    for (const sy of [-1, 1]) {
      for (const offset of [0.2, 2.2]) {
        ctx.save();
        ctx.translate(offset - 0.3, sy * (2.6 - offset * 0.55));
        ctx.rotate(sy * 0.48);
        // Деревянный настил орудия
        ctx.fillStyle = '#7a522d';
        ctx.strokeStyle = '#26160a';
        ctx.lineWidth = 0.065;
        ctx.fillRect(-0.85, -0.48, 1.7, 0.96);
        ctx.strokeRect(-0.85, -0.48, 1.7, 0.96);
        // Пушка на лафете
        ctx.fillStyle = '#2b2e33';
        ctx.fillRect(-0.15, -0.15, 1.25, 0.3);
        ctx.fillStyle = '#5c626e';
        ctx.fillRect(-0.05, -0.07, 0.85, 0.12);
        ctx.restore();
      }
    }

    // Внутренний каменный караульный редут/пороховой погреб в центре равелина
    ctx.fillStyle = '#736d64';
    ctx.strokeStyle = '#22201d';
    ctx.lineWidth = 0.1;
    ctx.fillRect(-1.85, -1.15, 2.0, 2.3);
    ctx.strokeRect(-1.85, -1.15, 2.0, 2.3);
    ctx.fillStyle = '#573c22';
    ctx.fillRect(-1.45, -0.75, 1.2, 1.5);
    ctx.strokeRect(-1.45, -0.75, 1.2, 1.5);

    // Орудийная амбразура на острие равелина
    ctx.fillStyle = '#262422';
    ctx.fillRect(3.4, -0.24, 1.2, 0.48);
  } else {
    ctx.fillStyle = '#5c4026';
    ctx.fillRect(-0.5, -0.5, 1.0, 1.0);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.5, -0.5, 1.0, 1.0);

    ctx.fillStyle = '#302e2b';
    ctx.fillRect(1.0, -0.15, 0.68, 0.3);
  }
  ctx.restore();
}

function drawTower(
  ctx: CanvasRenderingContext2D,
  tower: Tower,
  textures: TexturePack,
  shadowIntensity: number,
  isWood: boolean
): void {
  const { center, radius, shape, angle } = tower;

  if (shadowIntensity > 0.02) {
    ctx.save();
    ctx.translate(
      center.x + (isWood ? 0.65 : 1.0),
      center.y + (isWood ? 0.72 : 1.1)
    );
    ctx.rotate(angle);
    ctx.fillStyle = `rgba(10, 12, 16, ${0.42 * shadowIntensity})`;
    if (shape === 'round' && !isWood) {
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

  if (isWood) {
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

    ctx.fillStyle = '#472c14';
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(sx * (radius - 0.15), sy * (radius - 0.15), 0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.fillStyle = '#4e351e';
    ctx.fillRect(-0.38, -0.48, 0.76, 0.96);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.38, -0.48, 0.76, 0.96);
    ctx.restore();
    return;
  }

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
    ctx.fillRect(-0.48, -0.48, 0.96, 0.96);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.48, -0.48, 0.96, 0.96);
    for (let s = -0.3; s <= 0.3; s += 0.2) {
      ctx.beginPath();
      ctx.moveTo(-0.48, s);
      ctx.lineTo(0.48, s);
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
      ctx.fillRect(radius - 0.4, -0.32, 0.4, 0.64);
      ctx.strokeRect(radius - 0.4, -0.32, 0.4, 0.64);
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
    ctx.fillRect(-0.46, -0.58, 0.92, 1.16);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.46, -0.58, 0.92, 1.16);
    for (let s = -0.36; s <= 0.36; s += 0.24) {
      ctx.beginPath();
      ctx.moveTo(-0.46, s);
      ctx.lineTo(0.46, s);
      ctx.stroke();
    }

    const mw = 0.54;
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

function renderStoneCurtain(
  ctx: CanvasRenderingContext2D,
  outline: Polygon,
  t: number,
  textures: TexturePack,
  shadow: number
): void {
  if (shadow > 0.02) {
    ctx.save();
    ctx.translate(0.9, 1.0);
    tracePoly(ctx, outline);
    ctx.strokeStyle = `rgba(10, 12, 16, ${0.4 * shadow})`;
    ctx.lineWidth = t * 1.05;
    ctx.lineJoin = 'miter';
    ctx.stroke();
    ctx.restore();
  }

  tracePoly(ctx, outline);
  ctx.strokeStyle = '#282725';
  ctx.lineWidth = t + 0.22;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  tracePoly(ctx, outline);
  ctx.strokeStyle = textures.stoneWall ?? '#848078';
  ctx.lineWidth = t;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  tracePoly(ctx, outline);
  ctx.strokeStyle = 'rgba(188, 182, 170, 0.52)';
  ctx.lineWidth = Math.max(0.42, t * 0.46);
  ctx.lineJoin = 'miter';
  ctx.stroke();
}

function renderCitadelWalls(
  ctx: CanvasRenderingContext2D,
  citadel: CitadelData,
  textures: TexturePack,
  shadow: number
): void {
  const t = citadel.isPrimary ? 1.65 : 1.4;
  renderStoneCurtain(ctx, citadel.wallOutline, t, textures, shadow);
  drawWallBattlements(ctx, citadel.wallOutline, t, [citadel.gate], citadel.towers, [], []);
  drawGatePassage(ctx, citadel.gate, t, false);
  for (const tower of citadel.towers) {
    drawTower(ctx, tower, textures, shadow, false);
  }
}

/** Отрисовка второго (внутреннего) пояса стен: дерево (частокол), камень или бастионы */
function renderInnerWallRing(
  ctx: CanvasRenderingContext2D,
  innerWall: InnerWallData,
  city: CityData,
  textures: TexturePack,
  shadow: number
): void {
  const t = innerWall.thickness;
  const isPalisade = innerWall.wallType === 'palisade';

  const innerWatergates: { pos: Vec2; angle: number; width: number }[] = [];
  if (city.river) {
    const n = innerWall.outline.length;
    for (const br of city.river.branches) {
      for (let e = 0; e < n; e++) {
        const wA = innerWall.outline[e];
        const wB = innerWall.outline[(e + 1) % n];
        for (let i = 0; i < br.centerline.length - 1; i++) {
          const hit = segmentIntersection(br.centerline[i], br.centerline[i + 1], wA, wB);
          if (hit && !innerWatergates.some((wg) => dist(wg.pos, hit) < 4.5)) {
            innerWatergates.push({
              pos: hit,
              angle: angleOf(sub(wB, wA)),
              width: (br.widths[i] ?? city.config.riverWidth) + 1.0,
            });
          }
        }
      }
    }
  }

  if (isPalisade) {
    const gaps = [
      ...innerWall.gates.map((g) => ({ pos: g.pos, width: g.width })),
      ...innerWatergates.map((wg) => ({ pos: wg.pos, width: wg.width })),
    ];
    drawPalisadeOutline(ctx, innerWall.outline, gaps, innerWall.towers, shadow, true, 0.3);
  } else {
    renderStoneCurtain(ctx, innerWall.outline, t, textures, shadow);
    drawWallBattlements(
      ctx,
      innerWall.outline,
      t,
      innerWall.gates,
      innerWall.towers,
      innerWall.bastions,
      innerWatergates
    );
  }

  for (const wg of innerWatergates) {
    drawWatergate(ctx, wg.pos, wg.angle, wg.width, t, isPalisade);
  }
  for (const g of innerWall.gates) {
    drawGatePassage(ctx, g, t, isPalisade);
  }
  for (const bs of innerWall.bastions) {
    drawBastion(ctx, bs, textures, shadow, false);
  }
  for (const tw of innerWall.towers) {
    drawTower(ctx, tw, textures, shadow, isPalisade);
  }
}

/** Отрисовка передовой линии защиты за рвом (частокол, внешняя каменная стена, вал с кольями или равелины Вобана) */
function renderOuterDefenseLine(
  ctx: CanvasRenderingContext2D,
  outerDefense: OuterDefenseData,
  city: CityData,
  textures: TexturePack,
  shadow: number
): void {
  const gaps: { pos: Vec2; width: number }[] = [...outerDefense.gateGaps];
  if (city.river && outerDefense.palisadeOutline.length >= 3) {
    const n = outerDefense.palisadeOutline.length;
    for (const br of city.river.branches) {
      for (let e = 0; e < n; e++) {
        const wA = outerDefense.palisadeOutline[e];
        const wB = outerDefense.palisadeOutline[(e + 1) % n];
        for (let i = 0; i < br.centerline.length - 1; i++) {
          const hit = segmentIntersection(br.centerline[i], br.centerline[i + 1], wA, wB);
          if (hit) {
            gaps.push({ pos: hit, width: (br.widths[i] ?? city.config.riverWidth) + 2.6 });
          }
        }
      }
    }
  }

  const seaPoly = city.sea?.waterPoly ?? null;
  const towersAreWood = outerDefense.towerShape === 'wood';

  if (outerDefense.type === 'outer_palisade') {
    drawPalisadeOutline(
      ctx,
      outerDefense.palisadeOutline,
      gaps,
      outerDefense.watchtowers,
      shadow,
      false,
      0.32,
      seaPoly
    );
    for (const wt of outerDefense.watchtowers) {
      if (seaPoly && pointInPoly(wt.center, seaPoly)) continue;
      drawTower(ctx, wt, textures, shadow, towersAreWood);
    }
  } else if (outerDefense.type === 'outer_stone') {
    drawGappedStoneCurtain(
      ctx,
      outerDefense.palisadeOutline,
      1.35,
      gaps,
      outerDefense.watchtowers,
      textures,
      shadow,
      seaPoly
    );
    for (const wt of outerDefense.watchtowers) {
      if (seaPoly && pointInPoly(wt.center, seaPoly)) continue;
      drawTower(ctx, wt, textures, shadow, towersAreWood);
    }
  } else if (outerDefense.type === 'earthwork_stakes') {
    drawEarthworkStakes(ctx, outerDefense.palisadeOutline, gaps, shadow, seaPoly);
  } else if (outerDefense.type === 'ravelins') {
    for (const rav of outerDefense.ravelins) {
      drawBastion(ctx, rav, textures, shadow, true);
    }
  }
}

export function renderCityWalls(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const wallType = city.config.hasWalls ? city.config.wallType : 'none';
  const shadow = city.config.shadowIntensity;

  // 1. Все замки / цитадели (0, 1 или 2!)
  for (const cit of city.citadels) {
    renderCitadelWalls(ctx, cit, textures, shadow);
  }

  // 2. Внутренний пояс стен
  if (city.innerWall) {
    renderInnerWallRing(ctx, city.innerWall, city, textures, shadow);
  }

  // 3. Маячные башни гавани (если портовый город)
  if (city.sea && city.sea.harborBeacons.length > 0) {
    for (const beacon of city.sea.harborBeacons) {
      drawTower(ctx, beacon, textures, shadow, false);
      // Тёплый сигнальный огонь маяка
      const glow = ctx.createRadialGradient(
        beacon.center.x,
        beacon.center.y,
        0.1,
        beacon.center.x,
        beacon.center.y,
        3.2
      );
      glow.addColorStop(0, 'rgba(255, 224, 122, 0.85)');
      glow.addColorStop(0.5, 'rgba(245, 166, 52, 0.28)');
      glow.addColorStop(1, 'rgba(245, 150, 32, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(beacon.center.x, beacon.center.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (wallType === 'none' || city.wallOutline.length < 3) return;

  const isPalisade = wallType === 'palisade';
  const t = isPalisade
    ? Math.min(1.15, city.config.wallThickness * 0.55)
    : wallType === 'bastion'
      ? Math.max(2.4, city.config.wallThickness * 1.15)
      : city.config.wallThickness;

  const watergates = city.river?.watergates ?? [];

  if (isPalisade) {
    const gaps = [
      ...city.gates.map((g) => ({ pos: g.pos, width: g.width })),
      ...watergates.map((wg) => ({ pos: wg.pos, width: wg.width })),
    ];
    drawPalisadeOutline(ctx, city.wallOutline, gaps, city.towers, shadow, true, 0.34);
  } else {
    renderStoneCurtain(ctx, city.wallOutline, t, textures, shadow);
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

  for (const wg of watergates) {
    drawWatergate(ctx, wg.pos, wg.angle, wg.width, t, isPalisade);
  }
  for (const gate of city.gates) {
    drawGatePassage(ctx, gate, t, isPalisade);
  }

  for (const bs of city.bastions) {
    drawBastion(ctx, bs, textures, shadow, false);
  }
  for (const tower of city.towers) {
    drawTower(ctx, tower, textures, shadow, isPalisade);
  }

  if (city.outerDefense) {
    renderOuterDefenseLine(ctx, city.outerDefense, city, textures, shadow);
  }
}
