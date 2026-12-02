import { RNG } from '../core/rng';
import { offsetPoly, polyBounds } from '../core/poly';
import { add, angleOf, dist, norm, perp, scale, sub } from '../core/vec';
import type {
  Bridge,
  CitadelData,
  CityBlock,
  CityData,
  FarmField,
  HeightMapData,
  OuterDefenseData,
  Pier,
  Plaza,
  Polygon,
  PolygonWithHoles,
  RiverRock,
  Road,
  SeaData,
  Ship,
} from '../types';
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

function tracePolySubpath(ctx: CanvasRenderingContext2D, poly: Polygon): void {
  if (poly.length < 3) return;
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) {
    ctx.lineTo(poly[i].x, poly[i].y);
  }
  ctx.closePath();
}

function traceRoadLine(ctx: CanvasRenderingContext2D, road: Road): void {
  if (road.points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(road.points[0].x, road.points[0].y);
  for (let i = 1; i < road.points.length; i++) {
    ctx.lineTo(road.points[i].x, road.points[i].y);
  }
}

function createLushGrassPattern(
  ctx: CanvasRenderingContext2D,
  seed: number
): CanvasPattern | null {
  const size = 220;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const rng = new RNG(seed ^ 0x22891a);

  g.fillStyle = '#5d7c42';
  g.fillRect(0, 0, size, size);

  for (let i = 0; i < 42; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const r = rng.range(16, 42);
    const bright = rng.chance(0.55);
    const grad = g.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, bright ? 'rgba(128, 162, 76, 0.28)' : 'rgba(56, 82, 42, 0.24)');
    grad.addColorStop(1, 'rgba(93, 124, 66, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  g.lineWidth = 1.1;
  for (let i = 0; i < 130; i++) {
    const x = rng.range(4, size - 4);
    const y = rng.range(4, size - 4);
    g.strokeStyle = rng.chance(0.5) ? 'rgba(48, 74, 34, 0.35)' : 'rgba(148, 184, 92, 0.32)';
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x - 2, y - 4);
    g.moveTo(x, y);
    g.lineTo(x + 2, y - 3.5);
    g.stroke();
  }

  for (let i = 0; i < 14; i++) {
    g.fillStyle = rng.chance(0.65) ? 'rgba(242, 232, 168, 0.65)' : 'rgba(245, 245, 236, 0.6)';
    g.beginPath();
    g.arc(rng.range(4, size - 4), rng.range(4, size - 4), 1.3, 0, Math.PI * 2);
    g.fill();
  }

  const pat = ctx.createPattern(c, 'repeat');
  if (!pat) return null;
  const s = 10.0 / size;
  pat.setTransform(new DOMMatrix().scale(s, s));
  return pat;
}

function createCourtyardEarthPattern(
  ctx: CanvasRenderingContext2D,
  seed: number
): CanvasPattern | null {
  const size = 200;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const rng = new RNG(seed ^ 0x6711ab);

  g.fillStyle = '#8b8368';
  g.fillRect(0, 0, size, size);

  for (let i = 0; i < 36; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const r = rng.range(14, 38);
    const isGreen = rng.chance(0.48);
    const grad = g.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(
      0,
      isGreen ? 'rgba(104, 128, 72, 0.36)' : 'rgba(154, 138, 102, 0.26)'
    );
    grad.addColorStop(1, 'rgba(139, 131, 104, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  for (let i = 0; i < 90; i++) {
    const x = rng.range(2, size - 2);
    const y = rng.range(2, size - 2);
    g.fillStyle = rng.chance(0.5) ? 'rgba(72, 64, 48, 0.25)' : 'rgba(196, 186, 158, 0.22)';
    g.beginPath();
    g.arc(x, y, rng.range(0.8, 2.0), 0, Math.PI * 2);
    g.fill();
  }

  const pat = ctx.createPattern(c, 'repeat');
  if (!pat) return null;
  const s = 9.0 / size;
  pat.setTransform(new DOMMatrix().scale(s, s));
  return pat;
}

function createUnifiedCobblePattern(
  ctx: CanvasRenderingContext2D,
  seed: number,
  detail: number
): CanvasPattern | null {
  const size = 200;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const rng = new RNG(seed ^ 0x4b12ef);

  g.fillStyle = '#8b8272';
  g.fillRect(0, 0, size, size);

  if (detail > 0.05) {
    const rows = 12;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      let x = (r % 2) * -12;
      while (x < size) {
        const bw = rng.range(13, 24);
        const shade = rng.int(-15, 16);
        const warm = rng.int(-3, 7);
        g.fillStyle = `rgb(${198 + shade + warm},${190 + shade},${175 + shade - warm})`;
        g.beginPath();
        g.roundRect(x + 1.1, r * rh + 1.1, bw - 2.2, rh - 2.2, 3.0);
        g.fill();

        if (detail > 0.35) {
          g.strokeStyle = 'rgba(56, 48, 38, 0.32)';
          g.lineWidth = 0.8;
          g.stroke();

          g.fillStyle = 'rgba(255, 252, 242, 0.22)';
          g.fillRect(x + 2.2, r * rh + 2.0, bw - 4.4, 2.0);

          if (rng.chance(0.06)) {
            g.fillStyle = 'rgba(92, 134, 64, 0.35)';
            g.fillRect(x, r * rh, bw, 2.2);
          }
        }
        x += bw;
      }
    }
  }

  const pat = ctx.createPattern(c, 'repeat');
  if (!pat) return null;
  const s = 4.6 / size;
  pat.setTransform(new DOMMatrix().scale(s, s));
  return pat;
}

function renderElevationContours(
  ctx: CanvasRenderingContext2D,
  hm: HeightMapData,
  hillStrength: number
): void {
  if (hillStrength <= 0.05) return;

  const { cols, rows, cellSize: cs, values } = hm;
  const levels = [0.46, 0.58, 0.7, 0.82];

  ctx.save();
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const h = values[r * cols + c];
      if (h > 0.56) {
        const alpha = (h - 0.56) * 0.14 * hillStrength;
        ctx.fillStyle = `rgba(242, 236, 202, ${alpha.toFixed(3)})`;
        ctx.fillRect(c * cs, r * cs, cs + 0.05, cs + 0.05);
      } else if (h < 0.28) {
        const alpha = (0.28 - h) * 0.14 * hillStrength;
        ctx.fillStyle = `rgba(18, 28, 20, ${alpha.toFixed(3)})`;
        ctx.fillRect(c * cs, r * cs, cs + 0.05, cs + 0.05);
      }
    }
  }

  ctx.lineCap = 'round';
  for (let lIdx = 0; lIdx < levels.length; lIdx++) {
    const iso = levels[lIdx];
    ctx.strokeStyle =
      lIdx >= 2
        ? `rgba(42, 34, 24, ${(0.2 * hillStrength).toFixed(3)})`
        : `rgba(42, 36, 26, ${(0.12 * hillStrength).toFixed(3)})`;
    ctx.lineWidth = lIdx >= 2 ? 0.14 : 0.1;
    ctx.beginPath();

    for (let r = 0; r < rows - 1; r++) {
      const y0 = r * cs;
      const y1 = y0 + cs;
      for (let c = 0; c < cols - 1; c++) {
        const x0 = c * cs;
        const x1 = x0 + cs;

        const v00 = values[r * cols + c];
        const v10 = values[r * cols + c + 1];
        const v11 = values[(r + 1) * cols + c + 1];
        const v01 = values[(r + 1) * cols + c];

        const pts: [number, number][] = [];
        if ((v00 < iso) !== (v10 < iso)) {
          pts.push([x0 + ((iso - v00) / (v10 - v00 + 1e-9)) * cs, y0]);
        }
        if ((v10 < iso) !== (v11 < iso)) {
          pts.push([x1, y0 + ((iso - v10) / (v11 - v10 + 1e-9)) * cs]);
        }
        if ((v01 < iso) !== (v11 < iso)) {
          pts.push([x0 + ((iso - v01) / (v11 - v01 + 1e-9)) * cs, y1]);
        }
        if ((v00 < iso) !== (v01 < iso)) {
          pts.push([x0, y0 + ((iso - v00) / (v01 - v00 + 1e-9)) * cs]);
        }

        if (pts.length === 2) {
          ctx.moveTo(pts[0][0], pts[0][1]);
          ctx.lineTo(pts[1][0], pts[1][1]);
        } else if (pts.length === 4) {
          ctx.moveTo(pts[0][0], pts[0][1]);
          ctx.lineTo(pts[1][0], pts[1][1]);
          ctx.moveTo(pts[2][0], pts[2][1]);
          ctx.lineTo(pts[3][0], pts[3][1]);
        }
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

function renderRavelinGlacis(
  ctx: CanvasRenderingContext2D,
  outerDefense: OuterDefenseData | null
): void {
  if (!outerDefense || outerDefense.ravelins.length === 0) return;

  for (const rav of outerDefense.ravelins) {
    if (!rav.glacisPoly || rav.glacisPoly.length < 3) continue;
    ctx.save();
    tracePoly(ctx, rav.glacisPoly);
    ctx.fillStyle = '#75684b';
    ctx.fill();
    ctx.strokeStyle = 'rgba(48, 40, 26, 0.45)';
    ctx.lineWidth = 0.25;
    ctx.stroke();

    const crest = offsetPoly(rav.glacisPoly, 1.2);
    if (crest.length >= 3) {
      tracePoly(ctx, crest);
      ctx.strokeStyle = 'rgba(182, 168, 132, 0.42)';
      ctx.lineWidth = 0.22;
      ctx.stroke();
    }
    ctx.restore();
  }
}

function renderFarmFields(ctx: CanvasRenderingContext2D, fields: FarmField[]): void {
  for (const f of fields) {
    if (f.polygon.length < 3) continue;
    ctx.save();
    tracePoly(ctx, f.polygon);

    if (f.crop === 'wheat') ctx.fillStyle = '#b49f54';
    else if (f.crop === 'plowed') ctx.fillStyle = '#755e44';
    else if (f.crop === 'pasture') ctx.fillStyle = '#6c8a4b';
    else ctx.fillStyle = '#5c7a42';
    ctx.fill();

    ctx.clip();

    if (f.crop === 'wheat' || f.crop === 'plowed') {
      const b = polyBounds(f.polygon);
      const cx = (b.minX + b.maxX) * 0.5;
      const cy = (b.minY + b.maxY) * 0.5;
      const diag = Math.hypot(b.w, b.h) * 0.68;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(f.furrowAngle);
      const step = f.crop === 'wheat' ? 0.62 : 0.72;
      ctx.strokeStyle =
        f.crop === 'wheat' ? 'rgba(222, 202, 108, 0.55)' : 'rgba(56, 42, 28, 0.52)';
      ctx.lineWidth = f.crop === 'wheat' ? 0.24 : 0.26;
      ctx.beginPath();
      for (let y = -diag; y <= diag; y += step) {
        ctx.moveTo(-diag, y);
        ctx.lineTo(diag, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    tracePoly(ctx, f.polygon);
    ctx.strokeStyle = 'rgba(46, 38, 28, 0.45)';
    ctx.lineWidth = 0.14;
    ctx.stroke();

    if (f.fenceEdges.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#634426';
      ctx.lineWidth = 0.16;
      ctx.beginPath();
      for (const [a, b] of f.fenceEdges) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
}

function renderSuburbDirtRoads(ctx: CanvasRenderingContext2D, suburbRoads: Road[]): void {
  if (suburbRoads.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.strokeStyle = 'rgba(84, 72, 48, 0.48)';
  for (const r of suburbRoads) {
    traceRoadLine(ctx, r);
    ctx.lineWidth = r.width + 0.65;
    ctx.stroke();
  }

  ctx.strokeStyle = '#ad966b';
  for (const r of suburbRoads) {
    traceRoadLine(ctx, r);
    ctx.lineWidth = r.width;
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(218, 200, 158, 0.48)';
  for (const r of suburbRoads) {
    traceRoadLine(ctx, r);
    ctx.lineWidth = Math.max(0.55, r.width * 0.42);
    ctx.stroke();
  }

  ctx.restore();
}

function renderDryMoat(
  ctx: CanvasRenderingContext2D,
  moatPoly: PolygonWithHoles[],
  seed: number
): void {
  if (moatPoly.length === 0) return;

  ctx.save();
  ctx.beginPath();
  for (const pwh of moatPoly) {
    tracePolySubpath(ctx, pwh.outer);
    for (const h of pwh.holes) tracePolySubpath(ctx, h);
  }

  ctx.strokeStyle = '#3c3426';
  ctx.lineWidth = 1.05;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = '#544633';
  ctx.fill('evenodd');

  ctx.clip('evenodd');
  ctx.strokeStyle = 'rgba(136, 118, 86, 0.58)';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(26, 20, 14, 0.48)';
  ctx.lineWidth = 0.48;
  ctx.stroke();

  const rng = new RNG(seed ^ 0x93f2a1);
  for (const pwh of moatPoly) {
    for (const h of pwh.holes) {
      const spikeLine = offsetPoly(h, -1.45);
      if (spikeLine.length < 3) continue;
      for (let i = 0; i < spikeLine.length; i++) {
        const a = spikeLine[i];
        const b = spikeLine[(i + 1) % spikeLine.length];
        const segLen = dist(a, b);
        const dir = norm(sub(b, a));
        for (let d = 0.6; d < segLen; d += 1.2) {
          const p = add(a, scale(dir, d));
          const jx = rng.range(-0.18, 0.18);
          const jy = rng.range(-0.18, 0.18);
          ctx.fillStyle = '#2d1e10';
          ctx.beginPath();
          ctx.arc(p.x + jx, p.y + jy, 0.18, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#a88454';
          ctx.beginPath();
          ctx.arc(p.x + jx - 0.03, p.y + jy - 0.03, 0.09, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }
  ctx.restore();
}

function renderRiverRocks(ctx: CanvasRenderingContext2D, rocks: RiverRock[]): void {
  for (const rk of rocks) {
    ctx.save();
    ctx.translate(rk.pos.x, rk.pos.y);

    if (rk.inWater) {
      ctx.save();
      ctx.rotate(rk.flowAngle);
      ctx.strokeStyle = 'rgba(232, 250, 255, 0.72)';
      ctx.lineWidth = 0.14;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(-rk.rx * 0.15, 0, rk.rx * 1.15, Math.PI * 0.65, Math.PI * 1.35);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(220, 246, 255, 0.45)';
      ctx.lineWidth = 0.11;
      ctx.beginPath();
      ctx.moveTo(rk.rx * 0.5, -rk.ry * 0.6);
      ctx.quadraticCurveTo(rk.rx * 1.5, -rk.ry * 0.35, rk.rx * 2.2, -rk.ry * 0.1);
      ctx.moveTo(rk.rx * 0.5, rk.ry * 0.6);
      ctx.quadraticCurveTo(rk.rx * 1.5, rk.ry * 0.35, rk.rx * 2.2, rk.ry * 0.1);
      ctx.stroke();
      ctx.restore();
    }

    ctx.rotate(rk.angle);
    ctx.fillStyle = 'rgba(14, 34, 44, 0.35)';
    ctx.beginPath();
    ctx.ellipse(0.1, 0.12, rk.rx, rk.ry, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = rk.inWater ? '#8c9492' : '#969084';
    ctx.strokeStyle = '#2d3130';
    ctx.lineWidth = 0.07;
    ctx.beginPath();
    ctx.ellipse(0, 0, rk.rx, rk.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = 'rgba(236, 234, 224, 0.42)';
    ctx.beginPath();
    ctx.ellipse(-rk.rx * 0.24, -rk.ry * 0.24, rk.rx * 0.48, rk.ry * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }
}

/** Отрисовка деревянных и каменных пирсов гавани со швартовыми тумбами */
function renderHarborPiers(
  ctx: CanvasRenderingContext2D,
  piers: Pier[],
  shadowIntensity: number
): void {
  for (const pier of piers) {
    const len = dist(pier.start, pier.end);
    const hl = len * 0.5;
    const hw = pier.width * 0.5;
    const c = { x: (pier.start.x + pier.end.x) * 0.5, y: (pier.start.y + pier.end.y) * 0.5 };

    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(pier.angle);

    if (shadowIntensity > 0.02) {
      ctx.fillStyle = `rgba(8, 20, 30, ${0.46 * shadowIntensity})`;
      ctx.fillRect(-hl + 0.35, -hw + 0.45, len, pier.width);
    }

    if (pier.style === 'stone') {
      ctx.fillStyle = '#b4ada0';
      ctx.fillRect(-hl, -hw, len, pier.width);
      ctx.strokeStyle = '#262420';
      ctx.lineWidth = 0.12;
      ctx.strokeRect(-hl, -hw, len, pier.width);

      // Швы каменных блоков мола
      ctx.strokeStyle = 'rgba(56, 50, 42, 0.36)';
      ctx.lineWidth = 0.07;
      for (let x = -hl + 0.9; x < hl; x += 0.95) {
        ctx.beginPath();
        ctx.moveTo(x, -hw);
        ctx.lineTo(x, hw);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(224, 218, 204, 0.24)';
      ctx.fillRect(-hl + 0.2, -hw + 0.2, len - 0.4, pier.width * 0.3);
    } else {
      ctx.fillStyle = '#8f653b';
      ctx.fillRect(-hl, -hw, len, pier.width);
      ctx.strokeStyle = '#26170a';
      ctx.lineWidth = 0.09;
      ctx.strokeRect(-hl, -hw, len, pier.width);

      // Доски настила пирса
      ctx.strokeStyle = 'rgba(42, 24, 10, 0.46)';
      ctx.lineWidth = 0.06;
      for (let x = -hl + 0.38; x < hl; x += 0.4) {
        ctx.beginPath();
        ctx.moveTo(x, -hw);
        ctx.lineTo(x, hw);
        ctx.stroke();
      }

      // Сваи по краям деревянного пирса
      ctx.fillStyle = '#472c14';
      ctx.strokeStyle = '#211307';
      ctx.lineWidth = 0.06;
      for (let x = -hl + 0.8; x <= hl - 0.4; x += 2.2) {
        for (const sy of [-hw - 0.05, hw + 0.05]) {
          ctx.beginPath();
          ctx.arc(x, sy, 0.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    ctx.restore();

    // Швартовые тумбы (кнехты)
    ctx.fillStyle = '#36332f';
    ctx.strokeStyle = '#181614';
    ctx.lineWidth = 0.05;
    for (const bol of pier.bollards) {
      ctx.beginPath();
      ctx.arc(bol.x, bol.y, 0.16, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}

/** Отрисовка пришвартованных кораблей (когги, галеры с вёслами, лодки) в стиле D&D-батлмапов */
function renderHarborShips(
  ctx: CanvasRenderingContext2D,
  ships: Ship[],
  shadowIntensity: number
): void {
  for (const sh of ships) {
    const hl = sh.length * 0.5;
    const hw = sh.width * 0.5;

    ctx.save();
    ctx.translate(sh.pos.x, sh.pos.y);
    ctx.rotate(sh.angle);

    // Волновой ореол вокруг корпуса
    ctx.strokeStyle = 'rgba(220, 248, 255, 0.36)';
    ctx.lineWidth = 0.16;
    ctx.beginPath();
    ctx.ellipse(0, 0, hl + 0.35, hw + 0.32, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Тень корпуса на воде
    if (shadowIntensity > 0.02) {
      ctx.fillStyle = `rgba(8, 20, 30, ${0.44 * shadowIntensity})`;
      ctx.beginPath();
      ctx.moveTo(hl + 0.3, 0.35);
      ctx.quadraticCurveTo(hl * 0.4 + 0.3, hw + 0.4, -hl + 0.3, hw * 0.65 + 0.35);
      ctx.lineTo(-hl + 0.3, -hw * 0.65 + 0.35);
      ctx.quadraticCurveTo(hl * 0.4 + 0.3, -hw + 0.35, hl + 0.3, 0.35);
      ctx.closePath();
      ctx.fill();
    }

    // Вёсла для галер и лодок
    if (sh.kind === 'galley' || sh.kind === 'boat') {
      const oarCount = sh.kind === 'galley' ? 6 : 2;
      ctx.strokeStyle = '#6b4724';
      ctx.lineWidth = 0.08;
      for (let i = 0; i < oarCount; i++) {
        const ox = -hl * 0.55 + (i / Math.max(1, oarCount - 1)) * hl * 1.1;
        ctx.beginPath();
        ctx.moveTo(ox, hw * 0.7);
        ctx.lineTo(ox - 0.35, hw + (sh.kind === 'galley' ? 1.15 : 0.7));
        ctx.moveTo(ox, -hw * 0.7);
        ctx.lineTo(ox - 0.35, -(hw + (sh.kind === 'galley' ? 1.15 : 0.7)));
        ctx.stroke();
      }
    }

    // Деревянный корпус судна (острый нос справа + корма слева)
    ctx.beginPath();
    ctx.moveTo(hl, 0);
    ctx.quadraticCurveTo(hl * 0.45, hw, -hl * 0.75, hw * 0.82);
    ctx.lineTo(-hl, hw * 0.58);
    ctx.lineTo(-hl, -hw * 0.58);
    ctx.lineTo(-hl * 0.75, -hw * 0.82);
    ctx.quadraticCurveTo(hl * 0.45, -hw, hl, 0);
    ctx.closePath();
    ctx.fillStyle = '#5c3a1d';
    ctx.fill();
    ctx.strokeStyle = '#1f1208';
    ctx.lineWidth = 0.1;
    ctx.stroke();

    // Светлая дощатая палуба внутри бортов
    ctx.save();
    ctx.scale(0.86, 0.78);
    ctx.beginPath();
    ctx.moveTo(hl, 0);
    ctx.quadraticCurveTo(hl * 0.45, hw, -hl * 0.75, hw * 0.82);
    ctx.lineTo(-hl, hw * 0.58);
    ctx.lineTo(-hl, -hw * 0.58);
    ctx.lineTo(-hl * 0.75, -hw * 0.82);
    ctx.quadraticCurveTo(hl * 0.45, -hw, hl, 0);
    ctx.closePath();
    ctx.fillStyle = '#a87c4a';
    ctx.fill();
    ctx.clip();

    // Продольные доски палубы
    ctx.strokeStyle = 'rgba(48, 28, 12, 0.35)';
    ctx.lineWidth = 0.05;
    for (let y = -hw; y <= hw; y += 0.28) {
      ctx.beginPath();
      ctx.moveTo(-hl, y);
      ctx.lineTo(hl, y);
      ctx.stroke();
    }
    ctx.restore();

    if (sh.kind !== 'boat') {
      // Кормовая надстройка (капитанский мостик)
      ctx.fillStyle = '#855a30';
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.07;
      ctx.fillRect(-hl * 0.92, -hw * 0.54, hl * 0.55, hw * 1.08);
      ctx.strokeRect(-hl * 0.92, -hw * 0.54, hl * 0.55, hw * 1.08);

      // Грузовой люк
      ctx.fillStyle = '#634120';
      ctx.fillRect(0.2, -hw * 0.32, hl * 0.35, hw * 0.64);
      ctx.strokeRect(0.2, -hw * 0.32, hl * 0.35, hw * 0.64);

      // Рея и свёрнутый цветной парус на главной мачте!
      ctx.fillStyle = sh.sailColor;
      ctx.strokeStyle = '#291e14';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-0.22, -hw * 1.12, 0.44, hw * 2.24, 0.16);
      ctx.fill();
      ctx.stroke();

      // Мачта
      ctx.fillStyle = '#3d2410';
      ctx.beginPath();
      ctx.arc(0, 0, 0.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Банки (скамьи) внутри гребной лодки
      ctx.fillStyle = '#754d26';
      ctx.fillRect(-0.5, -hw * 0.62, 0.25, hw * 1.24);
      ctx.fillRect(0.35, -hw * 0.62, 0.25, hw * 1.24);
    }

    ctx.restore();
  }
}

/** Оформление открытого моря (глубина + мягкие волны + каменная портовая набережная) */
function renderSeaDetails(
  ctx: CanvasRenderingContext2D,
  sea: SeaData,
  W: number,
  H: number,
  textures: TexturePack,
  shadowIntensity: number
): void {
  // Глубинный градиент моря от светло-бирюзового берега к тёмно-синей глубине
  ctx.save();
  tracePoly(ctx, sea.waterPoly);
  ctx.clip();

  let grad: CanvasGradient;
  if (sea.side === 'south') {
    grad = ctx.createLinearGradient(0, H * 0.72, 0, H);
  } else if (sea.side === 'north') {
    grad = ctx.createLinearGradient(0, H * 0.28, 0, 0);
  } else if (sea.side === 'east') {
    grad = ctx.createLinearGradient(W * 0.72, 0, W, 0);
  } else {
    grad = ctx.createLinearGradient(W * 0.28, 0, 0, 0);
  }
  grad.addColorStop(0, 'rgba(62, 168, 186, 0.18)');
  grad.addColorStop(0.5, 'rgba(18, 76, 108, 0.44)');
  grad.addColorStop(1, 'rgba(10, 46, 76, 0.72)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Нежные белые гребни морских волн параллельно берегу
  ctx.strokeStyle = 'rgba(218, 248, 255, 0.22)';
  ctx.lineWidth = 0.16;
  ctx.setLineDash([2.8, 3.6]);
  const waveDir =
    sea.side === 'south'
      ? { x: 0, y: 1 }
      : sea.side === 'north'
        ? { x: 0, y: -1 }
        : sea.side === 'east'
          ? { x: 1, y: 0 }
          : { x: -1, y: 0 };

  for (const distOff of [2.2, 5.4, 9.2, 14.0, 19.5]) {
    ctx.beginPath();
    for (let i = 0; i < sea.coastLine.length; i++) {
      const p = add(sea.coastLine[i], scale(waveDir, distOff));
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();

  // Каменная портовая набережная
  if (sea.quayPoly.length >= 3) {
    ctx.save();
    tracePoly(ctx, sea.quayPoly);
    ctx.fillStyle = textures.floors.stone_tile ?? '#b8b1a3';
    ctx.fill();
    ctx.strokeStyle = '#2d2a25';
    ctx.lineWidth = 0.22;
    ctx.stroke();
    ctx.restore();
  }

  // Пирсы и корабли поверх моря!
  renderHarborPiers(ctx, sea.piers, shadowIntensity);
  renderHarborShips(ctx, sea.ships, shadowIntensity);
}

function renderUnifiedWaterSystem(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const { moatPoly, unifiedWater, unifiedWaterBanks, river, sea, config } = city;
  const { moatType, seed, gridWidth: W, gridHeight: H, shadowIntensity } = config;

  if (moatType === 'dry' && moatPoly.length > 0) {
    renderDryMoat(ctx, moatPoly, seed);
  }

  if (unifiedWater.length === 0) return;

  if (unifiedWaterBanks.length > 0) {
    ctx.save();
    ctx.beginPath();
    for (const pwh of unifiedWaterBanks) {
      tracePolySubpath(ctx, pwh.outer);
      for (const h of pwh.holes) tracePolySubpath(ctx, h);
    }
    ctx.fillStyle = '#c4b48a';
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(72, 60, 42, 0.38)';
    ctx.lineWidth = 0.3;
    ctx.stroke();
    ctx.restore();
  }

  if (river) {
    for (const q of river.embankmentPolys) {
      if (q.length < 3) continue;
      ctx.save();
      tracePoly(ctx, q);
      ctx.fillStyle = textures.floors.stone_tile ?? '#b5afa2';
      ctx.fill();
      ctx.strokeStyle = '#332f2a';
      ctx.lineWidth = 0.2;
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.save();
  ctx.beginPath();
  for (const pwh of unifiedWater) {
    tracePolySubpath(ctx, pwh.outer);
    for (const h of pwh.holes) tracePolySubpath(ctx, h);
  }

  ctx.strokeStyle = '#243c42';
  ctx.lineWidth = 0.36;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = '#287a94';
  ctx.fill('evenodd');
  ctx.clip('evenodd');

  ctx.strokeStyle = 'rgba(116, 206, 214, 0.58)';
  ctx.lineWidth = 2.05;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(210, 246, 248, 0.52)';
  ctx.lineWidth = 0.45;
  ctx.stroke();

  if (river) {
    for (const br of river.branches) {
      if (br.centerline.length < 2) continue;
      const avgW = br.widths.reduce((a, b) => a + b, 0) / Math.max(1, br.widths.length);

      ctx.strokeStyle = 'rgba(18, 72, 102, 0.52)';
      ctx.lineWidth = avgW * 0.46;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < br.centerline.length; i++) {
        const p = br.centerline[i];
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();

      ctx.strokeStyle = 'rgba(222, 250, 255, 0.38)';
      ctx.lineWidth = 0.14;
      ctx.setLineDash([1.7, 2.4]);
      for (const frac of [-0.2, 0, 0.2]) {
        ctx.beginPath();
        for (let i = 0; i < br.centerline.length; i++) {
          const prev = br.centerline[Math.max(0, i - 1)];
          const next = br.centerline[Math.min(br.centerline.length - 1, i + 1)];
          const n = perp(norm(sub(next, prev)));
          const localW = br.widths[i] ?? avgW;
          const pt = add(br.centerline[i], scale(n, localW * frac));
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    for (const bar of river.sandbars) {
      if (bar.length < 3) continue;
      tracePoly(ctx, bar);
      ctx.fillStyle = 'rgba(196, 180, 128, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(168, 226, 232, 0.5)';
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }
  }

  if (moatType === 'water') {
    for (const pwh of moatPoly) {
      for (const h of pwh.holes) {
        const midRing = offsetPoly(h, -Math.max(1.2, config.moatWidth * 0.45));
        if (midRing.length >= 3) {
          tracePoly(ctx, midRing);
          ctx.strokeStyle = 'rgba(18, 72, 102, 0.36)';
          ctx.lineWidth = Math.max(1.4, config.moatWidth * 0.38);
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
      }
    }
  }

  ctx.restore();

  if (river && river.rocks.length > 0) {
    renderRiverRocks(ctx, river.rocks);
  }

  if (river) {
    for (const isl of river.islandPolys) {
      if (isl.length < 3) continue;
      ctx.save();
      tracePoly(ctx, isl);
      ctx.fillStyle = '#9c8e6c';
      ctx.fill();
      ctx.strokeStyle = '#243c42';
      ctx.lineWidth = 0.28;
      ctx.stroke();

      const innerLand = offsetPoly(isl, 0.65);
      if (innerLand.length >= 3) {
        tracePoly(ctx, innerLand);
        ctx.fillStyle = '#6f8750';
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // Глубина моря, волны, каменная набережная гавани, пирсы и корабли!
  if (sea) {
    renderSeaDetails(ctx, sea, W, H, textures, shadowIntensity);
  }
}

function renderBridges(
  ctx: CanvasRenderingContext2D,
  bridges: Bridge[],
  shadowIntensity: number
): void {
  for (const br of bridges) {
    const hl = br.length * 0.5;
    const hw = br.width * 0.5;

    ctx.save();
    ctx.translate(br.center.x, br.center.y);
    ctx.rotate(br.angle);

    if (shadowIntensity > 0.02) {
      ctx.fillStyle = `rgba(10, 22, 30, ${0.46 * shadowIntensity})`;
      ctx.fillRect(-hl + 0.35, -hw + 0.45, br.length, br.width);
    }

    if (br.style === 'stone') {
      ctx.fillStyle = '#c8bfb0';
      ctx.fillRect(-hl, -hw, br.length, br.width);

      ctx.strokeStyle = 'rgba(66, 58, 48, 0.38)';
      ctx.lineWidth = 0.07;
      for (let x = -hl + 0.55; x < hl; x += 0.6) {
        ctx.beginPath();
        ctx.moveTo(x, -hw + 0.34);
        ctx.lineTo(x, hw - 0.34);
        ctx.stroke();
      }

      const rail = 0.38;
      ctx.fillStyle = '#948e84';
      ctx.strokeStyle = '#1f1c19';
      ctx.lineWidth = 0.09;
      ctx.fillRect(-hl, -hw, br.length, rail);
      ctx.strokeRect(-hl, -hw, br.length, rail);
      ctx.fillRect(-hl, hw - rail, br.length, rail);
      ctx.strokeRect(-hl, hw - rail, br.length, rail);

      const posts = [-hl + 0.28, 0, hl - 0.28];
      ctx.fillStyle = '#b4aea2';
      for (const px of posts) {
        ctx.fillRect(px - 0.26, -hw - 0.08, 0.52, 0.52);
        ctx.strokeRect(px - 0.26, -hw - 0.08, 0.52, 0.52);
        ctx.fillRect(px - 0.26, hw - 0.44, 0.52, 0.52);
        ctx.strokeRect(px - 0.26, hw - 0.44, 0.52, 0.52);
      }
    } else {
      ctx.fillStyle = '#9c7042';
      ctx.fillRect(-hl, -hw, br.length, br.width);

      ctx.strokeStyle = 'rgba(42, 24, 10, 0.48)';
      ctx.lineWidth = 0.07;
      for (let x = -hl + 0.35; x < hl; x += 0.38) {
        ctx.beginPath();
        ctx.moveTo(x, -hw);
        ctx.lineTo(x, hw);
        ctx.stroke();
      }

      const rail = 0.24;
      ctx.fillStyle = '#634122';
      ctx.strokeStyle = '#241408';
      ctx.lineWidth = 0.07;
      ctx.fillRect(-hl, -hw, br.length, rail);
      ctx.strokeRect(-hl, -hw, br.length, rail);
      ctx.fillRect(-hl, hw - rail, br.length, rail);
      ctx.strokeRect(-hl, hw - rail, br.length, rail);
    }

    ctx.restore();
  }
}

function drawDirectionalRoadCobbles(
  ctx: CanvasRenderingContext2D,
  road: Road,
  detail: number,
  rng: RNG
): void {
  if (road.points.length < 4 || detail < 0.25) return;

  const isMain = road.tier === 'main';
  const isAlley = road.tier === 'alley';
  const stoneLen = isMain ? 0.52 : isAlley ? 0.44 : 0.48;
  const stoneWid = isMain ? 0.32 : isAlley ? 0.27 : 0.3;
  const stepAlong = stoneLen * (detail < 0.55 ? 1.45 : 1.12);
  const acrossCount = Math.max(2, Math.floor((road.width - 0.45) / (stoneWid * 1.14)));

  let rowIndex = 0;
  let carry = 0;
  const startIdx = 1;
  const endIdx = road.points.length - 2;

  for (let i = startIdx; i < endIdx; i++) {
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
      const totalSpan = acrossCount * stoneWid * 1.1;
      const startOff = -totalSpan * 0.5 + stoneWid * 0.5 + stagger;

      for (let col = 0; col < acrossCount; col++) {
        if (isAlley && rng.chance(0.3)) continue;
        const lateral = startOff + col * stoneWid * 1.1;
        if (Math.abs(lateral) > road.width * 0.43) continue;

        const pt = add(center, scale(normal, lateral));
        const shade = rng.int(-14, 15);
        const base = isMain ? 196 : isAlley ? 168 : 186;
        const alpha = isAlley ? 0.48 : 0.65;

        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(ang);
        ctx.fillStyle = `rgba(${base + shade}, ${base - 6 + shade}, ${base - 18 + shade}, ${alpha})`;
        ctx.beginPath();
        ctx.roundRect(-stoneLen * 0.44, -stoneWid * 0.42, stoneLen * 0.88, stoneWid * 0.84, 0.06);
        ctx.fill();
        ctx.restore();
      }

      if (detail > 0.5 && rng.chance(0.18)) {
        const side = rng.chance(0.5) ? 1 : -1;
        const mossPt = add(center, scale(normal, side * (road.width * 0.46)));
        ctx.fillStyle = 'rgba(84, 130, 56, 0.52)';
        ctx.beginPath();
        ctx.arc(mossPt.x, mossPt.y, rng.range(0.13, 0.26), 0, Math.PI * 2);
        ctx.fill();
      }

      d += stepAlong;
      rowIndex++;
    }
    carry = d - segLen;
  }

  if (isMain && detail > 0.35) {
    ctx.strokeStyle = 'rgba(72, 62, 48, 0.14)';
    ctx.lineWidth = 0.22;
    for (const offset of [-0.65, 0.65]) {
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
}

function drawPlazaAccent(ctx: CanvasRenderingContext2D, plaza: Plaza, detail: number): void {
  if (detail < 0.2) return;
  ctx.save();
  const rOuter = Math.max(1.8, plaza.radius * 0.58);
  const rInner = Math.max(1.0, plaza.radius * 0.3);

  ctx.strokeStyle = plaza.isMainCivic ? 'rgba(98, 76, 48, 0.42)' : 'rgba(82, 74, 62, 0.34)';
  ctx.lineWidth = plaza.isMainCivic ? 0.24 : 0.18;
  ctx.beginPath();
  ctx.arc(plaza.center.x, plaza.center.y, rOuter, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(240, 232, 214, 0.32)';
  ctx.lineWidth = 0.15;
  ctx.beginPath();
  ctx.arc(plaza.center.x, plaza.center.y, rInner, 0, Math.PI * 2);
  ctx.stroke();

  const rays = plaza.isMainCivic ? 12 : 8;
  ctx.strokeStyle = 'rgba(82, 74, 62, 0.22)';
  ctx.lineWidth = 0.1;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(plaza.center.x + Math.cos(a) * rInner, plaza.center.y + Math.sin(a) * rInner);
    ctx.lineTo(plaza.center.x + Math.cos(a) * rOuter, plaza.center.y + Math.sin(a) * rOuter);
    ctx.stroke();
  }
  ctx.restore();
}

function drawCourtyardDetails(ctx: CanvasRenderingContext2D, blocks: CityBlock[]): void {
  for (const blk of blocks) {
    if (blk.paths.length > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(154, 142, 118, 0.68)';
      ctx.lineWidth = 1.05;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [a, b] of blk.paths) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      ctx.strokeStyle = 'rgba(186, 174, 148, 0.55)';
      ctx.lineWidth = 0.58;
      ctx.stroke();
      ctx.restore();
    }

    for (const bed of blk.gardenBeds) {
      if (bed.length < 3) continue;
      ctx.save();
      tracePoly(ctx, bed);
      ctx.fillStyle = '#5c4b37';
      ctx.fill();
      ctx.strokeStyle = '#3f3224';
      ctx.lineWidth = 0.08;
      ctx.stroke();

      ctx.clip();
      const [p0, p1, , p3] = bed;
      const dir = sub(p1, p0);
      const down = sub(p3, p0);
      for (let r = 0.2; r <= 0.86; r += 0.24) {
        const s = add(p0, scale(down, r));
        const e = add(s, dir);
        ctx.strokeStyle = '#4e8538';
        ctx.lineWidth = 0.17;
        ctx.setLineDash([0.24, 0.13]);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (blk.fences.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#5a3d22';
      ctx.lineWidth = 0.16;
      ctx.lineCap = 'round';
      for (const [a, b] of blk.fences) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        const l = dist(a, b);
        const dir = norm(sub(b, a));
        ctx.fillStyle = '#3d2714';
        for (let d = 0; d <= l + 0.01; d += 1.2) {
          const p = add(a, scale(dir, Math.min(d, l)));
          ctx.fillRect(p.x - 0.1, p.y - 0.1, 0.2, 0.2);
        }
      }
      ctx.restore();
    }
  }
}

function renderCitadelCourtyard(
  ctx: CanvasRenderingContext2D,
  citadel: CitadelData
): void {
  if (citadel.innerPoly.length < 3) return;
  ctx.save();
  tracePoly(ctx, citadel.innerPoly);
  ctx.fillStyle = '#b9ad8c';
  ctx.fill();
  ctx.clip();
  const b = polyBounds(citadel.innerPoly);
  ctx.strokeStyle = 'rgba(136, 118, 84, 0.28)';
  ctx.lineWidth = 0.65;
  ctx.beginPath();
  ctx.moveTo(citadel.gate.pos.x, citadel.gate.pos.y);
  ctx.lineTo(citadel.center.x, citadel.center.y);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(104, 96, 74, 0.18)';
  ctx.lineWidth = 0.08;
  for (let y = b.minY; y < b.maxY; y += 2.0) {
    ctx.beginPath();
    ctx.moveTo(b.minX, y);
    ctx.lineTo(b.maxX, y);
    ctx.stroke();
  }
  ctx.restore();
}

function renderSeamlessPavedNetwork(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  rng: RNG
): void {
  const { cobbleDetail, seed } = city.config;
  const orderedRoads = [
    ...city.roads.filter((r) => r.tier === 'alley'),
    ...city.roads.filter((r) => r.tier === 'street'),
    ...city.roads.filter((r) => r.tier === 'main'),
  ];
  const junctions = city.roadNodes.filter((n) => n.kind === 'junction');

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const shoulderColor = 'rgba(66, 56, 40, 0.4)';
  ctx.strokeStyle = shoulderColor;
  ctx.fillStyle = shoulderColor;
  for (const r of orderedRoads) {
    traceRoadLine(ctx, r);
    ctx.lineWidth = r.width + 0.78;
    ctx.stroke();
  }
  for (const n of junctions) {
    ctx.beginPath();
    ctx.arc(n.pos.x, n.pos.y, n.radius + 0.39, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const pl of city.plazas) {
    tracePoly(ctx, pl.polygon);
    ctx.lineWidth = 0.78;
    ctx.stroke();
    ctx.fill();
  }

  const kerbColor = '#40382e';
  ctx.strokeStyle = kerbColor;
  ctx.fillStyle = kerbColor;
  for (const r of orderedRoads) {
    traceRoadLine(ctx, r);
    ctx.lineWidth = r.width + 0.24;
    ctx.stroke();
  }
  for (const n of junctions) {
    ctx.beginPath();
    ctx.arc(n.pos.x, n.pos.y, n.radius + 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const pl of city.plazas) {
    tracePoly(ctx, pl.polygon);
    ctx.lineWidth = 0.24;
    ctx.stroke();
    ctx.fill();
  }

  const unifiedPat = createUnifiedCobblePattern(ctx, seed, cobbleDetail);
  const fillStyle = unifiedPat ?? '#bfb6a5';
  ctx.strokeStyle = fillStyle;
  ctx.fillStyle = fillStyle;
  for (const r of orderedRoads) {
    traceRoadLine(ctx, r);
    ctx.lineWidth = r.width;
    ctx.stroke();
  }
  for (const n of junctions) {
    ctx.beginPath();
    ctx.arc(n.pos.x, n.pos.y, n.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const pl of city.plazas) {
    tracePoly(ctx, pl.polygon);
    ctx.fill();
  }

  for (const r of orderedRoads) {
    drawDirectionalRoadCobbles(ctx, r, cobbleDetail, rng.fork(r.points.length * 31 + 7));
  }
  for (const pl of city.plazas) {
    drawPlazaAccent(ctx, pl, cobbleDetail);
  }

  ctx.restore();
}

function renderRoadsOverLandAndIslands(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  rng: RNG
): void {
  const { gridWidth: W, gridHeight: H, moatType } = city.config;
  const hasDryMoat = moatType === 'dry' && city.moatPoly.length > 0;
  const hasWater = city.unifiedWater.length > 0;

  if (!hasDryMoat && !hasWater) {
    renderSuburbDirtRoads(ctx, city.suburbRoads);
    renderSeamlessPavedNetwork(ctx, city, rng);
    return;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(-5, -5, W + 10, H + 10);

  if (hasDryMoat) {
    for (const pwh of city.moatPoly) {
      tracePolySubpath(ctx, pwh.outer);
      for (const h of pwh.holes) tracePolySubpath(ctx, h);
    }
  }
  for (const pwh of city.unifiedWater) {
    tracePolySubpath(ctx, pwh.outer);
    for (const h of pwh.holes) tracePolySubpath(ctx, h);
  }

  ctx.clip('evenodd');
  renderSuburbDirtRoads(ctx, city.suburbRoads);
  renderSeamlessPavedNetwork(ctx, city, rng);
  ctx.restore();
}

export function renderTerrain(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const {
    gridWidth: W,
    gridHeight: H,
    seed,
    shadowIntensity,
    showContours,
    hillStrength,
  } = city.config;
  const rng = new RNG(seed ^ 0x1942ab);

  ctx.fillStyle = createLushGrassPattern(ctx, seed) ?? textures.grass ?? '#5d7c42';
  ctx.fillRect(0, 0, W, H);

  renderFarmFields(ctx, city.fields);

  renderRavelinGlacis(ctx, city.outerDefense);

  if (city.wallInnerPoly.length >= 3) {
    tracePoly(ctx, city.wallInnerPoly);
    ctx.fillStyle = createCourtyardEarthPattern(ctx, seed) ?? textures.courtyard ?? '#8b8368';
    ctx.fill();
  }

  if (showContours && hillStrength > 0.05) {
    renderElevationContours(ctx, city.heightMap, hillStrength);
  }

  // Плацы ВСЕХ цитаделей (1 или 2 замка!)
  for (const cit of city.citadels) {
    renderCitadelCourtyard(ctx, cit);
  }

  drawCourtyardDetails(ctx, city.blocks);

  // Бесшовная вода: море + гавань с пирсами/кораблями + река + водный ров
  renderUnifiedWaterSystem(ctx, city, textures);

  renderRoadsOverLandAndIslands(ctx, city, rng);

  renderBridges(ctx, city.moatBridges, shadowIntensity);
  renderBridges(ctx, city.riverBridges, shadowIntensity);
}
