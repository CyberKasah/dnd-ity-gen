import { RNG } from '../core/rng';
import { offsetPoly, pointInPoly, polyArea, polyBounds, polyCentroid, polyEdges } from '../core/poly';
import { add, angleOf, dist, mid, norm, perp, scale, sub } from '../core/vec';
import type { Building, CityData, Floor, FloorMaterial, PropItem, Room, Segment } from '../types';
import { tracePoly } from './terrain';
import type { TexturePack } from './textures';

/** Создаёт тёплые фактурные D&D-полы (золотой дуб, тёмный орех, плитняк кухни/собора) */
function createHandcraftedFloorPatterns(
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
    wood_light: makePlanks([196, 142, 86], '#4d3018', 0x11aa22),
    wood_dark: makePlanks([158, 106, 62], '#38210f', 0x22bb33),
    stone_tile: makeStoneFlag([172, 168, 158], 0x33cc44),
    warm_tile: makeStoneFlag([194, 174, 136], 0x44dd55),
    dirt: makeStoneFlag([134, 114, 84], 0x55ee66),
  };
}

function drawPropLocal(
  ctx: CanvasRenderingContext2D,
  prop: PropItem,
  shadowAlpha: number
): void {
  const { kind, w, h, color } = prop;
  const hw = w * 0.5;
  const hh = h * 0.5;

  if (kind === 'rug') {
    ctx.fillStyle = color ?? '#7c2d2d';
    ctx.fillRect(-hw, -hh, w, h);
    ctx.strokeStyle = 'rgba(240, 212, 152, 0.65)';
    ctx.lineWidth = 0.08;
    ctx.strokeRect(-hw + 0.14, -hh + 0.14, w - 0.28, h - 0.28);
    ctx.strokeStyle = 'rgba(240, 212, 152, 0.32)';
    ctx.lineWidth = 0.05;
    ctx.strokeRect(-hw + 0.28, -hh + 0.28, w - 0.56, h - 0.56);
    ctx.strokeStyle = 'rgba(224, 206, 170, 0.58)';
    ctx.lineWidth = 0.05;
    for (let y = -hh + 0.1; y <= hh - 0.1; y += 0.2) {
      ctx.beginPath();
      ctx.moveTo(-hw - 0.11, y);
      ctx.lineTo(-hw, y);
      ctx.moveTo(hw, y);
      ctx.lineTo(hw + 0.11, y);
      ctx.stroke();
    }
    return;
  }

  if (shadowAlpha > 0.01 && kind !== 'lamp') {
    ctx.save();
    ctx.fillStyle = `rgba(12, 10, 8, ${shadowAlpha * 0.45})`;
    const off = kind === 'tree' ? 0.42 : kind === 'bush' || kind === 'hedge' ? 0.2 : 0.13;
    if (
      kind === 'barrel' ||
      kind === 'round_table' ||
      kind === 'well' ||
      kind === 'fountain' ||
      kind === 'statue' ||
      kind === 'tree' ||
      kind === 'bush' ||
      kind === 'coal_pile' ||
      kind === 'boulder'
    ) {
      ctx.beginPath();
      ctx.arc(off, off, hw * (kind === 'tree' ? 0.96 : 1.04), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(-hw + off, -hh + off, w, h);
    }
    ctx.restore();
  }

  switch (kind) {
    case 'bed': {
      ctx.fillStyle = '#57361a';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.fillStyle = '#e5dccb';
      ctx.fillRect(-hw + 0.1, -hh + 0.12, w - 0.2, h - 0.24);
      ctx.fillStyle = '#f7f2e6';
      ctx.strokeStyle = 'rgba(70,56,42,0.4)';
      ctx.lineWidth = 0.04;
      ctx.beginPath();
      ctx.roundRect(-hw + 0.16, -hh + 0.16, w - 0.32, h * 0.24, 0.12);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color ?? '#823232';
      ctx.fillRect(-hw + 0.1, -hh + h * 0.38, w - 0.2, h * 0.52);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(-hw + 0.1, -hh + h * 0.38, w - 0.2, 0.14);
      ctx.strokeStyle = '#1f140b';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'table':
    case 'feast_table': {
      const isFeast = kind === 'feast_table';
      const seats = Math.max(2, Math.floor(w / (isFeast ? 0.68 : 0.8)));

      for (let i = 0; i < seats; i++) {
        const sx = -hw + ((i + 0.5) / seats) * w;
        const jTop = (((i * 7) % 3) - 1) * 0.09;
        const jBot = (((i * 5) % 3) - 1) * 0.09;
        for (const [sy, rotJ] of [
          [-hh - 0.14, jTop],
          [hh + 0.14, jBot],
        ] as [number, number][]) {
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(rotJ);
          ctx.fillStyle = '#6b4525';
          ctx.strokeStyle = '#241409';
          ctx.lineWidth = 0.05;
          ctx.fillRect(-0.2, -0.17, 0.4, 0.34);
          ctx.strokeRect(-0.2, -0.17, 0.4, 0.34);
          ctx.restore();
        }
      }

      ctx.fillStyle = isFeast ? '#8c5a30' : '#966538';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#241509';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);

      ctx.strokeStyle = 'rgba(42, 24, 10, 0.36)';
      ctx.lineWidth = 0.045;
      ctx.beginPath();
      ctx.moveTo(-hw, -hh * 0.32);
      ctx.lineTo(hw, -hh * 0.32);
      ctx.moveTo(-hw, hh * 0.32);
      ctx.lineTo(hw, hh * 0.32);
      ctx.stroke();

      for (let i = 0; i < seats; i++) {
        const sx = -hw + ((i + 0.5) / seats) * w;
        ctx.fillStyle = '#ece6d8';
        ctx.beginPath();
        ctx.arc(sx, -hh * 0.55, 0.11, 0, Math.PI * 2);
        ctx.arc(sx, hh * 0.55, 0.11, 0, Math.PI * 2);
        ctx.fill();
        if (i % 2 === 0) {
          ctx.fillStyle = '#cfa042';
          ctx.beginPath();
          ctx.arc(sx + 0.16, -hh * 0.42, 0.055, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      const candles = isFeast ? [-hw * 0.45, 0, hw * 0.45] : [0];
      for (const cx of candles) {
        const cGlow = ctx.createRadialGradient(cx, 0, 0.02, cx, 0, 0.72);
        cGlow.addColorStop(0, 'rgba(255, 206, 98, 0.55)');
        cGlow.addColorStop(0.55, 'rgba(240, 140, 36, 0.18)');
        cGlow.addColorStop(1, 'rgba(240, 130, 30, 0)');
        ctx.fillStyle = cGlow;
        ctx.beginPath();
        ctx.arc(cx, 0, 0.72, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff2b2';
        ctx.beginPath();
        ctx.arc(cx, 0, 0.075, 0, Math.PI * 2);
        ctx.fill();
      }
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
      const haloR = Math.max(w, h) * 1.85;
      const halo = ctx.createRadialGradient(0, 0, 0.1, 0, 0, haloR);
      halo.addColorStop(0, 'rgba(255, 184, 62, 0.52)');
      halo.addColorStop(0.45, 'rgba(240, 112, 24, 0.22)');
      halo.addColorStop(1, 'rgba(220, 80, 16, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#756f66';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#211e1b';
      ctx.lineWidth = 0.09;
      ctx.strokeRect(-hw, -hh, w, h);

      ctx.fillStyle = '#a69d8f';
      const stones = 4;
      for (let i = 0; i < stones; i++) {
        const sx = -hw + 0.06 + (i / stones) * (w - 0.12);
        ctx.fillRect(sx, -hh + 0.05, (w - 0.24) / stones, 0.22);
        ctx.fillRect(sx, hh - 0.27, (w - 0.24) / stones, 0.22);
      }

      ctx.fillStyle = '#261a14';
      ctx.fillRect(-hw * 0.62, -hh * 0.56, w * 0.62, h * 0.56);

      const grad = ctx.createRadialGradient(0, 0, 0.04, 0, 0, Math.max(hw, hh) * 0.72);
      grad.addColorStop(0, 'rgba(255, 242, 146, 1)');
      grad.addColorStop(0.42, 'rgba(255, 148, 32, 0.94)');
      grad.addColorStop(0.82, 'rgba(212, 58, 16, 0.75)');
      grad.addColorStop(1, 'rgba(180, 40, 10, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(hw, hh) * 0.72, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'bookshelf': {
      ctx.fillStyle = '#57361a';
      ctx.fillRect(-hw, -hh, w, h);
      const bookCols = ['#96342c', '#345c82', '#44703e', '#a88430', '#6e4074'];
      const count = Math.max(4, Math.floor(w / 0.23));
      const bw = (w - 0.16) / count;
      for (let i = 0; i < count; i++) {
        ctx.fillStyle = bookCols[i % bookCols.length];
        ctx.fillRect(-hw + 0.08 + i * bw, -hh + 0.1, bw - 0.04, h - 0.2);
      }
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'bench': {
      ctx.fillStyle = '#855930';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'pew': {
      ctx.fillStyle = '#754b26';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.fillStyle = '#4c2e14';
      ctx.fillRect(-hw, -hh, w, h * 0.34);
      ctx.strokeStyle = '#211307';
      ctx.lineWidth = 0.065;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'barrel': {
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = '#85562c';
      ctx.fill();
      ctx.strokeStyle = '#242220';
      ctx.lineWidth = 0.085;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.68, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(38, 22, 10, 0.6)';
      ctx.lineWidth = 0.055;
      ctx.stroke();
      break;
    }

    case 'crate': {
      ctx.fillStyle = '#a67948';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#26170a';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#5c3c1e';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.moveTo(-hw + 0.06, -hh + 0.06);
      ctx.lineTo(hw - 0.06, hh - 0.06);
      ctx.moveTo(hw - 0.06, -hh + 0.06);
      ctx.lineTo(-hw + 0.06, hh - 0.06);
      ctx.stroke();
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
      const glow = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1.75);
      glow.addColorStop(0, 'rgba(255, 214, 116, 0.42)');
      glow.addColorStop(0.55, 'rgba(245, 178, 72, 0.16)');
      glow.addColorStop(1, 'rgba(245, 178, 72, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 1.75, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, 0.16, 0, Math.PI * 2);
      ctx.fillStyle = '#242220';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 0.095, 0, Math.PI * 2);
      ctx.fillStyle = '#ffe594';
      ctx.fill();
      break;
    }

    case 'hedge': {
      ctx.fillStyle = '#265424';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, hh * 0.85);
      ctx.fill();
      ctx.fillStyle = '#48883a';
      ctx.beginPath();
      ctx.roundRect(-hw + 0.08, -hh + 0.06, w - 0.16, h * 0.72, hh * 0.65);
      ctx.fill();
      ctx.strokeStyle = '#193617';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, hh * 0.85);
      ctx.stroke();
      break;
    }

    case 'bush': {
      ctx.fillStyle = '#275926';
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * hw * 0.28, Math.sin(a) * hw * 0.28, hw * 0.58, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#4d913e';
      ctx.beginPath();
      ctx.arc(-hw * 0.12, -hw * 0.12, hw * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(154, 214, 102, 0.55)';
      ctx.beginPath();
      ctx.arc(-hw * 0.22, -hw * 0.22, hw * 0.28, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'tree': {
      const lobes = 7;
      ctx.fillStyle = '#214f25';
      ctx.strokeStyle = '#153318';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      for (let i = 0; i < lobes; i++) {
        const a = (i / lobes) * Math.PI * 2;
        const r = hw * (i % 2 === 0 ? 0.62 : 0.54);
        ctx.moveTo(Math.cos(a) * hw * 0.34 + r, Math.sin(a) * hw * 0.34);
        ctx.arc(Math.cos(a) * hw * 0.34, Math.sin(a) * hw * 0.34, r, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#3c7d34';
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.5;
        ctx.beginPath();
        ctx.arc(
          Math.cos(a) * hw * 0.28 - hw * 0.12,
          Math.sin(a) * hw * 0.28 - hw * 0.12,
          hw * 0.42,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      ctx.fillStyle = '#6db548';
      ctx.beginPath();
      ctx.arc(-hw * 0.2, -hw * 0.2, hw * 0.34, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(176, 228, 118, 0.5)';
      ctx.beginPath();
      ctx.arc(-hw * 0.26, -hw * 0.26, hw * 0.18, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'bathtub': {
      // Деревянно-медная овальная ванна с тёплой бирюзовой водой, медными обручами и полотенцем!
      ctx.fillStyle = '#704a26';
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Вода внутри ванны
      ctx.fillStyle = '#47a6bd';
      ctx.beginPath();
      ctx.ellipse(0, 0, hw * 0.82, hh * 0.76, 0, 0, Math.PI * 2);
      ctx.fill();

      // Лёгкая белая пена/блик пара
      ctx.fillStyle = 'rgba(232, 250, 255, 0.55)';
      ctx.beginPath();
      ctx.ellipse(-hw * 0.2, -hh * 0.15, hw * 0.38, hh * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();

      // Медный край / кран и сложенное белое полотенце на бортике
      ctx.fillStyle = '#c99742';
      ctx.beginPath();
      ctx.arc(hw * 0.72, 0, 0.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#efe8d8';
      ctx.strokeStyle = '#6b6356';
      ctx.lineWidth = 0.04;
      ctx.fillRect(-hw * 0.95, -hh * 0.4, 0.24, hh * 0.8);
      ctx.strokeRect(-hw * 0.95, -hh * 0.4, 0.24, hh * 0.8);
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
  }
}

export function drawProp(
  ctx: CanvasRenderingContext2D,
  prop: PropItem,
  shadowAlpha: number
): void {
  ctx.save();
  ctx.translate(prop.pos.x, prop.pos.y);
  ctx.rotate(prop.angle);
  drawPropLocal(ctx, prop, shadowAlpha);
  ctx.restore();
}

/**
 * КАМЕННАЯ ЗУБЧАТАЯ КРЫША-ТЕРРАСА ЗАМКА / ДОНЖОНА:
 * Вместо скатной деревенской черепицы у замка — плоская боевая кровля из каменных плит,
 * зубчатый парапет (мерлоны) по периметру, 4 угловые турели, люк лестницы и геральдическое знамя!
 */
function drawCastleBattlementRoof(ctx: CanvasRenderingContext2D, b: Building): void {
  const poly = b.footprint;
  if (poly.length < 3) return;
  const bb = polyBounds(poly);
  const c = polyCentroid(poly);
  const era = b.castleEra ?? 'medieval';

  ctx.save();

  if (era === 'gothic' || era === 'late_medieval') {
    // === ГОТИКА (тёмно-графитовый крутой шифер со шпилями) И ПОЗДНЕЕ СРЕДНЕВЕКОВЬЕ / ШАТО (синий мансардный сланец с золотым гребнем!) ===
    const isChateau = era === 'late_medieval';
    tracePoly(ctx, poly);
    ctx.fillStyle = isChateau ? '#364b68' : '#2e3545';
    ctx.fill();
    ctx.strokeStyle = '#181a20';
    ctx.lineWidth = 0.22;
    ctx.stroke();

    // Внутренняя ступень мансардной / готической скатной кровли
    const ridge = offsetPoly(poly, isChateau ? 1.35 : 1.05);
    if (ridge.length >= 3) {
      tracePoly(ctx, ridge);
      ctx.fillStyle = isChateau ? '#4a6485' : '#404a5e';
      ctx.fill();
      ctx.strokeStyle = isChateau ? '#c8a85e' : '#7b879c';
      ctx.lineWidth = isChateau ? 0.16 : 0.12;
      ctx.stroke();

      // Коньковые ребра от каждого угла к верхнему гребню
      ctx.strokeStyle = isChateau ? 'rgba(208, 178, 102, 0.55)' : 'rgba(148, 162, 184, 0.45)';
      ctx.lineWidth = 0.11;
      for (const pt of poly) {
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.lineTo(c.x, c.y);
        ctx.stroke();
      }
    }

    // Остроконечные конические башенки-шпили по углам
    for (const pt of poly) {
      ctx.fillStyle = isChateau ? '#3d5678' : '#262d3d';
      ctx.strokeStyle = '#16181e';
      ctx.lineWidth = 0.1;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isChateau ? 0.95 : 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Шпиль / золотой навершие в центре каждой башенки
      ctx.fillStyle = isChateau ? '#d9b862' : '#9ca7ba';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 0.22, 0, Math.PI * 2);
      ctx.fill();
    }

    // Центральный готический шпиль или шатровый фонарь
    ctx.fillStyle = isChateau ? '#d9b862' : '#7f8da6';
    ctx.strokeStyle = '#181a20';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.arc(c.x, c.y, isChateau ? 0.55 : 0.68, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
    return;
  }

  // === РОМАНСКИЙ (тяжёлый массивный каменный донжон с квадратными контрфорсами) И КЛАССИЧЕСКИЙ СРЕДНЕВЕКОВЫЙ ===
  const isRoman = era === 'romanesque';

  tracePoly(ctx, poly);
  ctx.fillStyle = isRoman ? '#7d776c' : '#8b877e';
  ctx.fill();
  ctx.strokeStyle = '#1f1d1b';
  ctx.lineWidth = isRoman ? 0.28 : 0.22;
  ctx.stroke();

  const deck = offsetPoly(poly, isRoman ? 1.15 : 0.92);
  if (deck.length >= 3) {
    ctx.save();
    tracePoly(ctx, deck);
    ctx.fillStyle = isRoman ? '#9c9587' : '#a8a296';
    ctx.fill();
    ctx.clip();

    ctx.strokeStyle = 'rgba(54, 50, 44, 0.34)';
    ctx.lineWidth = 0.07;
    for (let x = bb.minX; x <= bb.maxX; x += 1.25) {
      ctx.beginPath();
      ctx.moveTo(x, bb.minY);
      ctx.lineTo(x, bb.maxY);
      ctx.stroke();
    }
    for (let y = bb.minY; y <= bb.maxY; y += 1.25) {
      ctx.beginPath();
      ctx.moveTo(bb.minX, y);
      ctx.lineTo(bb.maxX, y);
      ctx.stroke();
    }
    ctx.restore();

    tracePoly(ctx, deck);
    ctx.strokeStyle = '#383530';
    ctx.lineWidth = 0.14;
    ctx.stroke();
  }

  // Зубцы-мерлоны по периметру донжона
  ctx.fillStyle = isRoman ? '#aba496' : '#bab4a8';
  ctx.strokeStyle = '#242220';
  ctx.lineWidth = 0.07;
  for (const [e1, e2] of polyEdges(poly)) {
    const segLen = dist(e1, e2);
    const dir = norm(sub(e2, e1));
    const inward = perp(dir);
    const ang = angleOf(dir);
    for (let d = 1.0; d < segLen - 0.9; d += 1.45) {
      const pt = add(add(e1, scale(dir, d)), scale(inward, 0.36));
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(ang);
      ctx.fillRect(-0.42, -0.26, 0.84, 0.52);
      ctx.strokeRect(-0.42, -0.26, 0.84, 0.52);
      ctx.restore();
    }
  }

  // Угловые башенки донжона: квадратные мощные для романского стиля, круглые с синими шатрами для средневекового
  for (const pt of poly) {
    ctx.fillStyle = '#9c978d';
    ctx.strokeStyle = '#1f1d1b';
    ctx.lineWidth = 0.12;
    if (isRoman) {
      ctx.fillRect(pt.x - 1.15, pt.y - 1.15, 2.3, 2.3);
      ctx.strokeRect(pt.x - 1.15, pt.y - 1.15, 2.3, 2.3);
      ctx.fillStyle = '#b4ada0';
      ctx.fillRect(pt.x - 0.72, pt.y - 0.72, 1.44, 1.44);
      ctx.strokeRect(pt.x - 0.72, pt.y - 0.72, 1.44, 1.44);
    } else {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1.05, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#485970';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 0.68, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // Люк лестницы и геральдическое знамя на крыше донжона
  ctx.fillStyle = '#5c554c';
  ctx.fillRect(c.x - 0.85, c.y - 0.85, 1.7, 1.7);
  ctx.strokeRect(c.x - 0.85, c.y - 0.85, 1.7, 1.7);

  ctx.strokeStyle = '#241b12';
  ctx.lineWidth = 0.11;
  ctx.beginPath();
  ctx.moveTo(c.x, c.y);
  ctx.lineTo(c.x + 2.2, c.y - 0.8);
  ctx.stroke();

  ctx.fillStyle = isRoman ? '#962828' : '#b83232';
  ctx.beginPath();
  ctx.moveTo(c.x + 0.3, c.y - 0.1);
  ctx.lineTo(c.x + 2.2, c.y - 0.8);
  ctx.lineTo(c.x + 1.65, c.y + 0.45);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

function drawChurchRoof(ctx: CanvasRenderingContext2D, b: Building): void {
  const poly = b.footprint;
  if (poly.length < 3) return;

  const style = b.churchRoofStyle ?? 'cruciform_dome';
  const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
  const fIn = perp(fDir);
  const fMid = mid(b.frontEdge[0], b.frontEdge[1]);
  const fAng = angleOf(fDir);
  const bb = polyBounds(poly);
  const c = polyCentroid(poly);
  const diag = Math.hypot(bb.w, bb.h) * 0.7;

  const baseSlate =
    style === 'cruciform_dome'
      ? '#44596e'
      : style === 'basilica_spire'
        ? '#524459'
        : '#3d5e52';

  // 1. Основная сланцевая кровля с черепичными линиями и крестовыми коньками
  ctx.save();
  tracePoly(ctx, poly);
  ctx.fillStyle = baseSlate;
  ctx.fill();
  ctx.clip();

  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.rotate(fAng);

  // Полутень по продольному скату нефа
  ctx.fillStyle = 'rgba(255, 248, 236, 0.14)';
  ctx.fillRect(-diag, -diag, diag, diag * 2);
  ctx.fillStyle = 'rgba(12, 16, 24, 0.24)';
  ctx.fillRect(0, -diag, diag, diag * 2);

  // Сланцевая черепица
  ctx.strokeStyle = 'rgba(20, 24, 32, 0.34)';
  ctx.lineWidth = 0.055;
  for (let x = -diag; x <= diag; x += 0.38) {
    ctx.beginPath();
    ctx.moveTo(x, -diag);
    ctx.lineTo(x, diag);
    ctx.stroke();
  }

  // Продольный и поперечный каменные коньки (образуют чёткий крест на крыше!)
  ctx.fillStyle = '#c4beb2';
  ctx.strokeStyle = '#242220';
  ctx.lineWidth = 0.06;
  ctx.fillRect(-0.22, -diag, 0.44, diag * 2);
  ctx.strokeRect(-0.22, -diag, 0.44, diag * 2);
  ctx.fillRect(-diag, -0.22, diag * 2, 0.44);
  ctx.strokeRect(-diag, -0.22, diag * 2, 0.44);

  ctx.restore();
  ctx.restore();

  // Обводка крыши собора
  ctx.save();
  tracePoly(ctx, poly);
  ctx.strokeStyle = '#1e1b18';
  ctx.lineWidth = 0.18;
  ctx.stroke();

  // Центр средокрестия (между нефом и апсидой)
  const crossCenter = add(fMid, scale(fIn, Math.min(bb.w, bb.h) * 0.62));

  if (style === 'cruciform_dome') {
    // Большой ребристый купол (медно-золотой или бирюзово-медный) на каменном барабане!
    const domeR = 2.35;
    // Тень от купола
    ctx.fillStyle = 'rgba(10, 12, 18, 0.38)';
    ctx.beginPath();
    ctx.arc(crossCenter.x + 0.35, crossCenter.y + 0.4, domeR + 0.15, 0, Math.PI * 2);
    ctx.fill();

    // Каменный барабан
    ctx.fillStyle = '#bdb6a8';
    ctx.strokeStyle = '#242220';
    ctx.lineWidth = 0.1;
    ctx.beginPath();
    ctx.arc(crossCenter.x, crossCenter.y, domeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Металлическая полусфера купола с градиентом объёма
    const grad = ctx.createRadialGradient(
      crossCenter.x - domeR * 0.3,
      crossCenter.y - domeR * 0.3,
      0.15,
      crossCenter.x,
      crossCenter.y,
      domeR * 0.9
    );
    grad.addColorStop(0, '#f5db7e');
    grad.addColorStop(0.55, '#c99a36');
    grad.addColorStop(1, '#785616');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(crossCenter.x, crossCenter.y, domeR * 0.84, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Рёбра купола
    ctx.strokeStyle = 'rgba(72, 48, 12, 0.45)';
    ctx.lineWidth = 0.06;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(crossCenter.x, crossCenter.y);
      ctx.lineTo(
        crossCenter.x + Math.cos(a) * domeR * 0.84,
        crossCenter.y + Math.sin(a) * domeR * 0.84
      );
      ctx.stroke();
    }

    // Золотой навершие-крест в центре
    ctx.fillStyle = '#fff0b2';
    ctx.beginPath();
    ctx.arc(crossCenter.x, crossCenter.y, 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#4a320a';
    ctx.lineWidth = 0.07;
    ctx.stroke();
  } else if (style === 'basilica_spire') {
    // Готический восьмигранный шпиль (флешь) с гранями!
    const r = 1.95;
    ctx.fillStyle = 'rgba(10, 12, 18, 0.42)';
    ctx.beginPath();
    ctx.arc(crossCenter.x + 0.4, crossCenter.y + 0.45, r, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < 8; i++) {
      const a1 = (i / 8) * Math.PI * 2;
      const a2 = ((i + 1) / 8) * Math.PI * 2;
      ctx.fillStyle = i < 4 ? '#6e7e94' : '#3a4657';
      ctx.strokeStyle = '#1e2229';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.moveTo(crossCenter.x, crossCenter.y);
      ctx.lineTo(crossCenter.x + Math.cos(a1) * r, crossCenter.y + Math.sin(a1) * r);
      ctx.lineTo(crossCenter.x + Math.cos(a2) * r, crossCenter.y + Math.sin(a2) * r);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    ctx.fillStyle = '#f0cf65';
    ctx.beginPath();
    ctx.arc(crossCenter.x, crossCenter.y, 0.25, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // `chapel_belltower`: четырёхскатная шатровая башня-колокольня на левом крыле + малый куполок на апсиде
    const bellCenter = add(crossCenter, scale(fDir, -3.4));
    const s = 1.65;
    ctx.save();
    ctx.translate(bellCenter.x, bellCenter.y);
    ctx.rotate(fAng);
    const tris: [number, number, number, number, string][] = [
      [-s, -s, s, -s, '#588272'],
      [s, -s, s, s, '#355449'],
      [s, s, -s, s, '#2b453c'],
      [-s, s, -s, -s, '#486e60'],
    ];
    for (const [x1, y1, x2, y2, col] of tris) {
      ctx.fillStyle = col;
      ctx.strokeStyle = '#1c2b26';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = '#edd068';
    ctx.beginPath();
    ctx.arc(0, 0, 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Малая главка над алтарём
    const apseDome = add(crossCenter, scale(fIn, 3.0));
    ctx.fillStyle = '#d4a63a';
    ctx.strokeStyle = '#3b290a';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.arc(apseDome.x, apseDome.y, 0.95, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

/** Скатна́я черепичная крыша обычных домов, таверн, особняков (с конической крышей ротонды, если есть!) */
/**
 * ВЕРХУШКА-КРЫША БОЛЬШОГО МАЯКА ГАВАНИ (v32):
 * В режиме крыш показывает белёную башню с бордовой полосой, кованую галерею,
 * сияющий золотой фонарный купол и мягкий световой луч, уходящий в море!
 */
function drawGrandLighthouseRoof(ctx: CanvasRenderingContext2D, b: Building): void {
  const poly = b.footprint;
  if (poly.length < 3) return;
  const c = polyCentroid(poly);
  const bb = polyBounds(poly);
  const r = Math.max(bb.w, bb.h) * 0.48;
  const beamAngle = b.lighthouseBeamAngle ?? Math.PI * 0.5;

  ctx.save();
  ctx.translate(c.x, c.y);

  // 1. Светящийся луч Маяка в открытое море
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

  // 2. Восьмиугольный каменный парапет-основание башни
  ctx.save();
  ctx.translate(-c.x, -c.y);
  tracePoly(ctx, poly);
  ctx.fillStyle = '#9c968b';
  ctx.fill();
  ctx.strokeStyle = '#1f1d1a';
  ctx.lineWidth = 0.22;
  ctx.stroke();
  ctx.restore();

  // 3. Белёная башня Маяка
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.88, 0, Math.PI * 2);
  ctx.fillStyle = '#e8e1d2';
  ctx.fill();
  ctx.strokeStyle = '#26231e';
  ctx.lineWidth = 0.16;
  ctx.stroke();

  // 4. Бордово-красное морское кольцо
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.69, 0, Math.PI * 2);
  ctx.fillStyle = '#9e342d';
  ctx.fill();
  ctx.strokeStyle = '#2e1614';
  ctx.lineWidth = 0.12;
  ctx.stroke();

  // 5. Кованая круговая смотровая галерея
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.52, 0, Math.PI * 2);
  ctx.fillStyle = '#505660';
  ctx.fill();
  ctx.strokeStyle = '#1a1c20';
  ctx.lineWidth = 0.12;
  ctx.stroke();

  ctx.strokeStyle = '#23262c';
  ctx.lineWidth = 0.08;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 0.32, Math.sin(a) * r * 0.32);
    ctx.lineTo(Math.cos(a) * r * 0.52, Math.sin(a) * r * 0.52);
    ctx.stroke();
  }

  // 6. Сияющий стеклянный фонарь маяка + медный шпиль
  const glowGrad = ctx.createRadialGradient(0, 0, 0.1, 0, 0, r * 0.42);
  glowGrad.addColorStop(0.0, '#fffce0');
  glowGrad.addColorStop(0.45, '#ffd454');
  glowGrad.addColorStop(0.85, '#e88b22');
  glowGrad.addColorStop(1.0, '#784118');
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
  ctx.fillStyle = glowGrad;
  ctx.fill();
  ctx.strokeStyle = '#241e18';
  ctx.lineWidth = 0.1;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0, r * 0.1, 0, Math.PI * 2);
  ctx.fillStyle = '#384c46';
  ctx.fill();

  ctx.restore();
}

function drawShingledRoof(ctx: CanvasRenderingContext2D, b: Building, rng: RNG): void {
  if (b.isLighthouse) {
    drawGrandLighthouseRoof(ctx, b);
    return;
  }
  if (b.type === 'castle') {
    drawCastleBattlementRoof(ctx, b);
    return;
  }
  if (b.type === 'temple') {
    drawChurchRoof(ctx, b);
    return;
  }

  const poly = b.footprint;
  if (poly.length < 3) return;

  const baseHex = b.roofColor ?? '#9c4838';
  const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
  const fAng = angleOf(fDir);
  const bb = polyBounds(poly);
  const cx = (bb.minX + bb.maxX) * 0.5;
  const cy = (bb.minY + bb.maxY) * 0.5;
  const diag = Math.hypot(bb.w, bb.h) * 0.68;

  ctx.save();
  tracePoly(ctx, poly);
  ctx.fillStyle = baseHex;
  ctx.fill();
  ctx.clip();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(fAng);

  ctx.fillStyle = 'rgba(255, 236, 210, 0.16)';
  ctx.fillRect(-diag, -diag, diag * 2, diag);
  ctx.fillStyle = 'rgba(18, 12, 16, 0.24)';
  ctx.fillRect(-diag, 0, diag * 2, diag);

  ctx.strokeStyle = 'rgba(24, 16, 12, 0.34)';
  ctx.lineWidth = 0.055;
  const rowStep = 0.34;
  for (let y = -diag; y <= diag; y += rowStep) {
    ctx.beginPath();
    ctx.moveTo(-diag, y);
    ctx.lineTo(diag, y);
    ctx.stroke();
  }

  ctx.fillStyle = '#aba496';
  ctx.fillRect(-diag, -0.2, diag * 2, 0.4);
  ctx.strokeStyle = '#24201c';
  ctx.lineWidth = 0.06;
  ctx.strokeRect(-diag, -0.2, diag * 2, 0.4);

  ctx.fillStyle = 'rgba(84, 134, 58, 0.45)';
  for (let m = 0; m < 4; m++) {
    const mx = rng.range(-bb.w * 0.32, bb.w * 0.32);
    const my = rng.range(-bb.h * 0.32, bb.h * 0.32);
    ctx.beginPath();
    ctx.arc(mx, my, rng.range(0.24, 0.52), 0, Math.PI * 2);
    ctx.fill();
  }

  const chX = rng.range(-bb.w * 0.2, bb.w * 0.2);
  const chY = rng.range(-bb.h * 0.22, -0.45);
  ctx.fillStyle = '#8b8378';
  ctx.strokeStyle = '#211d1a';
  ctx.lineWidth = 0.07;
  ctx.fillRect(chX - 0.36, chY - 0.36, 0.72, 0.72);
  ctx.strokeRect(chX - 0.36, chY - 0.36, 0.72, 0.72);
  ctx.fillStyle = '#26221e';
  ctx.fillRect(chX - 0.18, chY - 0.18, 0.36, 0.36);

  ctx.restore();
  ctx.restore();

  ctx.save();
  tracePoly(ctx, poly);
  ctx.strokeStyle = '#1f1914';
  ctx.lineWidth = 0.16;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  // Коническая башенная крыша над ротондой особняка (как в Duskfire Hall!)
  if (b.rotundaCenter && b.rotundaRadius) {
    const rc = b.rotundaCenter;
    const rr = b.rotundaRadius * 1.05;
    ctx.fillStyle = 'rgba(12, 10, 14, 0.35)';
    ctx.beginPath();
    ctx.arc(rc.x + 0.25, rc.y + 0.3, rr, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(rc.x - rr * 0.28, rc.y - rr * 0.28, 0.1, rc.x, rc.y, rr);
    grad.addColorStop(0, '#9e444a');
    grad.addColorStop(0.6, baseHex);
    grad.addColorStop(1, '#36161a');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#1f1517';
    ctx.lineWidth = 0.11;
    ctx.beginPath();
    ctx.arc(rc.x, rc.y, rr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Лучи конической кровли
    ctx.strokeStyle = 'rgba(28, 14, 16, 0.38)';
    ctx.lineWidth = 0.06;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(rc.x, rc.y);
      ctx.lineTo(rc.x + Math.cos(a) * rr, rc.y + Math.sin(a) * rr);
      ctx.stroke();
    }

    ctx.fillStyle = '#e6c55c';
    ctx.beginPath();
    ctx.arc(rc.x, rc.y, 0.2, 0, Math.PI * 2);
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

function renderBuildingYard(ctx: CanvasRenderingContext2D, b: Building): void {
  if (!b.yardPoly || b.yardPoly.length < 3) return;
  ctx.save();
  tracePoly(ctx, b.yardPoly);

  if (b.yardKind === 'paddock') {
    ctx.fillStyle = '#85704c';
    ctx.fill();
    ctx.clip();
    const bb = polyBounds(b.yardPoly);
    ctx.strokeStyle = 'rgba(218, 192, 98, 0.42)';
    ctx.lineWidth = 0.08;
    for (let y = bb.minY + 0.5; y < bb.maxY; y += 0.9) {
      for (let x = bb.minX + 0.5; x < bb.maxX; x += 1.1) {
        ctx.beginPath();
        ctx.moveTo(x - 0.2, y);
        ctx.lineTo(x + 0.25, y + 0.12);
        ctx.stroke();
      }
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = '#6b4724';
    ctx.lineWidth = 0.2;
    tracePoly(ctx, b.yardPoly);
    ctx.stroke();
    ctx.fillStyle = '#331e0c';
    for (const [e1, e2] of polyEdges(b.yardPoly)) {
      const l = dist(e1, e2);
      const d = norm(sub(e2, e1));
      for (let t = 0; t <= l + 0.01; t += 1.25) {
        const p = add(e1, scale(d, Math.min(t, l)));
        ctx.fillRect(p.x - 0.14, p.y - 0.14, 0.28, 0.28);
      }
    }
    ctx.restore();
  } else if (b.yardKind === 'forge_yard') {
    ctx.fillStyle = '#57534e';
    ctx.fill();
    ctx.strokeStyle = '#292725';
    ctx.lineWidth = 0.24;
    ctx.stroke();
    ctx.restore();
  } else if (b.yardKind === 'patio') {
    ctx.fillStyle = '#c4bba8';
    ctx.fill();
    ctx.strokeStyle = '#473624';
    ctx.lineWidth = 0.18;
    ctx.stroke();
    ctx.restore();
  } else if (b.yardKind === 'garden') {
    ctx.fillStyle = '#59883e';
    ctx.fill();
    ctx.strokeStyle = '#284a20';
    ctx.lineWidth = 0.38;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#757068';
    ctx.lineWidth = 0.12;
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.restore();
  }
}

function renderLandmarkAccents(
  ctx: CanvasRenderingContext2D,
  b: Building,
  shadow: number
): void {
  if (b.buttresses && b.buttresses.length > 0) {
    ctx.save();
    ctx.fillStyle = '#9e998e';
    ctx.strokeStyle = '#211f1d';
    ctx.lineWidth = 0.08;
    for (const pt of b.buttresses) {
      ctx.beginPath();
      ctx.roundRect(pt.x - 0.36, pt.y - 0.36, 0.72, 0.72, 0.08);
      ctx.fill();
      ctx.stroke();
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
      ctx.fillStyle = s === 0 ? '#c8c2b4' : s === 1 ? '#b8b2a4' : '#a8a294';
      ctx.fillRect(0, yOff, len, 0.22);
      ctx.strokeStyle = '#2e2b27';
      ctx.lineWidth = 0.055;
      ctx.strokeRect(0, yOff, len, 0.22);
    }
    ctx.restore();
  }

  if (b.type === 'temple') {
    const fDir = norm(sub(b.frontEdge[1], b.frontEdge[0]));
    const fIn = perp(fDir);
    const fMid = mid(b.frontEdge[0], b.frontEdge[1]);
    const domeCenter = add(fMid, scale(fIn, 8.2));

    ctx.save();
    ctx.strokeStyle = 'rgba(54, 48, 40, 0.24)';
    ctx.lineWidth = 0.12;
    ctx.setLineDash([0.35, 0.26]);
    ctx.beginPath();
    ctx.arc(domeCenter.x, domeCenter.y, 2.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(domeCenter.x, domeCenter.y, 0.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  if (b.stallDividers && b.stallDividers.length > 0) {
    ctx.save();
    ctx.strokeStyle = '#6c4928';
    ctx.lineWidth = 0.2;
    ctx.lineCap = 'square';
    for (const [s1, s2] of b.stallDividers) {
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();
      ctx.fillStyle = '#331e0c';
      ctx.beginPath();
      ctx.arc(s1.x, s1.y, 0.15, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (b.columns && b.columns.length > 0) {
    for (const col of b.columns) {
      ctx.save();
      if (shadow > 0.02) {
        ctx.fillStyle = `rgba(10, 12, 16, ${0.4 * shadow})`;
        ctx.beginPath();
        ctx.arc(col.x + 0.15, col.y + 0.17, 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#d4cec2';
      ctx.strokeStyle = '#24221f';
      ctx.lineWidth = 0.08;
      ctx.beginPath();
      ctx.arc(col.x, col.y, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ede7dc';
      ctx.beginPath();
      ctx.arc(col.x - 0.05, col.y - 0.05, 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  if (b.awningEdge) {
    const [a, e] = b.awningEdge;
    const len = dist(a, e);
    if (len >= 1.4) {
      const dir = norm(sub(e, a));
      const ang = angleOf(dir);
      const depth = 0.82;
      const col = b.awningColor ?? '#a63b32';

      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(ang);

      if (shadow > 0.02) {
        ctx.fillStyle = `rgba(10, 12, 16, ${0.34 * shadow})`;
        ctx.fillRect(0.14, -depth - 0.05, len, depth + 0.1);
      }

      const stripes = Math.max(4, Math.round(len / 0.42));
      const sw = len / stripes;
      for (let i = 0; i < stripes; i++) {
        ctx.fillStyle = i % 2 === 0 ? col : '#efe6d4';
        ctx.fillRect(i * sw, -depth - 0.12, sw + 0.01, depth);
      }
      ctx.strokeStyle = '#291a0d';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(0, -depth - 0.12, len, depth);
      ctx.restore();
    }
  }
}

function drawSpecialFloorOverlay(
  ctx: CanvasRenderingContext2D,
  b: Building,
  roomCenter: { x: number; y: number }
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
    const sz = 0.9;
    for (let y = -diag; y <= diag; y += sz) {
      const ry = Math.round(y / sz);
      for (let x = -diag; x <= diag; x += sz) {
        const rx = Math.round(x / sz);
        ctx.fillStyle = (rx + ry) % 2 === 0 ? '#dbd5c8' : '#969086';
        ctx.fillRect(x, y, sz + 0.02, sz + 0.02);
      }
    }
  } else if (b.floorPattern === 'marble_mosaic') {
    ctx.fillStyle = '#ddd7ca';
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    ctx.strokeStyle = 'rgba(116, 108, 92, 0.36)';
    ctx.lineWidth = 0.06;
    const sz = 1.0;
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
  } else if (b.floorPattern === 'straw_dirt') {
    ctx.fillStyle = '#87704e';
    ctx.fillRect(-diag, -diag, diag * 2, diag * 2);
    ctx.strokeStyle = 'rgba(222, 194, 102, 0.45)';
    ctx.lineWidth = 0.07;
    for (let y = -diag; y <= diag; y += 0.85) {
      for (let x = -diag; x <= diag; x += 0.95) {
        ctx.beginPath();
        ctx.moveTo(x - 0.2, y);
        ctx.lineTo(x + 0.22, y + 0.14);
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function drawHouseWallSegment(
  ctx: CanvasRenderingContext2D,
  seg: Segment,
  thickness: number,
  style: 'stone' | 'timber',
  rng: RNG
): void {
  const [a, b] = seg;
  const segLen = dist(a, b);
  if (segLen < 0.05) return;

  const dir = norm(sub(b, a));
  const ang = angleOf(dir);

  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.rotate(ang);

  if (style === 'stone') {
    ctx.fillStyle = '#474541';
    ctx.fillRect(-thickness * 0.35, -thickness * 0.5, segLen + thickness * 0.7, thickness);

    let x = 0;
    while (x < segLen) {
      const bw = Math.min(rng.range(0.48, 0.88), segLen - x);
      if (bw < 0.14) break;
      const shade = rng.int(-18, 22);
      ctx.fillStyle = `rgb(${156 + shade}, ${152 + shade}, ${144 + shade})`;
      ctx.beginPath();
      ctx.roundRect(x + 0.03, -thickness * 0.4, bw - 0.06, thickness * 0.8, 0.06);
      ctx.fill();
      x += bw;
    }

    ctx.strokeStyle = '#1c1a18';
    ctx.lineWidth = 0.07;
    ctx.strokeRect(0, -thickness * 0.5, segLen, thickness);
  } else {
    ctx.fillStyle = '#66462b';
    ctx.fillRect(-thickness * 0.3, -thickness * 0.5, segLen + thickness * 0.6, thickness);
    ctx.fillStyle = '#8f6944';
    ctx.fillRect(0, -thickness * 0.32, segLen, thickness * 0.64);
    ctx.strokeStyle = '#241509';
    ctx.lineWidth = 0.07;
    ctx.strokeRect(0, -thickness * 0.5, segLen, thickness);

    ctx.fillStyle = '#422914';
    const post = thickness * 1.15;
    ctx.fillRect(-post * 0.5, -post * 0.5, post, post);
    ctx.fillRect(segLen - post * 0.5, -post * 0.5, post, post);
  }

  ctx.restore();
}

function drawDoorAndWindowOpenings(
  ctx: CanvasRenderingContext2D,
  floor: Floor,
  wallT: number,
  isTemple: boolean
): void {
  for (const w of floor.windows) {
    const segLen = dist(w.a, w.b);
    const dir = norm(sub(w.b, w.a));
    const ang = angleOf(dir);

    ctx.save();
    ctx.translate(w.a.x, w.a.y);
    ctx.rotate(ang);
    ctx.fillStyle = isTemple ? '#45433f' : '#573a20';
    ctx.fillRect(0, -wallT * 0.56, segLen, wallT * 1.12);
    ctx.fillStyle = isTemple ? '#4e9be6' : '#9ed2f0';
    ctx.fillRect(0.08, -wallT * 0.24, segLen - 0.16, wallT * 0.48);
    if (isTemple) {
      ctx.fillStyle = '#f5ca56';
      ctx.fillRect(segLen * 0.36, -wallT * 0.24, segLen * 0.28, wallT * 0.48);
    }
    ctx.strokeStyle = '#24160a';
    ctx.lineWidth = 0.05;
    ctx.strokeRect(0, -wallT * 0.56, segLen, wallT * 1.12);
    ctx.restore();
  }

  for (const d of floor.doors) {
    const segLen = dist(d.a, d.b);
    const dir = norm(sub(d.b, d.a));
    const ang = angleOf(dir);
    const thick = d.isEntrance ? wallT * 1.12 : wallT * 0.85;

    ctx.save();
    ctx.translate(d.a.x, d.a.y);
    ctx.rotate(ang);

    ctx.fillStyle = '#d4ba92';
    ctx.fillRect(0, -thick * 0.52, segLen, thick * 1.04);

    ctx.fillStyle = '#2e1a0b';
    ctx.fillRect(-0.08, -thick * 0.58, 0.15, thick * 1.16);
    ctx.fillRect(segLen - 0.07, -thick * 0.58, 0.15, thick * 1.16);

    ctx.fillStyle = d.isEntrance ? '#9c6330' : '#b87d44';
    ctx.fillRect(0.04, -0.1, segLen - 0.08, 0.2);
    ctx.strokeStyle = '#29170a';
    ctx.lineWidth = 0.05;
    ctx.strokeRect(0.04, -0.1, segLen - 0.08, 0.2);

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
  shadowIntensity: number
): void {
  if (trees.length === 0) return;

  // Проход 1: Единая мягкая отбрасываемая тень всей рощи на ЮВ
  if (shadowIntensity > 0.02) {
    ctx.save();
    ctx.fillStyle = `rgba(22, 36, 20, ${(0.34 * shadowIntensity).toFixed(3)})`;
    ctx.beginPath();
    for (const tr of trees) {
      const r = tr.w * 0.5;
      ctx.moveTo(tr.pos.x + r * 0.28 + r, tr.pos.y + r * 0.34);
      ctx.arc(tr.pos.x + r * 0.28, tr.pos.y + r * 0.34, r * 1.02, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }

  // Проход 2: Общий тёмный контур силуэта сросшейся рощи (внутренние перекрытия скроются в Проходе 3!)
  ctx.save();
  ctx.fillStyle = '#1d2d22';
  ctx.beginPath();
  for (const tr of trees) {
    const r = tr.w * 0.5 + 0.16;
    ctx.moveTo(tr.pos.x + r, tr.pos.y);
    ctx.arc(tr.pos.x, tr.pos.y, r, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();

  // Проход 3: Основная плотная тёмно-зелёная масса кроны
  ctx.save();
  for (const tr of trees) {
    const r = tr.w * 0.5;
    const toneIdx = Math.abs(Math.round(tr.pos.x * 7 + tr.pos.y * 13)) % 3;
    ctx.fillStyle = toneIdx === 0 ? '#3f6349' : toneIdx === 1 ? '#476d4f' : '#395a43';
    ctx.beginPath();
    ctx.arc(tr.pos.x, tr.pos.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Проход 4: Солнечные СЗ-верхушки и лёгкие дуги-блики листвы
  ctx.save();
  for (const tr of trees) {
    const r = tr.w * 0.5;
    const toneIdx = Math.abs(Math.round(tr.pos.x * 11 + tr.pos.y * 5)) % 2;
    ctx.fillStyle = toneIdx === 0 ? '#5c845d' : '#689164';
    ctx.beginPath();
    ctx.arc(tr.pos.x - r * 0.16, tr.pos.y - r * 0.18, r * 0.72, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(148, 186, 128, 0.34)';
    ctx.beginPath();
    ctx.arc(tr.pos.x - r * 0.26, tr.pos.y - r * 0.28, r * 0.38, 0, Math.PI * 2);
    ctx.fill();

    // Тонкий штрих кроны по теневому краю
    ctx.strokeStyle = 'rgba(24, 42, 28, 0.34)';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.arc(tr.pos.x, tr.pos.y, r * 0.88, 0.2, 1.85);
    ctx.stroke();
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
    renderBuildingYard(ctx, b);
  }

  if (shadow > 0.02) {
    for (const b of city.buildings) {
      const isMonument =
        b.type === 'castle' || b.type === 'temple' || b.type === 'townhall' || b.type === 'manor';
      const off = b.type === 'castle' ? 1.0 : isMonument ? 0.78 : 0.56;
      ctx.save();
      ctx.fillStyle = `rgba(12, 14, 18, ${(isMonument ? 0.44 : 0.36) * shadow})`;
      ctx.translate(off, off * 1.12);
      tracePoly(ctx, b.footprint);
      ctx.fill();
      ctx.restore();
    }
  }

  for (const b of city.buildings) {
    if (shouldDrawRoof(b)) continue;
    const floor = b.floors[0];
    if (!floor) continue;

    let drewStairs = false;
    for (const room of floor.rooms) {
      ctx.save();
      tracePoly(ctx, room.polygon);
      ctx.clip();

      if (
        b.floorPattern &&
        (room.role === 'sanctuary' || room.role === 'council' || room.role === 'living_room' || room.role === 'stall_bay')
      ) {
        drawSpecialFloorOverlay(ctx, b, room.center);
      } else {
        const pat = richFloors[room.floorMaterial] ?? textures.floors[room.floorMaterial];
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

      for (const prop of room.props) {
        drawProp(ctx, prop, shadow);
      }

      if (
        !drewStairs &&
        (room.role === 'tavern_main' ||
          room.role === 'hall' ||
          room.role === 'living_room' ||
          room.role === 'council' ||
          room.role === 'throne')
      ) {
        drawInteriorStaircase(ctx, b, room);
        drewStairs = true;
      }

      ctx.restore();
    }
  }

  for (const b of city.buildings) {
    if (shouldDrawRoof(b)) {
      drawShingledRoof(ctx, b, rng.fork(b.footprint.length * 19 + 5));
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
          shadow
        );
      }
      continue;
    }

    const floor = b.floors[0];
    if (!floor) continue;

    const isCastle = b.type === 'castle';
    const isTemple = b.type === 'temple';
    const isMonument = isCastle || isTemple || b.type === 'townhall' || b.type === 'manor' || Boolean(b.isLighthouse);
    const outerWallT = isCastle || b.isLighthouse ? 0.76 : isMonument ? 0.58 : 0.46;
    const innerWallT = isCastle ? 0.36 : 0.26;

    for (const seg of floor.innerWalls) {
      drawHouseWallSegment(ctx, seg, innerWallT, isCastle ? 'stone' : 'timber', rng);
    }
    for (const seg of floor.outerWalls) {
      drawHouseWallSegment(ctx, seg, outerWallT, b.wallStyle, rng);
    }

    ctx.fillStyle = b.wallStyle === 'stone' ? '#8c8982' : '#422914';
    ctx.strokeStyle = '#1f1c1a';
    ctx.lineWidth = 0.07;
    for (const pt of b.footprint) {
      if (isCastle || isTemple) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, outerWallT * (isCastle ? 0.92 : 0.7), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, outerWallT * 0.52, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    drawDoorAndWindowOpenings(ctx, floor, outerWallT, isTemple);
    renderLandmarkAccents(ctx, b, shadow);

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
      drawProp(ctx, pr, shadow);
    }
  }
  for (const pr of city.streetProps) {
    if (pr.kind === 'bush' || pr.kind === 'hedge') {
      drawProp(ctx, pr, shadow);
    }
  }
  for (const pr of city.streetProps) {
    if (pr.kind === 'lamp') {
      drawProp(ctx, pr, shadow);
    }
  }
  const trees = city.streetProps.filter((pr) => pr.kind === 'tree');
  if ((city.isVillageStyle || city.config.riversOnlyMode) && trees.length > 0) {
    renderMergedTreeGroves(ctx, trees, shadow);
  } else {
    for (const pr of trees) {
      drawProp(ctx, pr, shadow);
    }
  }
}
