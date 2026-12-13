import { RNG } from '../core/rng';
import { offsetPoly, pointInPoly, polyArea, polyBounds, polyCentroid, polyEdges } from '../core/poly';
import { add, angleOf, dist, mid, norm, perp, scale, sub } from '../core/vec';
import type { Building, CityData, Floor, FloorMaterial, PropItem, Room, Segment, StaircaseSpec, Vec2 } from '../types';
import { tracePoly } from './terrain';
import { getBiomePalette, type BiomePalette, type TexturePack } from './textures';

/** Создаёт тёплые фактурные D&D-полы (золотой дуб, тёмный орех, плитняк кухни/собора) */
export function createHandcraftedFloorPatterns(
  ctx: CanvasRenderingContext2D,
  seed: number
): Record<FloorMaterial, CanvasPattern | null> {
  const makePlanks = (baseRGB: [number, number, number], darkLine: string, sOff: number) => {
    const size = 160;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d')!;
    const rng = new RNG(seed ^ sOff);

    g.fillStyle = darkLine;
    g.fillRect(0, 0, size, size);

    const rows = 8;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      let x = -(r % 3) * 18;
      while (x < size) {
        const pw = rng.range(46, 84);
        const sh = rng.int(-14, 15);
        g.fillStyle = `rgb(${baseRGB[0] + sh}, ${baseRGB[1] + sh}, ${baseRGB[2] + Math.round(sh * 0.7)})`;
        g.fillRect(x + 1, r * rh + 1, pw - 2, rh - 2);

        g.strokeStyle = 'rgba(42, 22, 8, 0.14)';
        g.lineWidth = 0.8;
        g.beginPath();
        g.moveTo(x + 2, r * rh + rh * 0.35);
        g.lineTo(x + pw - 2, r * rh + rh * 0.35);
        g.moveTo(x + 2, r * rh + rh * 0.72);
        g.lineTo(x + pw - 2, r * rh + rh * 0.72);
        g.stroke();

        g.fillStyle = 'rgba(28, 16, 8, 0.45)';
        g.fillRect(x + 3, r * rh + 4, 1.5, 1.5);
        g.fillRect(x + 3, r * rh + rh - 6, 1.5, 1.5);
        x += pw;
      }
    }
    const pat = ctx.createPattern(c, 'repeat');
    if (pat) pat.setTransform(new DOMMatrix().scale(3.6 / size, 3.6 / size));
    return pat;
  };

  const makeStoneFlag = (baseRGB: [number, number, number], sOff: number) => {
    const size = 160;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d')!;
    const rng = new RNG(seed ^ sOff);

    g.fillStyle = '#4a4339';
    g.fillRect(0, 0, size, size);

    const rows = 6;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      let x = (r % 2) * -14;
      while (x < size) {
        const bw = rng.range(22, 38);
        const sh = rng.int(-13, 14);
        g.fillStyle = `rgb(${baseRGB[0] + sh}, ${baseRGB[1] + sh}, ${baseRGB[2] + sh})`;
        g.beginPath();
        g.roundRect(x + 1.4, r * rh + 1.4, bw - 2.8, rh - 2.8, 3);
        g.fill();

        g.fillStyle = 'rgba(255, 250, 236, 0.16)';
        g.fillRect(x + 2.5, r * rh + 2.5, bw - 5, 2.2);
        x += bw;
      }
    }
    const pat = ctx.createPattern(c, 'repeat');
    if (pat) pat.setTransform(new DOMMatrix().scale(4.2 / size, 4.2 / size));
    return pat;
  };

  return {
    wood_slum: makePlanks([120, 98, 76], '#261b12', 0x05aa11),
    wood_pine: makePlanks([188, 152, 108], '#5c3c22', 0x09bb22),
    wood_light: makePlanks([196, 142, 86], '#4d3018', 0x11aa22),
    wood_dark: makePlanks([158, 106, 62], '#38210f', 0x22bb33),
    wood_parquet: makePlanks([184, 144, 98], '#4c321a', 0x19cc44),
    stone_tile: makeStoneFlag([172, 168, 158], 0x33cc44),
    warm_tile: makeStoneFlag([194, 174, 136], 0x44dd55),
    dirt: makeStoneFlag([134, 114, 84], 0x55ee66),
  };
}

