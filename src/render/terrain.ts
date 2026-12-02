import { RNG } from '../core/rng';
import { diffPolys, offsetPoly, pointInPoly, polyBounds } from '../core/poly';
import { add, angleOf, clamp, dist, norm, perp, scale, sub } from '../core/vec';
import type {
  BoardwalkSegment,
  Bridge,
  CitadelData,
  CityBlock,
  CityData,
  DryDockSlot,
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

/** Живая, богатая D&D-трава с перепадами света, пучками и мелкими цветами */
function createLushGrassPattern(
  ctx: CanvasRenderingContext2D,
  seed: number
): CanvasPattern | null {
  const size = 240;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const rng = new RNG(seed ^ 0x22891a);

  g.fillStyle = '#5c7d41';
  g.fillRect(0, 0, size, size);

  for (let i = 0; i < 52; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const r = rng.range(16, 46);
    const bright = rng.chance(0.54);
    const grad = g.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, bright ? 'rgba(136, 174, 80, 0.30)' : 'rgba(46, 72, 34, 0.25)');
    grad.addColorStop(1, 'rgba(92, 125, 65, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  g.lineWidth = 1.1;
  for (let i = 0; i < 160; i++) {
    const x = rng.range(4, size - 4);
    const y = rng.range(4, size - 4);
    g.strokeStyle = rng.chance(0.5) ? 'rgba(42, 68, 28, 0.36)' : 'rgba(154, 192, 94, 0.34)';
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x - 2.2, y - 4.2);
    g.moveTo(x, y);
    g.lineTo(x + 2.0, y - 3.6);
    g.stroke();
  }

  for (let i = 0; i < 18; i++) {
    g.fillStyle = rng.chance(0.6) ? 'rgba(244, 234, 168, 0.65)' : 'rgba(248, 246, 236, 0.58)';
    g.beginPath();
    g.arc(rng.range(4, size - 4), rng.range(4, size - 4), 1.35, 0, Math.PI * 2);
    g.fill();
  }

  const pat = ctx.createPattern(c, 'repeat');
  if (!pat) return null;
  const s = 10.5 / size;
  pat.setTransform(new DOMMatrix().scale(s, s));
  return pat;
}

/** Спокойная матовая луговая палитра для деревень (стиль Blood Lodge) */
function createVillageMeadowPattern(
  ctx: CanvasRenderingContext2D,
  seed: number
): CanvasPattern | null {
  const size = 260;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const rng = new RNG(seed ^ 0x44b10d);

  g.fillStyle = '#7e9e67';
  g.fillRect(0, 0, size, size);

  for (let i = 0; i < 36; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const r = rng.range(24, 62);
    const warm = rng.chance(0.5);
    const grad = g.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, warm ? 'rgba(156, 184, 118, 0.22)' : 'rgba(92, 128, 74, 0.20)');
    grad.addColorStop(1, 'rgba(126, 158, 103, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  const pat = ctx.createPattern(c, 'repeat');
  if (!pat) return null;
  const s = 14.0 / size;
  pat.setTransform(new DOMMatrix().scale(s, s));
  return pat;
}

/**
 * Мягкий травянисто-земляной городской грунт (для укреплённых городов):
 * НЕ мрачное бурое болото, а естественный переход между зелёными садами и вытоптанной землёй дворов!
 */
function createUrbanGroundPattern(
  ctx: CanvasRenderingContext2D,
  seed: number
): CanvasPattern | null {
  const size = 220;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const rng = new RNG(seed ^ 0x6711ab);

  g.fillStyle = '#738258';
  g.fillRect(0, 0, size, size);

  for (let i = 0; i < 48; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const r = rng.range(16, 42);
    const isGrass = rng.chance(0.52);
    const grad = g.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(
      0,
      isGrass ? 'rgba(94, 128, 64, 0.42)' : 'rgba(154, 140, 106, 0.34)'
    );
    grad.addColorStop(1, 'rgba(115, 130, 88, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  for (let i = 0; i < 110; i++) {
    const x = rng.range(2, size - 2);
    const y = rng.range(2, size - 2);
    g.fillStyle = rng.chance(0.5) ? 'rgba(64, 58, 42, 0.22)' : 'rgba(202, 194, 166, 0.22)';
    g.beginPath();
    g.arc(x, y, rng.range(0.75, 1.9), 0, Math.PI * 2);
    g.fill();
  }

  const pat = ctx.createPattern(c, 'repeat');
  if (!pat) return null;
  const s = 9.5 / size;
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

  g.fillStyle = '#857c6c';
  g.fillRect(0, 0, size, size);

  if (detail > 0.05) {
    const rows = 12;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      let x = (r % 2) * -12;
      while (x < size) {
        const bw = rng.range(13, 24);
        const shade = rng.int(-16, 17);
        const warm = rng.int(-3, 7);
        g.fillStyle = `rgb(${202 + shade + warm},${194 + shade},${178 + shade - warm})`;
        g.beginPath();
        g.roundRect(x + 1.1, r * rh + 1.1, bw - 2.2, rh - 2.2, 3.0);
        g.fill();

        if (detail > 0.35) {
          g.strokeStyle = 'rgba(52, 44, 34, 0.34)';
          g.lineWidth = 0.85;
          g.stroke();

          g.fillStyle = 'rgba(255, 252, 242, 0.24)';
          g.fillRect(x + 2.2, r * rh + 2.0, bw - 4.4, 2.0);

          if (rng.chance(0.07)) {
            g.fillStyle = 'rgba(88, 132, 60, 0.36)';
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

/**
 * НАСТОЯЩАЯ 3D-СВЕТОТЕНЬ РЕЛЬЕФА (NW-hillshading + мягкие склоны + топографические изолинии):
 * - Северо-западные склоны холмов подсвечиваются тёплым солнцем;
 * - Юго-восточные склоны отбрасывают глубокую прохладную тень;
 * - Возвышенности и низины читаются мгновенно даже без сетки изолиний!
 */
function renderElevationRelief(
  ctx: CanvasRenderingContext2D,
  hm: HeightMapData,
  hillStrength: number,
  showContours: boolean,
  isVillage = false
): void {
  if (hillStrength <= 0.04) return;

  const { cols, rows, cellSize: cs, values } = hm;
  const strength = clamp(hillStrength, 0, 1);

  // 1. 3D Hillshading на отдельном мини-канвасе с плавной билинейной интерполяцией (0 квадратных пикселей!)
  const shadeCanvas = document.createElement('canvas');
  shadeCanvas.width = cols;
  shadeCanvas.height = rows;
  const sg = shadeCanvas.getContext('2d')!;
  const img = sg.createImageData(cols, rows);
  const data = img.data;

  // Направление солнца: с северо-запада (-0.707, -0.707)
  const lx = -0.707;
  const ly = -0.707;

  for (let r = 0; r < rows; r++) {
    const rPrev = Math.max(0, r - 1);
    const rNext = Math.min(rows - 1, r + 1);
    for (let c = 0; c < cols; c++) {
      const cPrev = Math.max(0, c - 1);
      const cNext = Math.min(cols - 1, c + 1);

      const h = values[r * cols + c];
      const dhdx = (values[r * cols + cNext] - values[r * cols + cPrev]) * 0.5;
      const dhdy = (values[rNext * cols + c] - values[rPrev * cols + c]) * 0.5;

      // Угол наклона склона относительно солнца
      const slopeDot = -(dhdx * lx + dhdy * ly) * 18.0;
      const elevBias = (h - 0.48) * 0.65;
      const total = clamp((slopeDot + elevBias) * strength, -1, 1);

      const idx = (r * cols + c) * 4;
      if (total > 0) {
        // Тёплый солнечный склон / вершина холма
        data[idx] = 252;
        data[idx + 1] = 240;
        data[idx + 2] = 192;
        data[idx + 3] = Math.round(clamp(total * 82, 0, 92));
      } else {
        // Глубокая тень склона / низина
        data[idx] = 14;
        data[idx + 1] = 26;
        data[idx + 2] = 34;
        data[idx + 3] = Math.round(clamp(-total * 96, 0, 108));
      }
    }
  }
  sg.putImageData(img, 0, 0);

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(shadeCanvas, 0, 0, cols * cs, rows * cs);

  // 2. Топографические изолинии с мягкой тенью обрыва (только если включено showContours)
  if (showContours) {
    const levels = [0.34, 0.48, 0.62, 0.74, 0.85];
    ctx.lineCap = 'round';

    for (let lIdx = 0; lIdx < levels.length; lIdx++) {
      const iso = levels[lIdx];
      const isMajor = lIdx >= 2;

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

      if (isVillage) {
        // Пунктирные деликатные изолинии рельефа в стиле Blood Lodge
        ctx.setLineDash([0.32, 0.72]);
        ctx.strokeStyle = isMajor
          ? `rgba(44, 66, 38, ${(0.34 * strength).toFixed(3)})`
          : `rgba(220, 236, 198, ${(0.28 * strength).toFixed(3)})`;
        ctx.lineWidth = isMajor ? 0.15 : 0.12;
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        // Мягкая подложка-уступ для верхних ярусов холма
        if (isMajor) {
          ctx.strokeStyle = `rgba(30, 26, 18, ${(0.18 * strength).toFixed(3)})`;
          ctx.lineWidth = 0.55;
          ctx.stroke();
        }

        ctx.strokeStyle = isMajor
          ? `rgba(46, 36, 22, ${(0.32 * strength).toFixed(3)})`
          : `rgba(44, 38, 26, ${(0.18 * strength).toFixed(3)})`;
        ctx.lineWidth = isMajor ? 0.16 : 0.11;
        ctx.stroke();
      }
    }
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

function renderSuburbDirtRoads(
  ctx: CanvasRenderingContext2D,
  suburbRoads: Road[],
  isVillage = false
): void {
  if (suburbRoads.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (isVillage) {
    // Светлые, читаемые просёлочные дороги в стиле Blood Lodge с мягкой травяной кромкой
    ctx.strokeStyle = 'rgba(72, 92, 54, 0.42)';
    for (const r of suburbRoads) {
      traceRoadLine(ctx, r);
      ctx.lineWidth = r.width + 0.55;
      ctx.stroke();
    }

    ctx.strokeStyle = '#d6cca6';
    for (const r of suburbRoads) {
      traceRoadLine(ctx, r);
      ctx.lineWidth = r.width;
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(246, 240, 214, 0.62)';
    for (const r of suburbRoads) {
      traceRoadLine(ctx, r);
      ctx.lineWidth = Math.max(0.45, r.width * 0.46);
      ctx.stroke();
    }
  } else {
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

      ctx.strokeStyle = 'rgba(42, 24, 10, 0.46)';
      ctx.lineWidth = 0.06;
      for (let x = -hl + 0.38; x < hl; x += 0.4) {
        ctx.beginPath();
        ctx.moveTo(x, -hw);
        ctx.lineTo(x, hw);
        ctx.stroke();
      }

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

    ctx.strokeStyle = 'rgba(220, 248, 255, 0.36)';
    ctx.lineWidth = 0.16;
    ctx.beginPath();
    ctx.ellipse(0, 0, hl + 0.35, hw + 0.32, 0, 0, Math.PI * 2);
    ctx.stroke();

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
      ctx.fillStyle = '#855a30';
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 0.07;
      ctx.fillRect(-hl * 0.92, -hw * 0.54, hl * 0.55, hw * 1.08);
      ctx.strokeRect(-hl * 0.92, -hw * 0.54, hl * 0.55, hw * 1.08);

      ctx.fillStyle = '#634120';
      ctx.fillRect(0.2, -hw * 0.32, hl * 0.35, hw * 0.64);
      ctx.strokeRect(0.2, -hw * 0.32, hl * 0.35, hw * 0.64);

      ctx.fillStyle = sh.sailColor;
      ctx.strokeStyle = '#291e14';
      ctx.lineWidth = 0.07;
      ctx.beginPath();
      ctx.roundRect(-0.22, -hw * 1.12, 0.44, hw * 2.24, 0.16);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#3d2410';
      ctx.beginPath();
      ctx.arc(0, 0, 0.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#754d26';
      ctx.fillRect(-0.5, -hw * 0.62, 0.25, hw * 1.24);
      ctx.fillRect(0.35, -hw * 0.62, 0.25, hw * 1.24);
    }

    ctx.restore();
  }
}

/**
 * УГЛУБЛЁННЫЕ П-ОБРАЗНЫЕ СУХИЕ ДОКИ-ЭЛЛИНГИ (по референсу Reclusive Cartographer):
 * - Углублённая чаша с деревянно-земляным стапелем, плавно уходящая под бирюзовую воду со стороны моря.
 * - П-образный приподнятый деревянный помост с досками, сваями и тенью по трём сторонам.
 */
function renderHarborDryDocks(
  ctx: CanvasRenderingContext2D,
  dryDocks: DryDockSlot[],
  shadowIntensity: number
): void {
  for (const dd of dryDocks) {
    const hl = dd.length * 0.5;
    const hw = dd.width * 0.5;
    const rim = 1.45;

    ctx.save();
    ctx.translate(dd.pos.x, dd.pos.y);
    ctx.rotate(dd.angle);

    // 1. Углублённая чаша дока (земляно-дощатый спуск к воде + вход бирюзовой воды у открытого края)
    const basinGrad = ctx.createLinearGradient(-hl, 0, hl + 1.0, 0);
    basinGrad.addColorStop(0.0, '#6a563d');
    basinGrad.addColorStop(0.58, '#7c674a');
    basinGrad.addColorStop(0.84, '#4e8a8a');
    basinGrad.addColorStop(1.0, '#2a859c');
    ctx.fillStyle = basinGrad;
    ctx.fillRect(-hl, -hw, dd.length + 1.0, dd.width);

    // Продольные направляющие рельсы спуска корабля на воду
    ctx.fillStyle = '#4e351c';
    ctx.fillRect(-hl + 0.4, -hw * 0.48, dd.length + 0.2, 0.26);
    ctx.fillRect(-hl + 0.4, hw * 0.48 - 0.26, dd.length + 0.2, 0.26);

    // Поперечные деревянные слип-брусья внутри чаши
    ctx.strokeStyle = 'rgba(46, 28, 14, 0.42)';
    ctx.lineWidth = 0.14;
    for (let x = -hl + 0.7; x < hl + 0.3; x += 0.82) {
      ctx.beginPath();
      ctx.moveTo(x, -hw + 0.25);
      ctx.lineTo(x, hw - 0.25);
      ctx.stroke();
    }

    // Внутренняя тень от стен сухого дока (создаёт реальную глубину ямы!)
    if (shadowIntensity > 0.02) {
      ctx.fillStyle = `rgba(14, 10, 6, ${(0.42 * shadowIntensity).toFixed(3)})`;
      ctx.fillRect(-hl, -hw, dd.length + 0.6, 0.55);
      ctx.fillRect(-hl, -hw, 0.65, dd.width);
    }

    // 2. П-образный приподнятый деревянный помост вокруг 3 сторон дока
    ctx.beginPath();
    ctx.moveTo(-hl - rim, -hw - rim);
    ctx.lineTo(hl + 0.5, -hw - rim);
    ctx.lineTo(hl + 0.5, -hw);
    ctx.lineTo(-hl, -hw);
    ctx.lineTo(-hl, hw);
    ctx.lineTo(hl + 0.5, hw);
    ctx.lineTo(hl + 0.5, hw + rim);
    ctx.lineTo(-hl - rim, hw + rim);
    ctx.closePath();

    ctx.fillStyle = '#8b6239';
    ctx.fill();

    // Текстура досок на помостах
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(42, 24, 10, 0.46)';
    ctx.lineWidth = 0.065;
    for (let x = -hl - rim; x <= hl + 0.6; x += 0.38) {
      ctx.beginPath();
      ctx.moveTo(x, -hw - rim);
      ctx.lineTo(x, hw + rim);
      ctx.stroke();
    }
    for (let y = -hw - rim; y <= hw + rim; y += 0.42) {
      ctx.beginPath();
      ctx.moveTo(-hl - rim, y);
      ctx.lineTo(-hl, y);
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = '#241409';
    ctx.lineWidth = 0.11;
    ctx.stroke();

    // Деревянные сваи по углам и вдоль открытых бортов сухого дока
    ctx.fillStyle = '#472c14';
    ctx.strokeStyle = '#1c1006';
    ctx.lineWidth = 0.06;
    const pilings: [number, number][] = [
      [-hl - rim, -hw - rim],
      [-hl - rim, hw + rim],
      [hl + 0.45, -hw - rim],
      [hl + 0.45, -hw],
      [hl + 0.45, hw],
      [hl + 0.45, hw + rim],
      [0, -hw],
      [0, hw],
      [-hl, -hw],
      [-hl, hw],
    ];
    for (const [px, py] of pilings) {
      ctx.beginPath();
      ctx.arc(px, py, 0.21, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Небольшая лесенка спуска со стороны воды внутрь дока
    ctx.fillStyle = '#a87d4e';
    ctx.fillRect(hl - 1.1, hw - 0.15, 0.9, 0.55);
    ctx.strokeRect(hl - 1.1, hw - 0.15, 0.9, 0.55);

    ctx.restore();
  }
}

/**
 * СТУПЕНЧАТЫЕ ДЕРЕВЯННЫЕ ПРИЧАЛЫ-НАСТИЛЫ СО СПУСКАМИ (по референсу Neutral Party):
 */
function renderHarborBoardwalks(
  ctx: CanvasRenderingContext2D,
  boardwalks: BoardwalkSegment[],
  shadowIntensity: number
): void {
  for (const bw of boardwalks) {
    if (bw.polygon.length < 3) continue;

    ctx.save();
    if (shadowIntensity > 0.02) {
      ctx.save();
      ctx.translate(0.28, 0.34);
      tracePoly(ctx, bw.polygon);
      ctx.fillStyle = `rgba(8, 22, 32, ${(0.42 * shadowIntensity).toFixed(3)})`;
      ctx.fill();
      ctx.restore();
    }

    tracePoly(ctx, bw.polygon);
    ctx.fillStyle = '#997044';
    ctx.fill();

    // Доски поперёк настила
    ctx.save();
    ctx.clip();
    const bb = polyBounds(bw.polygon);
    const cx = (bb.minX + bb.maxX) * 0.5;
    const cy = (bb.minY + bb.maxY) * 0.5;
    const span = Math.hypot(bb.w, bb.h) * 0.6;
    ctx.translate(cx, cy);
    ctx.rotate(bw.angle);
    ctx.strokeStyle = 'rgba(44, 26, 12, 0.45)';
    ctx.lineWidth = 0.06;
    for (let x = -span; x <= span; x += 0.36) {
      ctx.beginPath();
      ctx.moveTo(x, -span);
      ctx.lineTo(x, span);
      ctx.stroke();
    }
    ctx.restore();

    tracePoly(ctx, bw.polygon);
    ctx.strokeStyle = '#26170a';
    ctx.lineWidth = 0.1;
    ctx.stroke();

    // Сваи по углам настила
    ctx.fillStyle = '#4a2e16';
    for (const p of bw.polygon) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 0.19, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Каменная/деревянная лестница-спуск с каменного променада на деревянный причал!
    if (bw.stairsEdge) {
      const [sA, sB] = bw.stairsEdge;
      const sLen = dist(sA, sB);
      const sAng = angleOf(sub(sB, sA));
      const sMid = { x: (sA.x + sB.x) * 0.5, y: (sA.y + sB.y) * 0.5 };
      ctx.save();
      ctx.translate(sMid.x, sMid.y);
      ctx.rotate(sAng);
      ctx.fillStyle = '#c4baa8';
      ctx.strokeStyle = '#2b2620';
      ctx.lineWidth = 0.07;
      ctx.fillRect(-sLen * 0.5, -0.5, sLen, 1.0);
      ctx.strokeRect(-sLen * 0.5, -0.5, sLen, 1.0);
      ctx.strokeStyle = 'rgba(46, 38, 30, 0.55)';
      ctx.lineWidth = 0.055;
      for (const sy of [-0.25, 0, 0.25]) {
        ctx.beginPath();
        ctx.moveTo(-sLen * 0.5, sy);
        ctx.lineTo(sLen * 0.5, sy);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }
}

/**
 * БОЛЬШАЯ ПОРТОВАЯ ГАВАНЬ v7:
 * - НИКАКОЙ резкой разделительной линии между рекой и морем!
 * - Глубинный морской градиент начинается абсолютно прозрачным (alpha = 0) от берега
 *   и плавно темнеет только в открытом море.
 * - Каменная набережная режется честным булевым `diffPolys` по руслу реки -> аккуратные
 *   каменные стенки с обеих сторон устья.
 * - Пирсы, каменные молы и корабли поверх воды.
 */
function renderSeaDetails(
  ctx: CanvasRenderingContext2D,
  sea: SeaData,
  river: CityData['river'],
  W: number,
  H: number,
  textures: TexturePack,
  shadowIntensity: number
): void {
  const waveDir =
    sea.side === 'south'
      ? { x: 0, y: 1 }
      : sea.side === 'north'
        ? { x: 0, y: -1 }
        : sea.side === 'east'
          ? { x: 1, y: 0 }
          : { x: -1, y: 0 };

  // Определяем реальную среднюю линию побережья (чтобы градиент начинался строго с alpha=0 у берега!)
  let coastAvgCoord = 0;
  if (sea.coastLine.length > 0) {
    for (const p of sea.coastLine) {
      coastAvgCoord += sea.side === 'south' || sea.side === 'north' ? p.y : p.x;
    }
    coastAvgCoord /= sea.coastLine.length;
  }

  // 1. Плавная глубина открытого моря (alpha=0 на входе устья -> 0 швов с рекой!)
  ctx.save();
  tracePoly(ctx, sea.waterPoly);
  ctx.clip();

  let grad: CanvasGradient;
  if (sea.side === 'south') {
    grad = ctx.createLinearGradient(0, Math.min(H - 2, coastAvgCoord + 1.5), 0, H);
  } else if (sea.side === 'north') {
    grad = ctx.createLinearGradient(0, Math.max(2, coastAvgCoord - 1.5), 0, 0);
  } else if (sea.side === 'east') {
    grad = ctx.createLinearGradient(Math.min(W - 2, coastAvgCoord + 1.5), 0, W, 0);
  } else {
    grad = ctx.createLinearGradient(Math.max(2, coastAvgCoord - 1.5), 0, 0, 0);
  }
  grad.addColorStop(0.0, 'rgba(18, 86, 118, 0.0)');
  grad.addColorStop(0.35, 'rgba(16, 74, 108, 0.28)');
  grad.addColorStop(0.72, 'rgba(12, 56, 92, 0.56)');
  grad.addColorStop(1.0, 'rgba(7, 34, 64, 0.78)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Мягкие морские волны в открытом море (начинаются только в 4+ кл. от берега, НЕ перерезают устье!)
  ctx.strokeStyle = 'rgba(218, 248, 255, 0.2)';
  ctx.lineWidth = 0.16;
  ctx.setLineDash([2.6, 4.2]);
  for (const distOff of [4.2, 8.2, 12.8, 18.0, 23.5]) {
    ctx.beginPath();
    let penDown = false;
    for (let i = 0; i < sea.coastLine.length; i++) {
      const p = add(sea.coastLine[i], scale(waveDir, distOff));
      // Пропускаем полоску прямо на выходе пресной речной струи
      const inRiverMouth =
        distOff < 9.5 && river !== null && river.waterPolys.some((wp) => pointInPoly(p, wp));
      if (inRiverMouth) {
        penDown = false;
        continue;
      }
      if (!penDown) {
        ctx.moveTo(p.x, p.y);
        penDown = true;
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();

  // 2. Широкая каменная портовая набережная (вырезаем устье реки И чаши сухих доков!)
  if (sea.quayPoly.length >= 3) {
    const quayClips: Polygon[] = [
      ...(river ? river.waterPolys : []),
      ...(sea.dryDocks ?? []).map((dd) => dd.basinPoly),
    ];
    const quayPieces =
      quayClips.length > 0 ? diffPolys([sea.quayPoly], quayClips) : [sea.quayPoly];

    for (const piece of quayPieces) {
      if (piece.length < 3) continue;
      ctx.save();
      tracePoly(ctx, piece);
      ctx.fillStyle = textures.floors.stone_tile ?? '#b8b1a3';
      ctx.fill();
      ctx.strokeStyle = '#2b2824';
      ctx.lineWidth = 0.22;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.clip();
      ctx.strokeStyle = 'rgba(232, 226, 212, 0.4)';
      ctx.lineWidth = 0.65;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Углублённые П-образные сухие доки, ступенчатые деревянные причалы, пирсы и корабли!
  if (sea.dryDocks && sea.dryDocks.length > 0) {
    renderHarborDryDocks(ctx, sea.dryDocks, shadowIntensity);
  }
  if (sea.boardwalks && sea.boardwalks.length > 0) {
    renderHarborBoardwalks(ctx, sea.boardwalks, shadowIntensity);
  }
  renderHarborPiers(ctx, sea.piers, shadowIntensity);
  renderHarborShips(ctx, sea.ships, shadowIntensity);
}

/**
 * МНОГОСЛОЙНАЯ БАТИМЕТРИЯ ВОДЫ v7:
 * - Бесшовное слияние реки, рва и моря без каких-либо линий раздела на устье.
 * - Глубокий речной фарватер плавно растворяется (fade alpha -> 0) на подходе к морю!
 */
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

  // 1. Песчано-галечный берег/отмель
  if (unifiedWaterBanks.length > 0) {
    ctx.save();
    ctx.beginPath();
    for (const pwh of unifiedWaterBanks) {
      tracePolySubpath(ctx, pwh.outer);
      for (const h of pwh.holes) tracePolySubpath(ctx, h);
    }
    ctx.fillStyle = '#c8b88c';
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(72, 60, 42, 0.34)';
    ctx.lineWidth = 0.26;
    ctx.stroke();
    ctx.restore();
  }

  // 2. Каменные речные набережные внутри города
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

  // 3. Единое булево зеркало воды (ров + река + море как один сплошной водоём!)
  ctx.save();
  ctx.beginPath();
  for (const pwh of unifiedWater) {
    tracePolySubpath(ctx, pwh.outer);
    for (const h of pwh.holes) tracePolySubpath(ctx, h);
  }

  ctx.strokeStyle = '#20383e';
  ctx.lineWidth = 0.38;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = '#237994';
  ctx.fill('evenodd');
  ctx.clip('evenodd');

  // Слой 1: широкая отмель вдоль ВСЕЙ истинной береговой линии (плавно заходит с берега реки на берег моря!)
  ctx.strokeStyle = 'rgba(92, 198, 208, 0.44)';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // Слой 2: светло-бирюзовое мелководье
  ctx.strokeStyle = 'rgba(136, 224, 228, 0.54)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Слой 3: нежная белая пена у кромки берега (автоматически НЕ пересекает устье!)
  ctx.strokeStyle = 'rgba(224, 250, 252, 0.56)';
  ctx.lineWidth = 0.4;
  ctx.stroke();

  // Слой 4: глубокий фарватер рек с ПЛАВНЫМ растворением на подходе к морю (0 тёмных обрубков!)
  if (river) {
    for (const br of river.branches) {
      if (br.centerline.length < 3) continue;
      const landCL = sea
        ? br.centerline.filter((p) => !pointInPoly(p, sea.waterPoly))
        : br.centerline;
      if (landCL.length < 3) continue;

      const avgW = br.widths.reduce((a, b) => a + b, 0) / Math.max(1, br.widths.length);
      const entersSea = sea !== null && landCL.length < br.centerline.length;
      const fadeLen = entersSea ? Math.min(8, Math.floor(landCL.length * 0.25)) : 0;
      const solidEnd = landCL.length - fadeLen;

      // Основная часть фарватера
      if (solidEnd >= 2) {
        ctx.strokeStyle = 'rgba(14, 62, 92, 0.42)';
        ctx.lineWidth = avgW * 0.42;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let i = 0; i < solidEnd; i++) {
          const p = landCL[i];
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }

      // Плавное затухание фарватера при входе в бухту
      if (fadeLen > 0) {
        ctx.lineCap = 'round';
        for (let i = Math.max(1, solidEnd); i < landCL.length; i++) {
          const t = 1 - (i - solidEnd + 1) / (fadeLen + 1);
          const alpha = 0.42 * t * t;
          if (alpha < 0.02) continue;
          ctx.strokeStyle = `rgba(14, 62, 92, ${alpha.toFixed(3)})`;
          ctx.lineWidth = avgW * 0.42 * (0.7 + 0.3 * t);
          ctx.beginPath();
          ctx.moveTo(landCL[i - 1].x, landCL[i - 1].y);
          ctx.lineTo(landCL[i].x, landCL[i].y);
          ctx.stroke();
        }
      }

      // Струи течения (заканчиваются чуть раньше выхода в море)
      const streamEnd = Math.max(2, landCL.length - (entersSea ? 3 : 0));
      ctx.strokeStyle = 'rgba(224, 250, 255, 0.34)';
      ctx.lineWidth = 0.14;
      ctx.setLineDash([1.7, 2.5]);
      for (const frac of [-0.2, 0, 0.2]) {
        ctx.beginPath();
        for (let i = 0; i < streamEnd; i++) {
          const prev = landCL[Math.max(0, i - 1)];
          const next = landCL[Math.min(landCL.length - 1, i + 1)];
          const n = perp(norm(sub(next, prev)));
          const localW = br.widths[i] ?? avgW;
          const pt = add(landCL[i], scale(n, localW * frac));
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
      ctx.fillStyle = 'rgba(202, 186, 134, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(176, 232, 236, 0.5)';
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }
  }

  // Глубокая центральная полоса во рву
  if (moatType === 'water') {
    for (const pwh of moatPoly) {
      for (const h of pwh.holes) {
        const midRing = offsetPoly(h, -Math.max(1.2, config.moatWidth * 0.45));
        if (midRing.length >= 3) {
          tracePoly(ctx, midRing);
          ctx.strokeStyle = 'rgba(14, 60, 90, 0.36)';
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
      ctx.fillStyle = '#baa97e';
      ctx.fill();
      ctx.strokeStyle = '#20383e';
      ctx.lineWidth = 0.28;
      ctx.stroke();

      const innerLand = offsetPoly(isl, 0.65);
      if (innerLand.length >= 3) {
        tracePoly(ctx, innerLand);
        ctx.fillStyle = '#688649';
        ctx.fill();
      }
      ctx.restore();
    }
  }

  if (sea) {
    renderSeaDetails(ctx, sea, river, W, H, textures, shadowIntensity);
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

  // Мягкая вытоптанная обочина вдоль дорог (создаёт естественный переход к траве в открытых городах!)
  const vergeColor = 'rgba(116, 102, 72, 0.36)';
  ctx.strokeStyle = vergeColor;
  ctx.fillStyle = vergeColor;
  for (const r of orderedRoads) {
    traceRoadLine(ctx, r);
    ctx.lineWidth = r.width + 1.5;
    ctx.stroke();
  }

  const shoulderColor = 'rgba(66, 56, 40, 0.42)';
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
    renderSuburbDirtRoads(ctx, city.suburbRoads, Boolean(city.isVillageStyle));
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
  renderSuburbDirtRoads(ctx, city.suburbRoads, Boolean(city.isVillageStyle));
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
    hasWalls,
    wallType,
  } = city.config;
  const rng = new RNG(seed ^ 0x1942ab);
  const isWalled = hasWalls && wallType !== 'none';
  const isVillage = Boolean(city.isVillageStyle);

  // 1. Живая трава (или спокойный матовый луг Blood Lodge для деревни!)
  ctx.fillStyle = isVillage
    ? createVillageMeadowPattern(ctx, seed) ?? '#7e9e67'
    : createLushGrassPattern(ctx, seed) ?? textures.grass ?? '#5c7d41';
  ctx.fillRect(0, 0, W, H);

  // 2. Поля и сады за городом
  renderFarmFields(ctx, city.fields);

  // 3. Гласисы равелинов
  renderRavelinGlacis(ctx, city.outerDefense);

  // 4. Внутренний вытоптанный травянисто-земляной грунт — ТОЛЬКО внутри обнесённого стенами города!
  if (isWalled && city.wallInnerPoly.length >= 3) {
    tracePoly(ctx, city.wallInnerPoly);
    ctx.fillStyle = createUrbanGroundPattern(ctx, seed) ?? textures.courtyard ?? '#738258';
    ctx.fill();
  }

  // 5. Тёплая прибрежная земля портового района (под склады и доки)
  if (city.sea && city.sea.harborZonePoly.length >= 3) {
    ctx.save();
    tracePoly(ctx, city.sea.harborZonePoly);
    ctx.fillStyle = 'rgba(138, 126, 94, 0.42)';
    ctx.fill();
    ctx.restore();
  }

  // 6. Реальная 3D-светотень холмов и склонов + топографические изолинии!
  renderElevationRelief(ctx, city.heightMap, hillStrength, showContours, isVillage);

  // 7. Плацы ВСЕХ цитаделей
  for (const cit of city.citadels) {
    renderCitadelCourtyard(ctx, cit);
  }

  // 8. Тропинки, огороды и заборы дворов
  drawCourtyardDetails(ctx, city.blocks);

  // 9. Единая многослойная водная система (море + гавань + река + водный ров)
  renderUnifiedWaterSystem(ctx, city, textures);

  // 10. Улицы и грунтовые тропы
  renderRoadsOverLandAndIslands(ctx, city, rng);

  // 11. Мосты поверх воды
  renderBridges(ctx, city.moatBridges, shadowIntensity);
  renderBridges(ctx, city.riverBridges, shadowIntensity);
}
