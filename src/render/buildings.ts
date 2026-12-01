import { RNG } from '../core/rng';
import { angleOf, dist, norm, sub } from '../core/vec';
import type { CityData, Floor, PropItem, Segment } from '../types';
import { tracePoly } from './terrain';
import type { TexturePack } from './textures';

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
    ctx.strokeStyle = 'rgba(236, 206, 148, 0.58)';
    ctx.lineWidth = 0.08;
    ctx.strokeRect(-hw + 0.14, -hh + 0.14, w - 0.28, h - 0.28);
    ctx.strokeStyle = 'rgba(220, 200, 165, 0.55)';
    ctx.lineWidth = 0.05;
    for (let y = -hh + 0.1; y <= hh - 0.1; y += 0.2) {
      ctx.beginPath();
      ctx.moveTo(-hw - 0.1, y);
      ctx.lineTo(-hw, y);
      ctx.moveTo(hw, y);
      ctx.lineTo(hw + 0.1, y);
      ctx.stroke();
    }
    return;
  }

  // Тень под объектом
  if (shadowAlpha > 0.01 && kind !== 'lamp') {
    ctx.save();
    ctx.fillStyle = `rgba(12, 10, 8, ${shadowAlpha * 0.42})`;
    const off = kind === 'tree' ? 0.36 : kind === 'bush' || kind === 'hedge' ? 0.18 : 0.12;
    if (
      kind === 'barrel' ||
      kind === 'round_table' ||
      kind === 'well' ||
      kind === 'fountain' ||
      kind === 'statue' ||
      kind === 'tree' ||
      kind === 'bush'
    ) {
      ctx.beginPath();
      ctx.arc(off, off, hw * (kind === 'tree' ? 0.96 : 1.02), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(-hw + off, -hh + off, w, h);
    }
    ctx.restore();
  }

  switch (kind) {
    case 'bed': {
      ctx.fillStyle = '#5e3c20';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.fillStyle = '#ded4c2';
      ctx.fillRect(-hw + 0.1, -hh + 0.12, w - 0.2, h - 0.24);
      ctx.fillStyle = '#f2ece0';
      ctx.beginPath();
      ctx.roundRect(-hw + 0.18, -hh + 0.18, w - 0.36, h * 0.24, 0.12);
      ctx.fill();
      ctx.fillStyle = color ?? '#7c3030';
      ctx.fillRect(-hw + 0.1, -hh + h * 0.38, w - 0.2, h * 0.52);
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fillRect(-hw + 0.1, -hh + h * 0.38, w - 0.2, 0.12);
      ctx.strokeStyle = 'rgba(30,18,10,0.5)';
      ctx.lineWidth = 0.06;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'table': {
      ctx.fillStyle = '#6c492a';
      const seats = Math.max(2, Math.floor(w / 0.85));
      for (let i = 0; i < seats; i++) {
        const sx = -hw + ((i + 0.5) / seats) * w;
        ctx.fillRect(sx - 0.18, -hh - 0.2, 0.36, 0.22);
        ctx.fillRect(sx - 0.18, hh - 0.02, 0.36, 0.22);
      }
      ctx.fillStyle = '#8b5e34';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#472d16';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.strokeStyle = 'rgba(52,32,14,0.35)';
      ctx.lineWidth = 0.04;
      ctx.beginPath();
      ctx.moveTo(-hw, 0);
      ctx.lineTo(hw, 0);
      ctx.stroke();
      break;
    }

    case 'round_table': {
      ctx.fillStyle = '#684426';
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + 0.4;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * (hw + 0.14), Math.sin(a) * (hw + 0.14), 0.18, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = '#8f6237';
      ctx.fill();
      ctx.strokeStyle = '#472d16';
      ctx.lineWidth = 0.07;
      ctx.stroke();
      break;
    }

    case 'counter': {
      ctx.fillStyle = '#754c29';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.fillStyle = '#99693d';
      ctx.fillRect(-hw + 0.07, -hh + 0.07, w - 0.14, h - 0.14);
      ctx.strokeStyle = '#3c2511';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'hearth': {
      ctx.fillStyle = '#5c5b59';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#2d2c2b';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.fillStyle = '#26201c';
      ctx.fillRect(-hw * 0.65, -hh * 0.4, w * 0.65, h * 0.72);
      const grad = ctx.createRadialGradient(0, hh * 0.05, 0.05, 0, hh * 0.05, hw * 0.75);
      grad.addColorStop(0, 'rgba(255, 196, 74, 0.95)');
      grad.addColorStop(0.55, 'rgba(218, 84, 24, 0.75)');
      grad.addColorStop(1, 'rgba(180, 40, 10, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, hh * 0.05, hw * 0.75, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'bookshelf': {
      ctx.fillStyle = '#5c3a1e';
      ctx.fillRect(-hw, -hh, w, h);
      const bookCols = ['#8f332c', '#365878', '#446940', '#9c7c32', '#6a416e'];
      const count = Math.max(4, Math.floor(w / 0.24));
      const bw = (w - 0.16) / count;
      for (let i = 0; i < count; i++) {
        ctx.fillStyle = bookCols[i % bookCols.length];
        ctx.fillRect(-hw + 0.08 + i * bw, -hh + 0.1, bw - 0.04, h - 0.2);
      }
      ctx.strokeStyle = '#331f0e';
      ctx.lineWidth = 0.06;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'bench': {
      ctx.fillStyle = '#7e5630';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#3f2814';
      ctx.lineWidth = 0.06;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'barrel': {
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = '#7c522c';
      ctx.fill();
      ctx.strokeStyle = '#363432';
      ctx.lineWidth = 0.08;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.68, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(42, 26, 12, 0.55)';
      ctx.lineWidth = 0.05;
      ctx.stroke();
      break;
    }

    case 'crate': {
      ctx.fillStyle = '#9c7244';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#4a3219';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      ctx.beginPath();
      ctx.moveTo(-hw + 0.06, -hh + 0.06);
      ctx.lineTo(hw - 0.06, hh - 0.06);
      ctx.moveTo(hw - 0.06, -hh + 0.06);
      ctx.lineTo(-hw + 0.06, hh - 0.06);
      ctx.stroke();
      break;
    }

    case 'throne': {
      // Каменный подиум с ковровой дорожкой + золочёное кресло трона
      ctx.fillStyle = '#8b867d';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#3d3a35';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      // Красный бархат на ступенях
      ctx.fillStyle = color ?? '#8a232b';
      ctx.fillRect(-hw * 0.72, -hh + 0.08, w * 0.72, h - 0.16);
      // Подлокотники и спинка трона
      ctx.fillStyle = '#c49d45';
      ctx.fillRect(-hw * 0.52, -hh + 0.14, w * 0.52, h * 0.24);
      ctx.fillRect(-hw * 0.52, -hh + 0.14, w * 0.14, h * 0.68);
      ctx.fillRect(hw * 0.38, -hh + 0.14, w * 0.14, h * 0.68);
      ctx.strokeStyle = '#5c4212';
      ctx.lineWidth = 0.06;
      ctx.strokeRect(-hw * 0.52, -hh + 0.14, w * 0.52, h * 0.68);
      break;
    }

    case 'altar': {
      // Каменный алтарь со светлой скатертью и свечами по краям
      ctx.fillStyle = '#aba69c';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#3d3a35';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      // Вышитая дорожка по центру
      ctx.fillStyle = '#dfd7c5';
      ctx.fillRect(-hw * 0.76, -hh + 0.1, w * 0.76, h - 0.2);
      ctx.fillStyle = '#c29b3e';
      ctx.fillRect(-hw * 0.22, -hh + 0.06, w * 0.22, h - 0.12);
      // Пара свечей по краям
      for (const cx of [-hw * 0.72, hw * 0.72]) {
        const glow = ctx.createRadialGradient(cx, 0, 0.02, cx, 0, 0.5);
        glow.addColorStop(0, 'rgba(255, 224, 120, 0.85)');
        glow.addColorStop(1, 'rgba(255, 190, 60, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, 0, 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath();
        ctx.arc(cx, 0, 0.1, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'anvil': {
      // Деревянная колода + железная наковальня сверху
      ctx.fillStyle = '#6c492a';
      ctx.beginPath();
      ctx.roundRect(-hw * 0.9, -hh * 0.9, w * 0.9, h * 0.9, 0.14);
      ctx.fill();
      ctx.strokeStyle = '#331f0f';
      ctx.lineWidth = 0.06;
      ctx.stroke();

      ctx.fillStyle = '#3a3d42';
      ctx.beginPath();
      ctx.moveTo(-hw * 0.85, 0);
      ctx.lineTo(-hw * 0.25, -hh * 0.52);
      ctx.lineTo(hw * 0.72, -hh * 0.45);
      ctx.lineTo(hw * 0.72, hh * 0.45);
      ctx.lineTo(-hw * 0.25, hh * 0.52);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#686d75';
      ctx.fillRect(-hw * 0.2, -hh * 0.28, w * 0.4, h * 0.28);
      ctx.strokeStyle = '#1b1d20';
      ctx.lineWidth = 0.06;
      ctx.stroke();
      break;
    }

    case 'hay': {
      // Тюк/настил сена в конюшне
      ctx.fillStyle = '#b99c4a';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, 0.16);
      ctx.fill();
      ctx.strokeStyle = '#755e22';
      ctx.lineWidth = 0.06;
      ctx.stroke();
      // Соломинки
      ctx.strokeStyle = '#e0c66c';
      ctx.lineWidth = 0.05;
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
      ctx.strokeStyle = '#2d1c0d';
      ctx.lineWidth = 0.06;
      ctx.strokeRect(-hw, -hh, w, h);
      // Стальные клинки/копья на стойке
      const count = Math.max(3, Math.floor(w / 0.34));
      const step = (w - 0.24) / count;
      ctx.strokeStyle = '#b8c0c8';
      ctx.lineWidth = 0.07;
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
      ctx.strokeStyle = '#5c3c20';
      ctx.lineWidth = 0.09;
      ctx.beginPath();
      ctx.moveTo(hw, -hh * 0.45);
      ctx.lineTo(hw + 0.72, -hh * 0.35);
      ctx.moveTo(hw, hh * 0.45);
      ctx.lineTo(hw + 0.72, hh * 0.35);
      ctx.stroke();
      ctx.fillStyle = '#3d2815';
      ctx.fillRect(-hw * 0.55, -hh - 0.12, 0.55, 0.14);
      ctx.fillRect(-hw * 0.55, hh - 0.02, 0.55, 0.14);
      ctx.fillRect(hw * 0.2, -hh - 0.12, 0.55, 0.14);
      ctx.fillRect(hw * 0.2, hh - 0.02, 0.55, 0.14);
      ctx.fillStyle = '#8b6239';
      ctx.fillRect(-hw, -hh, w, h);
      ctx.strokeStyle = '#452c15';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-hw, -hh, w, h);
      for (let x = -hw + 0.35; x < hw; x += 0.35) {
        ctx.beginPath();
        ctx.moveTo(x, -hh);
        ctx.lineTo(x, hh);
        ctx.strokeStyle = 'rgba(55,34,15,0.4)';
        ctx.lineWidth = 0.04;
        ctx.stroke();
      }
      break;
    }

    case 'stall': {
      const stripes = 6;
      const sw = w / stripes;
      for (let i = 0; i < stripes; i++) {
        ctx.fillStyle = i % 2 === 0 ? (color ?? '#9c3c34') : '#dfd4be';
        ctx.fillRect(-hw + i * sw, -hh, sw + 0.01, h);
      }
      ctx.strokeStyle = '#3b2818';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-hw, -hh, w, h);
      break;
    }

    case 'statue': {
      ctx.fillStyle = '#9a958b';
      ctx.strokeStyle = '#3a3834';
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

      ctx.fillStyle = '#b4afa4';
      ctx.fillRect(-hw * 0.52, -hh * 0.52, w * 0.52, h * 0.52);
      ctx.strokeRect(-hw * 0.52, -hh * 0.52, w * 0.52, h * 0.52);

      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.32, 0, Math.PI * 2);
      ctx.fillStyle = '#5c7a6e';
      ctx.fill();
      ctx.strokeStyle = '#2c3d36';
      ctx.lineWidth = 0.06;
      ctx.stroke();
      break;
    }

    case 'fountain':
    case 'well': {
      ctx.beginPath();
      ctx.arc(0, 0, hw, 0, Math.PI * 2);
      ctx.fillStyle = '#87837a';
      ctx.fill();
      ctx.strokeStyle = '#3b3935';
      ctx.lineWidth = 0.1;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, hw * 0.72, 0, Math.PI * 2);
      ctx.fillStyle = '#3e7da3';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(-hw * 0.15, -hw * 0.15, hw * 0.42, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(205, 236, 255, 0.45)';
      ctx.lineWidth = 0.06;
      ctx.stroke();

      if (kind === 'fountain') {
        ctx.beginPath();
        ctx.arc(0, 0, hw * 0.25, 0, Math.PI * 2);
        ctx.fillStyle = '#a29e94';
        ctx.fill();
        ctx.strokeStyle = '#474540';
        ctx.lineWidth = 0.06;
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#5c3c20';
        ctx.lineWidth = 0.16;
        ctx.beginPath();
        ctx.moveTo(-hw * 0.95, 0);
        ctx.lineTo(hw * 0.95, 0);
        ctx.stroke();
      }
      break;
    }

    case 'lamp': {
      const glow = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1.55);
      glow.addColorStop(0, 'rgba(255, 214, 120, 0.36)');
      glow.addColorStop(0.55, 'rgba(245, 178, 72, 0.14)');
      glow.addColorStop(1, 'rgba(245, 178, 72, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 1.55, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, 0.16, 0, Math.PI * 2);
      ctx.fillStyle = '#2d2b2a';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 0.09, 0, Math.PI * 2);
      ctx.fillStyle = '#ffe08a';
      ctx.fill();
      break;
    }

    case 'hedge': {
      ctx.fillStyle = '#2f5228';
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, hh * 0.85);
      ctx.fill();
      ctx.fillStyle = '#467338';
      ctx.beginPath();
      ctx.roundRect(-hw + 0.08, -hh + 0.06, w - 0.16, h * 0.72, hh * 0.65);
      ctx.fill();
      ctx.strokeStyle = 'rgba(22, 38, 18, 0.55)';
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, w, h, hh * 0.85);
      ctx.stroke();
      break;
    }

    case 'bush': {
      ctx.fillStyle = '#33592c';
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * hw * 0.28, Math.sin(a) * hw * 0.28, hw * 0.58, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#528240';
      ctx.beginPath();
      ctx.arc(-hw * 0.12, -hw * 0.12, hw * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(155, 198, 106, 0.45)';
      ctx.beginPath();
      ctx.arc(-hw * 0.22, -hw * 0.22, hw * 0.26, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'tree': {
      const lobes = 7;
      ctx.fillStyle = '#2e5428';
      ctx.beginPath();
      for (let i = 0; i < lobes; i++) {
        const a = (i / lobes) * Math.PI * 2;
        const r = hw * (i % 2 === 0 ? 0.62 : 0.54);
        ctx.moveTo(Math.cos(a) * hw * 0.34 + r, Math.sin(a) * hw * 0.34);
        ctx.arc(Math.cos(a) * hw * 0.34, Math.sin(a) * hw * 0.34, r, 0, Math.PI * 2);
      }
      ctx.fill();

      ctx.fillStyle = '#47763a';
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.5;
        ctx.beginPath();
        ctx.arc(
          Math.cos(a) * hw * 0.28 - hw * 0.12,
          Math.sin(a) * hw * 0.28 - hw * 0.12,
          hw * 0.4,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      ctx.fillStyle = 'rgba(132, 182, 92, 0.42)';
      ctx.beginPath();
      ctx.arc(-hw * 0.22, -hw * 0.22, hw * 0.34, 0, Math.PI * 2);
      ctx.fill();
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
    ctx.fillStyle = '#494743';
    ctx.fillRect(-thickness * 0.35, -thickness * 0.5, segLen + thickness * 0.7, thickness);

    let x = 0;
    while (x < segLen) {
      const bw = Math.min(rng.range(0.45, 0.85), segLen - x);
      if (bw < 0.14) break;
      const shade = rng.int(-18, 22);
      ctx.fillStyle = `rgb(${150 + shade}, ${146 + shade}, ${138 + shade})`;
      ctx.beginPath();
      ctx.roundRect(x + 0.03, -thickness * 0.4, bw - 0.06, thickness * 0.8, 0.05);
      ctx.fill();
      x += bw;
    }

    ctx.strokeStyle = '#262422';
    ctx.lineWidth = 0.055;
    ctx.strokeRect(0, -thickness * 0.5, segLen, thickness);
  } else {
    ctx.fillStyle = '#6c4d31';
    ctx.fillRect(-thickness * 0.3, -thickness * 0.5, segLen + thickness * 0.6, thickness);
    ctx.fillStyle = '#8b6845';
    ctx.fillRect(0, -thickness * 0.32, segLen, thickness * 0.64);
    ctx.strokeStyle = '#2f1e10';
    ctx.lineWidth = 0.055;
    ctx.strokeRect(0, -thickness * 0.5, segLen, thickness);

    ctx.fillStyle = '#4c321b';
    const post = thickness * 1.15;
    ctx.fillRect(-post * 0.5, -post * 0.5, post, post);
    ctx.fillRect(segLen - post * 0.5, -post * 0.5, post, post);
  }

  ctx.restore();
}

function drawDoorAndWindowOpenings(
  ctx: CanvasRenderingContext2D,
  floor: Floor,
  wallT: number
): void {
  for (const w of floor.windows) {
    const segLen = dist(w.a, w.b);
    const dir = norm(sub(w.b, w.a));
    const ang = angleOf(dir);

    ctx.save();
    ctx.translate(w.a.x, w.a.y);
    ctx.rotate(ang);
    ctx.fillStyle = '#5c4026';
    ctx.fillRect(0, -wallT * 0.56, segLen, wallT * 1.12);
    ctx.fillStyle = '#9acae6';
    ctx.fillRect(0.08, -wallT * 0.24, segLen - 0.16, wallT * 0.48);
    ctx.strokeStyle = '#2d1e10';
    ctx.lineWidth = 0.04;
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

    ctx.fillStyle = '#cbb08a';
    ctx.fillRect(0, -thick * 0.52, segLen, thick * 1.04);

    ctx.fillStyle = '#3b2412';
    ctx.fillRect(-0.08, -thick * 0.58, 0.14, thick * 1.16);
    ctx.fillRect(segLen - 0.06, -thick * 0.58, 0.14, thick * 1.16);

    ctx.fillStyle = d.isEntrance ? '#9c6330' : '#b57b42';
    ctx.fillRect(0.04, -0.09, segLen - 0.08, 0.18);
    ctx.strokeStyle = '#3a2210';
    ctx.lineWidth = 0.04;
    ctx.strokeRect(0.04, -0.09, segLen - 0.08, 0.18);

    ctx.restore();
  }
}

export function renderBuildingsAndProps(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const shadow = city.config.shadowIntensity;
  const rng = new RNG(city.config.seed ^ 0x77b12f);

  // 1. Внешние падающие тени от зданий (для донжона замка тень глубже)
  if (shadow > 0.02) {
    for (const b of city.buildings) {
      const off = b.type === 'castle' ? 0.95 : 0.55;
      ctx.save();
      ctx.fillStyle = `rgba(12, 14, 18, ${(b.type === 'castle' ? 0.44 : 0.35) * shadow})`;
      ctx.translate(off, off * 1.1);
      tracePoly(ctx, b.footprint);
      ctx.fill();
      ctx.restore();
    }
  }

  // 2. Полы, внутренние мягкие тени и мебель
  for (const b of city.buildings) {
    const floor = b.floors[0];
    if (!floor) continue;

    for (const room of floor.rooms) {
      ctx.save();
      tracePoly(ctx, room.polygon);
      ctx.clip();

      const pat = textures.floors[room.floorMaterial];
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
        ctx.fillStyle = '#c8a272';
        ctx.fill();
      }

      if (shadow > 0.02) {
        tracePoly(ctx, room.polygon);
        ctx.strokeStyle = `rgba(22, 16, 10, ${0.34 * shadow})`;
        ctx.lineWidth = 0.7;
        ctx.stroke();

        ctx.save();
        ctx.translate(0.22, 0.26);
        tracePoly(ctx, room.polygon);
        ctx.strokeStyle = `rgba(18, 12, 8, ${0.26 * shadow})`;
        ctx.lineWidth = 0.52;
        ctx.stroke();
        ctx.restore();
      }

      for (const prop of room.props) {
        drawProp(ctx, prop, shadow);
      }

      ctx.restore();
    }
  }

  // 3. Стены, перегородки, угловые опоры (контрфорсы у замка), двери и окна
  for (const b of city.buildings) {
    const floor = b.floors[0];
    if (!floor) continue;

    const isCastle = b.type === 'castle';
    const isMonument = isCastle || b.type === 'townhall' || b.type === 'temple';
    const outerWallT = isCastle ? 0.72 : isMonument ? 0.52 : 0.44;
    const innerWallT = isCastle ? 0.34 : 0.24;

    for (const seg of floor.innerWalls) {
      drawHouseWallSegment(ctx, seg, innerWallT, isCastle ? 'stone' : 'timber', rng);
    }
    for (const seg of floor.outerWalls) {
      drawHouseWallSegment(ctx, seg, outerWallT, b.wallStyle, rng);
    }

    ctx.fillStyle = b.wallStyle === 'stone' ? '#8c8982' : '#4c321b';
    ctx.strokeStyle = '#252321';
    ctx.lineWidth = 0.06;
    for (const pt of b.footprint) {
      if (isCastle) {
        // Угловые башенки-контрфорсы донжона
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, outerWallT * 0.92, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, outerWallT * 0.52, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    drawDoorAndWindowOpenings(ctx, floor, outerWallT);
  }

  // 4. Уличный декор по слоям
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
  for (const pr of city.streetProps) {
    if (pr.kind === 'tree') {
      drawProp(ctx, pr, shadow);
    }
  }
}
