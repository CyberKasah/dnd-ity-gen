import { RNG } from '../core/rng';
import { diffPolys, isPavedGreenSliver, offsetPoly, pointInPoly, polyArea, polyBounds } from '../core/poly';
import { add, angleOf, clamp, dist, dot, norm, perp, scale, sub } from '../core/vec';
import type {
  BoardwalkSegment,
  Bridge,
  CitadelData,
  CityBlock,
  CityData,
  CliffLedgeSpec,
  DryDockSlot,
  FarmField,
  HeightMapData,
  OuterDefenseData,
  Pier,
  Plaza,
  Polygon,
  PolygonWithHoles,
  RiverDepthField,
  RiverRapidSpec,
  RiverRock,
  Road,
  SeaData,
  Ship,
  Vec2,
  WaterfallSpec,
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

/**
 * Реалистичные гранёные речные валуны (как на референсах BBEB и D&D батлмапах):
 * - Глубокая подводная тень, многогранный камень с бликом и мхом;
 * - Яркая дуга белой вспененной воды со стороны течения и расходящиеся струи за камнем!
 */
function renderRiverRocks(ctx: CanvasRenderingContext2D, rocks: RiverRock[]): void {
  for (const rk of rocks) {
    ctx.save();
    ctx.translate(rk.pos.x, rk.pos.y);

    if (rk.inWater) {
      ctx.save();
      ctx.rotate(rk.flowAngle);

      // Белое вспененное кольцо набегающей воды со стороны течения (-x = upstream)
      ctx.strokeStyle = 'rgba(238, 252, 255, 0.86)';
      ctx.lineWidth = Math.max(0.18, rk.rx * 0.22);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(-rk.rx * 0.08, 0, rk.rx * 1.18, Math.PI * 0.6, Math.PI * 1.4);
      ctx.stroke();

      // Вторая внешняя пенная дуга-всплеск
      ctx.strokeStyle = 'rgba(218, 248, 255, 0.48)';
      ctx.lineWidth = Math.max(0.14, rk.rx * 0.14);
      ctx.beginPath();
      ctx.arc(-rk.rx * 0.12, 0, rk.rx * 1.5, Math.PI * 0.72, Math.PI * 1.28);
      ctx.stroke();

      // Шлейф пены вниз по течению (+x)
      ctx.strokeStyle = 'rgba(224, 248, 255, 0.45)';
      ctx.lineWidth = 0.14;
      ctx.beginPath();
      ctx.moveTo(rk.rx * 0.4, -rk.ry * 0.75);
      ctx.quadraticCurveTo(rk.rx * 1.6, -rk.ry * 0.45, rk.rx * 2.5, -rk.ry * 0.12);
      ctx.moveTo(rk.rx * 0.4, rk.ry * 0.75);
      ctx.quadraticCurveTo(rk.rx * 1.6, rk.ry * 0.45, rk.rx * 2.5, rk.ry * 0.12);
      ctx.stroke();
      ctx.restore();
    }

    ctx.rotate(rk.angle);
    // Гранёный 7-угольный контур валуна (не идеальный овал!)
    const traceBoulder = (ox: number, oy: number, s: number) => {
      const sides = 7;
      ctx.beginPath();
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        const j = 0.88 + ((i * 37 + Math.round(rk.pos.x * 13)) % 10) * 0.025;
        const px = ox + Math.cos(a) * rk.rx * s * j;
        const py = oy + Math.sin(a) * rk.ry * s * j;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    // Подводная / береговая тень
    traceBoulder(0.22, 0.28, 1.08);
    ctx.fillStyle = rk.inWater ? 'rgba(8, 32, 46, 0.44)' : 'rgba(18, 26, 16, 0.36)';
    ctx.fill();

    // Базовый камень
    traceBoulder(0, 0, 1.0);
    ctx.fillStyle = rk.inWater ? '#7d8784' : '#8a8579';
    ctx.fill();
    ctx.strokeStyle = '#2b302e';
    ctx.lineWidth = 0.09;
    ctx.stroke();

    // Верхняя освещённая грань камня
    traceBoulder(-rk.rx * 0.16, -rk.ry * 0.16, 0.62);
    ctx.fillStyle = rk.inWater ? '#adb5b0' : '#b4ae9f';
    ctx.fill();

    // Пятнышко мха на крупных камнях
    if (rk.rx > 1.05) {
      ctx.fillStyle = 'rgba(92, 134, 68, 0.48)';
      ctx.beginPath();
      ctx.ellipse(-rk.rx * 0.22, rk.ry * 0.12, rk.rx * 0.34, rk.ry * 0.24, 0.4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}

/**
 * Иллюстративный рендер скальных утёсов и террас (v21 — D&D battlemap стиль):
 * - Автоматически разрывается строго в местах падения водопадов (вода льётся ЧЕРЕЗ уступ, а не под камень!);
 * - Многослойная органическая скальная порода со штриховкой расщелин, тенью у подножия и мхом;
 * - Живая неровная травяная бровка сверху (без плоской резиновой полоски!).
 */
function renderCliffLedges(
  ctx: CanvasRenderingContext2D,
  cliffs: CliffLedgeSpec[],
  waterfalls: WaterfallSpec[],
  shadowIntensity: number
): void {
  const isInsideWaterfallChute = (pt: Vec2): boolean => {
    for (const wf of waterfalls) {
      if (dist(pt, wf.pos) < wf.width * 0.44) return true;
    }
    return false;
  };

  for (const cl of cliffs) {
    const pts = cl.points;
    if (pts.length < 3) continue;
    const h = cl.height;

    // Разбиваем линию утёса на чистые сухие участки (вырезая проёмы прямо под водопадами!)
    const runs: Vec2[][] = [];
    let cur: Vec2[] = [];
    for (const p of pts) {
      if (isInsideWaterfallChute(p)) {
        if (cur.length >= 2) runs.push(cur);
        cur = [];
      } else {
        cur.push(p);
      }
    }
    if (cur.length >= 2) runs.push(cur);

    for (const run of runs) {
      const m = run.length;
      const botPts: Vec2[] = [];
      const midPts: Vec2[] = [];
      for (let i = 0; i < m; i++) {
        const prev = run[Math.max(0, i - 1)];
        const next = run[Math.min(m - 1, i + 1)];
        const tang = norm(sub(next, prev));
        const downN = scale(perp(tang), cl.downSide);
        const endTaper = i === 0 || i === m - 1 ? 0.55 : 1.0;
        const jag = 0.8 + 0.36 * Math.abs(Math.sin(i * 1.7 + run[0].x * 0.2));
        const localH = h * endTaper * jag;
        botPts.push(add(run[i], scale(downN, localH)));
        midPts.push(add(run[i], scale(downN, localH * 0.48)));
      }

      ctx.save();

      // 1. Мягкая многослойная тень у подножия скалы
      if (shadowIntensity > 0.02) {
        const shPts: Vec2[] = [];
        for (let i = 0; i < m; i++) {
          const prev = run[Math.max(0, i - 1)];
          const next = run[Math.min(m - 1, i + 1)];
          const downN = scale(perp(norm(sub(next, prev))), cl.downSide);
          shPts.push(add(botPts[i], scale(downN, h * 0.72)));
        }
        ctx.beginPath();
        for (let i = 0; i < m; i++) {
          if (i === 0) ctx.moveTo(botPts[i].x, botPts[i].y);
          else ctx.lineTo(botPts[i].x, botPts[i].y);
        }
        for (let i = m - 1; i >= 0; i--) ctx.lineTo(shPts[i].x, shPts[i].y);
        ctx.closePath();
        ctx.fillStyle = `rgba(14, 24, 16, ${(0.28 * shadowIntensity).toFixed(3)})`;
        ctx.fill();
      }

      // 2. Единое тело скального откоса (тёпло-серый камень с плавным переходом в тень)
      ctx.beginPath();
      for (let i = 0; i < m; i++) {
        if (i === 0) ctx.moveTo(run[i].x, run[i].y);
        else ctx.lineTo(run[i].x, run[i].y);
      }
      for (let i = m - 1; i >= 0; i--) ctx.lineTo(botPts[i].x, botPts[i].y);
      ctx.closePath();
      ctx.fillStyle = '#736c5e';
      ctx.fill();

      // 3. Нижний затенённый ярус породы (создаёт ощущение объёмного рельефа, а не плоского прямоугольника!)
      ctx.beginPath();
      for (let i = 0; i < m; i++) {
        if (i === 0) ctx.moveTo(midPts[i].x, midPts[i].y);
        else ctx.lineTo(midPts[i].x, midPts[i].y);
      }
      for (let i = m - 1; i >= 0; i--) ctx.lineTo(botPts[i].x, botPts[i].y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(38, 35, 30, 0.42)';
      ctx.fill();

      // 4. Освещённые каменные уступы в верхней части скалы
      for (let i = 0; i < m - 1; i++) {
        if ((i * 31) % 3 === 0) continue;
        ctx.beginPath();
        ctx.moveTo(run[i].x, run[i].y);
        ctx.lineTo(run[i + 1].x, run[i + 1].y);
        ctx.lineTo(midPts[i + 1].x, midPts[i + 1].y);
        ctx.lineTo(midPts[i].x, midPts[i].y);
        ctx.closePath();
        ctx.fillStyle = i % 2 === 0 ? 'rgba(176, 168, 148, 0.32)' : 'rgba(138, 130, 114, 0.22)';
        ctx.fill();
      }

      // 5. Рисованная штриховка расщелин и скальных трещин вдоль склона
      ctx.lineCap = 'round';
      for (let i = 0; i < m - 1; i++) {
        const subLines = 3;
        for (let s = 0; s < subLines; s++) {
          const frac = (s + 0.3) / subLines;
          const topP = {
            x: run[i].x + (run[i + 1].x - run[i].x) * frac,
            y: run[i].y + (run[i + 1].y - run[i].y) * frac,
          };
          const botP = {
            x: botPts[i].x + (botPts[i + 1].x - botPts[i].x) * frac,
            y: botPts[i].y + (botPts[i + 1].y - botPts[i].y) * frac,
          };
          const midP = {
            x: topP.x + (botP.x - topP.x) * (0.45 + ((i + s) % 3) * 0.12),
            y: topP.y + (botP.y - topP.y) * (0.45 + ((i + s) % 3) * 0.12),
          };
          ctx.strokeStyle = s === 0 ? 'rgba(30, 27, 22, 0.62)' : 'rgba(38, 34, 28, 0.34)';
          ctx.lineWidth = s === 0 ? 0.14 : 0.08;
          ctx.beginPath();
          ctx.moveTo(topP.x, topP.y);
          ctx.lineTo(s === 0 ? botP.x : midP.x, s === 0 ? botP.y : midP.y);
          ctx.stroke();
        }
      }

      // 6. Рваная тёмная линия подножия + отдельные камни осыпи
      ctx.strokeStyle = 'rgba(26, 23, 18, 0.64)';
      ctx.lineWidth = 0.18;
      ctx.beginPath();
      for (let i = 0; i < m; i++) {
        if (i === 0) ctx.moveTo(botPts[i].x, botPts[i].y);
        else ctx.lineTo(botPts[i].x, botPts[i].y);
      }
      ctx.stroke();

      // 7. Живая неровная нависающая травяная кромка сверху (без резинового бордюра!)
      ctx.strokeStyle = 'rgba(38, 56, 28, 0.65)';
      ctx.lineWidth = 0.42;
      ctx.beginPath();
      for (let i = 0; i < m; i++) {
        if (i === 0) ctx.moveTo(run[i].x, run[i].y);
        else ctx.lineTo(run[i].x, run[i].y);
      }
      ctx.stroke();

      for (let i = 0; i < m - 1; i++) {
        const mx = (run[i].x + run[i + 1].x) * 0.5;
        const my = (run[i].y + run[i + 1].y) * 0.5;
        const rMoss = 0.55 + ((i * 19) % 5) * 0.14;
        ctx.fillStyle = i % 2 === 0 ? '#5f8541' : '#6d944c';
        ctx.beginPath();
        ctx.arc(mx, my, rMoss, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }
  }
}

/**
 * Чёткий векторный рендер ПРИРОДНОГО ВОДОПАДА (v22):
 * - Изогнутый полукруглый каменный гребень уступа (БЕЗ прямоугольных белых коробок!);
 * - Плавная полупрозрачная бирюзово-белая завеса с тонкими изогнутыми струями;
 * - Естественные кружевные пенные дуги и мягкий ореол брызг, растворяющийся в заводи!
 */
function renderWaterfalls(
  ctx: CanvasRenderingContext2D,
  waterfalls: WaterfallSpec[]
): void {
  for (const wf of waterfalls) {
    const ang = angleOf(wf.flowDir);
    const hw = wf.width * 0.48;
    const drop = wf.dropLen;

    ctx.save();
    ctx.translate(wf.pos.x, wf.pos.y);
    ctx.rotate(ang);

    // 1. Изогнутый подводный/мокрый каменный порог на гребне водопада (форма полумесяца)
    ctx.strokeStyle = 'rgba(28, 46, 56, 0.56)';
    ctx.lineWidth = 0.72;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-0.35, -hw * 0.96);
    ctx.quadraticCurveTo(0.45, 0, -0.35, hw * 0.96);
    ctx.stroke();

    // 2. Полупрозрачная изогнутая бирюзово-светлая пелена падающей воды
    const veilGrad = ctx.createLinearGradient(-0.3, 0, drop + 0.8, 0);
    veilGrad.addColorStop(0.0, 'rgba(136, 224, 236, 0.72)');
    veilGrad.addColorStop(0.32, 'rgba(202, 245, 252, 0.78)');
    veilGrad.addColorStop(0.75, 'rgba(232, 251, 255, 0.62)');
    veilGrad.addColorStop(1.0, 'rgba(232, 251, 255, 0.0)');
    ctx.fillStyle = veilGrad;
    ctx.beginPath();
    ctx.moveTo(-0.25, -hw * 0.92);
    ctx.quadraticCurveTo(0.45, 0, -0.25, hw * 0.92);
    ctx.quadraticCurveTo(drop * 0.55, hw * 1.04, drop + 0.6, hw * 1.08);
    ctx.quadraticCurveTo(drop + 1.2, 0, drop + 0.6, -hw * 1.08);
    ctx.quadraticCurveTo(drop * 0.55, -hw * 1.04, -0.25, -hw * 0.92);
    ctx.closePath();
    ctx.fill();

    // 3. Тонкие живые струи белой пены, повторяющие изгиб гребня
    ctx.lineCap = 'round';
    const strands = Math.max(8, Math.round(wf.width * 1.4));
    for (let i = 0; i < strands; i++) {
      const u = i / Math.max(1, strands - 1) - 0.5;
      const archX = 0.35 * (1 - 4 * u * u);
      const y0 = u * hw * 1.82;
      const y1 = u * hw * 2.04;
      const lenVar = 0.76 + ((i * 23) % 5) * 0.07;

      const sGrad = ctx.createLinearGradient(archX, y0, archX + drop * lenVar, y1);
      sGrad.addColorStop(0.0, 'rgba(248, 254, 255, 0.84)');
      sGrad.addColorStop(0.55, 'rgba(208, 246, 252, 0.45)');
      sGrad.addColorStop(1.0, 'rgba(240, 252, 255, 0.0)');
      ctx.strokeStyle = sGrad;
      ctx.lineWidth = i % 2 === 0 ? 0.22 : 0.13;
      ctx.beginPath();
      ctx.moveTo(archX, y0);
      ctx.quadraticCurveTo(archX + drop * 0.5 * lenVar, (y0 + y1) * 0.5, archX + drop * lenVar, y1);
      ctx.stroke();
    }

    // 4. Мягкая полупрозрачная пелена брызг у подножия водопада
    const sprayGrad = ctx.createRadialGradient(drop + 0.2, 0, 0.2, drop + 0.2, 0, hw * 1.15);
    sprayGrad.addColorStop(0.0, 'rgba(244, 253, 255, 0.56)');
    sprayGrad.addColorStop(0.55, 'rgba(218, 248, 255, 0.28)');
    sprayGrad.addColorStop(1.0, 'rgba(218, 248, 255, 0.0)');
    ctx.fillStyle = sprayGrad;
    ctx.beginPath();
    ctx.ellipse(drop + 0.3, 0, drop * 0.58, hw * 1.12, 0, 0, Math.PI * 2);
    ctx.fill();

    // 5. Тонкие разорванные дужки пенной ряби по заводи
    for (let ring = 1; ring <= 3; ring++) {
      const rx = drop * 0.42 + ring * 1.35;
      const ry = hw * (0.9 + ring * 0.26);
      ctx.strokeStyle = `rgba(232, 252, 255, ${(0.44 - ring * 0.1).toFixed(2)})`;
      ctx.lineWidth = Math.max(0.08, 0.17 - ring * 0.03);
      const arcs: [number, number][] = [
        [-0.4 * Math.PI, -0.16 * Math.PI],
        [-0.06 * Math.PI, 0.12 * Math.PI],
        [0.2 * Math.PI, 0.4 * Math.PI],
      ];
      for (const [a0, a1] of arcs) {
        ctx.beginPath();
        ctx.ellipse(drop + 0.25, 0, rx, ry, 0, a0, a1);
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}

/** Белые речные пороги и перекаты (`rapids`) */
function renderRiverRapids(ctx: CanvasRenderingContext2D, rapids: RiverRapidSpec[]): void {
  for (const rp of rapids) {
    const ang = angleOf(rp.flowDir);
    const hw = rp.width * 0.45;
    ctx.save();
    ctx.translate(rp.pos.x, rp.pos.y);
    ctx.rotate(ang);
    ctx.lineCap = 'round';

    for (let row = -1; row <= 1; row++) {
      const rx = row * 1.45;
      ctx.strokeStyle = row === 0 ? 'rgba(242, 253, 255, 0.78)' : 'rgba(224, 248, 255, 0.48)';
      ctx.lineWidth = row === 0 ? 0.2 : 0.13;
      ctx.beginPath();
      const segs = 6;
      for (let i = 0; i <= segs; i++) {
        const u = i / segs - 0.5;
        const y = u * hw * 2;
        const x = rx + (i % 2 === 0 ? 0.35 : -0.35);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

/**
 * ЖИВОПИСНЫЙ 2×-СУПЕРСЭМПЛИРОВАННЫЙ РЕНДЕР НЕПРЕРЫВНОГО ПОЛЯ ВОДЫ (`RiverDepthField`):
 * - Билинейная интерполяция глубины -> идеально плавные органические берега без ступенек и острых игл!
 * - Натуральный переход: мягкая травяная тень берега + редкие песчаные бухты -> кристальное бирюзовое
 *   мелководье с просвечивающими песчаными отмелями -> насыщенная глубокая бирюза/индиго в фарватере!
 * - Никаких жёстких чёрных обводок и одинаковых жёлтых полос по всей длине реки!
 */
function renderDepthFieldWater(
  ctx: CanvasRenderingContext2D,
  df: RiverDepthField,
  W: number,
  H: number
): void {
  const { cols, rows, cellSize: cs, depth, sandMask, shoalMask } = df;
  const sub = 2; // 2× суперсэмплинг для кристальной чёткости береговой линии!
  const iw = (cols - 1) * sub;
  const ih = (rows - 1) * sub;

  const off = document.createElement('canvas');
  off.width = iw;
  off.height = ih;
  const g = off.getContext('2d')!;
  const img = g.createImageData(iw, ih);
  const data = img.data;

  const sampleBilin = (arr: Float32Array, gx: number, gy: number): number => {
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = Math.min(cols - 1, x0 + 1);
    const y1 = Math.min(rows - 1, y0 + 1);
    const tx = gx - x0;
    const ty = gy - y0;
    const v00 = arr[y0 * cols + x0];
    const v10 = arr[y0 * cols + x1];
    const v01 = arr[y1 * cols + x0];
    const v11 = arr[y1 * cols + x1];
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  };

  for (let py = 0; py < ih; py++) {
    const gy = (py + 0.5) / sub;
    for (let px = 0; px < iw; px++) {
      const gx = (px + 0.5) / sub;
      const d = sampleBilin(depth, gx, gy);
      if (d < -2.3) continue; // далеко на сухой траве

      const pIdx = (py * iw + px) * 4;

      if (d < 0) {
        // БЕРЕГОВАЯ КРОМКА НА СУШЕ:
        // Мягкая естественная тень обреза травы у воды + выборочные тёплые песчаные пляжи только в бухтах!
        const sm = sampleBilin(sandMask, gx, gy);
        const beachReach = sm > 0.52 ? (sm - 0.52) * 4.4 : 0;
        if (beachReach > 0.25 && -d < beachReach) {
          const tB = 1.0 - -d / beachReach;
          const alpha = clamp(tB * tB * 0.88, 0, 0.88);
          // Тёплый влажный речной песок (ближе к воде чуть темнее)
          const wet = clamp(1.0 + d * 0.7, 0, 1);
          data[pIdx] = Math.round(212 - wet * 32);
          data[pIdx + 1] = Math.round(196 - wet * 30);
          data[pIdx + 2] = Math.round(148 - wet * 28);
          data[pIdx + 3] = Math.round(alpha * 255);
        } else if (d > -0.75) {
          // Мягкая естественная тень травяного берега у самой кромки воды (как на BBEB & Longdale!)
          const tS = 1.0 + d / 0.75;
          data[pIdx] = 28;
          data[pIdx + 1] = 44;
          data[pIdx + 2] = 32;
          data[pIdx + 3] = Math.round(clamp(tS * tS * 115, 0, 115));
        }
        continue;
      }

      // ВНУТРИ ВОДЫ (`d >= 0`): плавная живописная батиметрия!
      const sh = sampleBilin(shoalMask, gx, gy);
      // Глубина 0..1 с мягкой нелинейной кривой
      const depthNorm = clamp(1.0 - Math.exp(-d * 0.36), 0, 1);

      // Просвечивающие сквозь мелководье тёплые песчаные отмели (shoals)
      const shoalStrength = clamp((sh - 0.54) * 2.2, 0, 1) * Math.pow(1.0 - depthNorm, 1.5);

      // Палитра: кристально-бирюзовая отмель (#76d4cf) -> чистая речная бирюза (#389eb5) -> глубокий сине-бирюзовый (#165b7d)
      let rC: number;
      let gC: number;
      let bC: number;
      if (depthNorm < 0.45) {
        const t = depthNorm / 0.45;
        rC = 118 + (56 - 118) * t;
        gC = 212 + (158 - 212) * t;
        bC = 207 + (181 - 207) * t;
      } else {
        const t = (depthNorm - 0.45) / 0.55;
        rC = 56 + (20 - 56) * t;
        gC = 158 + (88 - 158) * t;
        bC = 181 + (122 - 181) * t;
      }

      // Подмешиваем просвечивающий тёплый песок на мелководье
      if (shoalStrength > 0.01) {
        rC = rC + (192 - rC) * shoalStrength * 0.65;
        gC = gC + (204 - gC) * shoalStrength * 0.55;
        bC = bC + (166 - bC) * shoalStrength * 0.5;
      }

      // Деликатная светлая пенка прямо на кромке берега (`d` от 0.08 до 0.42)
      if (d > 0.06 && d < 0.44) {
        const foam = Math.sin(((d - 0.06) / 0.38) * Math.PI) * 0.34;
        rC = rC + (236 - rC) * foam;
        gC = gC + (252 - gC) * foam;
        bC = bC + (255 - bC) * foam;
      }

      // Мягкая полупрозрачная кромка воды на самом входе (`d = 0..0.28`) для идеального антиалиасинга!
      const alpha = d < 0.28 ? clamp(0.45 + (d / 0.28) * 0.55, 0.45, 1.0) : 1.0;

      data[pIdx] = Math.round(clamp(rC, 0, 255));
      data[pIdx + 1] = Math.round(clamp(gC, 0, 255));
      data[pIdx + 2] = Math.round(clamp(bC, 0, 255));
      data[pIdx + 3] = Math.round(alpha * 255);
    }
  }

  g.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, 0, 0, (cols - 1) * cs, (rows - 1) * cs);
  ctx.restore();
  void W;
  void H;
}

function renderHarborPiers(
  ctx: CanvasRenderingContext2D,
  piers: Pier[],
  shadowIntensity: number,
  cobblePat: CanvasPattern | null = null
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
      // Каменный пирс/мол Маяка вымощен ТОЙ ЖЕ ЕДИНОЙ МИРОВОЙ БРУСЧАТКОЙ (`cobblePat`) + каменный бордюр как у канала!
      ctx.restore();
      ctx.save();
      if (pier.polygon.length >= 3) {
        tracePoly(ctx, pier.polygon);
        ctx.fillStyle = cobblePat ?? '#bfb6a5';
        ctx.fill();
      }
      ctx.translate(c.x, c.y);
      ctx.rotate(pier.angle);

      // Боковые каменные парапеты-бордюры из тёсаных блоков
      const coping = 0.48;
      ctx.fillStyle = '#aba497';
      ctx.strokeStyle = '#24201c';
      ctx.lineWidth = 0.1;
      ctx.fillRect(-hl, -hw, len, coping);
      ctx.strokeRect(-hl, -hw, len, coping);
      ctx.fillRect(-hl, hw - coping, len, coping);
      ctx.strokeRect(-hl, hw - coping, len, coping);

      // Расшивка каменных плит парапета
      ctx.strokeStyle = 'rgba(42, 36, 30, 0.44)';
      ctx.lineWidth = 0.075;
      for (let x = -hl + 1.1; x < hl - 0.6; x += 1.25) {
        ctx.beginPath();
        ctx.moveTo(x, -hw);
        ctx.lineTo(x, -hw + coping);
        ctx.moveTo(x, hw - coping);
        ctx.lineTo(x, hw);
        ctx.stroke();
      }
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
    const rim = dd.length >= 9.0 ? 1.8 : 1.45;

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
  shadowIntensity: number,
  cobblePat: CanvasPattern | null = null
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

  // (Каменная платформа порта теперь бесшовно вплавлена в единый `pavedSurface` -> 0 швов и 100% единая брусчатка!
  //  Верфи, настилы, длинные пирсы и корабли рендерятся поверх платформы в `renderHarborStructuresOverPaving`!)
  void textures;
  void shadowIntensity;
  void cobblePat;
}

/**
 * Рендерит портовые сооружения ПОВЕРХ единой каменной платформы и воды (v31):
 * - Массивный каменный борт-парапет вдоль водной кромки причала;
 * - Увеличенные сухие доки-верфи с деревянными помостами;
 * - Ступенчатые причальные настилы со спусками;
 * - Длинные глубоководные пирсы, мол Маяка и пришвартованные суда!
 */
function renderHarborStructuresOverPaving(
  ctx: CanvasRenderingContext2D,
  sea: SeaData,
  river: CityData['river'],
  shadowIntensity: number,
  cobblePat: CanvasPattern | null = null
): void {
  // 1. Чистый каменный борт-парапет строго по ИСТИННОЙ сухой кромке каменной набережной (v45):
  //    огибает и берег моря, и плавные стенки речного устья — 0 торчащих в воду обломков!
  if (sea.quayPoly.length >= 3 && sea.coastLine.length >= 6) {
    const quayClips: Polygon[] = [
      ...(river
        ? river.waterPolys.map((wp) => {
            const exp = offsetPoly(wp, -0.45);
            return exp.length >= 3 ? exp : wp;
          })
        : []),
      ...(sea.dryDocks ?? []).map((dd) => dd.basinPoly),
    ];
    const quayDeckPieces = (
      quayClips.length > 0 ? diffPolys([sea.quayPoly], quayClips) : [sea.quayPoly]
    ).filter((p) => p.length >= 3 && polyArea(p) >= 8.0);

    const isWaterPt = (pt: Vec2): boolean => {
      if (pointInPoly(pt, sea.waterPoly)) return true;
      if (river && river.waterPolys.some((wp) => pointInPoly(pt, wp))) return true;
      if ((sea.dryDocks ?? []).some((dd) => pointInPoly(pt, dd.basinPoly))) return true;
      return false;
    };

    const seaOutDir: Vec2 =
      sea.side === 'south'
        ? { x: 0, y: 1 }
        : sea.side === 'north'
          ? { x: 0, y: -1 }
          : sea.side === 'east'
            ? { x: 1, y: 0 }
            : { x: -1, y: 0 };

    const copings: { a: Vec2; b: Vec2; inN: Vec2; outN: Vec2 }[] = [];
    for (const piece of quayDeckPieces) {
      const n = piece.length;
      for (let i = 0; i < n; i++) {
        const a = piece[i];
        const b = piece[(i + 1) % n];
        const segL = dist(a, b);
        if (segL < 1.2) continue;
        const dir = norm(sub(b, a));
        // Positive winding in screen coords (Y down): perp(dir) points INWARD, -perp(dir) points OUTWARD
        const inN = perp(dir);
        const outN = scale(inN, -1);
        const m = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
        // Строго морской причальный фронт (dot(outN, seaOutDir) > 0.86, вне речного устья),
        // чтобы исключить косые каменные обрезки по бокам воронки реки (v49)!
        const inRiverMouthBank =
          river !== null &&
          (river.waterPolys.some((wp) => pointInPoly(m, wp)) ||
            river.bankPolys.some((bp) => pointInPoly(m, bp)));
        if (
          !inRiverMouthBank &&
          dot(outN, seaOutDir) > 0.86 &&
          isWaterPt(add(m, scale(outN, 0.65))) &&
          !isWaterPt(add(m, scale(inN, 0.75)))
        ) {
          copings.push({
            a: add(a, scale(inN, 0.42)),
            b: add(b, scale(inN, 0.42)),
            inN,
            outN,
          });
        }
      }
    }

    if (copings.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Тень каменного борта на воду
      if (shadowIntensity > 0.02) {
        ctx.strokeStyle = `rgba(8, 22, 32, ${(0.34 * shadowIntensity).toFixed(3)})`;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        for (const c of copings) {
          const sa = add(c.a, scale(c.outN, 0.42));
          const sb = add(c.b, scale(c.outN, 0.42));
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
        }
        ctx.stroke();
      }

      // Тёмная обводка + тёсаный каменный бордюр (0.84 кл. шириной, строго внутри края платформы!)
      ctx.strokeStyle = '#2b2620';
      ctx.lineWidth = 0.94;
      ctx.beginPath();
      for (const c of copings) {
        ctx.moveTo(c.a.x, c.a.y);
        ctx.lineTo(c.b.x, c.b.y);
      }
      ctx.stroke();

      ctx.strokeStyle = '#c4bdb0';
      ctx.lineWidth = 0.76;
      ctx.beginPath();
      for (const c of copings) {
        ctx.moveTo(c.a.x, c.a.y);
        ctx.lineTo(c.b.x, c.b.y);
      }
      ctx.stroke();

      // Поперечная расшивка каменных плит + чугунные швартовые кнехты вдоль набережной
      ctx.strokeStyle = 'rgba(40, 35, 28, 0.48)';
      ctx.lineWidth = 0.08;
      const bollards: Vec2[] = [];
      for (const c of copings) {
        const segL = dist(c.a, c.b);
        const dir = norm(sub(c.b, c.a));
        for (let d = 0.75; d < segL; d += 1.45) {
          const p = add(c.a, scale(dir, d));
          const p1 = add(p, scale(c.inN, 0.38));
          const p2 = add(p, scale(c.outN, 0.38));
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }
        if (segL >= 3.2) {
          for (let d = 1.6; d <= segL - 1.4; d += 3.8) {
            const bp = add(c.a, scale(dir, d));
            if (!bollards.some((ex) => dist(ex, bp) < 2.8)) {
              bollards.push(bp);
            }
          }
        }
      }

      ctx.fillStyle = '#33302c';
      ctx.strokeStyle = '#181614';
      ctx.lineWidth = 0.05;
      for (const bp of bollards) {
        ctx.beginPath();
        ctx.arc(bp.x, bp.y, 0.16, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 2. Увеличенные сухие доки-верфи, настилы, длинные пирсы и корабли!
  if (sea.dryDocks && sea.dryDocks.length > 0) {
    renderHarborDryDocks(ctx, sea.dryDocks, shadowIntensity);
  }
  if (sea.boardwalks && sea.boardwalks.length > 0) {
    renderHarborBoardwalks(ctx, sea.boardwalks, shadowIntensity);
  }
  renderHarborPiers(ctx, sea.piers, shadowIntensity, cobblePat);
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
  textures: TexturePack,
  cobblePat: CanvasPattern | null = null
): void {
  const { moatPoly, unifiedWater, unifiedWaterBanks, river, sea, config } = city;
  const { moatType, seed, gridWidth: W, gridHeight: H, shadowIntensity } = config;

  if (moatType === 'dry' && moatPoly.length > 0) {
    renderDryMoat(ctx, moatPoly, seed);
  }

  // 100% ЧЁТКИЙ ВЕКТОРНЫЙ РЕНДЕР ВОДЫ (v22 — 0 «шакальности» и пикселизации на любом зуме!):
  void renderDepthFieldWater;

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

  // Слой 3.5: Чёткая векторная многослойная батиметрия из скалярного поля (`midWaterPolys` и `deepWaterPolys`)!
  if (river?.midWaterPolys && river.midWaterPolys.length > 0) {
    ctx.fillStyle = 'rgba(24, 102, 134, 0.42)';
    for (const mp of river.midWaterPolys) {
      if (mp.length < 3) continue;
      tracePoly(ctx, mp);
      ctx.fill();
    }
  }
  if (river?.deepWaterPolys && river.deepWaterPolys.length > 0) {
    ctx.fillStyle = 'rgba(12, 68, 100, 0.46)';
    for (const dp of river.deepWaterPolys) {
      if (dp.length < 3) continue;
      tracePoly(ctx, dp);
      ctx.fill();
    }
  }

  // Слой 4: мягкие органические блики течения (только внутри воды, 0 тёмных обрубков!)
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

      // Глубокий фарватер переменной ширины единым гладким полигоном (v47 — 0 перекрывающихся кружочков!)
      const traceVarRibbon = (pts: Vec2[], halfWidths: number[]) => {
        if (pts.length < 2) return;
        const left: Vec2[] = [];
        const right: Vec2[] = [];
        for (let i = 0; i < pts.length; i++) {
          const prev = pts[Math.max(0, i - 1)];
          const next = pts[Math.min(pts.length - 1, i + 1)];
          const tang = norm(sub(next, prev));
          const n = perp(tang);
          const hw = halfWidths[i] ?? avgW * 0.22;
          left.push(add(pts[i], scale(n, hw)));
          right.push(add(pts[i], scale(n, -hw)));
        }
        ctx.beginPath();
        ctx.moveTo(left[0].x, left[0].y);
        for (let i = 1; i < left.length; i++) ctx.lineTo(left[i].x, left[i].y);
        for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
        ctx.closePath();
      };

      if (solidEnd >= 2) {
        const solidPts = landCL.slice(0, solidEnd);
        const solidHW = solidPts.map((_, idx) => {
          const tEnd = entersSea ? 1.0 : Math.sin(clamp((idx / Math.max(1, solidPts.length - 1)) * Math.PI, 0.08, Math.PI - 0.08));
          const taper = entersSea ? 1.0 : 0.72 + 0.28 * tEnd;
          return Math.max(0.6, (br.widths[idx] ?? avgW) * 0.22 * taper);
        });
        ctx.fillStyle = 'rgba(14, 62, 92, 0.34)';
        traceVarRibbon(solidPts, solidHW);
        ctx.fill();
      }

      // Плавное затухание фарватера при входе в бухту единым градиентом (без кружочков!)
      if (fadeLen > 0 && solidEnd >= 1) {
        const fadeStart = Math.max(0, solidEnd - 1);
        const fadePts = landCL.slice(fadeStart);
        if (fadePts.length >= 2) {
          const fadeHW = fadePts.map((_, idx) => {
            const t = 1 - idx / Math.max(1, fadePts.length - 1);
            return Math.max(0.35, (br.widths[fadeStart + idx] ?? avgW) * 0.22 * (0.45 + 0.55 * t));
          });
          const p0 = fadePts[0];
          const p1 = fadePts[fadePts.length - 1];
          const fGrad = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
          fGrad.addColorStop(0.0, 'rgba(14, 62, 92, 0.34)');
          fGrad.addColorStop(1.0, 'rgba(14, 62, 92, 0.0)');
          ctx.fillStyle = fGrad;
          traceVarRibbon(fadePts, fadeHW);
          ctx.fill();
        }
      }

      // Мягкие органические блики течения (0 «дорожных пунктиров»!)
      const streamEnd = Math.max(2, landCL.length - (entersSea ? 3 : 0));
      ctx.strokeStyle = 'rgba(226, 250, 255, 0.20)';
      ctx.lineWidth = 0.12;
      ctx.lineCap = 'round';
      for (let i = 2; i < streamEnd - 3; i += 4) {
        const prev = landCL[Math.max(0, i - 1)];
        const next = landCL[Math.min(landCL.length - 1, i + 2)];
        const n = perp(norm(sub(next, prev)));
        const localW = br.widths[i] ?? avgW;
        const lane = ((i * 7) % 3 - 1) * 0.2;
        const p1 = add(landCL[i], scale(n, localW * lane));
        const p2 = add(landCL[i + 1], scale(n, localW * (lane + 0.03)));
        const p3 = add(landCL[i + 2], scale(n, localW * lane));
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.quadraticCurveTo(p2.x, p2.y, p3.x, p3.y);
        ctx.stroke();
      }
    }

    // Пойменные острова и песчаные осередки в v19 вырезаны напрямую в `unifiedWater` как округлые дыры:
    // мелководье, пена, песчаные пляжи и живая трава внутри островов рисуются абсолютно бесшовно!

    // Крутые внешние берега подмыва (cutbanks) на внешних радиусах поворотов
    for (const cbLine of river.cutbanks ?? []) {
      if (cbLine.length < 3) continue;
      ctx.save();
      ctx.strokeStyle = 'rgba(28, 36, 28, 0.42)';
      ctx.lineWidth = 0.55;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < cbLine.length; i++) {
        if (i === 0) ctx.moveTo(cbLine[i].x, cbLine[i].y);
        else ctx.lineTo(cbLine[i].x, cbLine[i].y);
      }
      ctx.stroke();
      ctx.restore();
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

  if (river?.rapids && river.rapids.length > 0) {
    renderRiverRapids(ctx, river.rapids);
  }
  if (river && river.rocks.length > 0) {
    renderRiverRocks(ctx, river.rocks);
  }

  // Острова в v17 — это настоящие дыры (holes) в `unifiedWater`,
  // поэтому живая трава, песчаный берег и кромка воды на острове рисуются бесшовно и естественно!

  if (sea) {
    renderSeaDetails(ctx, sea, river, W, H, textures, shadowIntensity, cobblePat);
  }
}

function renderBridges(
  ctx: CanvasRenderingContext2D,
  bridges: Bridge[],
  shadowIntensity: number,
  cobblePat: CanvasPattern | null = null
): void {
  for (const br of bridges) {
    const hl = br.length * 0.5;
    const hw = br.width * 0.5;

    // 1. Тень моста в локальных координатах
    if (shadowIntensity > 0.02) {
      ctx.save();
      ctx.translate(br.center.x, br.center.y);
      ctx.rotate(br.angle);
      ctx.fillStyle = `rgba(10, 22, 30, ${0.44 * shadowIntensity})`;
      ctx.fillRect(-hl + 0.32, -hw + 0.42, br.length, br.width);
      ctx.restore();
    }

    if (br.style === 'stone') {
      // 2. ЕДИНАЯ МИРОВАЯ БРУСЧАТКА на полотне моста (БЕЗ поворота паттерна — 100% совпадает с дорогой!)
      if (br.polygon.length >= 3) {
        ctx.save();
        tracePoly(ctx, br.polygon);
        ctx.fillStyle = cobblePat ?? '#bfb6a5';
        ctx.fill();
        ctx.restore();
      } else {
        ctx.save();
        ctx.translate(br.center.x, br.center.y);
        ctx.rotate(br.angle);
        ctx.fillStyle = cobblePat ?? '#bfb6a5';
        ctx.fillRect(-hl, -hw, br.length, br.width);
        ctx.restore();
      }

      // 3. Каменные парапеты и тумбы строго по краям моста
      ctx.save();
      ctx.translate(br.center.x, br.center.y);
      ctx.rotate(br.angle);

      const rail = 0.34;
      ctx.fillStyle = '#948d82';
      ctx.strokeStyle = '#24201c';
      ctx.lineWidth = 0.085;
      ctx.fillRect(-hl, -hw, br.length, rail);
      ctx.strokeRect(-hl, -hw, br.length, rail);
      ctx.fillRect(-hl, hw - rail, br.length, rail);
      ctx.strokeRect(-hl, hw - rail, br.length, rail);

      const posts = br.length > 9 ? [-hl + 0.26, 0, hl - 0.26] : [-hl + 0.26, hl - 0.26];
      ctx.fillStyle = '#b4ada0';
      for (const px of posts) {
        ctx.fillRect(px - 0.24, -hw - 0.07, 0.48, 0.48);
        ctx.strokeRect(px - 0.24, -hw - 0.07, 0.48, 0.48);
        ctx.fillRect(px - 0.24, hw - 0.41, 0.48, 0.48);
        ctx.strokeRect(px - 0.24, hw - 0.41, 0.48, 0.48);
      }
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(br.center.x, br.center.y);
      ctx.rotate(br.angle);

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
      ctx.restore();
    }
  }
}

/**
 * Деликатные акценты поверх единой брусчатки (v24):
 * - Больше НЕ рисует разноразмерные прямоугольники поверх проспектов и переулков —
 *   везде используется ОДНА идеально одинаковая каменная брусчатка (`createUnifiedCobblePattern`)!
 * - Оставляет лишь лёгкий мох у самых обочин и едва заметные колеи на главных трактах.
 */
function drawDirectionalRoadCobbles(
  ctx: CanvasRenderingContext2D,
  road: Road,
  detail: number,
  rng: RNG
): void {
  if (road.points.length < 4 || detail < 0.35) return;

  const isMain = road.tier === 'main';

  if (detail > 0.5) {
    for (let i = 1; i < road.points.length - 2; i += 2) {
      if (!rng.chance(0.16)) continue;
      const pA = road.points[i];
      const pB = road.points[i + 1];
      const segLen = dist(pA, pB);
      if (segLen < 0.2) continue;
      const normal = perp(norm(sub(pB, pA)));
      const side = rng.chance(0.5) ? 1 : -1;
      const mossPt = add(pA, scale(normal, side * (road.width * 0.46)));
      ctx.fillStyle = 'rgba(84, 130, 56, 0.42)';
      ctx.beginPath();
      ctx.arc(mossPt.x, mossPt.y, rng.range(0.12, 0.22), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (isMain && detail > 0.45) {
    ctx.strokeStyle = 'rgba(72, 62, 48, 0.11)';
    ctx.lineWidth = 0.2;
    for (const offset of [-0.62, 0.62]) {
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

/**
 * КОНТРАСТНАЯ РАДИАЛЬНАЯ БРУСЧАТКА ПЛОЩАДЕЙ (v30):
 * - Внутренний круг вокруг фонтана выложен благородным бордово-терракотовым камнем (порфир/красный песчаник)
 *   со светлым каменным ободком, чтобы центр площади сразу выделялся!
 * - Второй широкий концентрический круг — тёплая светло-каменная радиальная брусчатка;
 * - Плавный переход к примыкающим дорогам!
 */
function drawPlazaAccent(ctx: CanvasRenderingContext2D, plaza: Plaza, detail: number): void {
  if (detail < 0.12) return;
  const cx = plaza.center.x;
  const cy = plaza.center.y;
  const R = Math.max(2.6, plaza.radius * 0.92);
  const r1 = R * 0.45; // внутренний бордовый круг вокруг фонтана
  const r2 = R * 0.79; // второй широкий концентрический круг

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();

  // Базовый раствор для внешнего каменного круга (в тон уличной брусчатке)
  ctx.fillStyle = '#857c6c';
  ctx.fillRect(cx - R - 0.5, cy - R - 0.5, R * 2 + 1, R * 2 + 1);

  // Тёмно-бордовый раствор внутри центрального круга
  ctx.fillStyle = '#523032';
  ctx.beginPath();
  ctx.arc(cx, cy, r1, 0, Math.PI * 2);
  ctx.fill();

  const drawRadialCobbleRing = (
    innerR: number,
    outerR: number,
    stoneArcLen: number,
    phaseOffset: number,
    baseRGB: [number, number, number]
  ) => {
    const midR = (innerR + outerR) * 0.5;
    const count = Math.max(8, Math.round((2 * Math.PI * midR) / stoneArcLen));
    const stepA = (Math.PI * 2) / count;
    const gapA = Math.min(stepA * 0.14, 0.052 / Math.max(0.5, midR));
    const rIn = innerR + 0.03;
    const rOut = outerR - 0.03;
    if (rOut <= rIn) return;

    for (let i = 0; i < count; i++) {
      const a0 = phaseOffset + i * stepA + gapA;
      const a1 = phaseOffset + (i + 1) * stepA - gapA;
      if (a1 <= a0) continue;

      const h = ((i * 73 + Math.round(innerR * 41) + Math.round(cx * 17)) % 25) - 12;
      const rC = clamp(Math.round(baseRGB[0] + h), 68, 236);
      const gC = clamp(Math.round(baseRGB[1] + Math.round(h * 0.8)), 42, 228);
      const bC = clamp(Math.round(baseRGB[2] + Math.round(h * 0.75)), 42, 212);

      ctx.fillStyle = `rgb(${rC},${gC},${bC})`;
      ctx.beginPath();
      ctx.arc(cx, cy, rOut, a0, a1);
      ctx.arc(cx, cy, rIn, a1, a0, true);
      ctx.closePath();
      ctx.fill();

      if (detail > 0.4) {
        ctx.strokeStyle = 'rgba(42, 28, 24, 0.28)';
        ctx.lineWidth = 0.03;
        ctx.stroke();
      }
    }
  };

  // --- 1. ВНУТРЕННИЙ БОРДОВЫЙ КРУГ (благородный красный/бордовый порфир вокруг фонтана!) ---
  const innerCourses = Math.max(3, Math.round((r1 - 0.35) / 0.38));
  const innerDr = (r1 - 0.32) / innerCourses;
  for (let c = 0; c < innerCourses; c++) {
    const tone: [number, number, number] =
      c % 2 === 0 ? [136, 72, 74] : [122, 64, 68];
    drawRadialCobbleRing(
      0.32 + c * innerDr,
      0.32 + (c + 1) * innerDr,
      0.44,
      (c % 2) * 0.19,
      tone
    );
  }

  // Светлый контрастный каменный ободок вокруг бордового круга
  const borderW = 0.26;
  drawRadialCobbleRing(r1 - borderW * 0.5, r1 + borderW * 0.5, 0.52, 0.08, [222, 214, 198]);

  // --- 2. ВТОРОЙ КОНЦЕНТРИЧЕСКИЙ КРУГ (светлая радиальная брусчатка) ---
  const ring2Start = r1 + borderW * 0.5 + 0.04;
  const ring2End = r2 - borderW * 0.5 - 0.04;
  const midCourses = Math.max(3, Math.round((ring2End - ring2Start) / 0.37));
  const midDr = (ring2End - ring2Start) / midCourses;
  for (let c = 0; c < midCourses; c++) {
    drawRadialCobbleRing(
      ring2Start + c * midDr,
      ring2Start + (c + 1) * midDr,
      0.43,
      (c % 2) * 0.14,
      [204, 196, 180]
    );
  }

  // Тонкий декоративный бордово-каменный кант по границе 2-го круга
  drawRadialCobbleRing(r2 - 0.12, r2 + 0.12, 0.52, 0.12, [148, 86, 84]);

  // --- 3. ВНЕШНЕЕ ПЕРЕХОДНОЕ КОЛЬЦО К УЛИЦАМ ---
  const outerStart = r2 + 0.15;
  const outerCourses = Math.max(2, Math.round((R - outerStart) / 0.38));
  const outerDr = (R - outerStart) / outerCourses;
  for (let c = 0; c < outerCourses; c++) {
    drawRadialCobbleRing(
      outerStart + c * outerDr,
      outerStart + (c + 1) * outerDr,
      0.44,
      (c % 2) * 0.11,
      [198, 190, 174]
    );
  }

  // Чёткие концентрические каменные швы
  ctx.strokeStyle = 'rgba(48, 36, 32, 0.45)';
  ctx.lineWidth = 0.065;
  for (const rr of [r1 - borderW * 0.5, r1 + borderW * 0.5, r2 - 0.12, r2 + 0.12, R - 0.04]) {
    ctx.beginPath();
    ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawCourtyardDetails(ctx: CanvasRenderingContext2D, blocks: CityBlock[]): void {
  for (const blk of blocks) {
    if (blk.paths.length > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(154, 142, 118, 0.68)';
      ctx.strokeStyle = 'rgba(98, 86, 62, 0.34)';
      ctx.lineWidth = 0.92;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [a, b] of blk.paths) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      ctx.strokeStyle = 'rgba(188, 172, 138, 0.64)';
      ctx.lineWidth = 0.56;
      ctx.stroke();
      ctx.restore();
    }

    for (const bed of blk.gardenBeds) {
      if (bed.length < 4) continue;
      ctx.save();

      // 1. Мягкая тень высокой грядки на траву
      ctx.save();
      ctx.translate(0.12, 0.14);
      tracePoly(ctx, bed);
      ctx.fillStyle = 'rgba(18, 28, 12, 0.28)';
      ctx.fill();
      ctx.restore();

      // 2. Тёмная вспаханная почва внутри
      tracePoly(ctx, bed);
      ctx.fillStyle = '#5a4733';
      ctx.fill();

      // 3. Ровные борозды и зелёные ряды посадок строго внутри деревянной рамки
      ctx.save();
      ctx.clip();
      const [p0, p1, , p3] = bed;
      const dir = sub(p1, p0);
      const down = sub(p3, p0);
      const dLen = Math.hypot(dir.x, dir.y);
      const hLen = Math.hypot(down.x, down.y);
      const insetU = dLen > 0.4 ? 0.2 / dLen : 0.08;
      const insetV = hLen > 0.4 ? 0.22 / hLen : 0.12;
      const rowSteps = Math.max(3, Math.round(hLen / 0.44));
      for (let i = 0; i < rowSteps; i++) {
        const frac = insetV + ((1 - insetV * 2) * (i + 0.5)) / rowSteps;
        const s = add(add(p0, scale(down, frac)), scale(dir, insetU));
        const e = add(add(p0, scale(down, frac)), scale(dir, 1 - insetU));

        // Тёмная борозда почвы
        ctx.strokeStyle = 'rgba(42, 30, 18, 0.55)';
        ctx.lineWidth = 0.24;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.stroke();

        // Разнообразные грядки: сочная зелень капусты/салата и тёплые корнеплоды (v49)
        ctx.strokeStyle = i % 3 === 0 ? '#4d8c36' : i % 3 === 1 ? '#64a143' : '#c77a32';
        ctx.lineWidth = 0.19;
        ctx.setLineDash([0.24, 0.14]);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(e.x, e.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();

      // 4. ЧЁТКИЕ ДЕРЕВЯННЫЕ ГРАНИ-БОРТИКИ (высокая рама грядки) + 4 угловых колышка!
      tracePoly(ctx, bed);
      ctx.strokeStyle = '#2c1c0f';
      ctx.lineWidth = 0.26;
      ctx.lineJoin = 'miter';
      ctx.stroke();

      ctx.strokeStyle = '#825a34';
      ctx.lineWidth = 0.15;
      ctx.stroke();

      // 4 угловых столбика-колышка по граням огорода
      ctx.fillStyle = '#5c3c1e';
      ctx.strokeStyle = '#24160b';
      ctx.lineWidth = 0.06;
      for (const corner of bed) {
        ctx.beginPath();
        ctx.arc(corner.x, corner.y, 0.16, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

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
  citadel: CitadelData,
  cobblePat: CanvasPattern | null = null
): void {
  if (citadel.innerPoly.length < 3) return;
  const isUnwalled = citadel.hasWalls === false;
  const isGardenPalace = isUnwalled && (citadel.era === 'late_medieval' || citadel.era === 'gothic');

  ctx.save();
  tracePoly(ctx, citadel.innerPoly);

  if (isGardenPalace) {
    // Открытый замок-шато / готический дворец БЕЗ крепостных стен:
    // парадный партерный сад с каменными дорожками и декоративным бордюром!
    ctx.fillStyle = '#6c8f4b';
    ctx.fill();
    ctx.strokeStyle = 'rgba(64, 58, 48, 0.52)';
    ctx.lineWidth = 0.35;
    ctx.stroke();

    ctx.clip();
    // Каменный мощёный курдонёр-подъезд от входа к парадному фасаду дворца
    ctx.strokeStyle = cobblePat ?? '#c2b9a7';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(citadel.gate.pos.x, citadel.gate.pos.y);
    ctx.lineTo(citadel.center.x, citadel.center.y);
    ctx.stroke();

    // Центральный фонтан / каменная клумба курдонёра
    const fPt = {
      x: citadel.gate.pos.x * 0.45 + citadel.center.x * 0.55,
      y: citadel.gate.pos.y * 0.45 + citadel.center.y * 0.55,
    };
    ctx.fillStyle = '#b4ada0';
    ctx.strokeStyle = '#332f29';
    ctx.lineWidth = 0.14;
    ctx.beginPath();
    ctx.arc(fPt.x, fPt.y, 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#3b9eb4';
    ctx.beginPath();
    ctx.arc(fPt.x, fPt.y, 0.92, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Укреплённый двор замка: та же единая каменная брусчатка (без тёмной рамки для открытых замков —
    // террасы открытых замков уже бесшовно влиты в единый `pavedSurface` с улицами!)
    if (isUnwalled) {
      ctx.restore();
      return;
    }
    ctx.fillStyle = cobblePat ?? '#b8b0a0';
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = 'rgba(72, 64, 52, 0.16)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(citadel.gate.pos.x, citadel.gate.pos.y);
    ctx.lineTo(citadel.center.x, citadel.center.y);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * ЕДИНЫЙ БЕСШОВНЫЙ РЕНДЕР ВСЕХ КАМЕННЫХ ДОРОГ, ПЕРЕУЛКОВ И ПЛОЩАДЕЙ (v11):
 * - Главные проспекты, второстепенные улицы, площади и 1-клеточные переулки между домами (`alleyPaving`)
 *   рисуются ЕДИНЫМИ слоями (земляная обочина -> внешний бордюр -> ОДНА гармоничная каменная кладка)!
 * - Главные тракты больше НИКОГДА не режут переулки тёмными бордюрами и не перебивают их контрастным цветом!
 */
/**
 * Трассирует замкнутый полигон со СГЛАЖЕННЫМИ (скруглёнными) углами (fillet-радиус):
 * превращает все резкие 90° и острые углы перекрёстков в плавные живые закругления, как на реальных улицах!
 */
/**
 * Деликатно убирает ТОЛЬКО игольчатые микро-зубцы (< 63°, плечо < 1.15 кл.) на изгибах набережных (v41),
 * НИКОГДА не срезая 90°-прямоугольные дорожки ко входам домов!
 */
function isDegeneratePavedIsland(poly: Polygon): boolean {
  const area = polyArea(poly);
  if (area < 5.0) return true;
  let perim = 0;
  for (let i = 0; i < poly.length; i++) {
    perim += dist(poly[i], poly[(i + 1) % poly.length]);
  }
  if (perim < 1e-4) return true;
  // Отбрасываем тонкие иглы-обрезки брусчатки (width < 1.15 кл.), дающие тёмные полосы на мостовой (v48)
  return (4 * area) / perim < 1.15;
}

function cleanContourForFillet(poly: Polygon, doorTips: Vec2[] = []): Polygon {
  if (poly.length < 4) return poly;
  const origArea = polyArea(poly);
  if (origArea < 0.5) return poly;

  // 1. Безопасная последовательная очистка близких дублей (>= 0.24 кл.)
  let pts: Polygon = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    if (pts.length === 0 || dist(pts[pts.length - 1], p) >= 0.24) {
      pts.push(p);
    }
  }
  while (pts.length > 3 && dist(pts[0], pts[pts.length - 1]) < 0.24) {
    pts.pop();
  }
  if (pts.length < 4) return poly;

  // 2. Удаляем ТОЛЬКО настоящие игольчатые V-шипки (угол < 49°, cosA > 0.66) —
  //    НИКОГДА не трогаем плавные дуги дорог (cosA ≈ -1) и 90°-углы,
  //    с жёсткой защитой площади (>= 86% от исходной, чтобы НИ ОДИН зелёный квартал не исчез! — v54)
  for (let pass = 0; pass < 3 && pts.length >= 4; pass++) {
    let changed = false;
    const n = pts.length;
    const nextPts: Polygon = [];
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      const d1 = dist(prev, curr);
      const d2 = dist(curr, next);
      if (d1 < 1e-4 || d2 < 1e-4) {
        changed = true;
        continue;
      }
      const u1 = norm(sub(prev, curr));
      const u2 = norm(sub(next, curr));
      const cosA = u1.x * u2.x + u1.y * u2.y;
      if (cosA > 0.66 && Math.min(d1, d2) < 2.2) {
        changed = true;
        continue;
      }
      nextPts.push(curr);
    }
    if (nextPts.length < 3 || polyArea(nextPts) < origArea * 0.86) break;
    pts = nextPts;
    if (!changed) break;
  }

  void doorTips;
  return pts;
}

/**
 * Определяет, является ли зелёный островок (дыра в брусчатке) слишком мелким или узким
 * треугольным обрезком, куда не влезет ни дом, ни нормальный двор — такие щели автоматически замащиваются!
 */
function isUnusableGreenSliver(poly: Polygon, urbanizedPaving: boolean): boolean {
  return isPavedGreenSliver(poly, urbanizedPaving);
}

function traceRoundedPolySubpath(
  ctx: CanvasRenderingContext2D,
  rawPoly: Polygon,
  filletR = 1.25,
  doorTips: Vec2[] = []
): void {
  const poly = cleanContourForFillet(rawPoly, doorTips);
  const n = poly.length;
  if (n < 3) return;

  let started = false;
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];

    const d1 = dist(prev, curr);
    const d2 = dist(curr, next);
    if (d1 < 1e-4 || d2 < 1e-4) continue;

    const r = Math.min(filletR, d1 * 0.34, d2 * 0.34);
    const u1 = scale(norm(sub(prev, curr)), r);
    const u2 = scale(norm(sub(next, curr)), r);
    const pIn = add(curr, u1);
    const pOut = add(curr, u2);

    if (!started) {
      ctx.moveTo(pIn.x, pIn.y);
      started = true;
    } else {
      ctx.lineTo(pIn.x, pIn.y);
    }
    ctx.quadraticCurveTo(curr.x, curr.y, pOut.x, pOut.y);
  }
  if (started) ctx.closePath();
}

function renderSeamlessPavedNetwork(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  rng: RNG,
  unifiedPat: CanvasPattern | null
): void {
  const { cobbleDetail } = city.config;
  const orderedRoads = [
    ...city.roads.filter((r) => r.tier === 'alley'),
    ...city.roads.filter((r) => r.tier === 'street'),
    ...city.roads.filter((r) => r.tier === 'main'),
  ];
  const alleys = city.alleyPaving ?? [];
  const paved = city.pavedSurface ?? [];

  // Собираем координаты входов зданий, чтобы сглаживание контуров не срезало дорожки к дверям!
  const doorTips: Vec2[] = [];
  for (const b of city.buildings) {
    const fl = b.floors[0];
    if (!fl) continue;
    for (const d of fl.doors) {
      if (d.isEntrance) {
        doorTips.push({ x: (d.a.x + d.b.x) * 0.5, y: (d.a.y + d.b.y) * 0.5 });
      }
    }
  }

  const traceAlleysPath = () => {
    ctx.beginPath();
    for (const pwh of alleys) {
      if (isDegeneratePavedIsland(pwh.outer)) continue;
      traceRoundedPolySubpath(ctx, pwh.outer, 0.85, doorTips);
      for (const h of pwh.holes) {
        if (polyArea(h) >= 4.5) traceRoundedPolySubpath(ctx, h, 0.95, doorTips);
      }
    }
  };

  // Единый скруглённый контур ВСЕХ дорог и площадей:
  // мелкие обрезки, тонкие иглы и узкие треугольники травы автоматически замащиваются брусчаткой!
  const isOrthoCity = city.config.layout === 'grid' || city.config.layout === 'linear';
  // Чёткое архитектурное скругление перекрёстков (v55 — без раздутых «кругов» и мыльных углов!)
  const outerFilletR = isOrthoCity ? 0.34 : 0.52;
  const holeFilletR = isOrthoCity ? 0.40 : 0.58;

  const traceUnifiedPavedPath = () => {
    ctx.beginPath();
    for (const pwh of paved) {
      if (isDegeneratePavedIsland(pwh.outer)) continue;
      traceRoundedPolySubpath(ctx, pwh.outer, outerFilletR, doorTips);
      for (const h of pwh.holes) {
        if (!isUnusableGreenSliver(h, Boolean(city.config.urbanizedPaving) && !city.config.streetsOnlyMode)) {
          traceRoundedPolySubpath(ctx, h, holeFilletR, doorTips);
        }
      }
    }
  };

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // --- ПРОХОД 1: Мягкая вытоптанная обочина по наружному краю всей скруглённой сети ---
  const vergeColor = 'rgba(104, 92, 66, 0.34)';
  ctx.strokeStyle = vergeColor;
  if (alleys.length > 0) {
    traceAlleysPath();
    ctx.lineWidth = 1.0;
    ctx.stroke();
  }
  if (paved.length > 0) {
    traceUnifiedPavedPath();
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  // --- ПРОХОД 2: Тонкий аккуратный каменный бордюр по внешнему периметру (0 швов внутри перекрёстков!) ---
  const kerbColor = '#463f35';
  ctx.strokeStyle = kerbColor;
  if (alleys.length > 0) {
    traceAlleysPath();
    ctx.lineWidth = 0.28;
    ctx.stroke();
  }
  if (paved.length > 0) {
    traceUnifiedPavedPath();
    ctx.lineWidth = 0.26;
    ctx.stroke();
  }

  // --- ПРОХОД 3: ОДНА ЕДИНАЯ ГАРМОНИЧНАЯ БРУСЧАТКА ---
  // Заливаем каждый `pwh` (его outer + собственные holes) отдельно, чтобы два соседних полигона
  // НИ ПРИ КАКИХ УСЛОВИЯХ не могли вырезать друг друга по правилу `evenodd` в зелёную траву!
  const fillStyle = unifiedPat ?? '#bfb6a5';
  ctx.fillStyle = fillStyle;
  if (alleys.length > 0) {
    for (const pwh of alleys) {
      if (isDegeneratePavedIsland(pwh.outer)) continue;
      ctx.beginPath();
      traceRoundedPolySubpath(ctx, pwh.outer, 0.85, doorTips);
      for (const h of pwh.holes) {
        if (polyArea(h) >= 4.5) traceRoundedPolySubpath(ctx, h, 0.95, doorTips);
      }
      ctx.fill('evenodd');
    }
  }
  if (paved.length > 0) {
    for (const pwh of paved) {
      if (isDegeneratePavedIsland(pwh.outer)) continue;
      ctx.beginPath();
      traceRoundedPolySubpath(ctx, pwh.outer, outerFilletR, doorTips);
      for (const h of pwh.holes) {
        if (!isUnusableGreenSliver(h, Boolean(city.config.urbanizedPaving) && !city.config.streetsOnlyMode)) {
          traceRoundedPolySubpath(ctx, h, holeFilletR, doorTips);
        }
      }
      ctx.fill('evenodd');
    }
  } else {
    // Fallback если pavedSurface пуст
    ctx.strokeStyle = fillStyle;
    for (const r of orderedRoads) {
      traceRoadLine(ctx, r);
      ctx.lineWidth = r.width;
      ctx.stroke();
    }
    for (const pl of city.plazas) {
      tracePoly(ctx, pl.polygon);
      ctx.fill();
    }
  }

  // --- ПРОХОД 4: Деликатная направленная кладка и акценты площадей ---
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
  rng: RNG,
  unifiedPat: CanvasPattern | null
): void {
  const { gridWidth: W, gridHeight: H, moatType } = city.config;
  const hasDryMoat = moatType === 'dry' && city.moatPoly.length > 0;
  const hasWater = city.unifiedWater.length > 0;

  // Объединяем просёлочные выездные дороги из `city.roads` (tier === 'dirt') и `city.suburbRoads`
  const allDirtRoads = [
    ...city.roads.filter((r) => r.tier === 'dirt'),
    ...city.suburbRoads,
  ];

  if (!hasDryMoat && !hasWater) {
    renderSuburbDirtRoads(ctx, allDirtRoads, Boolean(city.isVillageStyle));
    renderSeamlessPavedNetwork(ctx, city, rng, unifiedPat);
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
  renderSuburbDirtRoads(ctx, allDirtRoads, Boolean(city.isVillageStyle));
  renderSeamlessPavedNetwork(ctx, city, rng, unifiedPat);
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

  // 4. Единый чистый живой цвет травы по всей карте (и со стенами, и без стен, и у порта —
  //    никаких мутных жёлтых овалов и прямоугольных пятен на газоне!)
  void isWalled;
  void createUrbanGroundPattern;

  // 6. Реальная 3D-светотень холмов и склонов + топографические изолинии!
  renderElevationRelief(ctx, city.heightMap, hillStrength, showContours, isVillage);

  // 7. Дворы и курдонёры ВСЕХ цитаделей (единая брусчатка или парадный сад для шато без стен!)
  const unifiedRoadPat = createUnifiedCobblePattern(ctx, seed, city.config.cobbleDetail);
  for (const cit of city.citadels) {
    renderCitadelCourtyard(ctx, cit, unifiedRoadPat);
  }

  // 8. Тропинки, огороды и заборы дворов
  drawCourtyardDetails(ctx, city.blocks);

  // 9. Единая многослойная водная система (живописное поле реки / море + гавань + водный ров)
  renderUnifiedWaterSystem(ctx, city, textures, unifiedRoadPat);

  // 9.5. Скальные утёсы/террасы + каскадные водопады поверх скал и порогов!
  if (city.river?.cliffs && city.river.cliffs.length > 0) {
    renderCliffLedges(ctx, city.river.cliffs, city.river.waterfalls ?? [], shadowIntensity);
  }
  if (city.river?.waterfalls && city.river.waterfalls.length > 0) {
    renderWaterfalls(ctx, city.river.waterfalls);
  }

  // 10. Единая бесшовная каменная сеть (проспекты + улицы + переулки + просёлки + огромная каменная платформа порта!)
  renderRoadsOverLandAndIslands(ctx, city, rng, unifiedRoadPat);

  // 10.5. Портовые сооружения поверх единой каменной платформы и воды (верфи, настилы, длинные пирсы, корабли!)
  if (city.sea) {
    renderHarborStructuresOverPaving(ctx, city.sea, city.river, shadowIntensity, unifiedRoadPat);
  }

  // 11. Мосты поверх воды (с той же брусчаткой, что и дороги — 100% единый вид!)
  renderBridges(ctx, city.moatBridges, shadowIntensity, unifiedRoadPat);
  renderBridges(ctx, city.riverBridges, shadowIntensity, unifiedRoadPat);

  // 12. Отдельные портовые мосты через устье (не зависят от городских мостов)
  if (
    city.config.portBridgesEnabled !== false &&
    city.portBridges &&
    city.portBridges.length > 0
  ) {
    const styledPortBridges = city.portBridges.map((br) => ({
      ...br,
      style: city.config.portBridgeStyle ?? br.style,
    }));
    renderBridges(ctx, styledPortBridges, shadowIntensity, unifiedRoadPat);
  }
}