function drawPropLocal(
  ctx: CanvasRenderingContext2D,
  prop: PropItem,
  shadowAlpha: number,
  biome: BiomePalette
): void {
  const { kind, w, h, color } = prop;
  const hw = w * 0.5;
  const hh = h * 0.5;

  if (kind === 'rug') {
    // Живописный тканый ковёр TacticalMap (приглушённые натуральные тона, мягкая тень, узор и бахрома!)
    ctx.save();
    ctx.fillStyle = 'rgba(18, 14, 10, 0.16)';
    ctx.fillRect(-hw + 0.05, -hh + 0.06, w, h);

    const baseCol = color ?? '#7b433c';
    ctx.fillStyle = baseCol;
    ctx.beginPath();
    ctx.roundRect(-hw, -hh, w, h, 0.06);
    ctx.fill();

    // Мягкий тканевый перелив по ковру
    const rg = ctx.createLinearGradient(-hw, -hh, hw, hh);
    rg.addColorStop(0, 'rgba(255, 244, 222, 0.14)');
    rg.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
    rg.addColorStop(1, 'rgba(20, 14, 10, 0.18)');
    ctx.fillStyle = rg;
    ctx.fillRect(-hw, -hh, w, h);

    // Деликатный тканый орнамент
    ctx.strokeStyle = 'rgba(232, 208, 162, 0.42)';
    ctx.lineWidth = 0.065;
    ctx.strokeRect(-hw + 0.16, -hh + 0.16, w - 0.32, h - 0.32);
    if (w > 1.4 && h > 1.2) {
      ctx.strokeStyle = 'rgba(232, 208, 162, 0.24)';
      ctx.lineWidth = 0.045;
      ctx.strokeRect(-hw + 0.32, -hh + 0.32, w - 0.64, h - 0.64);
      // Центральный ромб-медальон
      ctx.fillStyle = 'rgba(232, 208, 162, 0.16)';
      ctx.beginPath();
      ctx.moveTo(0, -hh * 0.38);
      ctx.lineTo(hw * 0.34, 0);
      ctx.lineTo(0, hh * 0.38);
      ctx.lineTo(-hw * 0.34, 0);
      ctx.closePath();
      ctx.fill();
    }
    // Нежная кремовая бахрома по краям
    ctx.strokeStyle = 'rgba(218, 202, 174, 0.46)';
    ctx.lineWidth = 0.04;
    for (let y = -hh + 0.1; y <= hh - 0.1; y += 0.16) {
      ctx.beginPath();
      ctx.moveTo(-hw - 0.09, y);
      ctx.lineTo(-hw, y);
      ctx.moveTo(hw, y);
      ctx.lineTo(hw + 0.09, y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Мягкая двухслойная тень под каждым предметом мебели (эффект реального объёма как в TacticalMap!)
  if (shadowAlpha > 0.01 && kind !== 'lamp' && kind !== 'chandelier' && kind !== 'arcane_circle') {
    ctx.save();
    const isRound =
      kind === 'barrel' ||
      kind === 'round_table' ||
      kind === 'well' ||
      kind === 'fountain' ||
      kind === 'statue' ||
      kind === 'tree' ||
      kind === 'bush' ||
      kind === 'coal_pile' ||
      kind === 'boulder' ||
      kind === 'potted_plant' ||
      kind === 'cauldron' ||
      kind === 'candelabra';
    const off = kind === 'tree' ? 0.42 : kind === 'bush' || kind === 'hedge' ? 0.2 : 0.12;
    for (const [m, al] of [[0.65, 0.20], [1.25, 0.14]] as [number, number][]) {
      ctx.fillStyle = `rgba(18, 14, 12, ${(shadowAlpha * al).toFixed(3)})`;
      if (isRound) {
        ctx.beginPath();
        ctx.arc(off * m, off * m * 1.1, hw * (kind === 'tree' ? 0.96 : 1.05), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.roundRect(-hw + off * m, -hh + off * m * 1.1, w, h, 0.09);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  switch (kind) {
    case 'bed': {
      // TacticalMap-кровать: дубовая рама, мягкий льняной матрас, 2 объёмные подушки и стёганое одеяло со складками!
      const quiltCols = ['#7c423b', '#566b52', '#4c5c75', '#8c6d44', '#6b4f62'];
      const qCol = color ?? quiltCols[Math.abs(Math.round(prop.pos.x * 7 + prop.pos.y * 11)) % quiltCols.length];

      // Тёмно-дубовая рама и изголовье
      ctx.fillStyle = '#5e3f24';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.09);
      ctx.fill();

      // Светлый льняной матрас / простыня
      ctx.fillStyle = '#e5dcc8';
      ctx.beginPath();
      ctx.roundRect(-hw + 0.08, -hh + 0.12, w - 0.16, h - 0.2, 0.06);
      ctx.fill();

      // Две объёмные подушки с мягкой тенью
      const pillowW = w > 1.35 ? (w - 0.36) * 0.48 : w - 0.28;
      const pillowH = Math.min(0.36, h * 0.24);
      const drawPillow = (px: number) => {
        ctx.fillStyle = 'rgba(42, 32, 22, 0.18)';
        ctx.beginPath();
        ctx.roundRect(px + 0.03, -hh + 0.17, pillowW, pillowH, 0.1);
        ctx.fill();
        const pg = ctx.createLinearGradient(px, -hh + 0.14, px, -hh + 0.14 + pillowH);
        pg.addColorStop(0, '#f7f1e3');
        pg.addColorStop(1, '#d8ceb9');
        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.roundRect(px, -hh + 0.14, pillowW, pillowH, 0.1);
        ctx.fill();
      };
      if (w > 1.35) {
        drawPillow(-hw + 0.14);
        drawPillow(0.04);
      } else {
        drawPillow(-pillowW * 0.5);
      }

      // Стёганое одеяло с отворотом и складками ткани
      const qTop = -hh + h * 0.37;
      const qH = h * 0.56;
      const qg = ctx.createLinearGradient(-hw, qTop, hw, qTop + qH);
      qg.addColorStop(0, qCol);
      qg.addColorStop(1, '#32221c');
      ctx.fillStyle = qCol;
      ctx.beginPath();
      ctx.roundRect(-hw + 0.07, qTop, w - 0.14, qH, 0.07);
      ctx.fill();

      // Мягкая тень и складки одеяла
      ctx.fillStyle = 'rgba(255, 246, 230, 0.22)';
      ctx.beginPath();
      ctx.roundRect(-hw + 0.07, qTop, w - 0.14, 0.14, 0.04);
      ctx.fill();
      ctx.strokeStyle = 'rgba(28, 18, 12, 0.22)';
      ctx.lineWidth = 0.04;
      ctx.beginPath();
      ctx.moveTo(-hw + 0.14, qTop + qH * 0.38);
      ctx.quadraticCurveTo(0, qTop + qH * 0.48, hw - 0.14, qTop + qH * 0.34);
      ctx.moveTo(-hw + 0.16, qTop + qH * 0.7);
      ctx.quadraticCurveTo(0, qTop + qH * 0.62, hw - 0.16, qTop + qH * 0.74);
      ctx.stroke();

      // Деревянное изголовье и 4 угловых столбика (без чёрного контура!)
      ctx.fillStyle = '#472e19';
      ctx.fillRect(-hw, -hh, w, 0.1);
      ctx.fillRect(-hw, hh - 0.08, w, 0.08);
      for (const [cx, cy] of [[-hw + 0.05, -hh + 0.05], [hw - 0.05, -hh + 0.05], [-hw + 0.05, hh - 0.05], [hw - 0.05, hh - 0.05]]) {
        ctx.fillStyle = '#7c5532';
        ctx.beginPath();
        ctx.arc(cx, cy, 0.075, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(36, 24, 14, 0.45)';
      ctx.lineWidth = 0.045;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.09);
      ctx.stroke();
      break;
    }

    case 'table':
    case 'feast_table': {
      // TacticalMap дубовый стол с тенями, стульями, льняной дорожкой, посудой и тёплой свечой!
      const isFeast = kind === 'feast_table';
      const seats = Math.max(2, Math.floor(w / (isFeast ? 0.7 : 0.82)));

      // Стулья со спинками и мягкими тенями
      for (let i = 0; i < seats; i++) {
        const sx = -hw + ((i + 0.5) / seats) * w;
        const jTop = (((i * 7) % 3) - 1) * 0.11;
        const jBot = (((i * 5) % 3) - 1) * 0.11;
        for (const [sy, rotJ, sgn] of [
          [-hh - 0.15, jTop, -1],
          [hh + 0.15, jBot, 1],
        ] as [number, number, number][]) {
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(rotJ);
          ctx.fillStyle = 'rgba(18, 14, 10, 0.22)';
          ctx.beginPath();
          ctx.roundRect(-0.18, -0.14, 0.4, 0.34, 0.06);
          ctx.fill();
          ctx.fillStyle = '#825934';
          ctx.beginPath();
          ctx.roundRect(-0.2, -0.16, 0.4, 0.32, 0.06);
          ctx.fill();
          // Спинка стула
          ctx.fillStyle = '#57391e';
          ctx.fillRect(-0.2, sgn < 0 ? -0.17 : 0.09, 0.4, 0.08);
          ctx.strokeStyle = 'rgba(34, 22, 12, 0.38)';
          ctx.lineWidth = 0.035;
          ctx.strokeRect(-0.2, -0.16, 0.4, 0.32);
          ctx.restore();
        }
      }

      // Столешница из тёплого фактурного дуба с объёмным градиентом
      const tg = ctx.createLinearGradient(-hw, -hh, hw, hh);
      tg.addColorStop(0, isFeast ? '#9c6e40' : '#a87a4a');
      tg.addColorStop(1, isFeast ? '#724c28' : '#7d552e');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.08);
      ctx.fill();

      // Доски столешницы
      ctx.strokeStyle = 'rgba(48, 30, 14, 0.24)';
      ctx.lineWidth = 0.04;
      ctx.beginPath();
      ctx.moveTo(-hw + 0.05, -hh * 0.33);
      ctx.lineTo(hw - 0.05, -hh * 0.33);
      ctx.moveTo(-hw + 0.05, hh * 0.33);
      ctx.lineTo(hw - 0.05, hh * 0.33);
      ctx.stroke();

      // Льняная скатерть-дорожка по центру
      if (isFeast || w >= 1.8) {
        ctx.fillStyle = isFeast ? 'rgba(134, 52, 46, 0.72)' : 'rgba(226, 214, 188, 0.62)';
        ctx.fillRect(-hw + 0.16, -hh * 0.28, w - 0.32, hh * 0.56);
      }

      // Приглушённая керамическая посуда и деревянные кружки (НЕ плоские белые точки!)
      for (let i = 0; i < seats; i++) {
        const sx = -hw + ((i + 0.5) / seats) * w;
        ctx.fillStyle = '#d4cab6';
        ctx.strokeStyle = 'rgba(82, 68, 52, 0.45)';
        ctx.lineWidth = 0.03;
        ctx.beginPath();
        ctx.arc(sx, -hh * 0.56, 0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, hh * 0.56, 0.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // Кружка рядом с тарелкой
        ctx.fillStyle = '#6c492a';
        ctx.beginPath();
        ctx.arc(sx + 0.16, -hh * 0.44, 0.055, 0, Math.PI * 2);
        ctx.fill();
      }
      // Тёплая свеча на центре стола
      ctx.fillStyle = '#caa24c';
      ctx.beginPath();
      ctx.arc(0, 0, 0.09, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff2c2';
      ctx.beginPath();
      ctx.arc(0, 0, 0.045, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(38, 24, 12, 0.46)';
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.08);
      ctx.stroke();
      break;
    }

    case 'prep_table': {
      ctx.fillStyle = '#996a3d';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#241509';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);

      ctx.fillStyle = '#c49a64';
      ctx.fillRect(-hw * 0.65, -hh * 0.55, w * 0.36, h * 0.55);
      ctx.strokeStyle = '#5c3c1e';
      ctx.lineWidth = 0.04;
      ctx.strokeRect(-hw * 0.65, -hh * 0.55, w * 0.36, h * 0.55);

      ctx.fillStyle = '#528c38';
      ctx.beginPath();
      ctx.arc(-hw * 0.42, -hh * 0.25, 0.11, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d64536';
      ctx.beginPath();
      ctx.arc(-hw * 0.22, -hh * 0.15, 0.08, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#c9883c';
      ctx.beginPath();
      ctx.ellipse(hw * 0.15, hh * 0.1, 0.22, 0.14, 0.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ece6d8';
      ctx.strokeStyle = '#595248';
      ctx.lineWidth = 0.04;
      ctx.beginPath();
      ctx.arc(hw * 0.58, -hh * 0.1, 0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'handcart': {
      ctx.strokeStyle = '#4d3017';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.moveTo(hw, -hh * 0.45);
      ctx.lineTo(hw + 0.55, -hh * 0.35);
      ctx.moveTo(hw, hh * 0.45);
      ctx.lineTo(hw + 0.55, hh * 0.35);
      ctx.stroke();

      ctx.fillStyle = '#8b5e34';
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.07;
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);

      const bundleCols = ['#e6dec8', '#d6c8a8', '#c78c52', '#dcd4be'];
      for (let i = 0; i < 4; i++) {
        const bx = -hw + 0.16 + i * ((w - 0.32) / 4);
        ctx.fillStyle = bundleCols[i % bundleCols.length];
        ctx.beginPath();
        ctx.roundRect(bx, -hh + 0.12, (w - 0.44) / 4, h - 0.24, 0.12);
        ctx.fill();
        ctx.strokeStyle = '#473624';
        ctx.lineWidth = 0.04;
        ctx.stroke();
      }
      break;
    }

    case 'round_table': {
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + 0.4;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * (hw + 0.16), Math.sin(a) * (hw + 0.16), 0.19, 0, Math.PI * 2);
        ctx.fillStyle = '#684426';
        ctx.fill();
        ctx.strokeStyle = '#241409';
        ctx.lineWidth = 0.05;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = '#946438';
      ctx.fill();
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.08;
      ctx.stroke();

      const cGlow = ctx.createRadialGradient(0, 0, 0.02, 0, 0, 0.55);
      cGlow.addColorStop(0, 'rgba(255, 206, 98, 0.48)');
      cGlow.addColorStop(1, 'rgba(240, 130, 30, 0)');
      ctx.fillStyle = cGlow;
      ctx.beginPath();
      ctx.arc(0, 0, 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff2b2';
      ctx.beginPath();
      ctx.arc(0, 0, 0.07, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'counter': {
      const stools = Math.max(2, Math.floor(w / 0.8));
      for (let i = 0; i < stools; i++) {
        const sx = -hw + ((i + 0.5) / stools) * w;
        ctx.beginPath();
        ctx.arc(sx, hh + 0.25, 0.19, 0, Math.PI * 2);
        ctx.fillStyle = '#6e4726';
        ctx.fill();
        ctx.strokeStyle = '#241409';
        ctx.lineWidth = 0.05;
        ctx.stroke();
      }

      ctx.fillStyle = '#6c4422';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.15);
      ctx.fill();
      ctx.fillStyle = '#9c6b3e';
      ctx.beginPath();
      ctx.roundRect(-hw + 0.07, -hh + 0.07, w - 0.14, h - 0.14, 0.1);
      ctx.fill();
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.15);
      ctx.stroke();

      for (let i = 0; i < Math.max(2, Math.floor(w / 1.2)); i++) {
        const bx = -hw + 0.45 + i * 1.1;
        if (bx > hw - 0.35) break;
        ctx.fillStyle = i % 2 === 0 ? '#5c8c42' : '#d6a43e';
        ctx.beginPath();
        ctx.arc(bx, 0, 0.08, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'hearth': {
      // Мягкий тёплый отсвет очага на доски пола (без ядовито-оранжевых шаров!)
      const haloR = Math.max(w, h) * 2.35;
      const halo = ctx.createRadialGradient(0, 0, 0.15, 0, 0, haloR);
      halo.addColorStop(0, 'rgba(255, 212, 132, 0.34)');
      halo.addColorStop(0.42, 'rgba(242, 162, 74, 0.14)');
      halo.addColorStop(1, 'rgba(220, 120, 42, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Каменная кладка очага с мягкими скруглёнными камнями
      ctx.fillStyle = '#686259';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.12);
      ctx.fill();
      ctx.strokeStyle = '#25211d';
      ctx.lineWidth = 0.08;
      ctx.stroke();

      const stones = 4;
      for (let i = 0; i < stones; i++) {
        const sx = -hw + 0.06 + (i / stones) * (w - 0.12);
        const sw = (w - 0.22) / stones;
        ctx.fillStyle = i % 2 === 0 ? '#9c9487' : '#8b8376';
        ctx.beginPath();
        ctx.roundRect(sx, -hh + 0.05, sw, 0.2, 0.04);
        ctx.roundRect(sx, hh - 0.25, sw, 0.2, 0.04);
        ctx.fill();
      }

      // Топка с золой и перекрещёнными поленьями
      ctx.fillStyle = '#261e19';
      ctx.beginPath();
      ctx.roundRect(-hw * 0.62, -hh * 0.48, w * 0.62, h * 0.48, 0.08);
      ctx.fill();

      ctx.strokeStyle = '#4a3122';
      ctx.lineWidth = 0.11;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-hw * 0.38, -hh * 0.18);
      ctx.lineTo(hw * 0.38, hh * 0.16);
      ctx.moveTo(-hw * 0.34, hh * 0.16);
      ctx.lineTo(hw * 0.36, -hh * 0.18);
      ctx.stroke();

      // Деликатные тлеющие угли и язычок пламени строго внутри топки
      const emberR = Math.min(hw * 0.44, hh * 0.42);
      const grad = ctx.createRadialGradient(0, 0, 0.02, 0, 0, emberR);
      grad.addColorStop(0, 'rgba(255, 246, 186, 0.96)');
      grad.addColorStop(0.45, 'rgba(244, 152, 54, 0.78)');
      grad.addColorStop(1, 'rgba(180, 62, 18, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, emberR, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'bookshelf': {
      // Старинный ореховый книжный шкаф с приглушёнными кожаными корешками (0 неоновой радуги!)
      ctx.fillStyle = '#5c3c22';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.06);
      ctx.fill();
      ctx.fillStyle = '#3d2716';
      ctx.fillRect(-hw + 0.06, -hh + 0.06, w - 0.12, h - 0.12);

      const bookCols = ['#6e3a32', '#4a5442', '#3d4a5c', '#8c724c', '#5c4636', '#75533e', '#4f3f4a'];
      const count = Math.max(5, Math.floor(w / 0.18));
      const bw = (w - 0.16) / count;
      for (let i = 0; i < count; i++) {
        const bh = h - 0.16 - ((i * 7) % 3) * 0.04;
        ctx.fillStyle = bookCols[(i * 3 + Math.abs(Math.round(prop.pos.x))) % bookCols.length];
        ctx.fillRect(-hw + 0.08 + i * bw, -hh + 0.08, bw - 0.025, bh);
        // Золотистое тиснение на некоторых фолиантах
        if (i % 3 === 0) {
          ctx.fillStyle = 'rgba(218, 188, 122, 0.45)';
          ctx.fillRect(-hw + 0.08 + i * bw, -hh + 0.14, bw - 0.025, 0.04);
        }
      }
      // Верхняя крышка шкафа с бликом
      ctx.fillStyle = 'rgba(242, 222, 192, 0.14)';
      ctx.fillRect(-hw + 0.04, -hh + 0.03, w - 0.08, 0.09);
      ctx.strokeStyle = 'rgba(34, 22, 12, 0.48)';
      ctx.lineWidth = 0.045;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'bench': {
      const bg = ctx.createLinearGradient(-hw, -hh, -hw, hh);
      bg.addColorStop(0, '#9a6e42');
      bg.addColorStop(1, '#724d2b');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.06);
      ctx.fill();
      ctx.strokeStyle = 'rgba(38, 24, 12, 0.42)';
      ctx.lineWidth = 0.045;
      ctx.stroke();
      break;
    }

    case 'pew': {
      ctx.fillStyle = '#855c34';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.06);
      ctx.fill();
      ctx.fillStyle = '#5c3c20';
      ctx.fillRect(-hw, -hh, w, h * 0.34);
      ctx.strokeStyle = 'rgba(34, 20, 10, 0.44)';
      ctx.lineWidth = 0.045;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'barrel': {
      const brg = ctx.createRadialGradient(-hw * 0.25, -hw * 0.25, hw * 0.1, 0, 0, hw);
      brg.addColorStop(0, '#a67444');
      brg.addColorStop(1, '#6c4726');
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = brg;
      ctx.fill();
      ctx.strokeStyle = 'rgba(54, 48, 44, 0.72)';
      ctx.lineWidth = 0.065;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.74, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(42, 26, 12, 0.42)';
      ctx.lineWidth = 0.04;
      ctx.stroke();
      // Доски крышки бочки
      ctx.beginPath();
      ctx.moveTo(-hw * 0.65, -hw * 0.22);
      ctx.lineTo(hw * 0.65, -hw * 0.22);
      ctx.moveTo(-hw * 0.65, hw * 0.22);
      ctx.lineTo(hw * 0.65, hw * 0.22);
      ctx.stroke();
      break;
    }

    case 'crate': {
      const cg = ctx.createLinearGradient(-hw, -hh, hw, hh);
      cg.addColorStop(0, '#b88d5c');
      cg.addColorStop(1, '#8c643c');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.05);
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 36, 18, 0.45)';
      ctx.lineWidth = 0.05;
      ctx.strokeRect(-hw + 0.08, -hh + 0.08, w - 0.16, h - 0.16);
      ctx.beginPath();
      ctx.moveTo(-hw + 0.08, -hh + 0.08);
      ctx.lineTo(hw - 0.08, hh - 0.08);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(38, 24, 12, 0.48)';
      ctx.lineWidth = 0.05;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'throne': {
      ctx.fillStyle = '#9c968b';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#24221f';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.fillStyle = color ?? '#8a232b';
      ctx.fillRect(-hw * 0.72, -hh + 0.08, w * 0.72, h - 0.16);
      ctx.fillStyle = '#cfa442';
      ctx.fillRect(-hw * 0.52, -hh + 0.14, w * 0.52, h * 0.24);
      ctx.fillRect(-hw * 0.52, -hh + 0.14, w * 0.14, h * 0.68);
      ctx.fillRect(hw * 0.38, -hh + 0.14, w * 0.14, h * 0.68);
      ctx.strokeStyle = '#4c350c';
      ctx.lineWidth = 0.06;
      ctx.strokeRect(-hw * 0.52, -hh + 0.14, w * 0.52, h * 0.68);
      break;
    }

    case 'altar': {
      ctx.fillStyle = '#a8a296';
      ctx.fillRect(-hw * 1.12, -hh * 1.18, w * 1.12, h * 1.18);
      ctx.strokeStyle = '#262421';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw * 1.12, -hh * 1.18, w * 1.12, h * 1.18);

      ctx.fillStyle = '#cfc9bc';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);

      ctx.fillStyle = '#f2ead8';
      ctx.fillRect(-hw * 0.78, -hh + 0.1, w * 0.78, h - 0.2);
      ctx.fillStyle = '#d4a63a';
      ctx.fillRect(-hw * 0.2, -hh + 0.06, w * 0.2, h - 0.12);

      for (const cx of [-hw * 0.74, hw * 0.74]) {
        const glow = ctx.createRadialGradient(cx, 0, 0.02, cx, 0, 0.75);
        glow.addColorStop(0, 'rgba(255, 224, 120, 0.95)');
        glow.addColorStop(1, 'rgba(255, 190, 60, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, 0, 0.75, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff5cc';
        ctx.beginPath();
        ctx.arc(cx, 0, 0.12, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'anvil': {
      ctx.fillStyle = '#6c492a';
      ctx.beginPath();
      ctx.roundRect(-hw * 0.9, -hh * 0.9, w * 0.9, h * 0.9, 0.14);
      ctx.fill();
      ctx.strokeStyle = '#26170a';
      ctx.lineWidth = 0.07;
      ctx.stroke();

      ctx.fillStyle = '#3a3d42';
      ctx.beginPath();
      ctx.moveTo(-hw * 0.88, 0);
      ctx.lineTo(-hw * 0.25, -hh * 0.54);
      ctx.lineTo(hw * 0.74, -hh * 0.45);
      ctx.lineTo(hw * 0.74, hh * 0.45);
      ctx.lineTo(-hw * 0.25, hh * 0.54);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#747a84';
      ctx.fillRect(-hw * 0.2, -hh * 0.28, w * 0.4, h * 0.28);
      ctx.strokeStyle = '#181a1d';
      ctx.lineWidth = 0.07;
      ctx.stroke();
      break;
    }

    case 'water_trough': {
      ctx.fillStyle = '#614226';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.fillStyle = '#3e96ad';
      ctx.fillRect(-hw + 0.11, -hh + 0.11, w - 0.22, h - 0.22);
      ctx.fillStyle = 'rgba(215, 248, 255, 0.42)';
      ctx.fillRect(-hw + 0.18, -hh + 0.16, w * 0.55, 0.1);
      break;
    }

    case 'coal_pile': {
      ctx.fillStyle = '#1f2126';
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * hw * 0.34, Math.sin(a) * hh * 0.32, hw * 0.46, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#35383f';
      ctx.beginPath();
      ctx.arc(-hw * 0.1, -hh * 0.1, hw * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 118, 36, 0.9)';
      ctx.beginPath();
      ctx.arc(hw * 0.12, 0.05, 0.09, 0, Math.PI * 2);
      ctx.arc(-hw * 0.16, hh * 0.14, 0.07, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'hitching_post': {
      ctx.strokeStyle = '#5c3c1e';
      ctx.lineWidth = 0.14;
      ctx.beginPath();
      ctx.moveTo(-hw, 0);
      ctx.lineTo(hw, 0);
      ctx.stroke();
      ctx.fillStyle = '#26170a';
      for (const px of [-hw + 0.12, 0, hw - 0.12]) {
        ctx.beginPath();
        ctx.arc(px, 0, 0.14, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'flowerbed': {
      ctx.fillStyle = '#4e4132';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#9c968b';
      ctx.lineWidth = 0.14;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.fillStyle = '#427834';
      ctx.fillRect(-hw + 0.12, -hh + 0.12, w - 0.24, h - 0.24);

      const petals = ['#e65252', '#f5d24e', '#cf6ee6', '#f7f4e8', '#eb8442'];
      const nx = Math.max(3, Math.floor(w / 0.45));
      const ny = Math.max(2, Math.floor(h / 0.42));
      for (let ix = 0; ix < nx; ix++) {
        for (let iy = 0; iy < ny; iy++) {
          const fx = -hw + 0.25 + ((ix + 0.5) / nx) * (w - 0.5);
          const fy = -hh + 0.22 + ((iy + 0.5) / ny) * (h - 0.44);
          ctx.fillStyle = petals[(ix * 3 + iy * 5) % petals.length];
          ctx.beginPath();
          ctx.arc(fx, fy, 0.12, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }

    case 'hay': {
      ctx.fillStyle = '#c8a94e';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.16);
      ctx.fill();
      ctx.strokeStyle = '#6e561d';
      ctx.lineWidth = 0.07;
      ctx.stroke();
      ctx.strokeStyle = '#edd274';
      ctx.lineWidth = 0.06;
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(-hw * 0.75, i * hh * 0.28);
        ctx.lineTo(hw * 0.75, i * hh * 0.28 + (i % 2 === 0 ? 0.08 : -0.08));
        ctx.stroke();
      }
      break;
    }

    case 'weapon_rack': {
      ctx.fillStyle = '#5c3c20';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      const count = Math.max(3, Math.floor(w / 0.34));
      const step = (w - 0.24) / count;
      ctx.strokeStyle = '#c8d0d8';
      ctx.lineWidth = 0.075;
      for (let i = 0; i < count; i++) {
        const x = -hw + 0.12 + (i + 0.5) * step;
        ctx.beginPath();
        ctx.moveTo(x, -hh * 0.75);
        ctx.lineTo(x, hh * 0.75);
        ctx.stroke();
      }
      break;
    }

    case 'cart': {
      ctx.strokeStyle = '#4d3017';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.moveTo(hw, -hh * 0.45);
      ctx.lineTo(hw + 0.72, -hh * 0.35);
      ctx.moveTo(hw, hh * 0.45);
      ctx.lineTo(hw + 0.72, hh * 0.35);
      ctx.stroke();
      ctx.fillStyle = '#362210';
      ctx.fillRect(-hw * 0.55, -hh - 0.12, 0.55, 0.14);
      ctx.fillRect(-hw * 0.55, hh - 0.02, 0.55, 0.14);
      ctx.fillRect(hw * 0.2, -hh - 0.12, 0.55, 0.14);
      ctx.fillRect(hw * 0.2, hh - 0.02, 0.55, 0.14);
      ctx.fillStyle = '#94683d';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      for (let x = -hw + 0.35; x < hw; x += 0.35) {
        ctx.beginPath();
        ctx.moveTo(x, -hh);
        ctx.lineTo(x, hh);
        ctx.strokeStyle = 'rgba(48,28,12,0.42)';
        ctx.lineWidth = 0.04;
        ctx.stroke();
      }
      break;
    }

    case 'stall': {
      const stripes = 6;
      const sw = w / stripes;
      for (let i = 0; i < stripes; i++) {
        ctx.fillStyle = i % 2 === 0 ? (color ?? '#a63b32') : '#ebe0ca';
        ctx.fillRect(-hw + i * sw, -hh, sw + 0.01, h);
      }
      ctx.strokeStyle = '#26180d';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'statue': {
      ctx.fillStyle = '#a8a296';
      ctx.strokeStyle = '#262421';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        const px = Math.cos(a) * hw;
        const py = Math.sin(a) * hw;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#c4beb2';
      ctx.fillRect(-hw * 0.52, -hh * 0.52, w * 0.52, h * 0.52);
      ctx.strokeRect(-hw * 0.52, -hh * 0.52, w * 0.52, h * 0.52);

      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.32, 0, Math.PI * 2);
      ctx.fillStyle = '#5c8274';
      ctx.fill();
      ctx.strokeStyle = '#243630';
      ctx.lineWidth = 0.07;
      ctx.stroke();
      break;
    }

    case 'fountain': {
      // Идеально симметричный концентрический каменный фонтан с чашей, рябью воды и струями (v30)!
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = '#a8a196';
      ctx.fill();
      ctx.strokeStyle = '#24221f';
      ctx.lineWidth = 0.1;
      ctx.stroke();

      // Расшивка 8 каменных блоков бортика чаши
      ctx.strokeStyle = 'rgba(42, 38, 34, 0.42)';
      ctx.lineWidth = 0.055;
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * hw * 0.74, Math.sin(a) * hw * 0.74);
        ctx.lineTo(Math.cos(a) * hw, Math.sin(a) * hw);
        ctx.stroke();
      }

      // Внутренний светлый край бортика
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.75, 0, Math.PI * 2);
      ctx.strokeStyle = '#d4cdc0';
      ctx.lineWidth = 0.06;
      ctx.stroke();

      // Глубокая бирюзовая вода чаши (строго по центру 0, 0!)
      const basinGrad = ctx.createRadialGradient(0, 0, hw * 0.18, 0, 0, hw * 0.73);
      basinGrad.addColorStop(0.0, '#62c4d6');
      basinGrad.addColorStop(0.6, '#3696b0');
      basinGrad.addColorStop(1.0, '#216e8a');
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.73, 0, Math.PI * 2);
      ctx.fillStyle = basinGrad;
      ctx.fill();

      // Ровные симметричные концентрические круги ряби на воде
      ctx.strokeStyle = 'rgba(220, 249, 255, 0.56)';
      ctx.lineWidth = 0.055;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.54, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(220, 249, 255, 0.35)';
      ctx.lineWidth = 0.04;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.38, 0, Math.PI * 2);
      ctx.stroke();

      // 4 тонкие симметричные пенные струи от центрального пьедестала
      ctx.strokeStyle = 'rgba(242, 253, 255, 0.75)';
      ctx.lineWidth = 0.05;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * hw * 0.22, Math.sin(a) * hw * 0.22);
        ctx.lineTo(Math.cos(a) * hw * 0.52, Math.sin(a) * hw * 0.52);
        ctx.stroke();
      }

      // Центральная двухъярусная каменная колонна-чаша строго в (0, 0)
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.27, 0, Math.PI * 2);
      ctx.fillStyle = '#b8b2a6';
      ctx.fill();
      ctx.strokeStyle = '#302d28';
      ctx.lineWidth = 0.07;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.13, 0, Math.PI * 2);
      ctx.fillStyle = '#dcd5c8';
      ctx.fill();
      ctx.strokeStyle = '#383530';
      ctx.lineWidth = 0.05;
      ctx.stroke();
      break;
    }

    case 'well': {
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = '#9c968b';
      ctx.fill();
      ctx.strokeStyle = '#262421';
      ctx.lineWidth = 0.1;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.72, 0, Math.PI * 2);
      ctx.fillStyle = '#368ea8';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.45, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(218, 248, 255, 0.5)';
      ctx.lineWidth = 0.06;
      ctx.stroke();

      if (false) {
      } else {
        ctx.strokeStyle = '#5c3c20';
        ctx.lineWidth = 0.17;
        ctx.beginPath();
        ctx.moveTo(-hw * 0.95, 0);
        ctx.lineTo(hw * 0.95, 0);
        ctx.stroke();
      }
      break;
    }

    case 'lamp': {
      // Широкое мягкое золотистое свечение уличного фонаря на брусчатку (как в TacticalMap!)
      const glowR = 3.4;
      const glow = ctx.createRadialGradient(0, 0, 0.06, 0, 0, glowR);
      glow.addColorStop(0, 'rgba(255, 232, 162, 0.56)');
      glow.addColorStop(0.28, 'rgba(252, 198, 102, 0.28)');
      glow.addColorStop(0.65, 'rgba(236, 162, 68, 0.10)');
      glow.addColorStop(1, 'rgba(236, 162, 68, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, glowR, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, 0.13, 0, Math.PI * 2);
      ctx.fillStyle = '#5c4b34';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 0.075, 0, Math.PI * 2);
      ctx.fillStyle = '#ffe29a';
      ctx.fill();
      break;
    }

    case 'hedge': {
      ctx.fillStyle = biome.bushDark;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, hh * 0.85);
      ctx.fill();
      ctx.fillStyle = biome.bushMid;
      ctx.beginPath();
      ctx.roundRect(-hw + 0.08, -hh + 0.06, w - 0.16, h * 0.72, hh * 0.65);
      ctx.fill();
      if (biome.isWinter) {
        ctx.fillStyle = biome.bushHighlight;
        ctx.beginPath();
        ctx.roundRect(-hw + 0.14, -hh + 0.08, w - 0.28, h * 0.45, hh * 0.5);
        ctx.fill();
      }
      ctx.strokeStyle = biome.treeOutline;
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, hh * 0.85);
      ctx.stroke();
      break;
    }

    case 'bush': {
      ctx.fillStyle = biome.bushDark;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * hw * 0.28, Math.sin(a) * hw * 0.28, hw * 0.58, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = biome.bushMid;
      ctx.beginPath();
      ctx.arc(-hw * 0.12, -hw * 0.12, hw * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = biome.bushHighlight;
      ctx.beginPath();
      ctx.arc(-hw * 0.22, -hw * 0.22, hw * (biome.isWinter ? 0.36 : 0.28), 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'tree': {
      const lobes = 7;
      const hashTone = Math.abs(Math.round(prop.pos.x * 7 + prop.pos.y * 13));
      ctx.fillStyle = biome.treeBase[hashTone % biome.treeBase.length];
      ctx.strokeStyle = biome.treeOutline;
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      for (let i = 0; i < lobes; i++) {
        const a = (i / lobes) * Math.PI * 2;
        const r = hw * (i % 2 === 0 ? 0.62 : 0.54);
        ctx.moveTo(Math.cos(a) * hw * 0.34 + r, Math.sin(a) * hw * 0.34);
        ctx.arc(Math.cos(a) * hw * 0.34, Math.sin(a) * hw * 0.34, r, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = biome.treeMid[hashTone % biome.treeMid.length];
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.5;
        ctx.beginPath();
        ctx.arc(
          Math.cos(a) * hw * 0.27 - hw * 0.11,
          Math.sin(a) * hw * 0.27 - hw * 0.11,
          hw * 0.42,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      if (biome.isWinter) {
        // Снежная шапка на хвойной кроне
        ctx.fillStyle = 'rgba(222, 234, 246, 0.84)';
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + 0.3;
          ctx.beginPath();
          ctx.arc(
            Math.cos(a) * hw * 0.18 - hw * 0.14,
            Math.sin(a) * hw * 0.18 - hw * 0.14,
            hw * 0.3,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }
        ctx.fillStyle = biome.treeHighlight;
        ctx.beginPath();
        ctx.arc(-hw * 0.22, -hw * 0.22, hw * 0.28, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = biome.treeMid[(hashTone + 1) % biome.treeMid.length];
        ctx.beginPath();
        ctx.arc(-hw * 0.18, -hw * 0.18, hw * 0.36, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = biome.treeHighlight;
        ctx.beginPath();
        ctx.arc(-hw * 0.25, -hw * 0.25, hw * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'bathtub': {
      // Деревянно-фарфоровая купель с благородной приглушённой водой (0 кислотной бирюзы!)
      ctx.fillStyle = '#755336';
      ctx.beginPath();
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(42, 28, 16, 0.5)';
      ctx.lineWidth = 0.055;
      ctx.stroke();

      const wg = ctx.createRadialGradient(-hw * 0.2, -hh * 0.2, 0.05, 0, 0, hw * 0.85);
      wg.addColorStop(0, '#a8c6cc');
      wg.addColorStop(0.65, '#6e96a0');
      wg.addColorStop(1, '#4b6e78');
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.ellipse(0, 0, hw * 0.80, hh * 0.74, 0, 0, Math.PI * 2);
      ctx.fill();

      // Лёгкий блик воды
      ctx.fillStyle = 'rgba(236, 244, 246, 0.36)';
      ctx.beginPath();
      ctx.ellipse(-hw * 0.22, -hh * 0.16, hw * 0.34, hh * 0.2, -0.2, 0, Math.PI * 2);
      ctx.fill();

      // Латунный кран и мягкое сложенное полотенце на бортике
      ctx.fillStyle = '#bfa05a';
      ctx.beginPath();
      ctx.arc(hw * 0.74, 0, 0.085, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e8dfd0';
      ctx.beginPath();
      ctx.roundRect(-hw * 0.94, -hh * 0.38, 0.24, hh * 0.76, 0.05);
      ctx.fill();
      break;
    }

    case 'outhouse': {
      // Деревянный уличный сортир во дворе бедняков (дощатая двускатная крыша + каменный порожек)
      ctx.fillStyle = '#9e978b';
      ctx.fillRect(-hw * 0.45, hh - 0.05, w * 0.45, 0.28);

      ctx.fillStyle = '#6e4d2d';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.fillStyle = '#855f38';
      ctx.fillRect(-hw, -hh, w, h * 0.5);

      ctx.strokeStyle = 'rgba(38, 22, 10, 0.48)';
      ctx.lineWidth = 0.05;
      for (let x = -hw + 0.22; x < hw; x += 0.24) {
        ctx.beginPath();
        ctx.moveTo(x, -hh);
        ctx.lineTo(x, hh);
        ctx.stroke();
      }
      // Конёк крыши
      ctx.strokeStyle = '#362110';
      ctx.lineWidth = 0.1;
      ctx.beginPath();
      ctx.moveTo(-hw, 0);
      ctx.lineTo(hw, 0);
      ctx.stroke();
      ctx.strokeStyle = '#1f1208';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'workbench': {
      // Столярный / ремесленный верстак с тисками, досками и инструментом
      ctx.fillStyle = '#8f6338';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);

      // Доска в работе
      ctx.fillStyle = '#c9a06a';
      ctx.fillRect(-hw * 0.72, -hh * 0.32, w * 0.52, h * 0.36);
      ctx.strokeStyle = '#523418';
      ctx.lineWidth = 0.04;
      ctx.strokeRect(-hw * 0.72, -hh * 0.32, w * 0.52, h * 0.36);

      // Металлические инструменты и тиски
      ctx.fillStyle = '#575e66';
      ctx.fillRect(hw * 0.2, -hh * 0.45, 0.34, 0.14);
      ctx.fillRect(hw * 0.45, hh * 0.12, 0.14, 0.36);
      ctx.fillStyle = '#363a40';
      ctx.fillRect(-hw - 0.1, hh * 0.2, 0.16, 0.28);
      break;
    }

    case 'chest': {
      // Окованный железом сундук с замком
      ctx.fillStyle = '#784c24';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#211307';
      ctx.lineWidth = 0.075;
      ctx.strokeRect(-hw, -hh, w, h);
      // Железные полосы и замочная скважина
      ctx.fillStyle = '#3d4147';
      ctx.fillRect(-hw * 0.65, -hh, 0.12, h);
      ctx.fillRect(hw * 0.53, -hh, 0.12, h);
      ctx.fillStyle = '#d4aa42';
      ctx.fillRect(-0.08, hh - 0.12, 0.16, 0.14);
      break;
    }

    case 'wardrobe': {
      // Резной платяной шкаф с филёнками
      ctx.fillStyle = '#5e3a1c';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.fillStyle = '#7d5029';
      ctx.fillRect(-hw + 0.08, -hh + 0.08, w - 0.16, h - 0.16);
      ctx.strokeStyle = '#211307';
      ctx.lineWidth = 0.075;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.beginPath();
      ctx.moveTo(0, -hh + 0.08);
      ctx.lineTo(0, hh - 0.08);
      ctx.stroke();
      break;
    }

    case 'crane': {
      // Портовый поворотный кран на каменном/деревянном основании со стрелой и грузом!
      ctx.fillStyle = '#857e72';
      ctx.strokeStyle = '#24221f';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.arc(-hw * 0.35, 0, hh * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Деревянный корпус лебёдки
      ctx.fillStyle = '#754e28';
      ctx.fillRect(-hw * 0.72, -hh * 0.32, w * 0.42, h * 0.64);
      ctx.strokeStyle = '#26170a';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw * 0.72, -hh * 0.32, w * 0.42, h * 0.64);

      // Длинная стрела крана (выступает к воде/пирсу)
      ctx.strokeStyle = '#5c3b1c';
      ctx.lineWidth = 0.24;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.35, 0);
      ctx.lineTo(hw * 0.92, 0);
      ctx.stroke();

      // Канат и подвешенный ящик на конце стрелы
      ctx.strokeStyle = '#cbb486';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.3, 0);
      ctx.lineTo(hw * 0.88, 0);
      ctx.stroke();

      ctx.fillStyle = '#a87c4a';
      ctx.strokeStyle = '#26170a';
      ctx.lineWidth = 0.06;
      ctx.fillRect(hw * 0.68, -0.34, 0.68, 0.68);
      ctx.strokeRect(hw * 0.68, -0.34, 0.68, 0.68);
      break;
    }

    case 'shipyard_hull': {
      // СТАПЕЛЬ ВЕРФИ: строящийся остов корабля (киль, шпангоуты, леса и рельсы спуска!)
      // Поперечные деревянные рельсы-клетки стапеля
      ctx.fillStyle = '#634426';
      ctx.strokeStyle = '#26170a';
      ctx.lineWidth = 0.06;
      for (let x = -hw * 0.9; x <= hw * 0.9; x += 0.95) {
        ctx.fillRect(x - 0.14, -hh * 0.95, 0.28, h * 0.95);
        ctx.strokeRect(x - 0.14, -hh * 0.95, 0.28, h * 0.95);
      }

      // Наружные деревянные строительные леса по бокам корпуса
      ctx.fillStyle = '#8f6940';
      ctx.fillRect(-hw * 0.72, -hh - 0.38, w * 0.72, 0.36);
      ctx.strokeRect(-hw * 0.72, -hh - 0.38, w * 0.72, 0.36);
      ctx.fillRect(-hw * 0.72, hh + 0.02, w * 0.72, 0.36);
      ctx.strokeRect(-hw * 0.72, hh + 0.02, w * 0.72, 0.36);

      // Контур недостроенного корпуса
      ctx.beginPath();
      ctx.moveTo(hw * 0.92, 0);
      ctx.quadraticCurveTo(hw * 0.4, hh * 0.85, -hw * 0.75, hh * 0.7);
      ctx.lineTo(-hw * 0.9, hh * 0.48);
      ctx.lineTo(-hw * 0.9, -hh * 0.48);
      ctx.lineTo(-hw * 0.75, -hh * 0.7);
      ctx.quadraticCurveTo(hw * 0.4, -hh * 0.85, hw * 0.92, 0);
      ctx.closePath();
      ctx.fillStyle = 'rgba(138, 96, 52, 0.32)';
      ctx.fill();
      ctx.strokeStyle = '#472c14';
      ctx.lineWidth = 0.16;
      ctx.stroke();

      // Продольный брус киля
      ctx.strokeStyle = '#5c3a1a';
      ctx.lineWidth = 0.24;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.88, 0);
      ctx.lineTo(hw * 0.88, 0);
      ctx.stroke();

      // Рёбра-шпангоуты строящегося судна
      ctx.strokeStyle = '#9e7042';
      ctx.lineWidth = 0.13;
      for (let x = -hw * 0.72; x <= hw * 0.65; x += 0.62) {
        const span = hh * (0.72 - Math.abs(x / hw) * 0.34);
        ctx.beginPath();
        ctx.moveTo(x, -span);
        ctx.lineTo(x, span);
        ctx.stroke();
      }
      break;
    }

    case 'timber_pile': {
      // Штабель корабельных брёвен, перетянутый верёвками
      const logs = 4;
      const lh = h / logs;
      for (let i = 0; i < logs; i++) {
        const y = -hh + i * lh;
        ctx.fillStyle = i % 2 === 0 ? '#855c34' : '#9c7044';
        ctx.fillRect(-hw, y + 0.02, w, lh - 0.04);
        ctx.strokeStyle = '#2d1c0d';
        ctx.lineWidth = 0.055;
        ctx.strokeRect(-hw, y + 0.02, w, lh - 0.04);
      }
      ctx.strokeStyle = '#d4c298';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.45, -hh);
      ctx.lineTo(-hw * 0.45, hh);
      ctx.moveTo(hw * 0.45, -hh);
      ctx.lineTo(hw * 0.45, hh);
      ctx.stroke();
      break;
    }

    case 'boulder': {
      ctx.fillStyle = '#928c80';
      ctx.strokeStyle = '#2b2824';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }

    // === 10 НОВЫХ УНИКАЛЬНЫХ ЗНАКОВЫХ ОБЪЕКТОВ (v59) ===
    case 'arcane_circle': {
      const r = Math.min(hw, hh);
      const glow = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, r * 1.05);
      glow.addColorStop(0, 'rgba(92, 232, 255, 0.48)');
      glow.addColorStop(0.6, 'rgba(72, 154, 240, 0.22)');
      glow.addColorStop(1, 'rgba(60, 90, 210, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.05, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#5ee8ff';
      ctx.lineWidth = 0.1;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#e5c158';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(130, 238, 255, 0.85)';
      ctx.lineWidth = 0.07;
      for (const offset of [0, Math.PI / 3]) {
        ctx.beginPath();
        for (let i = 0; i <= 3; i++) {
          const a = offset + (i * Math.PI * 2) / 3;
          const x = Math.cos(a) * r * 0.72;
          const y = Math.sin(a) * r * 0.72;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      ctx.fillStyle = '#ffe580';
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * r * 0.82, Math.sin(a) * r * 0.82, 0.13, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#9cf6ff';
      ctx.strokeStyle = '#256c8a';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.28);
      ctx.lineTo(r * 0.2, 0);
      ctx.lineTo(0, r * 0.28);
      ctx.lineTo(-r * 0.2, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'thermal_pool': {
      ctx.fillStyle = '#d9d4c7';
      ctx.strokeStyle = '#47433b';
      ctx.lineWidth = 0.12;
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);

      const pad = 0.32;
      ctx.fillStyle = '#53c8d4';
      ctx.fillRect(-hw + pad, -hh + pad, w - pad * 2, h - pad * 2);
      const pad2 = 0.62;
      ctx.fillStyle = '#2694ab';
      ctx.fillRect(-hw + pad2, -hh + pad2, w - pad2 * 2, h - pad2 * 2);
      const pad3 = 0.96;
      ctx.fillStyle = '#1b738a';
      ctx.fillRect(-hw + pad3, -hh + pad3, Math.max(0.4, w - pad3 * 2), Math.max(0.4, h - pad3 * 2));

      ctx.strokeStyle = 'rgba(220, 252, 255, 0.55)';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.45, -hh * 0.22);
      ctx.quadraticCurveTo(0, -hh * 0.34, hw * 0.42, -hh * 0.18);
      ctx.moveTo(-hw * 0.35, hh * 0.25);
      ctx.quadraticCurveTo(0.1, hh * 0.15, hw * 0.38, hh * 0.28);
      ctx.stroke();
      break;
    }

    case 'roulette_table': {
      ctx.fillStyle = '#4f2814';
      ctx.strokeStyle = '#1f0e06';
      ctx.lineWidth = 0.09;
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);

      ctx.fillStyle = '#1e6e42';
      ctx.fillRect(-hw + 0.16, -hh + 0.16, w - 0.32, h - 0.32);

      const wheelR = Math.min(hw * 0.42, hh * 0.68);
      ctx.fillStyle = '#c99c38';
      ctx.strokeStyle = '#33200a';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.arc(-hw * 0.35, 0, wheelR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#8f1f24';
      ctx.beginPath();
      ctx.arc(-hw * 0.35, 0, wheelR * 0.68, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e8c766';
      ctx.beginPath();
      ctx.arc(-hw * 0.35, 0, wheelR * 0.24, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(235, 212, 130, 0.72)';
      ctx.lineWidth = 0.05;
      ctx.strokeRect(0, -hh * 0.56, hw * 0.76, hh * 1.12);
      ctx.fillStyle = '#e6c24a';
      ctx.beginPath();
      ctx.arc(hw * 0.35, -hh * 0.2, 0.12, 0, Math.PI * 2);
      ctx.arc(hw * 0.52, hh * 0.22, 0.12, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'gaming_table': {
      ctx.fillStyle = '#522c18';
      ctx.strokeStyle = '#1f0f08';
      ctx.lineWidth = 0.08;
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.fillStyle = '#1d6b41';
      ctx.fillRect(-hw + 0.14, -hh + 0.14, w - 0.28, h - 0.28);
      ctx.fillStyle = '#f2ead8';
      ctx.fillRect(-0.28, -0.18, 0.2, 0.28);
      ctx.fillRect(0.08, -0.1, 0.2, 0.28);
      ctx.fillStyle = '#ebc84e';
      ctx.beginPath();
      ctx.arc(-0.42, 0.18, 0.1, 0, Math.PI * 2);
      ctx.arc(0.45, -0.16, 0.1, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'gold_pile': {
      const gGlow = ctx.createRadialGradient(0, 0, 0.1, 0, 0, Math.max(hw, hh) * 1.1);
      gGlow.addColorStop(0, 'rgba(255, 224, 96, 0.55)');
      gGlow.addColorStop(1, 'rgba(255, 190, 40, 0)');
      ctx.fillStyle = gGlow;
      ctx.beginPath();
      ctx.ellipse(0, 0, hw * 1.1, hh * 1.1, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#d4a124';
      ctx.strokeStyle = '#5c3f08';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.ellipse(0, 0, hw * 0.9, hh * 0.85, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffe066';
      ctx.strokeStyle = '#855c0c';
      ctx.lineWidth = 0.05;
      for (const [bx, by] of [[-0.35, -0.2], [0.15, -0.25], [-0.15, 0.18], [0.3, 0.16]]) {
        ctx.fillRect(bx * hw, by * hh, 0.46, 0.24);
        ctx.strokeRect(bx * hw, by * hh, 0.46, 0.24);
      }
      ctx.fillStyle = '#e63946';
      ctx.beginPath();
      ctx.arc(-hw * 0.2, hh * 0.05, 0.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#48cae4';
      ctx.beginPath();
      ctx.arc(hw * 0.25, -hh * 0.08, 0.09, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'quest_board': {
      ctx.fillStyle = '#5c381c';
      ctx.strokeStyle = '#241408';
      ctx.lineWidth = 0.09;
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.fillStyle = '#825632';
      ctx.fillRect(-hw + 0.12, -hh + 0.1, w - 0.24, h - 0.2);

      const cols = Math.max(3, Math.floor(w / 0.52));
      for (let i = 0; i < cols; i++) {
        const px = -hw + 0.24 + (i * (w - 0.48)) / Math.max(1, cols - 1);
        ctx.fillStyle = i % 2 === 0 ? '#f0e4c8' : '#e6d6b0';
        ctx.fillRect(px - 0.16, -hh * 0.52, 0.32, hh * 1.04);
        ctx.fillStyle = '#b82828';
        ctx.beginPath();
        ctx.arc(px, -hh * 0.32, 0.06, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'training_dummy': {
      ctx.fillStyle = '#634124';
      ctx.strokeStyle = '#24150a';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = '#784e2a';
      ctx.lineWidth = 0.18;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.95, 0);
      ctx.lineTo(hw * 0.95, 0);
      ctx.stroke();

      ctx.fillStyle = '#cfa85b';
      ctx.strokeStyle = '#3b2b12';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.46, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'cauldron': {
      // Чугунный котёл с деликатным дымящимся зельем (без радиоактивного кислотного круга!)
      const cGlow = ctx.createRadialGradient(0, 0, 0.06, 0, 0, hw * 1.45);
      cGlow.addColorStop(0, 'rgba(118, 196, 152, 0.26)');
      cGlow.addColorStop(1, 'rgba(60, 130, 95, 0)');
      ctx.fillStyle = cGlow;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 1.45, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#36383d';
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.86, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(20, 22, 26, 0.65)';
      ctx.lineWidth = 0.06;
      ctx.stroke();

      const bg = ctx.createRadialGradient(-hw * 0.15, -hw * 0.15, 0.04, 0, 0, hw * 0.62);
      bg.addColorStop(0, '#88c49c');
      bg.addColorStop(1, '#396850');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.62, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'stage_curtain': {
      ctx.fillStyle = '#5c3820';
      ctx.strokeStyle = '#24140a';
      ctx.lineWidth = 0.1;
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);

      ctx.fillStyle = '#9e1f2d';
      ctx.fillRect(-hw, -hh, w * 0.22, h);
      ctx.fillRect(hw - w * 0.22, -hh, w * 0.22, h);
      ctx.fillStyle = '#b82737';
      ctx.fillRect(-hw, -hh, w, h * 0.22);

      ctx.fillStyle = '#ffdf78';
      const lights = Math.max(4, Math.floor(w / 1.1));
      for (let i = 0; i < lights; i++) {
        const lx = -hw + 0.5 + (i * (w - 1.0)) / Math.max(1, lights - 1);
        ctx.beginPath();
        ctx.arc(lx, hh - 0.2, 0.12, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'negotiation_table': {
      // Большой стол переговоров со стульями по периметру, свитками, чернильницей и картами!
      ctx.fillStyle = '#4c2c16';
      ctx.strokeStyle = '#1e1108';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.22);
      ctx.fill();
      ctx.stroke();

      // Внутренняя бархатная или резная столешница
      ctx.fillStyle = '#6e4222';
      ctx.beginPath();
      ctx.roundRect(-hw + 0.14, -hh + 0.14, w - 0.28, h - 0.28, 0.14);
      ctx.fill();

      // Стулья по длинным сторонам и во главе стола
      const chairs = Math.max(2, Math.floor(w / 0.72));
      ctx.fillStyle = '#7c4c26';
      ctx.strokeStyle = '#24140a';
      ctx.lineWidth = 0.05;
      for (let i = 0; i < chairs; i++) {
        const cx = -hw + ((i + 0.5) / chairs) * w;
        ctx.beginPath();
        ctx.roundRect(cx - 0.2, -hh - 0.28, 0.4, 0.22, 0.06);
        ctx.roundRect(cx - 0.2, hh + 0.06, 0.4, 0.22, 0.06);
        ctx.fill();
        ctx.stroke();
      }
      // Главные кресла во главе стола
      ctx.fillStyle = '#8e2d2d';
      ctx.beginPath();
      ctx.roundRect(-hw - 0.3, -0.24, 0.24, 0.48, 0.07);
      ctx.roundRect(hw + 0.06, -0.24, 0.24, 0.48, 0.07);
      ctx.fill();
      ctx.stroke();

      // Свитки / документы / карта на столе
      ctx.fillStyle = '#ece0c0';
      ctx.fillRect(-0.34, -0.2, 0.52, 0.36);
      ctx.fillRect(0.28, -0.14, 0.32, 0.24);
      ctx.strokeStyle = 'rgba(92, 62, 34, 0.55)';
      ctx.lineWidth = 0.04;
      ctx.strokeRect(-0.34, -0.2, 0.52, 0.36);
      // Подсвечник в центре
      ctx.fillStyle = '#f7d56b';
      ctx.beginPath();
      ctx.arc(0, 0, 0.12, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'map_table': {
      ctx.fillStyle = '#5c391c';
      ctx.strokeStyle = '#201309';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.14);
      ctx.fill();
      ctx.stroke();
      // Большой развёрнутый пергамент-карта с красными/синими отметками
      ctx.fillStyle = '#e5d4ad';
      ctx.fillRect(-hw + 0.16, -hh + 0.14, w - 0.32, h - 0.28);
      ctx.strokeStyle = '#785a38';
      ctx.lineWidth = 0.04;
      ctx.strokeRect(-hw + 0.16, -hh + 0.14, w - 0.32, h - 0.28);
      ctx.strokeStyle = 'rgba(46, 98, 134, 0.55)';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.moveTo(-hw + 0.24, 0.08);
      ctx.quadraticCurveTo(0, -0.22, hw - 0.24, 0.14);
      ctx.stroke();
      // Тактические фишки на карте
      ctx.fillStyle = '#b52b2b';
      ctx.beginPath();
      ctx.arc(-0.25, -0.06, 0.09, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2b5db5';
      ctx.beginPath();
      ctx.arc(0.3, 0.08, 0.09, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'desk': {
      ctx.fillStyle = '#663f1e';
      ctx.strokeStyle = '#221308';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.1);
      ctx.fill();
      ctx.stroke();
      // Бумаги, книга, чернильница
      ctx.fillStyle = '#efe4c8';
      ctx.fillRect(-0.34, -0.18, 0.36, 0.34);
      ctx.fillStyle = '#8b2626';
      ctx.fillRect(0.14, -0.2, 0.26, 0.34);
      ctx.fillStyle = '#1b1d24';
      ctx.beginPath();
      ctx.arc(0.48, -0.12, 0.07, 0, Math.PI * 2);
      ctx.fill();
      // Кресло за письменным столом
      ctx.fillStyle = '#784824';
      ctx.beginPath();
      ctx.roundRect(-0.24, hh + 0.08, 0.48, 0.26, 0.08);
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'sofa': {
      const col = prop.color ?? '#6c2b32';
      ctx.fillStyle = '#3b2212';
      ctx.strokeStyle = '#1c1008';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.16);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.roundRect(-hw + 0.1, -hh + 0.12, w - 0.2, h - 0.2, 0.12);
      ctx.fill();
      // Подушки
      ctx.strokeStyle = 'rgba(20, 10, 10, 0.35)';
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.moveTo(0, -hh + 0.12);
      ctx.lineTo(0, hh - 0.08);
      ctx.stroke();
      break;
    }

    case 'display_case': {
      ctx.fillStyle = '#5a3a1e';
      ctx.strokeStyle = '#201308';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.08);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(176, 224, 240, 0.55)';
      ctx.fillRect(-hw + 0.1, -hh + 0.1, w - 0.2, h - 0.2);
      ctx.fillStyle = '#e8c44a';
      ctx.beginPath();
      ctx.arc(-hw * 0.35, 0, 0.11, 0, Math.PI * 2);
      ctx.arc(hw * 0.3, 0, 0.11, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'chandelier': {
      // Кованая люстра с тёплым сиянием свечей
      const r = hw;
      const glow = ctx.createRadialGradient(0, 0, 0.08, 0, 0, r * 2.2);
      glow.addColorStop(0, 'rgba(255, 220, 128, 0.28)');
      glow.addColorStop(1, 'rgba(255, 190, 80, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, r * 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#b6913c';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.65, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const cx = Math.cos(a) * r * 0.65;
        const cy = Math.sin(a) * r * 0.65;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.fillStyle = '#fff1b8';
        ctx.beginPath();
        ctx.arc(cx, cy, 0.1, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'candelabra': {
      const glow = ctx.createRadialGradient(0, 0, 0.04, 0, 0, hw * 3.4);
      glow.addColorStop(0, 'rgba(255, 212, 118, 0.38)');
      glow.addColorStop(1, 'rgba(255, 180, 64, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 3.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#c49b3e';
      ctx.strokeStyle = '#382a10';
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff5cc';
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.3, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'banner': {
      ctx.fillStyle = prop.color ?? '#8b2626';
      ctx.strokeStyle = '#d8b24c';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.06);
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'wine_rack': {
      ctx.fillStyle = '#4e3018';
      ctx.strokeStyle = '#1e1107';
      ctx.lineWidth = 0.07;
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.fillStyle = '#754624';
      const cnt = Math.max(2, Math.floor(w / 0.45));
      for (let i = 0; i < cnt; i++) {
        const bx = -hw + ((i + 0.5) / cnt) * w;
        ctx.beginPath();
        ctx.ellipse(bx, 0, 0.16, hh * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      break;
    }

    case 'safe_vault': {
      ctx.fillStyle = '#3f454e';
      ctx.strokeStyle = '#14171c';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.1);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#d2ac47';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.arc(0, 0, Math.min(hw, hh) * 0.55, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'spiral_stairs': {
      const r = Math.min(hw, hh);
      ctx.fillStyle = '#a49d90';
      ctx.strokeStyle = '#241e18';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (let i = 0; i < 12; i++) {
        const a0 = (i / 12) * Math.PI * 2;
        const a1 = ((i + 1) / 12) * Math.PI * 2;
        const sh = Math.round((i / 12) * 32) - 16;
        ctx.fillStyle = `rgb(${156 + sh}, ${150 + sh}, ${140 + sh})`;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r - 0.04, a0, a1);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(38, 32, 26, 0.55)';
        ctx.lineWidth = 0.05;
        ctx.stroke();
      }
      ctx.fillStyle = '#6c655a';
      ctx.strokeStyle = '#1f1a15';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'straight_stairs': {
      ctx.fillStyle = '#7e5630';
      ctx.strokeStyle = '#24160a';
      ctx.lineWidth = 0.07;
      ctx.fillRect(-hw, -hh, w, h);
      const steps = 7;
      const sw = w / steps;
      for (let s = 0; s < steps; s++) {
        const sh = s * 5;
        ctx.fillStyle = `rgb(${116 + sh}, ${80 + sh}, ${46 + sh})`;
        ctx.fillRect(-hw + s * sw, -hh + 0.05, sw - 0.03, h - 0.1);
      }
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'potted_plant': {
      // Керамический горшок с живыми декоративными листьями (уют TacticalMap!)
      const r = Math.min(hw, hh);
      ctx.fillStyle = '#8c5a3c';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4a3524';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.56, 0, Math.PI * 2);
      ctx.fill();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.3;
        ctx.fillStyle = i % 2 === 0 ? '#4d7c3f' : '#6b9c52';
        ctx.beginPath();
        ctx.ellipse(Math.cos(a) * r * 0.46, Math.sin(a) * r * 0.46, r * 0.42, r * 0.2, a, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#92be6e';
      ctx.beginPath();
      ctx.arc(-r * 0.1, -r * 0.1, r * 0.22, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'nightstand': {
      // Прикроватная тумбочка со свечой и книгой
      ctx.fillStyle = '#7c5532';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.06);
      ctx.fill();
      ctx.strokeStyle = 'rgba(38, 24, 12, 0.45)';
      ctx.lineWidth = 0.04;
      ctx.stroke();
      // Книжка + свечка
      ctx.fillStyle = '#7a3e38';
      ctx.fillRect(-hw * 0.6, -hh * 0.45, w * 0.44, h * 0.56);
      ctx.fillStyle = '#fff0bc';
      ctx.beginPath();
      ctx.arc(hw * 0.35, -hh * 0.1, 0.075, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'prison_bars': {
      ctx.fillStyle = '#2a2e35';
      ctx.fillRect(-hw, -hh * 0.55, w, h * 0.55);
      ctx.fillStyle = '#525964';
      const bars = Math.max(4, Math.floor(w / 0.45));
      for (let i = 0; i < bars; i++) {
        const bx = -hw + (i * w) / Math.max(1, bars - 1);
        ctx.beginPath();
        ctx.arc(bx, 0, 0.11, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
  }
}

export function drawProp(
  ctx: CanvasRenderingContext2D,
  prop: PropItem,
  shadowAlpha: number,
  biome?: BiomePalette,
  textures?: TexturePack
): void {
  const sp = textures?.propSprites;
  const hash = Math.abs(Math.round(prop.pos.x * 17.3 + prop.pos.y * 31.7));

  // Живописные растровые кроны деревьев, кустов и живых изгородей (0 зелёных "сосисок"!)
  if (textures && prop.kind === 'tree' && textures.treeSprites.length > 0) {
    const sprite = textures.treeSprites[hash % textures.treeSprites.length];
    const sz = Math.max(prop.w, prop.h) * 1.18;
    const rot = prop.angle + ((hash % 360) * Math.PI) / 180;
    ctx.save();
    ctx.translate(prop.pos.x, prop.pos.y);
    if (shadowAlpha > 0.02) {
      ctx.fillStyle = `rgba(18, 22, 36, ${(0.28 * shadowAlpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(sz * 0.14, sz * 0.17, sz * 0.42, sz * 0.40, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.rotate(rot);
    ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
    ctx.restore();
    return;
  }

  if (textures && prop.kind === 'bush' && textures.bushSprites.length > 0) {
    const sprite = textures.bushSprites[hash % textures.bushSprites.length];
    const sz = Math.max(prop.w, prop.h) * 1.24;
    const rot = prop.angle + ((hash % 360) * Math.PI) / 180;
    ctx.save();
    ctx.translate(prop.pos.x, prop.pos.y);
    if (shadowAlpha > 0.02) {
      ctx.fillStyle = `rgba(18, 22, 36, ${(0.24 * shadowAlpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(sz * 0.1, sz * 0.12, sz * 0.40, sz * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.rotate(rot);
    ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
    ctx.restore();
    return;
  }

  if (textures && prop.kind === 'hedge' && textures.hedgeSprite) {
    ctx.save();
    ctx.translate(prop.pos.x, prop.pos.y);
    ctx.rotate(prop.angle);
    const dw = prop.w * 1.14;
    const dh = Math.max(prop.h * 1.35, 0.92);
    ctx.drawImage(textures.hedgeSprite, -dw * 0.5, -dh * 0.5, dw, dh);
    ctx.restore();
    return;
  }

  // Уличные фонари и интерьерные канделябры — кованые спрайты + мягкое золотистое свечение (0 белых точек-мишеней!)
  if (sp && prop.kind === 'lamp' && sp.lamp_post) {
    ctx.save();
    ctx.translate(prop.pos.x, prop.pos.y);
    const glowR = 3.4;
    const glow = ctx.createRadialGradient(0, 0, 0.06, 0, 0, glowR);
    glow.addColorStop(0, 'rgba(255, 226, 150, 0.36)');
    glow.addColorStop(0.35, 'rgba(248, 192, 96, 0.16)');
    glow.addColorStop(0.72, 'rgba(232, 158, 64, 0.05)');
    glow.addColorStop(1, 'rgba(232, 158, 64, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fill();
    const lsz = 0.96;
    ctx.drawImage(sp.lamp_post, -lsz * 0.5, -lsz * 0.5, lsz, lsz);
    ctx.restore();
    return;
  }

  if (sp && prop.kind === 'candelabra' && sp.candelabra) {
    ctx.save();
    ctx.translate(prop.pos.x, prop.pos.y);
    const glowR = 1.85;
    const glow = ctx.createRadialGradient(0, 0, 0.05, 0, 0, glowR);
    glow.addColorStop(0, 'rgba(255, 218, 132, 0.32)');
    glow.addColorStop(0.5, 'rgba(245, 174, 72, 0.11)');
    glow.addColorStop(1, 'rgba(245, 174, 72, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fill();
    const csz = Math.max(0.46, Math.max(prop.w, prop.h) * 1.05);
    ctx.drawImage(sp.candelabra, -csz * 0.5, -csz * 0.5, csz, csz);
    ctx.restore();
    return;
  }

  // Все остальные растровые RGBA-спрайты мебели и декора (точные габариты, 0 раздутия и наслоения!)
  if (sp) {
    let spr: HTMLImageElement | null = null;
    let padW = 1.08;
    let padH = 1.08;
    let extraGlowR = 0;

    switch (prop.kind) {
      case 'bed':
        spr =
          prop.variant === 'slum'
            ? (sp.bed_slum ?? sp.bed_green ?? null)
            : prop.variant === 'hospital'
              ? (sp.bed_hospital ?? sp.bed_blue ?? null)
              : prop.variant === 'canopy' || prop.variant === 'noble'
                ? (sp.bed_canopy ?? sp.bed_red ?? null)
                : ([sp.bed_red, sp.bed_blue, sp.bed_green][hash % 3] ?? null);
        padW = prop.variant === 'canopy' || prop.variant === 'noble' ? 1.14 : 1.08;
        padH = prop.variant === 'canopy' || prop.variant === 'noble' ? 1.14 : 1.08;
        break;
      case 'surgical_table':
        spr = sp.surgical_table ?? sp.prep_table ?? null;
        padW = 1.12; padH = 1.16;
        break;
      case 'rug': {
        // Длинные ковровые дорожки (в нефе церкви и др.) рисуем бесшовным орнаментом без искажений!
        const ratio = Math.max(prop.w, prop.h) / Math.max(0.2, Math.min(prop.w, prop.h));
        if (ratio > 2.05) {
          ctx.save();
          ctx.translate(prop.pos.x, prop.pos.y);
          ctx.rotate(prop.angle);
          const rw = prop.w;
          const rh = prop.h;
          const hw = rw * 0.5;
          const hh = rh * 0.5;
          const col = prop.color ?? '#7c2b34';
          ctx.fillStyle = 'rgba(18, 14, 10, 0.16)';
          ctx.fillRect(-hw + 0.05, -hh + 0.06, rw, rh);
          ctx.fillStyle = col;
          ctx.fillRect(-hw, -hh, rw, rh);
          ctx.strokeStyle = 'rgba(226, 194, 128, 0.78)';
          ctx.lineWidth = 0.07;
          ctx.strokeRect(-hw + 0.12, -hh + 0.12, rw - 0.24, rh - 0.24);
          ctx.strokeStyle = 'rgba(226, 194, 128, 0.36)';
          ctx.lineWidth = 0.04;
          ctx.strokeRect(-hw + 0.24, -hh + 0.24, rw - 0.48, rh - 0.48);
          const longIsW = rw >= rh;
          const longLen = Math.max(rw, rh);
          const shortLen = Math.min(rw, rh);
          const step = Math.max(1.2, shortLen * 1.15);
          const count = Math.max(2, Math.floor((longLen - 0.7) / step));
          ctx.fillStyle = 'rgba(226, 194, 128, 0.22)';
          ctx.strokeStyle = 'rgba(232, 204, 142, 0.45)';
          ctx.lineWidth = 0.04;
          for (let i = 0; i < count; i++) {
            const off = -longLen * 0.5 + ((i + 0.5) / count) * longLen;
            const dR = shortLen * 0.26;
            ctx.beginPath();
            if (longIsW) {
              ctx.moveTo(off, -dR);
              ctx.lineTo(off + dR * 1.15, 0);
              ctx.lineTo(off, dR);
              ctx.lineTo(off - dR * 1.15, 0);
            } else {
              ctx.moveTo(0, off - dR * 1.15);
              ctx.lineTo(dR, off);
              ctx.lineTo(0, off + dR * 1.15);
              ctx.lineTo(-dR, off);
            }
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
          ctx.strokeStyle = 'rgba(224, 206, 174, 0.55)';
          ctx.lineWidth = 0.04;
          if (longIsW) {
            for (let y = -hh + 0.1; y <= hh - 0.1; y += 0.15) {
              ctx.beginPath();
              ctx.moveTo(-hw - 0.1, y); ctx.lineTo(-hw, y);
              ctx.moveTo(hw, y); ctx.lineTo(hw + 0.1, y);
              ctx.stroke();
            }
          } else {
            for (let x = -hw + 0.1; x <= hw - 0.1; x += 0.15) {
              ctx.beginPath();
              ctx.moveTo(x, -hh - 0.1); ctx.lineTo(x, -hh);
              ctx.moveTo(x, hh); ctx.lineTo(x, hh + 0.1);
              ctx.stroke();
            }
          }
          ctx.restore();
          return;
        }
        spr = [sp.rug_red, sp.rug_blue, sp.rug_green][hash % 3] ?? null;
        padW = 1.04; padH = 1.04;
        break;
      }
      case 'table':
        spr =
          prop.variant === 'poor'
            ? sp.table_poor ?? sp.table_common ?? null
            : prop.variant === 'noble'
              ? sp.table_noble ?? sp.table_feast ?? null
              : sp.table_common ?? sp.table_feast ?? null;
        padW = 1.14; padH = 1.28;
        break;
      case 'feast_table':
        spr = sp.table_noble ?? sp.table_feast ?? null;
        padW = 1.16; padH = 1.30;
        break;
      case 'negotiation_table':
        spr = sp.table_negotiation ?? sp.table_feast ?? null;
        padW = 1.16; padH = 1.28;
        break;
      case 'round_table':
        spr = sp.table_round ?? null;
        padW = 1.22; padH = 1.22;
        break;
      case 'desk':
        spr = sp.desk ?? null;
        padW = 1.12; padH = 1.22;
        break;
      case 'bookshelf':
        spr = sp.bookshelf ?? null;
        padW = 1.06; padH = 1.14;
        break;
      case 'hearth':
        spr = sp.hearth ?? null;
        padW = 1.10; padH = 1.14;
        extraGlowR = Math.max(prop.w, prop.h) * 2.15;
        break;
      case 'bathtub':
        spr = sp.bathtub ?? null;
        padW = 1.10; padH = 1.10;
        break;
      case 'barrel':
        spr = sp.barrel ?? null;
        padW = 1.08; padH = 1.08;
        break;
      case 'crate':
        spr = sp.crate ?? null;
        padW = 1.08; padH = 1.08;
        break;
      case 'chest':
        spr = prop.variant === 'iron' ? (sp.chest_iron ?? sp.chest ?? null) : (sp.chest ?? null);
        padW = 1.10; padH = 1.14;
        break;
      case 'bench':
        spr = sp.bench ?? null;
        padW = 1.08; padH = 1.18;
        break;
      case 'pew':
        spr = sp.pew ?? sp.bench ?? null;
        padW = 1.08; padH = 1.20;
        break;
      case 'sofa':
        spr = sp.sofa ?? null;
        padW = 1.08; padH = 1.12;
        break;
      case 'well':
        spr = sp.well ?? null;
        padW = 1.12; padH = 1.12;
        break;
      case 'fountain':
        spr = sp.fountain ?? null;
        padW = 1.18; padH = 1.18;
        break;
      case 'cart':
        // Чередуем крытые купеческие фургоны TacticalMap и открытые грузовые телеги!
        spr = hash % 2 === 0 ? (sp.wagon_covered ?? sp.cart ?? null) : (sp.cart ?? null);
        padW = 1.18; padH = 1.18;
        break;
      case 'handcart':
        spr = sp.cart ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'water_trough':
        spr = sp.water_trough ?? null;
        padW = 1.12; padH = 1.14;
        break;
      case 'hay':
        spr = sp.hay ?? null;
        padW = 1.18; padH = 1.18;
        break;
      case 'hitching_post':
        spr = sp.hitching_post ?? null;
        padW = 1.12; padH = 1.40;
        break;
      case 'counter':
        spr = sp.counter ?? null;
        padW = 1.08; padH = 1.28;
        break;
      case 'gold_pile':
        spr = sp.gold_pile ?? null;
        padW = 1.12; padH = 1.12;
        break;
      case 'wine_rack':
        spr = sp.wine_rack ?? null;
        padW = 1.08; padH = 1.14;
        break;
      case 'weapon_rack':
        spr = sp.weapon_rack ?? null;
        padW = 1.08; padH = 1.16;
        break;
      case 'workbench':
        spr = sp.workbench ?? null;
        padW = 1.10; padH = 1.14;
        break;
      case 'prep_table':
        spr = sp.prep_table ?? null;
        padW = 1.10; padH = 1.14;
        break;
      case 'wardrobe':
        spr = sp.wardrobe ?? null;
        padW = 1.08; padH = 1.14;
        break;
      case 'outhouse':
        spr = sp.outhouse ?? null;
        padW = 1.12; padH = 1.14;
        break;
      case 'stall':
        spr = [sp.stall_red, sp.stall_blue, sp.stall_green][hash % 3] ?? null;
        padW = 1.12; padH = 1.14;
        break;
      case 'throne':
        spr = sp.throne ?? null;
        padW = 1.12; padH = 1.12;
        break;
      case 'altar':
        spr = sp.altar ?? null;
        padW = 1.10; padH = 1.14;
        break;
      case 'anvil':
        spr = sp.anvil ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'coal_pile':
        spr = sp.coal_pile ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'statue':
        spr = sp.statue ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'boulder':
        spr = sp.boulder ?? null;
        padW = 1.16; padH = 1.16;
        break;
      case 'flowerbed':
        spr = sp.flowerbed ?? null;
        padW = 1.10; padH = 1.14;
        break;
      case 'map_table':
        spr = sp.map_table ?? null;
        padW = 1.12; padH = 1.16;
        break;
      case 'stage_curtain':
        spr = sp.stage_curtain ?? null;
        padW = 1.06; padH = 1.08;
        break;
      case 'crane':
        spr = sp.crane ?? null;
        padW = 1.48; padH = 1.48;
        break;
      case 'safe_vault':
        spr = sp.safe_vault ?? null;
        padW = 1.12; padH = 1.16;
        break;
      case 'arcane_circle':
        spr = sp.arcane_circle ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'thermal_pool':
        spr = sp.thermal_pool ?? null;
        padW = 1.10; padH = 1.10;
        break;
      case 'potted_plant':
        spr = sp.potted_plant ?? null;
        padW = 1.16; padH = 1.16;
        break;
      case 'cauldron':
        spr = sp.cauldron ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'carpenter_bench':
        spr = sp.carpenter_bench ?? sp.workbench ?? null;
        padW = 1.12; padH = 1.18;
        break;
      case 'shop_counter':
        spr = sp.shop_counter ?? sp.counter ?? null;
        padW = 1.08; padH = 1.18;
        break;
      case 'display_case':
        spr = sp.display_case ?? null;
        padW = 1.10; padH = 1.14;
        break;
      case 'filing_cabinet':
        spr = sp.filing_cabinet ?? sp.bookshelf ?? null;
        padW = 1.08; padH = 1.16;
        break;
      case 'cast_iron_stove':
        spr = sp.cast_iron_stove ?? sp.hearth ?? null;
        padW = 1.16; padH = 1.16;
        extraGlowR = Math.max(prop.w, prop.h) * 1.65;
        break;
      case 'tiled_stove':
        spr = sp.tiled_stove ?? sp.hearth ?? null;
        padW = 1.12; padH = 1.12;
        extraGlowR = Math.max(prop.w, prop.h) * 1.45;
        break;
      case 'chandelier':
        spr = prop.variant === 'wheel' ? (sp.chandelier_wheel ?? sp.chandelier_crystal ?? null) : (sp.chandelier_crystal ?? sp.chandelier_wheel ?? null);
        padW = 1.25; padH = 1.25;
        extraGlowR = Math.max(prop.w, prop.h) * 2.4;
        break;
      case 'gaming_table':
        spr = sp.gaming_table ?? null;
        padW = 1.12; padH = 1.12;
        break;
      case 'roulette_table':
        spr = sp.roulette ?? sp.gaming_table ?? null;
        padW = 1.12; padH = 1.14;
        break;
      case 'washstand':
        spr = sp.washstand ?? null;
        padW = 1.14; padH = 1.18;
        break;
      case 'folding_screen':
        spr = sp.folding_screen ?? null;
        padW = 1.08; padH = 1.38;
        break;
      case 'clock':
        spr = sp.clock ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'alembic':
        spr = sp.alembic ?? null;
        padW = 1.14; padH = 1.18;
        break;
      case 'telescope':
        spr = sp.telescope ?? null;
        padW = 1.22; padH = 1.22;
        break;
      case 'globe':
        spr = sp.globe ?? null;
        padW = 1.16; padH = 1.16;
        break;
      case 'confessional':
        spr = sp.confessional ?? null;
        padW = 1.12; padH = 1.16;
        break;
      case 'lectern':
        spr = sp.lectern ?? null;
        padW = 1.16; padH = 1.16;
        break;
      case 'scaffold':
        spr = sp.scaffold ?? null;
        padW = 1.12; padH = 1.12;
        break;
      case 'herald_podium':
        spr = sp.herald_podium ?? null;
        padW = 1.12; padH = 1.12;
        break;
      case 'toilet':
        spr = sp.toilet ?? null;
        padW = 1.14; padH = 1.14;
        break;
      case 'public_latrine':
        spr = sp.public_latrine ?? null;
        padW = 1.12; padH = 1.16;
        break;
    }

    if (spr) {
      ctx.save();
      ctx.translate(prop.pos.x, prop.pos.y);
      ctx.rotate(prop.angle);
      if (extraGlowR > 0) {
        const halo = ctx.createRadialGradient(0, 0, 0.1, 0, 0, extraGlowR);
        halo.addColorStop(0, 'rgba(255, 212, 132, 0.34)');
        halo.addColorStop(0.45, 'rgba(242, 162, 74, 0.13)');
        halo.addColorStop(1, 'rgba(220, 120, 42, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 0, extraGlowR, 0, Math.PI * 2);
        ctx.fill();
      }
      if (prop.kind === 'arcane_circle') {
        // Яркое фиолетово-аметистовое свечение арканной печати в Башне Магов!
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        const pr = Math.max(prop.w, prop.h) * 0.92;
        const pGlow = ctx.createRadialGradient(0, 0, pr * 0.08, 0, 0, pr);
        pGlow.addColorStop(0, 'rgba(232, 148, 255, 0.72)');
        pGlow.addColorStop(0.45, 'rgba(168, 68, 252, 0.42)');
        pGlow.addColorStop(0.78, 'rgba(122, 36, 224, 0.16)');
        pGlow.addColorStop(1, 'rgba(98, 24, 196, 0)');
        ctx.fillStyle = pGlow;
        ctx.beginPath();
        ctx.arc(0, 0, pr, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      let dw = prop.w * padW;
      let dh = prop.h * padH;
      // Защита от сплющивания и растягивания спрайтов мебели!
      if (spr.naturalWidth > 0 && spr.naturalHeight > 0 && prop.kind !== 'rug' && prop.kind !== 'counter' && prop.kind !== 'pew' && prop.kind !== 'bench' && prop.kind !== 'stage_curtain' && prop.kind !== 'shop_counter' && prop.kind !== 'folding_screen' && prop.kind !== 'public_latrine') {
        const natRatio = spr.naturalWidth / spr.naturalHeight;
        const curRatio = dw / Math.max(0.05, dh);
        if (curRatio > natRatio * 1.38) {
          dw = dh * natRatio * 1.25;
        } else if (curRatio < natRatio / 1.38) {
          dh = dw / (natRatio / 1.25);
        }
      }
      ctx.drawImage(spr, -dw * 0.5, -dh * 0.5, dw, dh);
      ctx.restore();
      return;
    }
  }

  ctx.save();
  ctx.translate(prop.pos.x, prop.pos.y);
  ctx.rotate(prop.angle);
  drawPropLocal(ctx, prop, shadowAlpha, biome ?? getBiomePalette());
  ctx.restore();
}

/**
 * РЕАЛИСТИЧНЫЙ ЗИМНИЙ СНЕЖНЫЙ ПОКРОВ НА ЛЮБЫХ КРЫШАХ (v72):
 * Использует реальную текстуру `snow_normal` (`textures.snowCap`), скульптурные надувы снега
 * по наветренному СЗ-скату и коньку, голубоватую зимнюю тень и тёплые проталины вокруг дымоходов!
 */
/**
 * ДЕЛИКАТНЫЙ РЕАЛИСТИЧНЫЙ ЗИМНИЙ ИНЕЙ И ПРОТАЛИНЫ НА КРЫШАХ (v73 — 0 "мыльных пузырей-снеговиков"!):
 * Саму снежную кладку черепицы даёт текстура `textures.roofsSnow` (с просвечивающей черепицей!),
 * а этот слой добавляет ТОЛЬКО мягкий морозный свет на СЗ-скат, заснеженный конёк и тёплые проталины вокруг труб!
 */
function renderWinterRoofSnowOverlay(
  ctx: CanvasRenderingContext2D,
  poly: Vec2[],
  biome: BiomePalette,
  _textures: TexturePack,
  _rng: RNG,
  meltPoints: Vec2[] = [],
  coverage = 1.0
): void {
  if (!biome.isWinter && biome.roofFrostAlpha <= 0.02) return;
  if (poly.length < 3) return;

  const bb = polyBounds(poly);

  ctx.save();
  tracePoly(ctx, poly);
  ctx.clip();

  if (biome.isWinter) {
    // 1. Мягкий морозно-солнечный СЗ -> ЮВ световой перелив поверх снежной черепицы (сохраняем 100% фактуры крыши!)
    const winGrad = ctx.createLinearGradient(bb.minX, bb.minY, bb.maxX, bb.maxY);
    winGrad.addColorStop(0, `rgba(248, 252, 255, ${(0.22 * coverage).toFixed(3)})`);
    winGrad.addColorStop(0.5, 'rgba(228, 238, 250, 0.04)');
    winGrad.addColorStop(1, `rgba(74, 102, 148, ${(0.24 * coverage).toFixed(3)})`);
    ctx.fillStyle = winGrad;
    ctx.fillRect(bb.minX - 1, bb.minY - 1, bb.w + 2, bb.h + 2);

    // 2. Тёплая проталина вокруг дымоходов
    for (const mp of meltPoints) {
      const mr = 1.15;
      const mg = ctx.createRadialGradient(mp.x, mp.y, 0.22, mp.x, mp.y, mr);
      mg.addColorStop(0, 'rgba(58, 38, 28, 0.42)');
      mg.addColorStop(0.55, 'rgba(72, 52, 40, 0.16)');
      mg.addColorStop(1, 'rgba(72, 52, 40, 0)');
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, mr, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Лёгкий северный иней по СЗ-краю
    const frostGrad = ctx.createLinearGradient(bb.minX, bb.minY, bb.maxX, bb.maxY);
    frostGrad.addColorStop(0, `rgba(236, 246, 255, ${(biome.roofFrostAlpha * 1.6).toFixed(3)})`);
    frostGrad.addColorStop(0.6, 'rgba(220, 236, 252, 0)');
    ctx.fillStyle = frostGrad;
    ctx.fillRect(bb.minX - 1, bb.minY - 1, bb.w + 2, bb.h + 2);
  }

  ctx.restore();
}

function classifyRoofFamily(hex: string): 'red' | 'blue' | 'brown' | 'slate' | 'green' {
  const h = hex.replace('#', '');
  if (h.length !== 6) return 'red';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  // Гармонизируем любые странные фиолетовые/бирюзовые цвета в 5 благородных TacticalMap палитр!
  if (g > r + 10 && g > b - 4) return 'green';
  if (b > r + 12 && b > g + 4) return 'blue';
  if (r > b + 28 && r > g + 14) return 'red';
  if (r > b + 16 && g > b + 4) return 'brown';
  return 'slate';
}

function pickRoofTexture(
  family: 'red' | 'blue' | 'brown' | 'slate' | 'green',
  textures: TexturePack,
  isWinter = false
): CanvasPattern | null {
  if (isWinter) {
    return textures.roofsSnow[family] ?? textures.roofsSnow.slate ?? textures.roofs[family];
  }
  return textures.roofs[family] ?? textures.roofs.red;
}

/**
 * КАМЕННАЯ ЗУБЧАТАЯ КРЫША-ТЕРРАСА ЗАМКА / ДОНЖОНА (v72 — текстуры камня/сланца + зимний снег!)
 */
function drawCastleBattlementRoof(
  ctx: CanvasRenderingContext2D,
  b: Building,
  biome: BiomePalette,
  textures: TexturePack,
  rng: RNG
): void {
  const poly = b.footprint;
  if (poly.length < 3) return;
  const bb = polyBounds(poly);
  const c = polyCentroid(poly);
  const era = b.castleEra ?? 'medieval';

  ctx.save();

  if (era === 'gothic' || era === 'late_medieval') {
    const isChateau = era === 'late_medieval';
    tracePoly(ctx, poly);
    ctx.fillStyle = (isChateau ? textures.roofs.blue : textures.roofs.slate) ?? (isChateau ? '#364b68' : '#353d4f');
    ctx.fill();
    ctx.strokeStyle = 'rgba(26, 28, 36, 0.72)';
    ctx.lineWidth = 0.2;
    ctx.stroke();

    const ridge = offsetPoly(poly, isChateau ? 1.35 : 1.05);
    if (ridge.length >= 3) {
      tracePoly(ctx, ridge);
      ctx.fillStyle = isChateau ? 'rgba(92, 118, 152, 0.35)' : 'rgba(84, 94, 114, 0.35)';
      ctx.fill();
      ctx.strokeStyle = isChateau ? '#d2b264' : '#96a0b2';
      ctx.lineWidth = isChateau ? 0.18 : 0.14;
      ctx.stroke();

      ctx.strokeStyle = isChateau ? 'rgba(218, 188, 108, 0.65)' : 'rgba(164, 174, 192, 0.5)';
      ctx.lineWidth = 0.11;
      for (const pt of poly) {
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.lineTo(c.x, c.y);
        ctx.stroke();
      }
    }

    renderWinterRoofSnowOverlay(ctx, poly, biome, textures, rng, [], 0.92);

    // Конические башенки-шпили по углам
    for (const pt of poly) {
      const tr = isChateau ? 0.95 : 0.86;
      const g = ctx.createRadialGradient(pt.x - tr * 0.3, pt.y - tr * 0.3, 0.08, pt.x, pt.y, tr);
      if (biome.isWinter) {
        g.addColorStop(0, '#f4f8fc');
        g.addColorStop(0.55, '#b8cadc');
        g.addColorStop(1, '#3b4f68');
      } else {
        g.addColorStop(0, isChateau ? '#6a88ad' : '#58647c');
        g.addColorStop(1, isChateau ? '#25354c' : '#1f2532');
      }
      ctx.fillStyle = g;
      ctx.strokeStyle = 'rgba(24, 26, 34, 0.72)';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, tr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isChateau ? '#dfb960' : '#aeb8c9';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 0.22, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = isChateau ? '#dfb960' : '#8b98ae';
    ctx.strokeStyle = 'rgba(24, 26, 34, 0.72)';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.arc(c.x, c.y, isChateau ? 0.54 : 0.64, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
    return;
  }

  // Классическая каменная боевая кровля-терраса замка на текстуре `rampartPavers`
  const isRoman = era === 'romanesque';
  tracePoly(ctx, poly);
  ctx.fillStyle = textures.fortressWall ?? '#827c72';
  ctx.fill();
  ctx.strokeStyle = 'rgba(32, 28, 24, 0.72)';
  ctx.lineWidth = 0.22;
  ctx.stroke();

  const deck = offsetPoly(poly, isRoman ? 1.05 : 0.86);
  if (deck.length >= 3) {
    ctx.save();
    tracePoly(ctx, deck);
    ctx.fillStyle = textures.rampartPavers ?? textures.bridgeStone ?? '#aba496';
    ctx.fill();
    ctx.clip();
    tracePoly(ctx, deck);
    ctx.strokeStyle = 'rgba(18, 16, 14, 0.42)';
    ctx.lineWidth = 0.85;
    ctx.stroke();
    ctx.restore();

    tracePoly(ctx, deck);
    ctx.strokeStyle = 'rgba(42, 38, 32, 0.65)';
    ctx.lineWidth = 0.14;
    ctx.stroke();
  }

  // Зубцы-мерлоны по периметру донжона
  for (const [e1, e2] of polyEdges(poly)) {
    const l = dist(e1, e2);
    const dir = norm(sub(e2, e1));
    const ang = angleOf(dir);
    for (let d = 0.85; d < l - 0.6; d += 1.25) {
      const mp = add(e1, scale(dir, d));
      ctx.save();
      ctx.translate(mp.x, mp.y);
      ctx.rotate(ang);
      ctx.fillStyle = '#aba498';
      ctx.strokeStyle = 'rgba(38, 34, 28, 0.62)';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.roundRect(-0.36, -0.26, 0.72, 0.52, 0.05);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  renderWinterRoofSnowOverlay(ctx, poly, biome, textures, rng, [], 0.86);

  // Угловые турели замка (спрайты башен!)
  const tSpr = isRoman ? textures.towerSprites.squareStone : textures.towerSprites.roundStone;
  for (const pt of poly) {
    const tr = isRoman ? 0.92 : 0.88;
    if (tSpr) {
      ctx.drawImage(tSpr, pt.x - tr * 1.15, pt.y - tr * 1.15, tr * 2.3, tr * 2.3);
    } else {
      ctx.fillStyle = '#9c9589';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, tr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Люк лестницы + алое знамя замка
  ctx.fillStyle = '#6c4928';
  ctx.strokeStyle = '#2a1b0e';
  ctx.lineWidth = 0.07;
  ctx.fillRect(c.x - 0.55, c.y - 0.55, 1.1, 1.1);
  ctx.strokeRect(c.x - 0.55, c.y - 0.55, 1.1, 1.1);

  const flagX = c.x + Math.min(1.6, bb.w * 0.14);
  const flagY = c.y - Math.min(1.2, bb.h * 0.12);
  ctx.fillStyle = '#8c242c';
  ctx.beginPath();
  ctx.moveTo(flagX, flagY);
  ctx.lineTo(flagX + 1.55, flagY + 0.35);
  ctx.lineTo(flagX + 1.25, flagY + 0.72);
  ctx.lineTo(flagX + 1.55, flagY + 1.05);
  ctx.lineTo(flagX, flagY + 0.92);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#d4af4c';
  ctx.beginPath();
  ctx.arc(flagX, flagY, 0.16, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/**
 * ХРАМОВАЯ / СОБОРНАЯ КРЫША (v72 — растровый сланец, резной крестовый конёк, ребристый купол + ЗИМНИЙ СНЕГ!)
 */
function drawChurchRoof(
  ctx: CanvasRenderingContext2D,
  b: Building,
  biome: BiomePalette,
  textures: TexturePack,
  rng: RNG
): void {
  const poly = b.footprint;
  if (poly.length < 3) return;

  const style = b.churchRoofStyle ?? 'cruciform_dome';
  const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
  const fIn = perp(fDir);
  const fMid = mid(b.frontEdge[0], b.frontEdge[1]);
  const fAng = angleOf(fDir);
  const bb = polyBounds(poly);
  const c = polyCentroid(poly);
  const diag = Math.hypot(bb.w, bb.h) * 0.72;

  const churchFam = style === 'cruciform_dome' ? 'blue' : style === 'basilica_spire' ? 'slate' : 'green';
  const slatePat = pickRoofTexture(churchFam, textures, biome.isWinter);

  ctx.save();
  tracePoly(ctx, poly);
  ctx.fillStyle = '#44576c';
  ctx.fill();
  ctx.clip();

  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.rotate(fAng);

  if (slatePat) {
    ctx.fillStyle = slatePat;
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
  }

  // Тёплый NW-скат и глубокий SE-скат
  const g1 = ctx.createLinearGradient(-diag * 0.6, 0, 0, 0);
  g1.addColorStop(0, 'rgba(255, 246, 224, 0.18)');
  g1.addColorStop(1, 'rgba(255, 246, 224, 0.02)');
  ctx.fillStyle = g1;
  ctx.fillRect(-diag, -diag, diag, diag * 2);

  const g2 = ctx.createLinearGradient(0, 0, diag * 0.6, 0);
  g2.addColorStop(0, 'rgba(14, 18, 34, 0.18)');
  g2.addColorStop(1, 'rgba(14, 18, 34, 0.36)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, -diag, diag, diag * 2);

  // Резной крестовый каменный конёк с мягкой тенью
  ctx.fillStyle = 'rgba(14, 16, 26, 0.36)';
  ctx.fillRect(-0.14, -diag, 0.42, diag * 2);
  ctx.fillRect(-diag, -0.14, diag * 2, 0.42);
  ctx.fillStyle = '#c8bfb0';
  ctx.strokeStyle = 'rgba(42, 36, 30, 0.62)';
  ctx.lineWidth = 0.06;
  ctx.fillRect(-0.22, -diag, 0.44, diag * 2);
  ctx.strokeRect(-0.22, -diag, 0.44, diag * 2);
  ctx.fillRect(-diag, -0.22, diag * 2, 0.44);
  ctx.strokeRect(-diag, -0.22, diag * 2, 0.44);

  ctx.restore();
  ctx.restore();

  // Зимний снег на скатах собора!
  renderWinterRoofSnowOverlay(ctx, poly, biome, textures, rng, [], 0.94);

  ctx.save();
  tracePoly(ctx, poly);
  ctx.strokeStyle = 'rgba(34, 30, 26, 0.72)';
  ctx.lineWidth = 0.18;
  ctx.stroke();

  const crossCenter = add(fMid, scale(fIn, Math.min(bb.w, bb.h) * 0.56));
  const domeR = style === 'cruciform_dome' ? 2.25 : 1.75;

  // Тень от купола/башни средокрестия
  ctx.fillStyle = 'rgba(10, 14, 26, 0.38)';
  ctx.beginPath();
  ctx.arc(crossCenter.x + 0.32, crossCenter.y + 0.38, domeR + 0.12, 0, Math.PI * 2);
  ctx.fill();

  // Каменный барабан
  ctx.fillStyle = '#bfb7a8';
  ctx.strokeStyle = 'rgba(42, 36, 30, 0.65)';
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.arc(crossCenter.x, crossCenter.y, domeR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Патинированный медный / золотой ребристый купол (с заснеженной шапкой зимой!)
  const innerR = domeR * 0.84;
  const dg = ctx.createRadialGradient(
    crossCenter.x - innerR * 0.32,
    crossCenter.y - innerR * 0.32,
    0.1,
    crossCenter.x,
    crossCenter.y,
    innerR
  );
  if (biome.isWinter) {
    dg.addColorStop(0, '#f8fbff');
    dg.addColorStop(0.55, '#c6d8e8');
    dg.addColorStop(1, '#587886');
  } else if (style === 'cruciform_dome') {
    dg.addColorStop(0, '#96c9bc');
    dg.addColorStop(0.55, '#548c80');
    dg.addColorStop(1, '#2a4a44');
  } else {
    dg.addColorStop(0, '#edd082');
    dg.addColorStop(0.55, '#b68c3e');
    dg.addColorStop(1, '#5c4218');
  }
  ctx.fillStyle = dg;
  ctx.beginPath();
  ctx.arc(crossCenter.x, crossCenter.y, innerR, 0, Math.PI * 2);
  ctx.fill();

  // 8 радиальных рёбер купола
  ctx.strokeStyle = biome.isWinter ? 'rgba(116, 142, 174, 0.42)' : 'rgba(255, 240, 188, 0.42)';
  ctx.lineWidth = 0.06;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(crossCenter.x, crossCenter.y);
    ctx.lineTo(crossCenter.x + Math.cos(a) * innerR, crossCenter.y + Math.sin(a) * innerR);
    ctx.stroke();
  }

  // Золотой крест / навершие купола
  ctx.fillStyle = '#e4be58';
  ctx.strokeStyle = '#382a10';
  ctx.lineWidth = 0.06;
  ctx.beginPath();
  ctx.arc(crossCenter.x, crossCenter.y, 0.34, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

/**
 * БОЛЬШОЙ МАЯК ГАВАНИ (v72 — с зимним снегом на галерее и башне!)
 */
function drawGrandLighthouseRoof(
  ctx: CanvasRenderingContext2D,
  b: Building,
  biome: BiomePalette,
  textures: TexturePack,
  rng: RNG
): void {
  const poly = b.footprint;
  if (poly.length < 3) return;
  const c = polyCentroid(poly);
  const bb = polyBounds(poly);
  const r = Math.max(bb.w, bb.h) * 0.48;
  const beamAngle = b.lighthouseBeamAngle ?? Math.PI * 0.5;

  ctx.save();
  ctx.translate(c.x, c.y);

  // Светящийся луч Маяка в море
  ctx.save();
  ctx.rotate(beamAngle + 0.16);
  const beamLen = r * 5.6;
  const beamGrad = ctx.createRadialGradient(0, 0, r * 0.3, 0, 0, beamLen);
  beamGrad.addColorStop(0.0, 'rgba(255, 240, 168, 0.44)');
  beamGrad.addColorStop(0.45, 'rgba(255, 224, 128, 0.18)');
  beamGrad.addColorStop(1.0, 'rgba(255, 214, 108, 0.0)');
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, beamLen, -0.34, 0.34);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Восьмиугольное каменное основание
  ctx.save();
  ctx.translate(-c.x, -c.y);
  tracePoly(ctx, poly);
  ctx.fillStyle = textures.rampartPavers ?? '#9c968b';
  ctx.fill();
  ctx.strokeStyle = 'rgba(34, 30, 26, 0.72)';
  ctx.lineWidth = 0.2;
  ctx.stroke();
  renderWinterRoofSnowOverlay(ctx, poly, biome, textures, rng, [], 0.85);
  ctx.restore();

  // Башня Маяка
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
  ctx.fillStyle = biome.isWinter ? '#eef4fa' : '#e4ddd0';
  ctx.fill();
  ctx.strokeStyle = 'rgba(42, 38, 32, 0.65)';
  ctx.lineWidth = 0.14;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0, r * 0.66, 0, Math.PI * 2);
  ctx.fillStyle = '#963830';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, r * 0.50, 0, Math.PI * 2);
  ctx.fillStyle = '#4e5560';
  ctx.fill();

  const glowGrad = ctx.createRadialGradient(0, 0, 0.08, 0, 0, r * 0.40);
  glowGrad.addColorStop(0.0, '#fffce0');
  glowGrad.addColorStop(0.48, '#ffd454');
  glowGrad.addColorStop(0.86, '#e88b22');
  glowGrad.addColorStop(1.0, '#784118');
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
  ctx.fillStyle = glowGrad;
  ctx.fill();

  ctx.restore();
}

/**
 * ГЛАВНЫЙ РЕНДЕР ВСЕХ СКАТНЫХ И ВАЛЬМОВЫХ КРЫШ ГОРОДА (v72 TacticalMap + Зимний снег!):
 * - Реальная 3D-вальмовая/двускатная геометрия, повторяющая форму L/П-образных и любых сложных домов (0 линий сквозь дворы!)
 * - Чёткие крупные текстуры черепицы/сланца/дранки (5 благородных палитр) + объёмный СЗ-свет / ЮВ-тень
 * - Скульптурный конёк, деревянные свесы карнизов, слуховые окна (дормеры) и 1 каменный дымоход с тенью
 * - Зимой — настоящая толстая снежная шапка из `snow_normal`, сугробы и тёплые проталины вокруг труб!
 */
function drawShingledRoof(
  ctx: CanvasRenderingContext2D,
  b: Building,
  rng: RNG,
  biome: BiomePalette,
  textures: TexturePack
): void {
  if (b.isLighthouse) {
    drawGrandLighthouseRoof(ctx, b, biome, textures, rng);
    return;
  }
  if (b.type === 'castle') {
    drawCastleBattlementRoof(ctx, b, biome, textures, rng);
    return;
  }
  if (b.type === 'temple') {
    drawChurchRoof(ctx, b, biome, textures, rng);
    return;
  }

  // КОЛИЗЕЙ / АРЕНА НЕ ИМЕЕТ КРЫШИ (v73 — открытый каменный амфитеатр даже в режиме «Все крыши»!)
  if (b.type === 'arena') {
    const c = polyCentroid(b.footprint);
    ctx.save();
    tracePoly(ctx, b.footprint);
    ctx.clip();
    drawSpecialFloorOverlay(ctx, b, c, textures);
    if (biome.isWinter) {
      // Зимой — лёгкая припорошённость инеем по краям трибун и песка (открытая чаша арены видна полностью!)
      const bbA = polyBounds(b.footprint);
      ctx.fillStyle = 'rgba(232, 242, 255, 0.28)';
      ctx.fillRect(bbA.minX - 1, bbA.minY - 1, bbA.w + 2, bbA.h + 2);
    }
    ctx.restore();

    // Наружное массивное каменное кольцо стен Колизея
    ctx.save();
    tracePoly(ctx, b.footprint);
    ctx.strokeStyle = 'rgba(34, 30, 26, 0.72)';
    ctx.lineWidth = 0.72;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = textures.fortressWall ?? '#9c9589';
    ctx.lineWidth = 0.54;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // БАШНЯ МАГОВ В РЕЖИМЕ КРЫШ: остроконечный индиго-шпиль с золотыми рёбрами, ФИОЛЕТОВЫМ кристаллом и снегом зимой!
  if (b.type === 'mages_guild') {
    const c = polyCentroid(b.footprint);
    const bb = polyBounds(b.footprint);
    const maxR = Math.max(bb.w, bb.h) * 0.52;

    ctx.save();
    tracePoly(ctx, b.footprint);
    ctx.fillStyle = (biome.isWinter ? textures.roofsSnow.blue : textures.roofs.blue) ?? '#344675';
    ctx.fill();
    ctx.clip();

    // Объёмное коническое затенение граней шпиля (NW солнце -> SE тень)
    const cg = ctx.createRadialGradient(c.x - maxR * 0.28, c.y - maxR * 0.28, 0.2, c.x, c.y, maxR * 1.1);
    cg.addColorStop(0, 'rgba(196, 168, 255, 0.22)');
    cg.addColorStop(0.55, 'rgba(42, 54, 108, 0.14)');
    cg.addColorStop(1, 'rgba(16, 20, 46, 0.48)');
    ctx.fillStyle = cg;
    ctx.fillRect(bb.minX - 1, bb.minY - 1, bb.w + 2, bb.h + 2);
    ctx.restore();

    renderWinterRoofSnowOverlay(ctx, b.footprint, biome, textures, rng, [], 0.88);

    ctx.save();
    tracePoly(ctx, b.footprint);
    ctx.strokeStyle = 'rgba(24, 28, 48, 0.78)';
    ctx.lineWidth = 0.2;
    ctx.stroke();

    // Позолоченные рёбра к вершине башни
    ctx.strokeStyle = 'rgba(222, 194, 106, 0.68)';
    ctx.lineWidth = 0.11;
    for (const vp of b.footprint) {
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(vp.x, vp.y);
      ctx.stroke();
    }

    // Сияющий ФИОЛЕТОВЫЙ арканный кристалл на вершине башни магов!
    const pg = ctx.createRadialGradient(c.x, c.y, 0.1, c.x, c.y, 2.2);
    pg.addColorStop(0, 'rgba(236, 162, 255, 0.85)');
    pg.addColorStop(0.45, 'rgba(166, 68, 252, 0.42)');
    pg.addColorStop(1, 'rgba(120, 32, 220, 0)');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 2.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(c.x, c.y, 0.68, 0, Math.PI * 2);
    ctx.fillStyle = '#d888ff';
    ctx.fill();
    ctx.strokeStyle = '#e8c456';
    ctx.lineWidth = 0.14;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // === ОБЫЧНЫЕ ДОМА, ОСОБНЯКИ, ПОМЕСТЬЯ, ЛАВКИ, ТАВЕРНЫ И ЗНАКОВЫЕ ЗДАНИЯ ===
  const poly = b.footprint;
  if (poly.length < 3) return;

  const baseHex = b.roofColor ?? '#9c4838';
  const family = classifyRoofFamily(baseHex);
  const roofPat = pickRoofTexture(family, textures, biome.isWinter);

  const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
  const fAng = angleOf(fDir);
  const bb = polyBounds(poly);
  const cx = (bb.minX + bb.maxX) * 0.5;
  const cy = (bb.minY + bb.maxY) * 0.5;
  const diag = Math.hypot(bb.w, bb.h) * 0.72;
  const isComplexShape = poly.length > 4;

  // 1. Базовая текстура черепицы / сланца / дранки, ориентированная вдоль фасада
  ctx.save();
  tracePoly(ctx, poly);
  ctx.fillStyle = baseHex;
  ctx.fill();
  ctx.clip();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(fAng);

  if (roofPat) {
    ctx.fillStyle = roofPat;
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
  }

  // Направленный свет скатов (для прямоугольных домов — чёткий перелом по коньку; для L/П-домов — мягкий NW->SE градиент!)
  if (!isComplexShape) {
    const sunGrad = ctx.createLinearGradient(0, -diag * 0.65, 0, 0);
    sunGrad.addColorStop(0, 'rgba(255, 246, 224, 0.22)');
    sunGrad.addColorStop(1, 'rgba(255, 246, 224, 0.04)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(-diag, -diag, diag * 2, diag);

    const shadeGrad = ctx.createLinearGradient(0, 0, 0, diag * 0.65);
    shadeGrad.addColorStop(0, 'rgba(16, 20, 36, 0.20)');
    shadeGrad.addColorStop(1, 'rgba(12, 16, 32, 0.38)');
    ctx.fillStyle = shadeGrad;
    ctx.fillRect(-diag, 0, diag * 2, diag);
  } else {
    const diagGrad = ctx.createLinearGradient(-diag * 0.6, -diag * 0.6, diag * 0.6, diag * 0.6);
    diagGrad.addColorStop(0, 'rgba(255, 246, 224, 0.20)');
    diagGrad.addColorStop(0.5, 'rgba(20, 22, 34, 0.04)');
    diagGrad.addColorStop(1, 'rgba(14, 18, 34, 0.36)');
    ctx.fillStyle = diagGrad;
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
  }
  ctx.restore();

  // 2. Объёмная геометрия конька и вальмовых рёбер (работает идеально и для L/П-образных особняков!)
  const minSpan = Math.min(bb.w, bb.h);
  const ridgeInset = Math.min(2.2, Math.max(0.95, minSpan * 0.26));
  const innerRidgePoly = isComplexShape ? offsetPoly(poly, ridgeInset) : [];

  if (isComplexShape && innerRidgePoly.length >= 3) {
    // Для L/П-образных зданий строим настоящий вальмовый конёк по внутреннему полигону (НИКОГДА не режет двор!)
    ctx.save();
    tracePoly(ctx, innerRidgePoly);
    ctx.strokeStyle = 'rgba(16, 18, 28, 0.34)';
    ctx.lineWidth = 0.56;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.strokeStyle = family === 'red' ? '#b8765c' : family === 'brown' ? '#a6825c' : '#9ca0a8';
    ctx.lineWidth = 0.34;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(248, 242, 230, 0.26)';
    ctx.lineWidth = 0.1;
    ctx.stroke();

    // Вальмовые диагональные рёбра от каждого угла наружного карниза к ближайшей вершине конька
    ctx.strokeStyle = 'rgba(32, 26, 22, 0.38)';
    ctx.lineWidth = 0.14;
    for (const vp of poly) {
      let bestR = innerRidgePoly[0];
      let bestD = Infinity;
      for (const rp of innerRidgePoly) {
        const d = dist(vp, rp);
        if (d < bestD) {
          bestD = d;
          bestR = rp;
        }
      }
      if (bestD < minSpan * 0.72) {
        ctx.beginPath();
        ctx.moveTo(vp.x, vp.y);
        ctx.lineTo(bestR.x, bestR.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  } else {
    // Для прямоугольных домов — классическая двускатная или вальмовая крыша с проработанным коньком!
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(fAng);

    // Вальмовые рёбра по краям (для крупных и средних домов)
    const isHipped = minSpan > 5.0 && (b.type === 'manor' || b.type === 'townhall' || b.type === 'tavern' || rng.chance(0.45));
    const ridgeHalfL = isHipped ? Math.max(0.6, bb.w * 0.32) : diag;

    if (isHipped) {
      ctx.strokeStyle = 'rgba(28, 22, 18, 0.42)';
      ctx.lineWidth = 0.16;
      for (const sx of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sx * ridgeHalfL, 0);
        ctx.lineTo(sx * diag, -diag);
        ctx.moveTo(sx * ridgeHalfL, 0);
        ctx.lineTo(sx * diag, diag);
        ctx.stroke();
      }
    }

    // Массивный сегментированный каменный конёк в стиле референса (индивидуальные тёсаные блоки по хребту крыши!)
    ctx.fillStyle = 'rgba(14, 18, 28, 0.44)';
    ctx.fillRect(-ridgeHalfL, 0.06, ridgeHalfL * 2, 0.44);
    const blockStep = 0.68;
    const startX = -Math.min(ridgeHalfL, bb.w * 0.56);
    const endX = Math.min(ridgeHalfL, bb.w * 0.56);
    for (let bx = startX; bx < endX; bx += blockStep) {
      const bw = Math.min(blockStep - 0.04, endX - bx);
      if (bw < 0.16) break;
      const sh = ((Math.abs(Math.round(bx * 13)) % 3) - 1) * 10;
      ctx.fillStyle = biome.isWinter
        ? `rgb(${224 + sh}, ${234 + sh}, ${246 + Math.min(8, sh)})`
        : `rgb(${214 + sh}, ${205 + sh}, ${186 + sh})`;
      ctx.strokeStyle = 'rgba(34, 30, 28, 0.78)';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.roundRect(bx, -0.22, bw, 0.44, 0.05);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 252, 242, 0.28)';
      ctx.fillRect(bx + 0.04, -0.18, Math.max(0.05, bw - 0.08), 0.13);
    }
    ctx.restore();
  }

  // 3. Слуховые окна (дормеры) на средних и крупных крышах!
  const dormerSpr =
    family === 'red'
      ? textures.propSprites.dormer_red
      : family === 'blue' || family === 'slate' || family === 'green'
        ? textures.propSprites.dormer_blue
        : textures.propSprites.dormer_brown;
  if (dormerSpr && !isComplexShape && bb.w >= 5.4 && bb.h >= 4.4) {
    const nDormers = bb.w >= 12.5 ? 3 : bb.w >= 7.8 ? 2 : 1;
    const dSz = Math.min(1.55, Math.max(1.05, bb.h * 0.28));
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(fAng);
    for (const sideSgn of bb.h >= 5.6 ? [-1, 1] : [1]) {
      for (let di = 0; di < nDormers; di++) {
        const frac = nDormers === 1 ? 0 : (di / (nDormers - 1) - 0.5) * 0.56;
        const dx = bb.w * frac;
        const dy = sideSgn * Math.min(bb.h * 0.28, 1.65);
        ctx.save();
        ctx.translate(dx, dy);
        if (sideSgn < 0) ctx.rotate(Math.PI);
        ctx.drawImage(dormerSpr, -dSz * 0.5, -dSz * 0.5, dSz, dSz);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // 4. Внутренний мягкий карниз-свес крыши (вместо жёсткой чёрной рамки!)
  tracePoly(ctx, poly);
  ctx.strokeStyle = 'rgba(26, 20, 16, 0.44)';
  ctx.lineWidth = 0.44;
  ctx.stroke();

  ctx.restore(); // Конец clip по полигону крыши

  // 5. Находим 1 корректную точку дымохода СТРОГО внутри полигона крыши!
  const chimneyPts: Vec2[] = [];
  if (polyArea(poly) >= 18) {
    const safeChim = offsetPoly(poly, 1.15);
    let chPt: Vec2 | null = null;
    if (safeChim.length >= 3) {
      const cc = polyCentroid(safeChim);
      const cand = add(cc, scale(fDir, rng.range(-1.4, 1.4)));
      if (pointInPoly(cand, safeChim)) chPt = cand;
      else if (pointInPoly(cc, safeChim)) chPt = cc;
      else chPt = safeChim[0];
    }
    if (chPt) chimneyPts.push(chPt);
  }

  // 6. ЗИМНИЙ СНЕГ НА КРЫШЕ (с проталинами вокруг дымоходов!)
  renderWinterRoofSnowOverlay(ctx, poly, biome, textures, rng, chimneyPts, 1.0);

  // 7. Деликатный деревянный/каменный карниз по внешнему периметру крыши (0 толстых чёрных рамок!)
  ctx.save();
  tracePoly(ctx, poly);
  ctx.strokeStyle = biome.isWinter ? 'rgba(62, 78, 102, 0.82)' : 'rgba(32, 34, 42, 0.86)';
  ctx.lineWidth = 0.19;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // 8. Отрисовка 1 скульптурного каменного дымохода (спрайт `prop_chimney` + лёгкий зимний дымок!)
  const chimSpr = textures.propSprites.chimney ?? null;
  for (const chPt of chimneyPts) {
    ctx.save();
    ctx.translate(chPt.x, chPt.y);
    ctx.rotate(fAng);
    if (chimSpr) {
      ctx.drawImage(chimSpr, -0.58, -0.58, 1.16, 1.16);
    } else {
      ctx.fillStyle = '#8b8378';
      ctx.fillRect(-0.38, -0.38, 0.76, 0.76);
      ctx.fillStyle = '#201b18';
      ctx.fillRect(-0.2, -0.2, 0.4, 0.4);
    }
    // Лёгкая струйка дыма из топки зимой!
    if (biome.isWinter) {
      for (let s = 1; s <= 3; s++) {
        const sr = 0.25 + s * 0.26;
        const sg = ctx.createRadialGradient(s * 0.45, -s * 0.35, 0.04, s * 0.45, -s * 0.35, sr);
        sg.addColorStop(0, `rgba(224, 232, 242, ${(0.28 - s * 0.07).toFixed(2)})`);
        sg.addColorStop(1, 'rgba(224, 232, 242, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(s * 0.45, -s * 0.35, sr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 9. Коническая башенная крыша над ротондой особняка (с зимним снегом!)
  if (b.rotundaCenter && b.rotundaRadius) {
    const rc = b.rotundaCenter;
    const rr = b.rotundaRadius * 1.05;
    ctx.fillStyle = 'rgba(12, 14, 24, 0.36)';
    ctx.beginPath();
    ctx.arc(rc.x + 0.28, rc.y + 0.34, rr, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(rc.x - rr * 0.28, rc.y - rr * 0.28, 0.1, rc.x, rc.y, rr);
    if (biome.isWinter) {
      grad.addColorStop(0, '#f8fbff');
      grad.addColorStop(0.55, '#c6d6e6');
      grad.addColorStop(1, '#586c82');
    } else {
      grad.addColorStop(0, '#b66458');
      grad.addColorStop(0.6, baseHex);
      grad.addColorStop(1, '#321c18');
    }
    ctx.fillStyle = grad;
    ctx.strokeStyle = 'rgba(38, 28, 22, 0.65)';
    ctx.lineWidth = 0.1;
    ctx.beginPath();
    ctx.arc(rc.x, rc.y, rr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#d4b464';
    ctx.beginPath();
    ctx.arc(rc.x, rc.y, 0.24, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawInteriorStaircase(ctx: CanvasRenderingContext2D, b: Building, room: Room): void {
  const isMultiStory =
    b.type === 'tavern' ||
    b.type === 'manor' ||
    b.type === 'castle' ||
    b.type === 'townhall' ||
    b.type === 'temple' ||
    (b.type === 'house' && polyArea(b.footprint) > 46);
  if (!isMultiStory) return;

  const safe = offsetPoly(room.polygon, 0.35);
  if (safe.length < 3) return;

  for (const [e1, e2] of polyEdges(safe)) {
    const l = dist(e1, e2);
    if (l < 2.2) continue;
    const dir = norm(sub(e2, e1));
    const inward = perp(dir);
    const stairLen = 1.8;
    const stairW = 0.88;
    const center = add(add(e1, scale(dir, 1.0)), scale(inward, stairW * 0.55));
    const checkEnd = add(add(e1, scale(dir, 1.85)), scale(inward, stairW * 0.9));
    if (!pointInPoly(center, safe) || !pointInPoly(checkEnd, safe)) continue;
    if (room.props.some((pr) => pr.kind !== 'rug' && dist(pr.pos, center) < 1.25)) continue;

    const isStone = b.type === 'castle' || b.type === 'temple' || b.type === 'townhall';
    const ang = angleOf(dir);

    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(ang);

    const hl = stairLen * 0.5;
    const hw = stairW * 0.5;
    ctx.fillStyle = isStone ? '#9e998f' : '#7a522e';
    ctx.fillRect(-hl, -hw, stairLen, stairW);

    const steps = 6;
    const stepW = stairLen / steps;
    for (let s = 0; s < steps; s++) {
      const shade = s * 6;
      ctx.fillStyle = isStone
        ? `rgb(${146 + shade}, ${142 + shade}, ${134 + shade})`
        : `rgb(${114 + shade}, ${78 + shade}, ${44 + shade})`;
      ctx.fillRect(-hl + s * stepW, -hw + 0.05, stepW - 0.03, stairW - 0.1);
    }

    ctx.strokeStyle = '#24180d';
    ctx.lineWidth = 0.07;
    ctx.strokeRect(-hl, -hw, stairLen, stairW);

    ctx.strokeStyle = 'rgba(28, 22, 16, 0.62)';
    ctx.lineWidth = 0.06;
    ctx.beginPath();
    ctx.moveTo(-hl + 0.25, 0);
    ctx.lineTo(hl - 0.22, 0);
    ctx.lineTo(hl - 0.42, -0.18);
    ctx.moveTo(hl - 0.22, 0);
    ctx.lineTo(hl - 0.42, 0.18);
    ctx.stroke();

    ctx.restore();
    return;
  }
}

export function renderBuildingYard(
  ctx: CanvasRenderingContext2D,
  b: Building,
  textures?: TexturePack
): void {
  if (!b.yardPoly || b.yardPoly.length < 3) return;
  ctx.save();
  tracePoly(ctx, b.yardPoly);

  if (b.yardKind === 'paddock') {
    // Живописный конный загон на базе реальной текстуры утоптанной земли + рассыпанной соломы (0 плоских жёлтых штрихов!)
    ctx.fillStyle = textures?.dirt ?? '#8a7250';
    ctx.fill();
    if (textures?.specialFloors.straw) {
      ctx.globalAlpha = 0.58;
      ctx.fillStyle = textures.specialFloors.straw;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // Мягкая тень внутри загона вдоль изгороди
    ctx.strokeStyle = 'rgba(28, 22, 14, 0.28)';
    ctx.lineWidth = 0.72;
    ctx.stroke();
    ctx.restore();

    // Тень деревянной изгороди + фактурные дубовые жерди и круглые столбы
    ctx.save();
    ctx.translate(0.14, 0.16);
    tracePoly(ctx, b.yardPoly);
    ctx.strokeStyle = 'rgba(18, 16, 12, 0.28)';
    ctx.lineWidth = 0.28;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();

    ctx.save();
    tracePoly(ctx, b.yardPoly);
    ctx.strokeStyle = '#684a2d';
    ctx.lineWidth = 0.22;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#9c744c';
    ctx.lineWidth = 0.09;
    ctx.stroke();
    for (const [e1, e2] of polyEdges(b.yardPoly)) {
      const l = dist(e1, e2);
      const d = norm(sub(e2, e1));
      for (let t = 0; t <= l + 0.01; t += 1.35) {
        const p = add(e1, scale(d, Math.min(t, l)));
        ctx.fillStyle = '#4c341d';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 0.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#8a643e';
        ctx.beginPath();
        ctx.arc(p.x - 0.02, p.y - 0.02, 0.095, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  } else if (b.yardKind === 'forge_yard') {
    // Живописный каменно-земляной кузнечный двор (вместо глухого плоского серого прямоугольника!)
    ctx.fillStyle = textures?.dirtRocks ?? textures?.floors.stone_tile ?? '#6c665d';
    ctx.fill();
    ctx.fillStyle = 'rgba(42, 38, 34, 0.34)';
    ctx.fill();
    ctx.strokeStyle = '#38332e';
    ctx.lineWidth = 0.22;
    ctx.stroke();
    ctx.restore();
  } else if (b.yardKind === 'patio') {
    ctx.fillStyle = textures?.floors.stone_tile ?? '#c4bba8';
    ctx.fill();
    ctx.fillStyle = 'rgba(232, 224, 206, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#473624';
    ctx.lineWidth = 0.18;
    ctx.stroke();
    ctx.restore();
  } else if (b.yardKind === 'garden') {
    // Живописный садовый дворик: густая текстурированная трава с клевером (`courtyardGrass`) + мягкая тень от стен!
    ctx.fillStyle = textures?.courtyardGrass ?? textures?.grassAlt ?? textures?.grass ?? '#59883e';
    ctx.fill();
    ctx.clip();
    tracePoly(ctx, b.yardPoly);
    ctx.strokeStyle = 'rgba(22, 34, 18, 0.30)';
    ctx.lineWidth = 0.95;
    ctx.stroke();
    ctx.restore();

    // Мягкая тень каменной садовой ограды
    ctx.save();
    ctx.translate(0.14, 0.16);
    tracePoly(ctx, b.yardPoly);
    ctx.strokeStyle = 'rgba(18, 24, 16, 0.28)';
    ctx.lineWidth = 0.42;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();

    // Каменная садовая стеночка на текстуре полевого камня
    ctx.save();
    tracePoly(ctx, b.yardPoly);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(42, 38, 32, 0.56)';
    ctx.lineWidth = 0.36;
    ctx.stroke();
    ctx.strokeStyle = textures?.houseStoneWall ?? textures?.stoneWall ?? '#968f82';
    ctx.lineWidth = 0.28;
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.restore();
  }
}

function muteAwningColor(hex: string): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return '#94524a';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  // Приглушаем яркие мультяшные цвета навесов в благородный выгоревший на солнце лён (TacticalMap!)
  const mr = Math.round(r * 0.68 + 158 * 0.32);
  const mg = Math.round(g * 0.68 + 144 * 0.32);
  const mb = Math.round(b * 0.68 + 124 * 0.32);
  return `rgb(${mr}, ${mg}, ${mb})`;
}

export function renderLandmarkAccents(
  ctx: CanvasRenderingContext2D,
  b: Building,
  shadow: number,
  textures?: TexturePack
): void {
  if (b.buttresses && b.buttresses.length > 0) {
    const buttSpr = textures?.propSprites.buttress ?? null;
    const wins = b.floors[0]?.windows ?? [];
    ctx.save();
    for (const pt of b.buttresses) {
      // Не ставим контрфорс прямо поверх окна храма!
      if (wins.some((w) => dist(pt, mid(w.a, w.b)) < 0.75)) continue;
      if (buttSpr) {
        const sz = b.type === 'mages_guild' ? 0.86 : 0.74;
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(b.rotation);
        ctx.drawImage(buttSpr, -sz * 0.5, -sz * 0.5, sz, sz);
        ctx.restore();
      } else {
        ctx.fillStyle = '#9c9589';
        ctx.beginPath();
        ctx.roundRect(pt.x - 0.3, pt.y - 0.3, 0.6, 0.6, 0.06);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  if (b.stepsEdge) {
    const [a, e] = b.stepsEdge;
    const len = dist(a, e);
    const dir = norm(sub(e, a));
    const ang = angleOf(dir);

    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(ang);
    for (let s = 0; s < 3; s++) {
      const yOff = -0.62 + s * 0.21;
      ctx.fillStyle = s === 0 ? '#c4bca9' : s === 1 ? '#b4ac9b' : '#a49c8c';
      ctx.fillRect(0, yOff, len, 0.22);
      ctx.strokeStyle = 'rgba(54, 48, 40, 0.42)';
      ctx.lineWidth = 0.045;
      ctx.strokeRect(0, yOff, len, 0.22);
    }
    ctx.restore();
  }



  if (b.stallDividers && b.stallDividers.length > 0) {
    ctx.save();
    ctx.lineCap = 'round';
    for (const [s1, s2] of b.stallDividers) {
      // Мягкая тень перегородки стойла
      ctx.strokeStyle = 'rgba(20, 14, 8, 0.24)';
      ctx.lineWidth = 0.26;
      ctx.beginPath();
      ctx.moveTo(s1.x + 0.08, s1.y + 0.09);
      ctx.lineTo(s2.x + 0.08, s2.y + 0.09);
      ctx.stroke();

      // Дубовый брус перегородки с бликом
      ctx.strokeStyle = '#6c4d30';
      ctx.lineWidth = 0.2;
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();
      ctx.strokeStyle = '#9e774e';
      ctx.lineWidth = 0.08;
      ctx.stroke();

      // Резной дубовый столб стойла (без чёрного пятна!)
      ctx.fillStyle = '#523820';
      ctx.beginPath();
      ctx.arc(s1.x, s1.y, 0.16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#926b44';
      ctx.beginPath();
      ctx.arc(s1.x - 0.02, s1.y - 0.02, 0.10, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (b.columns && b.columns.length > 0) {
    const colSpr = textures?.propSprites.column ?? null;
    for (const col of b.columns) {
      if (colSpr) {
        const sz = b.type === 'temple' ? 1.02 : b.type === 'arena' ? 1.05 : 0.78;
        ctx.drawImage(colSpr, col.x - sz * 0.5, col.y - sz * 0.5, sz, sz);
        continue;
      }
      ctx.save();
      if (shadow > 0.02) {
        ctx.fillStyle = `rgba(14, 18, 30, ${(0.32 * shadow).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(col.x + 0.14, col.y + 0.16, 0.34, 0, Math.PI * 2);
        ctx.fill();
      }
      // Квадратная база колонны
      ctx.fillStyle = '#9e9688';
      ctx.beginPath();
      ctx.roundRect(col.x - 0.32, col.y - 0.32, 0.64, 0.64, 0.06);
      ctx.fill();
      ctx.strokeStyle = 'rgba(48, 44, 38, 0.45)';
      ctx.lineWidth = 0.05;
      ctx.stroke();

      // Объёмный ствол колонны
      const cg = ctx.createRadialGradient(col.x - 0.09, col.y - 0.09, 0.03, col.x, col.y, 0.28);
      cg.addColorStop(0, '#dad2c2');
      cg.addColorStop(0.7, '#b8b0a0');
      cg.addColorStop(1, '#857e72');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(col.x, col.y, 0.27, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(54, 48, 40, 0.42)';
      ctx.lineWidth = 0.04;
      ctx.stroke();
      ctx.restore();
    }
  }

  if (b.awningEdge) {
    const [a, e] = b.awningEdge;
    const len = dist(a, e);
    if (len >= 1.4) {
      const dir = norm(sub(e, a));
      const ang = angleOf(dir);
      const depth = 0.78;
      const col = muteAwningColor(b.awningColor ?? '#a63b32');

      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(ang);

      if (shadow > 0.02) {
        ctx.fillStyle = `rgba(16, 20, 34, ${(0.28 * shadow).toFixed(3)})`;
        ctx.beginPath();
        ctx.roundRect(0.12, -depth - 0.02, len, depth + 0.14, 0.08);
        ctx.fill();
      }

      // Приглушённые полосы выгоревшего на солнце полотняного тента со складками и мягким градиентом!
      const stripes = Math.max(4, Math.round(len / 0.44));
      const sw = len / stripes;
      for (let i = 0; i < stripes; i++) {
        ctx.fillStyle = i % 2 === 0 ? col : '#dcd3c0';
        ctx.fillRect(i * sw, -depth - 0.1, sw + 0.015, depth);
        // Мягкая тень шва между складками ткани
        ctx.fillStyle = 'rgba(34, 26, 18, 0.12)';
        ctx.fillRect(i * sw, -depth - 0.1, 0.05, depth);
      }

      // Объёмный скат полотна (верх светлее, свес чуть темнее)
      const ag = ctx.createLinearGradient(0, -depth - 0.1, 0, -0.1);
      ag.addColorStop(0, 'rgba(30, 22, 16, 0.24)');
      ag.addColorStop(0.45, 'rgba(255, 248, 232, 0.12)');
      ag.addColorStop(1, 'rgba(28, 22, 16, 0.20)');
      ctx.fillStyle = ag;
      ctx.fillRect(0, -depth - 0.1, len, depth);

      // Тонкий мягкий контур (0 чёрных рамок!)
      ctx.strokeStyle = 'rgba(46, 34, 24, 0.48)';
      ctx.lineWidth = 0.05;
      ctx.strokeRect(0, -depth - 0.1, len, depth);
      ctx.restore();
    }
  }
}

export function drawSpecialFloorOverlay(
  ctx: CanvasRenderingContext2D,
  b: Building,
  roomCenter: { x: number; y: number },
  textures?: TexturePack
): void {
  if (!b.floorPattern) return;

  const bb = polyBounds(b.footprint);
  const cx = roomCenter.x;
  const cy = roomCenter.y;
  const diag = Math.hypot(bb.w, bb.h) * 0.65;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(b.rotation);

  if (b.floorPattern === 'checker_stone') {
    if (textures?.specialFloors.checker) {
      ctx.fillStyle = textures.specialFloors.checker;
      ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    } else {
      const sz = 0.9;
      for (let y = -diag; y <= diag; y += sz) {
        const ry = Math.round(y / sz);
        for (let x = -diag; x <= diag; x += sz) {
          const rx = Math.round(x / sz);
          ctx.fillStyle = (rx + ry) % 2 === 0 ? '#cec4b0' : '#9a9285';
          ctx.fillRect(x, y, sz + 0.02, sz + 0.02);
        }
      }
    }
  } else if (b.floorPattern === 'marble_mosaic') {
    if (textures?.specialFloors.marble) {
      ctx.fillStyle = textures.specialFloors.marble;
      ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    } else {
      ctx.fillStyle = '#d4cab6';
      ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    }
  } else if (b.floorPattern === 'straw_dirt') {
    if (textures?.specialFloors.straw) {
      ctx.fillStyle = textures.specialFloors.straw;
      ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    } else {
      ctx.fillStyle = '#87704e';
      ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    }
  } else if (b.floorPattern === 'arena_sand') {
    // ИДЕАЛЬНО КРУГЛЫЙ ОТКРЫТЫЙ КОЛИЗЕЙ / АРЕНА (v73 — строго круглый радиус R, 12 секторов трибун, проходы-вомитории, каменная ложа!)
    const R = Math.max(4.4, Math.min(bb.w, bb.h) * 0.48);
    const sandR = R * 0.52;
    const tierCount = 5;
    const sectors = 12;

    // 1. Внешнее каменное основание трибун
    ctx.beginPath();
    ctx.arc(0, 0, R * 1.02, 0, Math.PI * 2);
    ctx.fillStyle = '#7e7568';
    ctx.fill();

    // 2. 5 ступенчатых ярусов идеально круглых каменных трибун (12 секторов)
    for (let t = tierCount - 1; t >= 0; t--) {
      const rOut = sandR + 0.18 + ((t + 1) / tierCount) * (R * 0.99 - sandR - 0.18);
      const rIn = sandR + 0.18 + (t / tierCount) * (R * 0.99 - sandR - 0.18);
      for (let s = 0; s < sectors; s++) {
        const a0 = (s / sectors) * Math.PI * 2 + 0.055;
        const a1 = ((s + 1) / sectors) * Math.PI * 2 - 0.055;
        ctx.beginPath();
        ctx.arc(0, 0, rOut, a0, a1, false);
        ctx.arc(0, 0, rIn, a1, a0, true);
        ctx.closePath();

        const baseL = 166 + t * 9 + (s % 2) * 5;
        ctx.fillStyle = `rgb(${baseL}, ${baseL - 8}, ${baseL - 20})`;
        ctx.fill();
        ctx.strokeStyle = 'rgba(46, 38, 28, 0.36)';
        ctx.lineWidth = 0.065;
        ctx.stroke();
      }
    }

    // 3. 12 радиальных лестниц-проходов (вомиториев) со ступенями!
    for (let s = 0; s < sectors; s++) {
      const a = (s / sectors) * Math.PI * 2;
      const aLen = R * 0.99 - sandR;
      ctx.save();
      ctx.rotate(a);
      ctx.fillStyle = '#8b8274';
      ctx.fillRect(sandR, -0.22, aLen, 0.44);
      ctx.strokeStyle = 'rgba(42, 34, 24, 0.42)';
      ctx.lineWidth = 0.048;
      for (let x = sandR + 0.22; x < R * 0.96; x += 0.24) {
        ctx.beginPath();
        ctx.moveTo(x, -0.21);
        ctx.lineTo(x, 0.21);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. ПАРАДНЫЙ ВХОДНОЙ ПОРТАЛ-ТУННЕЛЬ В АРЕНУ (с северной стороны фасада, со ступенями и проходом к трибунам!)
    ctx.save();
    ctx.fillStyle = '#a89f90';
    ctx.strokeStyle = '#3c362e';
    ctx.lineWidth = 0.1;
    ctx.fillRect(-1.55, -R * 1.04, 3.1, R * 0.50);
    ctx.strokeRect(-1.55, -R * 1.04, 3.1, R * 0.50);
    // Каменный ковровый проход прямо в зал
    ctx.fillStyle = '#c8bfb0';
    ctx.fillRect(-1.15, -R * 1.02, 2.3, R * 0.46);
    for (let sy = -R * 0.96; sy < -sandR - 0.15; sy += 0.34) {
      ctx.strokeStyle = 'rgba(48, 42, 34, 0.35)';
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.moveTo(-1.15, sy);
      ctx.lineTo(1.15, sy);
      ctx.stroke();
    }
    ctx.restore();

    // 5. РОСКОШНАЯ ЛОЖА ПРАВИТЕЛЯ (на южной/противоположной трибуне: мраморный балкон, 4 колонны, бархатный ковёр, золотой трон и 2 жаровни!)
    ctx.save();
    const vipA0 = Math.PI * 0.5 - 0.30;
    const vipA1 = Math.PI * 0.5 + 0.30;
    const vipRin = sandR + 0.18;
    const vipRout = R * 0.94;
    ctx.beginPath();
    ctx.arc(0, 0, vipRout, vipA0, vipA1, false);
    ctx.arc(0, 0, vipRin, vipA1, vipA0, true);
    ctx.closePath();
    ctx.fillStyle = '#d4cbb8';
    ctx.fill();
    ctx.strokeStyle = '#4a4238';
    ctx.lineWidth = 0.14;
    ctx.stroke();

    // Глубокий ало-золотой ковёр в ложе
    ctx.beginPath();
    ctx.arc(0, 0, vipRout - 0.24, vipA0 + 0.04, vipA1 - 0.04, false);
    ctx.arc(0, 0, vipRin + 0.24, vipA1 - 0.04, vipA0 + 0.04, true);
    ctx.closePath();
    ctx.fillStyle = '#7e222c';
    ctx.fill();
    ctx.strokeStyle = '#dab65c';
    ctx.lineWidth = 0.06;
    ctx.stroke();

    // Золотой трон правителя + 2 кресла советников
    const seatR = (vipRin + vipRout) * 0.52;
    for (const da of [-0.14, 0, 0.14]) {
      const sa = Math.PI * 0.5 + da;
      const sx = Math.cos(sa) * seatR;
      const sy = Math.sin(sa) * seatR;
      const sz = da === 0 ? 0.34 : 0.24;
      ctx.fillStyle = da === 0 ? '#e4be58' : '#b8944a';
      ctx.strokeStyle = '#382210';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.roundRect(sx - sz, sy - sz * 0.85, sz * 2, sz * 1.7, 0.08);
      ctx.fill();
      ctx.stroke();
    }
    // 4 мраморные колонны ложи по углам
    for (const colA of [vipA0 + 0.03, vipA1 - 0.03]) {
      for (const colR of [vipRin + 0.22, vipRout - 0.22]) {
        const cxP = Math.cos(colA) * colR;
        const cyP = Math.sin(colA) * colR;
        ctx.fillStyle = '#e6dfd0';
        ctx.strokeStyle = '#4c443a';
        ctx.lineWidth = 0.05;
        ctx.beginPath();
        ctx.arc(cxP, cyP, 0.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();

    // 6. ИДЕАЛЬНО КРУГЛАЯ ПЕСЧАНАЯ БОЕВАЯ АРЕНА (`arenaSand`) + подземный люк для монстров + 2 кованые ворота гладиаторов!
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, sandR, 0, Math.PI * 2);
    ctx.fillStyle = textures?.specialFloors.arenaSand ?? '#d2b47c';
    ctx.fill();
    ctx.clip();

    const pitShadow = ctx.createRadialGradient(-sandR * 0.15, -sandR * 0.15, sandR * 0.3, 0, 0, sandR * 1.04);
    pitShadow.addColorStop(0, 'rgba(255, 242, 206, 0.12)');
    pitShadow.addColorStop(0.76, 'rgba(134, 98, 54, 0.06)');
    pitShadow.addColorStop(1, 'rgba(38, 26, 14, 0.42)');
    ctx.fillStyle = pitShadow;
    ctx.fillRect(-sandR, -sandR, sandR * 2, sandR * 2);

    // Скрытый деревянно-железный центральный люк подъёма чудовищ и гладиаторов (Справочник Ч.6 #15!)
    const trapS = 1.05;
    ctx.fillStyle = '#6c5338';
    ctx.strokeStyle = '#36281a';
    ctx.lineWidth = 0.08;
    ctx.fillRect(-trapS, -trapS, trapS * 2, trapS * 2);
    ctx.strokeRect(-trapS, -trapS, trapS * 2, trapS * 2);
    ctx.strokeStyle = 'rgba(42, 32, 24, 0.55)';
    ctx.lineWidth = 0.05;
    for (let x = -trapS + 0.35; x < trapS; x += 0.35) {
      ctx.beginPath();
      ctx.moveTo(x, -trapS);
      ctx.lineTo(x, trapS);
      ctx.stroke();
    }
    ctx.restore();

    ctx.beginPath();
    ctx.arc(0, 0, sandR, 0, Math.PI * 2);
    ctx.strokeStyle = '#5c5448';
    ctx.lineWidth = 0.36;
    ctx.stroke();
    ctx.strokeStyle = '#b4aa98';
    ctx.lineWidth = 0.14;
    ctx.stroke();

    // Кованые ворота выхода гладиаторов (запад и восток) с каменными проходами
    for (const sgn of [-1, 1]) {
      ctx.fillStyle = '#48423c';
      ctx.fillRect(sgn * sandR - 0.22, -0.82, 0.44, 1.64);
      ctx.strokeStyle = '#221e1a';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(sgn * sandR - 0.22, -0.82, 0.44, 1.64);
      // Железные прутья решётки-герсы
      ctx.strokeStyle = '#9aa0a8';
      ctx.lineWidth = 0.05;
      for (let gy = -0.62; gy <= 0.62; gy += 0.25) {
        ctx.beginPath();
        ctx.moveTo(sgn * sandR - 0.18, gy);
        ctx.lineTo(sgn * sandR + 0.18, gy);
        ctx.stroke();
      }
    }
  } else if (b.floorPattern === 'arcane_marble') {
    ctx.fillStyle = textures?.specialFloors.arcane ?? '#2c354d';
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    ctx.strokeStyle = 'rgba(136, 178, 224, 0.25)';
    ctx.lineWidth = 0.06;
    const sz = 1.1;
    ctx.beginPath();
    for (let y = -diag; y <= diag; y += sz) {
      ctx.moveTo(-diag, y);
      ctx.lineTo(diag, y);
    }
    for (let x = -diag; x <= diag; x += sz) {
      ctx.moveTo(x, -diag);
      ctx.lineTo(x, diag);
    }
    ctx.stroke();
  } else if (b.floorPattern === 'casino_carpet') {
    ctx.fillStyle = textures?.specialFloors.casino ?? '#6b1d2c';
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    ctx.strokeStyle = 'rgba(218, 178, 76, 0.28)';
    ctx.lineWidth = 0.08;
    const sz = 1.25;
    for (let y = -diag; y <= diag; y += sz) {
      for (let x = -diag; x <= diag; x += sz) {
        ctx.strokeRect(x + 0.15, y + 0.15, sz - 0.3, sz - 0.3);
      }
    }
  } else if (b.floorPattern === 'bath_mosaic') {
    if (textures?.specialFloors.bathMosaic) {
      ctx.fillStyle = textures.specialFloors.bathMosaic;
      ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    } else {
      ctx.fillStyle = '#d8d0c0';
      ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    }
  } else if (b.floorPattern === 'theater_wood') {
    // КОРОЛЕВСКИЙ ТЕАТР / АМФИТЕАТР (v71 — дубовый паркет + веерные ряды зрительных скамей + ковровые проходы!)
    ctx.fillStyle = textures?.floors.wood_dark ?? '#765234';
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);

    // Дуговые ярусы дубовых зрительных рядов с мягкой тенью и центральным алым проходом
    const focusY = diag * 0.38;
    const maxR = diag * 1.15;
    for (let r = 1.8; r < maxR; r += 1.08) {
      ctx.strokeStyle = 'rgba(24, 14, 8, 0.34)';
      ctx.lineWidth = 0.62;
      ctx.beginPath();
      ctx.arc(0, focusY, r + 0.08, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();

      ctx.strokeStyle = '#92673d';
      ctx.lineWidth = 0.48;
      ctx.beginPath();
      ctx.arc(0, focusY, r, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(232, 202, 152, 0.22)';
      ctx.lineWidth = 0.12;
      ctx.beginPath();
      ctx.arc(0, focusY, r - 0.14, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
    }

    // Центральный бархатный проход зрительного зала
    ctx.fillStyle = 'rgba(128, 36, 42, 0.82)';
    ctx.fillRect(-0.62, -diag, 1.24, diag * 2);
    ctx.strokeStyle = 'rgba(218, 184, 96, 0.55)';
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.54, -diag, 1.08, diag * 2);
  } else if (b.floorPattern === 'prison_slate') {
    ctx.fillStyle = '#4e5259';
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    ctx.strokeStyle = 'rgba(22, 24, 28, 0.48)';
    ctx.lineWidth = 0.08;
    const sz = 1.1;
    ctx.beginPath();
    for (let y = -diag; y <= diag; y += sz) {
      ctx.moveTo(-diag, y);
      ctx.lineTo(diag, y);
    }
    for (let x = -diag; x <= diag; x += sz) {
      ctx.moveTo(x, -diag);
      ctx.lineTo(x, diag);
    }
    ctx.stroke();
  } else if (b.floorPattern === 'hospital_tile') {
    const sz = 0.95;
    for (let y = -diag; y <= diag; y += sz) {
      const ry = Math.round(y / sz);
      for (let x = -diag; x <= diag; x += sz) {
        const rx = Math.round(x / sz);
        ctx.fillStyle = (rx + ry) % 2 === 0 ? '#e8ece6' : '#d5dfd3';
        ctx.fillRect(x, y, sz + 0.02, sz + 0.02);
      }
    }
  }

  ctx.restore();
}

export function drawHouseWallSegment(
  ctx: CanvasRenderingContext2D,
  seg: Segment,
  thickness: number,
  style: 'stone' | 'timber',
  rng: RNG,
  textures?: TexturePack
): void {
  const [a, b] = seg;
  const segLen = dist(a, b);
  if (segLen < 0.05) return;

  const dir = norm(sub(b, a));
  const ang = angleOf(dir);

  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.rotate(ang);

  // Мягкая тень от самой стены на пол
  ctx.fillStyle = 'rgba(18, 16, 22, 0.24)';
  ctx.fillRect(-thickness * 0.2, -thickness * 0.4, segLen + thickness * 0.4, thickness * 1.18);

  if (style === 'stone') {
    ctx.fillStyle = '#3d3a36';
    ctx.fillRect(-thickness * 0.3, -thickness * 0.5, segLen + thickness * 0.6, thickness);

    if (textures?.houseStoneWall ?? textures?.stoneWall) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-thickness * 0.25, -thickness * 0.48, segLen + thickness * 0.5, thickness * 0.96);
      ctx.clip();
      ctx.fillStyle = textures.houseStoneWall ?? textures.stoneWall!;
      ctx.fillRect(-thickness * 0.25, -thickness * 0.46, segLen + thickness * 0.5, thickness * 0.92);
      ctx.restore();
    } else {
      let x = 0;
      while (x < segLen) {
        const bw = Math.min(rng.range(0.45, 0.82), segLen - x);
        if (bw < 0.14) break;
        const shade = rng.int(-18, 22);
        ctx.fillStyle = `rgb(${156 + shade}, ${152 + shade}, ${144 + shade})`;
        ctx.beginPath();
        ctx.roundRect(x + 0.03, -thickness * 0.4, bw - 0.06, thickness * 0.8, 0.06);
        ctx.fill();
        x += bw;
      }
    }

    // Светлый верхний кант кладки + тёмный край
    ctx.strokeStyle = 'rgba(248, 242, 230, 0.22)';
    ctx.lineWidth = 0.06;
    ctx.beginPath();
    ctx.moveTo(0, -thickness * 0.42);
    ctx.lineTo(segLen, -thickness * 0.42);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(38, 32, 26, 0.52)';
    ctx.lineWidth = 0.055;
    ctx.strokeRect(0, -thickness * 0.5, segLen, thickness);
  } else {
    // Живописная деревянная стена из фактурного бруса (`textures.timberWall`, v66 — 0 плоской коричневой заливки!)
    ctx.fillStyle = '#4e3622';
    ctx.fillRect(-thickness * 0.24, -thickness * 0.5, segLen + thickness * 0.48, thickness);

    if (textures?.timberWall) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-thickness * 0.18, -thickness * 0.44, segLen + thickness * 0.36, thickness * 0.88);
      ctx.clip();
      ctx.fillStyle = textures.timberWall;
      ctx.fillRect(-thickness * 0.18, -thickness * 0.44, segLen + thickness * 0.36, thickness * 0.88);
      ctx.restore();
    } else {
      ctx.fillStyle = '#8a643e';
      ctx.fillRect(0, -thickness * 0.36, segLen, thickness * 0.72);
    }

    // Тёплый верхний блик на брусе и деликатный край
    ctx.fillStyle = 'rgba(244, 224, 188, 0.16)';
    ctx.fillRect(0, -thickness * 0.40, segLen, thickness * 0.22);
    ctx.strokeStyle = 'rgba(42, 28, 16, 0.54)';
    ctx.lineWidth = 0.05;
    ctx.strokeRect(0, -thickness * 0.5, segLen, thickness);

    // Аккуратные угловые дубовые стойки
    ctx.fillStyle = '#5c3f24';
    const post = thickness * 1.04;
    ctx.fillRect(-post * 0.5, -post * 0.5, post, post);
    ctx.fillRect(segLen - post * 0.5, -post * 0.5, post, post);
    ctx.fillStyle = 'rgba(232, 204, 162, 0.16)';
    ctx.fillRect(-post * 0.42, -post * 0.42, post * 0.55, post * 0.55);
    ctx.fillRect(segLen - post * 0.42, -post * 0.42, post * 0.55, post * 0.55);
  }

  ctx.restore();
}

export function drawDoorAndWindowOpenings(
  ctx: CanvasRenderingContext2D,
  floor: Floor,
  wallT: number,
  isTemple: boolean
): void {
  // Находим приблизительный центр здания, чтобы луч дневного света падал строго ВНУТРЬ комнат!
  let bCx = 0;
  let bCy = 0;
  let rc = 0;
  for (const r of floor.rooms) {
    bCx += r.center.x;
    bCy += r.center.y;
    rc++;
  }
  if (rc > 0) {
    bCx /= rc;
    bCy /= rc;
  }

  for (const w of floor.windows) {
    const segLen = dist(w.a, w.b);
    const dir = norm(sub(w.b, w.a));
    const ang = angleOf(dir);
    const wm = mid(w.a, w.b);
    // Определяем, в какую сторону локальной оси Y смотрит интерьер
    const nVec = perp(dir);
    const toCenterDot = (bCx - wm.x) * nVec.x + (bCy - wm.y) * nVec.y;
    const inSgn = toCenterDot >= 0 ? 1 : -1;

    ctx.save();
    ctx.translate(w.a.x, w.a.y);
    ctx.rotate(ang);

    // 1. Мягкий солнечный луч TacticalMap, падающий внутрь комнаты через окно!
    const beamLen = 1.95;
    const beamGrad = ctx.createLinearGradient(0, inSgn * wallT * 0.4, 0, inSgn * (wallT * 0.4 + beamLen));
    beamGrad.addColorStop(0, isTemple ? 'rgba(255, 224, 148, 0.24)' : 'rgba(255, 244, 210, 0.22)');
    beamGrad.addColorStop(0.55, 'rgba(255, 238, 194, 0.08)');
    beamGrad.addColorStop(1, 'rgba(255, 238, 194, 0)');
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(0.06, inSgn * wallT * 0.42);
    ctx.lineTo(segLen - 0.06, inSgn * wallT * 0.42);
    ctx.lineTo(segLen + 0.36, inSgn * (wallT * 0.42 + beamLen));
    ctx.lineTo(-0.36, inSgn * (wallT * 0.42 + beamLen));
    ctx.closePath();
    ctx.fill();

    // 2. Подоконник и резная рама из состаренного дуба/камня (БЕЗ яркого голубого неона!)
    ctx.fillStyle = isTemple ? '#5e5a52' : '#63462c';
    ctx.beginPath();
    ctx.roundRect(0, -wallT * 0.54, segLen, wallT * 1.08, 0.04);
    ctx.fill();

    // Приглушённое дымчатое стекло с тонким переплётом
    ctx.fillStyle = isTemple ? '#7c9eb2' : '#9ab2bc';
    ctx.fillRect(0.08, -wallT * 0.20, segLen - 0.16, wallT * 0.40);
    ctx.fillStyle = 'rgba(248, 245, 234, 0.36)';
    ctx.fillRect(0.1, -wallT * 0.18, segLen - 0.2, wallT * 0.14);
    if (isTemple) {
      ctx.fillStyle = 'rgba(222, 178, 86, 0.65)';
      ctx.fillRect(segLen * 0.36, -wallT * 0.20, segLen * 0.28, wallT * 0.40);
    }
    // Переплёт рамы по центру
    ctx.fillStyle = '#4a331f';
    ctx.fillRect(segLen * 0.5 - 0.035, -wallT * 0.28, 0.07, wallT * 0.56);

    ctx.strokeStyle = 'rgba(34, 24, 14, 0.55)';
    ctx.lineWidth = 0.045;
    ctx.strokeRect(0, -wallT * 0.54, segLen, wallT * 1.08);
    ctx.restore();
  }

  for (const d of floor.doors) {
    const segLen = dist(d.a, d.b);
    const dir = norm(sub(d.b, d.a));
    const ang = angleOf(dir);
    const thick = d.isEntrance ? wallT * 1.08 : wallT * 0.84;

    ctx.save();
    ctx.translate(d.a.x, d.a.y);
    ctx.rotate(ang);

    // Деревянный порожек в тон полу
    ctx.fillStyle = '#c4ab86';
    ctx.fillRect(0, -thick * 0.48, segLen, thick * 0.96);

    // Аккуратные косяки
    ctx.fillStyle = '#4a301a';
    ctx.fillRect(-0.07, -thick * 0.54, 0.13, thick * 1.08);
    ctx.fillRect(segLen - 0.06, -thick * 0.54, 0.13, thick * 1.08);

    // Дубовое дверное полотно с мягкой тенью
    ctx.fillStyle = 'rgba(20, 14, 10, 0.22)';
    ctx.fillRect(0.05, -0.05, segLen - 0.1, 0.22);
    ctx.fillStyle = d.isEntrance ? '#82522a' : '#9c6b3c';
    ctx.beginPath();
    ctx.roundRect(0.04, -0.09, segLen - 0.08, 0.18, 0.03);
    ctx.fill();
    ctx.strokeStyle = 'rgba(36, 22, 10, 0.48)';
    ctx.lineWidth = 0.04;
    ctx.stroke();

    ctx.restore();
  }
}

/**
 * СРОСШИЕСЯ РОЩИ ДЕРЕВЬЕВ В СТИЛЕ BLOOD LODGE:
 * Рисует все деревья в 4 общих прохода (единая мягкая тень -> общий тёмный контур силуэта рощи ->
 * насыщенная хвойно-лиственная крона -> освещённые с СЗ макушки), создавая цельные рощи вместо
 * разбросанных одинаковых зелёных шариков!
 */
function renderMergedTreeGroves(
  ctx: CanvasRenderingContext2D,
  trees: PropItem[],
  shadowIntensity: number,
  biome: BiomePalette,
  textures?: TexturePack
): void {
  if (trees.length === 0) return;

  // Если загружены живописные RGBA-спрайты крон (v62) — рисуем пышную рощу в стиле TacticalMap!
  if (textures && textures.treeSprites.length > 0) {
    if (shadowIntensity > 0.02) {
      ctx.save();
      ctx.fillStyle = `rgba(18, 22, 36, ${(0.28 * shadowIntensity).toFixed(3)})`;
      ctx.beginPath();
      for (const tr of trees) {
        const r = tr.w * 0.54;
        ctx.moveTo(tr.pos.x + r * 0.3 + r, tr.pos.y + r * 0.34);
        ctx.arc(tr.pos.x + r * 0.3, tr.pos.y + r * 0.34, r, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.restore();
    }
    for (const tr of trees) {
      const hash = Math.abs(Math.round(tr.pos.x * 13.7 + tr.pos.y * 29.3));
      const sprite = textures.treeSprites[hash % textures.treeSprites.length];
      const sz = Math.max(tr.w, tr.h) * 1.24;
      const rot = tr.angle + ((hash % 360) * Math.PI) / 180;
      ctx.save();
      ctx.translate(tr.pos.x, tr.pos.y);
      ctx.rotate(rot);
      ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
      ctx.restore();
    }
    return;
  }

  // Проход 1: Единая мягкая отбрасываемая тень всей рощи на ЮВ
  if (shadowIntensity > 0.02) {
    ctx.save();
    ctx.fillStyle = biome.isWinter
      ? `rgba(26, 40, 62, ${(0.28 * shadowIntensity).toFixed(3)})`
      : `rgba(18, 28, 16, ${(0.32 * shadowIntensity).toFixed(3)})`;
    ctx.beginPath();
    for (const tr of trees) {
      const r = tr.w * 0.5;
      ctx.moveTo(tr.pos.x + r * 0.28 + r, tr.pos.y + r * 0.34);
      ctx.arc(tr.pos.x + r * 0.28, tr.pos.y + r * 0.34, r * 1.04, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }

  // Проход 2: Общий тёмный контур силуэта сросшейся рощи
  ctx.save();
  ctx.fillStyle = biome.treeOutline;
  ctx.beginPath();
  for (const tr of trees) {
    const r = tr.w * 0.5 + 0.14;
    ctx.moveTo(tr.pos.x + r, tr.pos.y);
    ctx.arc(tr.pos.x, tr.pos.y, r, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();

  // Проход 3: Основная плотная масса кроны в палитре биома
  ctx.save();
  for (const tr of trees) {
    const r = tr.w * 0.5;
    const toneIdx = Math.abs(Math.round(tr.pos.x * 7 + tr.pos.y * 13)) % biome.treeBase.length;
    ctx.fillStyle = biome.treeBase[toneIdx];
    ctx.beginPath();
    ctx.arc(tr.pos.x, tr.pos.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Проход 4: Солнечные СЗ-верхушки / снежные шапки и блики листвы
  ctx.save();
  for (const tr of trees) {
    const r = tr.w * 0.5;
    const toneIdx = Math.abs(Math.round(tr.pos.x * 11 + tr.pos.y * 5)) % biome.treeMid.length;
    ctx.fillStyle = biome.treeMid[toneIdx];
    ctx.beginPath();
    ctx.arc(tr.pos.x - r * 0.15, tr.pos.y - r * 0.17, r * 0.72, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = biome.treeHighlight;
    ctx.beginPath();
    ctx.arc(tr.pos.x - r * 0.24, tr.pos.y - r * 0.26, r * (biome.isWinter ? 0.46 : 0.36), 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(20, 30, 22, 0.28)';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.arc(tr.pos.x, tr.pos.y, r * 0.88, 0.2, 1.85);
    ctx.stroke();
  }
  ctx.restore();
}

export function getBuildingFloorForLevel(b: Building, level: number): Floor | null {
  if (!b.floors || b.floors.length === 0) return null;
  const exact = b.floors.find((f) => f.level === level);
  if (exact) return exact;
  const f0 = b.floors.find((f) => f.level === 0);
  return f0 ?? b.floors[0];
}

/**
 * Отрисовка синхронизированных винтовых (башенных) и маршевых лестниц с направлением вверх/вниз.
 */
/**
 * АРХИТЕКТУРНЫЙ РЕНДЕР ВСЕХ ТИПОВ ЛЕСТНИЦ (v70):
 * 1. `curved_wall` — изогнутая каменная лестница вдоль внутренней круглой стены башни (1-в-1 как на референсе!)
 * 2. `turret_spiral` — пристроенная круглая каменная башенка с круговой лестницей для особняков/дворцов/замков!
 * 3. `recessed_l` / `straight` — капитальная лестничная клетка со стенами-ограждениями, площадкой и тенями (как The Salty Wanderer Inn!)
 */
export function drawStaircaseSpec(
  ctx: CanvasRenderingContext2D,
  st: StaircaseSpec,
  highlight = false,
  textures?: TexturePack
): void {
  ctx.save();
  ctx.translate(st.pos.x, st.pos.y);

  // 1. КРУГОВАЯ ЛЕСТНИЦА ВДОЛЬ ВНУТРЕННЕЙ СТЕНЫ БАШНИ (1-в-1 как на референсе башни!)
  if (st.kind === 'curved_wall') {
    const rOut = st.radius;
    const rIn = st.innerRadius ?? Math.max(0.8, rOut - st.width);
    const a0 = st.arcStart ?? 0;
    const span = st.arcSpan ?? Math.PI * 0.58;
    const steps = 14;

    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, rOut, a0, a0 + span, false);
    ctx.arc(0, 0, Math.max(0.2, rIn - 0.22), a0 + span, a0, true);
    ctx.closePath();
    ctx.fillStyle = 'rgba(12, 14, 22, 0.34)';
    ctx.fill();
    ctx.restore();

    for (let i = 0; i < steps; i++) {
      const sa = a0 + (i / steps) * span;
      const sb = a0 + ((i + 1) / steps) * span;
      const t = i / (steps - 1);
      // Тёплый тёсаный песчаник/известняк с глубоким перепадом высоты
      const v = Math.round(126 + t * 76);

      ctx.beginPath();
      ctx.arc(0, 0, rOut, sa, sb, false);
      ctx.arc(0, 0, rIn, sb, sa, true);
      ctx.closePath();
      ctx.fillStyle = `rgb(${v}, ${v - 10}, ${v - 22})`;
      ctx.fill();

      ctx.strokeStyle = 'rgba(34, 30, 26, 0.72)';
      ctx.lineWidth = 0.055;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(Math.cos(sb - 0.012) * rIn, Math.sin(sb - 0.012) * rIn);
      ctx.lineTo(Math.cos(sb - 0.012) * rOut, Math.sin(sb - 0.012) * rOut);
      ctx.strokeStyle = 'rgba(248, 244, 232, 0.28)';
      ctx.lineWidth = 0.04;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(0, 0, rIn, a0, a0 + span, false);
    ctx.strokeStyle = highlight ? '#ffe484' : '#3a3530';
    ctx.lineWidth = highlight ? 0.22 : 0.18;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, rIn, a0, a0 + span, false);
    ctx.strokeStyle = '#b4aca0';
    ctx.lineWidth = 0.10;
    ctx.stroke();

    for (const endA of [a0, a0 + span]) {
      const px = Math.cos(endA) * rIn;
      const py = Math.sin(endA) * rIn;
      ctx.fillStyle = '#9c9589';
      ctx.strokeStyle = '#2c2722';
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      ctx.arc(px, py, 0.14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  // 2. ПРИСТРОЕННАЯ КРУГЛАЯ БАШЕНКА С КРУГОВОЙ ЛЕСТНИЦЕЙ (для домов с башней, особняков и дворцов!)
  if (st.kind === 'turret_spiral') {
    const rOut = st.radius;
    const wallT = Math.max(0.24, rOut * 0.20);
    const rIn = rOut - wallT;
    const rCore = Math.max(0.24, rOut * 0.22);
    const openA = st.angle;
    const halfOpen = 0.44;
    const aStart = openA + halfOpen;
    const aSpan = Math.PI * 2 - halfOpen * 2;
    const steps = 13;

    ctx.fillStyle = 'rgba(14, 16, 24, 0.34)';
    ctx.beginPath();
    ctx.arc(0.14, 0.16, rOut + 0.06, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#7e786e';
    ctx.beginPath();
    ctx.arc(0, 0, rIn, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < steps; i++) {
      const sa = aStart + (i / steps) * aSpan;
      const sb = aStart + ((i + 1) / steps) * aSpan;
      const t = i / (steps - 1);
      const v = Math.round(104 + t * 92);

      ctx.beginPath();
      ctx.arc(0, 0, rIn, sa, sb, false);
      ctx.arc(0, 0, rCore, sb, sa, true);
      ctx.closePath();
      ctx.fillStyle = `rgb(${v}, ${v - 5}, ${v - 11})`;
      ctx.fill();
      ctx.strokeStyle = 'rgba(34, 30, 26, 0.65)';
      ctx.lineWidth = 0.045;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(0, 0, rOut, openA - halfOpen, openA + halfOpen, false);
    ctx.arc(0, 0, rCore, openA + halfOpen, openA - halfOpen, true);
    ctx.closePath();
    ctx.fillStyle = '#c4bcb0';
    ctx.fill();
    ctx.strokeStyle = 'rgba(48, 42, 36, 0.42)';
    ctx.lineWidth = 0.04;
    ctx.stroke();

    const blockCount = 12;
    for (let i = 0; i < blockCount; i++) {
      const ba0 = aStart + (i / blockCount) * aSpan;
      const ba1 = aStart + ((i + 1) / blockCount) * aSpan;
      const sh = ((i * 17) % 18) - 9;
      ctx.beginPath();
      ctx.arc(0, 0, rOut, ba0, ba1, false);
      ctx.arc(0, 0, rIn, ba1, ba0, true);
      ctx.closePath();
      ctx.fillStyle = `rgb(${150 + sh}, ${144 + sh}, ${134 + sh})`;
      ctx.fill();
      ctx.strokeStyle = highlight ? '#ffe484' : '#2a2621';
      ctx.lineWidth = highlight ? 0.09 : 0.055;
      ctx.stroke();
    }

    ctx.fillStyle = '#8b8479';
    ctx.strokeStyle = '#2a2621';
    ctx.lineWidth = 0.06;
    ctx.beginPath();
    ctx.arc(0, 0, rCore, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#b4aca0';
    ctx.beginPath();
    ctx.arc(-rCore * 0.16, -rCore * 0.16, rCore * 0.55, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
    return;
  }

  // 3. ВСТРОЕННАЯ ЛЕСТНИЧНАЯ КЛЕТКА С ПЛОЩАДКОЙ И СТЕНАМИ-ОГРАЖДЕНИЯМИ (`recessed_l` / `straight`)
  if (st.kind === 'recessed_l' || st.kind === 'straight') {
    ctx.rotate(st.angle);
    const hl = st.length * 0.5;
    const hw = st.width * 0.5;
    const isStone = st.material === 'stone';

    ctx.fillStyle = 'rgba(18, 14, 10, 0.28)';
    ctx.fillRect(-hl + 0.07, -hw + 0.08, st.length, st.width);

    const landW = Math.min(0.68, st.length * 0.28);
    const flightL = st.length - landW;

    ctx.fillStyle = isStone ? '#564c3e' : '#3a2716';
    ctx.fillRect(-hl, -hw, st.length, st.width);

    const landX = hl - landW;
    ctx.fillStyle = isStone ? '#cbbda2' : '#c49b68';
    ctx.fillRect(landX, -hw + 0.1, landW - 0.1, st.width - 0.2);
    ctx.strokeStyle = isStone ? 'rgba(54, 48, 42, 0.42)' : 'rgba(66, 44, 24, 0.42)';
    ctx.lineWidth = 0.04;
    for (let y = -hw + 0.26; y < hw - 0.16; y += 0.18) {
      ctx.beginPath();
      ctx.moveTo(landX, y);
      ctx.lineTo(hl - 0.1, y);
      ctx.stroke();
    }

    const steps = 9;
    const sw = (flightL - 0.08) / steps;
    for (let s = 0; s < steps; s++) {
      const t = s / (steps - 1);
      const x0 = -hl + 0.08 + s * sw;
      if (isStone) {
        // Тёплый резной песчаник/известняк (0 холодного "железного" блеска!)
        const v = Math.round(142 + t * 62);
        ctx.fillStyle = `rgb(${v}, ${v - 11}, ${v - 26})`;
      } else {
        ctx.fillStyle = `rgb(${Math.round(106 + t * 88)}, ${Math.round(76 + t * 68)}, ${Math.round(46 + t * 44)})`;
      }
      ctx.fillRect(x0, -hw + 0.12, sw - 0.015, st.width - 0.24);
      ctx.fillStyle = 'rgba(24, 16, 10, 0.42)';
      ctx.fillRect(x0, -hw + 0.12, Math.max(0.035, sw * 0.22), st.width - 0.24);
      ctx.fillStyle = 'rgba(248, 240, 220, 0.22)';
      ctx.fillRect(x0 + sw - 0.045, -hw + 0.12, 0.03, st.width - 0.24);
    }

    const railCol = isStone ? '#9e907a' : '#6c4928';
    const railHi = isStone ? '#cbbda4' : '#9c7246';
    ctx.fillStyle = railCol;
    ctx.fillRect(-hl, -hw, st.length, 0.13);
    ctx.fillRect(-hl, hw - 0.13, st.length, 0.13);
    ctx.fillRect(hl - 0.13, -hw, 0.13, st.width);
    ctx.fillStyle = railHi;
    ctx.fillRect(-hl + 0.04, -hw + 0.03, st.length - 0.08, 0.05);
    ctx.fillRect(-hl + 0.04, hw - 0.10, st.length - 0.08, 0.05);

    ctx.fillStyle = isStone ? '#bfb096' : '#855c34';
    ctx.strokeStyle = 'rgba(34, 24, 14, 0.65)';
    ctx.lineWidth = 0.04;
    for (const px of [-hl, landX - 0.08, hl - 0.16]) {
      for (const py of [-hw - 0.02, hw - 0.14]) {
        ctx.fillRect(px, py, 0.16, 0.16);
        ctx.strokeRect(px, py, 0.16, 0.16);
      }
    }

    if (highlight) {
      ctx.strokeStyle = '#ffe484';
      ctx.lineWidth = 0.12;
      ctx.strokeRect(-hl, -hw, st.length, st.width);
    }
    ctx.restore();
    return;
  }

  const sp = textures?.propSprites;
  if (sp?.stairs_spiral) {
    ctx.rotate(st.angle);
    const sz = st.radius * 2.24;
    ctx.drawImage(sp.stairs_spiral, -sz * 0.5, -sz * 0.5, sz, sz);
  }
  ctx.restore();
}

export function renderBuildingsAndProps(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const shadow = city.config.shadowIntensity;
  const roofMode = city.config.roofMode;
  const rng = new RNG(city.config.seed ^ 0x77b12f);
  const richFloors = createHandcraftedFloorPatterns(ctx, city.config.seed);

  const shouldDrawRoof = (b: Building): boolean => {
    if (roofMode === 'interiors_all') return false;
    if (roofMode === 'roofs_all') return true;
    return !b.isLandmark;
  };

  for (const b of city.buildings) {
    renderBuildingYard(ctx, b, textures);
  }

  const biome = textures.biome;

  // Мягкая земляно-мшистая отмостка-фундамент под КАЖДЫМ зданием (вживляет дома в траву/снег как в TacticalMap!)
  if (textures.dirt) {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = textures.dirt;
    for (const b of city.buildings) {
      tracePoly(ctx, b.footprint);
      ctx.globalAlpha = 0.24;
      ctx.lineWidth = 1.65;
      ctx.stroke();
      ctx.globalAlpha = 0.36;
      ctx.lineWidth = 0.82;
      ctx.stroke();
    }
    ctx.restore();
  }

  if (shadow > 0.02) {
    for (const b of city.buildings) {
      const isMonument =
        b.type === 'castle' || b.type === 'temple' || b.type === 'townhall' || b.type === 'manor';
      const off = b.type === 'castle' ? 1.0 : isMonument ? 0.78 : 0.56;
      // Мягкая контактная AO-тень вокруг фундамента (вживляет здания в текстуру грунта!)
      ctx.save();
      tracePoly(ctx, b.footprint);
      ctx.strokeStyle = biome.isWinter
        ? `rgba(28, 42, 66, ${(0.22 * shadow).toFixed(3)})`
        : `rgba(18, 22, 14, ${(0.24 * shadow).toFixed(3)})`;
      ctx.lineWidth = isMonument ? 0.72 : 0.48;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();

      // Трёхслойная мягкая прохладная тень TacticalMap на ЮВ (эффект мягкой полутени на брусчатке!)
      const layers: [number, number][] = [
        [0.45, 0.16],
        [0.85, 0.15],
        [1.25, 0.11],
      ];
      for (const [mult, alpha] of layers) {
        ctx.save();
        ctx.fillStyle = `rgba(16, 20, 38, ${(alpha * (isMonument ? 1.25 : 1.0) * shadow).toFixed(3)})`;
        ctx.translate(off * mult, off * 1.12 * mult);
        tracePoly(ctx, b.footprint);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  const activeFloorLvl = city.config.activeFloorLevel ?? 0;

  for (const b of city.buildings) {
    if (shouldDrawRoof(b)) continue;
    const floor = getBuildingFloorForLevel(b, activeFloorLvl);
    if (!floor) continue;

    let drewStairs = false;
    for (const room of floor.rooms) {
      ctx.save();
      tracePoly(ctx, room.polygon);
      ctx.clip();

      if (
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

      if (shadow > 0.02) {
        tracePoly(ctx, room.polygon);
        ctx.strokeStyle = `rgba(20, 14, 8, ${0.42 * shadow})`;
        ctx.lineWidth = 0.78;
        ctx.stroke();

        ctx.save();
        ctx.translate(0.24, 0.28);
        tracePoly(ctx, room.polygon);
        ctx.strokeStyle = `rgba(16, 10, 6, ${0.28 * shadow})`;
        ctx.lineWidth = 0.56;
        ctx.stroke();
        ctx.restore();
      }

      // Тёплый золотистый свет TacticalMap внутри обжитой комнаты (контрастирует с прохладной улицей!)
      if (floor.level >= 0) {
        const rbb = polyBounds(room.polygon);
        const lightR = Math.max(1.8, Math.hypot(rbb.w, rbb.h) * 0.52);
        const warmPool = ctx.createRadialGradient(room.center.x, room.center.y, 0.15, room.center.x, room.center.y, lightR);
        warmPool.addColorStop(0, 'rgba(255, 232, 168, 0.24)');
        warmPool.addColorStop(0.6, 'rgba(246, 206, 134, 0.08)');
        warmPool.addColorStop(1, 'rgba(42, 26, 14, 0.14)');
        ctx.fillStyle = warmPool;
        ctx.fill();
      }

      for (const prop of room.props) {
        drawProp(ctx, prop, shadow, biome, textures);
      }

      // Лестницы рисуются строго через новую систему `floor.stairs` (`curved_wall` / `turret_spiral` / `recessed_l`)!
      void drawInteriorStaircase;
      void drewStairs;

      ctx.restore();
    }

    // Отрисовываем синхронизированные винтовые/маршевые лестницы этажа поверх полов
    if (floor.stairs && floor.stairs.length > 0) {
      for (const st of floor.stairs) {
        drawStaircaseSpec(ctx, st, false, textures);
      }
    }
  }

  for (const b of city.buildings) {
    if (shouldDrawRoof(b)) {
      drawShingledRoof(ctx, b, rng.fork(b.footprint.length * 19 + 5), biome, textures);
      if (b.awningEdge) {
        renderLandmarkAccents(
          ctx,
          {
            ...b,
            columns: undefined,
            stepsEdge: undefined,
            stallDividers: undefined,
            buttresses: undefined,
          },
          shadow,
          textures
        );
      }
      continue;
    }

    const floor = getBuildingFloorForLevel(b, activeFloorLvl);
    if (!floor) continue;

    const isCastle = b.type === 'castle';
    const isTemple = b.type === 'temple';
    const isMonument = isCastle || isTemple || b.type === 'townhall' || b.type === 'manor' || Boolean(b.isLighthouse);
    const outerWallT = isCastle || b.isLighthouse ? 0.76 : isMonument ? 0.58 : 0.46;
    const innerWallT = isCastle ? 0.36 : 0.26;

    for (const seg of floor.innerWalls) {
      drawHouseWallSegment(ctx, seg, innerWallT, isCastle ? 'stone' : 'timber', rng, textures);
    }
    for (const seg of floor.outerWalls) {
      drawHouseWallSegment(ctx, seg, outerWallT, b.wallStyle, rng, textures);
    }

    // Аккуратные угловые стыки TacticalMap: круглые башенки ТОЛЬКО у замков/храмов;
    // у обычных домов — аккуратные квадратные каменные русты / дубовые угловые балки (0 уродливых кругляшков!)
    const fpLen = b.footprint.length;
    const buttSprCorner = textures.propSprites.buttress ?? null;
    for (let fi = 0; fi < fpLen; fi++) {
      const pt = b.footprint[fi];
      const prevPt = b.footprint[(fi - 1 + fpLen) % fpLen];
      const nextPt = b.footprint[(fi + 1) % fpLen];
      const v1 = norm(sub(pt, prevPt));
      const v2 = norm(sub(nextPt, pt));
      const turnCos = v1.x * v2.x + v1.y * v2.y;
      // Пропускаем плавные дуговые вершины круглых башен, Колизея и апсиды храма (гладкая каменная стена без "шестерёнки" из квадратов!)
      if ((isTemple || b.type === 'mages_guild' || b.type === 'arena' || b.isLighthouse) && turnCos > 0.68) continue;

      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(b.rotation);
      if (isCastle) {
        const r = outerWallT * 0.88;
        if (buttSprCorner) {
          ctx.drawImage(buttSprCorner, -r, -r, r * 2, r * 2);
        } else {
          ctx.fillStyle = textures.stoneWall ?? '#8e8980';
          ctx.beginPath();
          ctx.arc(0, 0, r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (isTemple) {
        const sz = outerWallT * 1.18;
        if (buttSprCorner) {
          ctx.drawImage(buttSprCorner, -sz * 0.5, -sz * 0.5, sz, sz);
        } else {
          ctx.fillStyle = '#9e978b';
          ctx.fillRect(-sz * 0.45, -sz * 0.45, sz * 0.9, sz * 0.9);
        }
      } else if (b.wallStyle === 'stone') {
        const q = outerWallT * 0.52;
        ctx.fillStyle = '#9e978b';
        ctx.beginPath();
        ctx.roundRect(-q, -q, q * 2, q * 2, 0.06);
        ctx.fill();
        ctx.strokeStyle = 'rgba(36, 32, 26, 0.52)';
        ctx.lineWidth = 0.05;
        ctx.stroke();
      } else {
        const q = outerWallT * 0.48;
        ctx.fillStyle = '#5c3c22';
        ctx.fillRect(-q, -q, q * 2, q * 2);
        ctx.fillStyle = 'rgba(232, 200, 152, 0.18)';
        ctx.fillRect(-q + 0.04, -q + 0.04, q * 1.1, q * 1.1);
        ctx.strokeStyle = 'rgba(32, 20, 10, 0.52)';
        ctx.lineWidth = 0.045;
        ctx.strokeRect(-q, -q, q * 2, q * 2);
      }
      ctx.restore();
    }

    drawDoorAndWindowOpenings(ctx, floor, outerWallT, isTemple);
    renderLandmarkAccents(ctx, b, shadow, textures);

    // Внутренняя центральная каменная винтовая лестница наверх в фонарную башню Большого Маяка!
    if (b.isLighthouse) {
      const lc = polyCentroid(b.footprint);
      ctx.save();
      ctx.translate(lc.x, lc.y);
      const sr = 1.65;
      ctx.fillStyle = '#a69f92';
      ctx.strokeStyle = '#24201c';
      ctx.lineWidth = 0.1;
      ctx.beginPath();
      ctx.arc(0, 0, sr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Ступени винтовой лестницы
      ctx.strokeStyle = 'rgba(42, 36, 30, 0.65)';
      ctx.lineWidth = 0.08;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 0.42, Math.sin(a) * 0.42);
        ctx.lineTo(Math.cos(a) * sr, Math.sin(a) * sr);
        ctx.stroke();
      }
      // Центральный опорный столб лестницы
      ctx.fillStyle = '#756f64';
      ctx.beginPath();
      ctx.arc(0, 0, 0.44, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  for (const pr of city.streetProps) {
    if (pr.kind !== 'tree' && pr.kind !== 'bush' && pr.kind !== 'hedge' && pr.kind !== 'lamp') {
      drawProp(ctx, pr, shadow, biome, textures);
    }
  }
  for (const pr of city.streetProps) {
    if (pr.kind === 'bush' || pr.kind === 'hedge') {
      drawProp(ctx, pr, shadow, biome, textures);
    }
  }
  for (const pr of city.streetProps) {
    if (pr.kind === 'lamp') {
      drawProp(ctx, pr, shadow, biome, textures);
    }
  }
  const trees = city.streetProps.filter((pr) => pr.kind === 'tree');
  if ((city.isVillageStyle || city.config.riversOnlyMode) && trees.length > 0) {
    renderMergedTreeGroves(ctx, trees, shadow, biome, textures);
  } else {
    for (const pr of trees) {
      drawProp(ctx, pr, shadow, biome, textures);
    }
  }
}
