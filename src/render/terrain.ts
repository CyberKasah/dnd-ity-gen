import { RNG } from '../core/rng';
import { offsetPoly, polyBounds } from '../core/poly';
import { add, angleOf, dist, norm, perp, scale, sub } from '../core/vec';
import type {
  Bridge,
  CitadelData,
  CityBlock,
  CityData,
  FarmField,
  MoatType,
  Plaza,
  Polygon,
  PolygonWithHoles,
  RiverData,
  Road,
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

function createUnifiedCobblePattern(
  ctx: CanvasRenderingContext2D,
  seed: number,
  detail: number
): CanvasPattern | null {
  const size = 160;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d')!;
  const rng = new RNG(seed ^ 0x4b12ef);

  g.fillStyle = '#857f73';
  g.fillRect(0, 0, size, size);

  if (detail > 0.05) {
    const rows = 10;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      let x = (r % 2) * -10;
      while (x < size) {
        const bw = rng.range(14, 22);
        const shade = rng.int(-13, 15);
        g.fillStyle = `rgb(${168 + shade},${163 + shade},${152 + shade})`;
        g.beginPath();
        g.roundRect(x + 1.2, r * rh + 1.2, bw - 2.4, rh - 2.4, 2.5);
        g.fill();

        if (detail > 0.45) {
          g.fillStyle = 'rgba(255, 250, 238, 0.15)';
          g.fillRect(x + 2, r * rh + 2, bw - 4, 2.2);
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

/** Отрисовка естественных полей за стенами */
function renderFarmFields(ctx: CanvasRenderingContext2D, fields: FarmField[]): void {
  for (const f of fields) {
    if (f.polygon.length < 3) continue;
    ctx.save();
    tracePoly(ctx, f.polygon);

    if (f.crop === 'wheat') ctx.fillStyle = '#9c8c4c';
    else if (f.crop === 'plowed') ctx.fillStyle = '#6c573f';
    else if (f.crop === 'pasture') ctx.fillStyle = '#627844';
    else ctx.fillStyle = '#556e3d';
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
        f.crop === 'wheat' ? 'rgba(196, 178, 92, 0.52)' : 'rgba(56, 42, 28, 0.52)';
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
    ctx.strokeStyle = 'rgba(52, 46, 34, 0.42)';
    ctx.lineWidth = 0.14;
    ctx.stroke();

    if (f.fenceEdges.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#63472c';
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

/** Отрисовка сухого рва (земляные откосы + оборонительные колья) */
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
  ctx.lineWidth = 0.95;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = '#4e412f';
  ctx.fill('evenodd');

  ctx.clip('evenodd');
  ctx.strokeStyle = 'rgba(118, 102, 74, 0.55)';
  ctx.lineWidth = 1.65;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(26, 20, 14, 0.45)';
  ctx.lineWidth = 0.45;
  ctx.stroke();

  const rng = new RNG(seed ^ 0x93f2a1);
  for (const pwh of moatPoly) {
    for (const h of pwh.holes) {
      const spikeLine = offsetPoly(h, -1.35);
      if (spikeLine.length < 3) continue;
      for (let i = 0; i < spikeLine.length; i++) {
        const a = spikeLine[i];
        const b = spikeLine[(i + 1) % spikeLine.length];
        const segLen = dist(a, b);
        const dir = norm(sub(b, a));
        for (let d = 0.6; d < segLen; d += 1.05) {
          const p = add(a, scale(dir, d));
          const jx = rng.range(-0.18, 0.18);
          const jy = rng.range(-0.18, 0.18);
          ctx.fillStyle = '#2d1e10';
          ctx.beginPath();
          ctx.arc(p.x + jx, p.y + jy, 0.18, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#9b7b4e';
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
 * Бесшовная многослойная отрисовка ВСЕЙ ВОДЫ (водный ров + многорукавная река):
 * 1) Все земляные берега, откосы рва, набережные и тёмный урез (рисуются ПОД водой)
 * 2) Сплошная единая заливка водой (ров + река) — полностью стирает любые перегородки в стыках!
 * 3) Внутренние детали воды (глубокий фарватер, течение, песчаные косы, мягкая кромка мелководья)
 * 4) Острова поверх воды
 */
function renderUnifiedWaterSystem(
  ctx: CanvasRenderingContext2D,
  moatPoly: PolygonWithHoles[],
  moatType: MoatType,
  river: RiverData | null,
  textures: TexturePack,
  seed: number
): void {
  const hasWaterMoat = moatType === 'water' && moatPoly.length > 0;
  const hasDryMoat = moatType === 'dry' && moatPoly.length > 0;
  const hasRiver = river !== null && river.waterPolys.length > 0;

  // Если ров сухой — рисуем его отдельно ниже реки
  if (hasDryMoat) {
    renderDryMoat(ctx, moatPoly, seed);
  }

  if (!hasWaterMoat && !hasRiver) return;

  // --- СЛОЙ 1: Земляные берега, откосы рва и каменные набережные ---
  if (hasWaterMoat) {
    ctx.save();
    ctx.beginPath();
    for (const pwh of moatPoly) {
      tracePolySubpath(ctx, pwh.outer);
      for (const h of pwh.holes) tracePolySubpath(ctx, h);
    }
    ctx.strokeStyle = '#535742';
    ctx.lineWidth = 1.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.strokeStyle = '#2d3538';
    ctx.lineWidth = 0.42;
    ctx.stroke();
    ctx.restore();
  }

  if (river) {
    for (const bp of river.bankPolys) {
      if (bp.length < 3) continue;
      ctx.save();
      tracePoly(ctx, bp);
      ctx.fillStyle = '#7d755a';
      ctx.fill();
      ctx.strokeStyle = 'rgba(54, 50, 36, 0.42)';
      ctx.lineWidth = 0.35;
      ctx.stroke();
      ctx.restore();
    }

    for (const q of river.embankmentPolys) {
      if (q.length < 3) continue;
      ctx.save();
      tracePoly(ctx, q);
      ctx.fillStyle = textures.floors.stone_tile ?? '#9c978d';
      ctx.fill();
      ctx.strokeStyle = '#3d3a34';
      ctx.lineWidth = 0.22;
      ctx.stroke();
      ctx.restore();
    }

    // Тёмный урез берега реки (под водой — сотрётся в местах впадения в ров!)
    ctx.save();
    ctx.beginPath();
    for (const wp of river.waterPolys) {
      tracePolySubpath(ctx, wp);
    }
    ctx.strokeStyle = '#27343a';
    ctx.lineWidth = 0.42;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  // --- СЛОЙ 2: ЕДИНОЕ ЗЕРКАЛО ВОДЫ (светлая кромка мелководья + основная глубина) ---
  // Сначала заливаем чуть более светлой водой мелководья, затем чуть суженной/основной,
  // чтобы ров и река слились БЕЗ ЕДИНОГО ШВА в местах пересечения!
  const waterBaseColor = '#2c6484';
  const shallowEdgeColor = 'rgba(148, 206, 226, 0.35)';

  // 2a. Единая подложка воды (полностью закрывает перегородки между рвом и рекой)
  if (hasWaterMoat) {
    ctx.save();
    ctx.beginPath();
    for (const pwh of moatPoly) {
      tracePolySubpath(ctx, pwh.outer);
      for (const h of pwh.holes) tracePolySubpath(ctx, h);
    }
    ctx.fillStyle = waterBaseColor;
    ctx.fill('evenodd');

    // Светлая каёмка мелководья по краям рва (будет перекрыта водой реки в местах стыка!)
    ctx.clip('evenodd');
    ctx.strokeStyle = shallowEdgeColor;
    ctx.lineWidth = 0.95;
    ctx.stroke();
    ctx.restore();
  }

  if (river && hasRiver) {
    // 2b. Вода реки поверх стыков со рвом — стирает внутреннюю каёмку рва на впадении!
    ctx.save();
    ctx.beginPath();
    for (const wp of river.waterPolys) {
      tracePolySubpath(ctx, wp);
    }
    ctx.fillStyle = waterBaseColor;
    ctx.fill();

    ctx.clip();

    // Глубокий фарватер по центру каждого рукава
    for (const br of river.branches) {
      if (br.centerline.length < 2) continue;
      const avgW =
        br.widths.reduce((a, b) => a + b, 0) / Math.max(1, br.widths.length);

      ctx.strokeStyle = 'rgba(20, 58, 86, 0.56)';
      ctx.lineWidth = avgW * 0.52;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < br.centerline.length; i++) {
        const p = br.centerline[i];
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();

      // Струи течения
      ctx.strokeStyle = 'rgba(182, 228, 248, 0.25)';
      ctx.lineWidth = 0.14;
      ctx.setLineDash([1.6, 2.3]);
      for (const frac of [-0.22, 0, 0.22]) {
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

    // Песчаные косы на внутренних поворотах
    for (const bar of river.sandbars) {
      if (bar.length < 3) continue;
      tracePoly(ctx, bar);
      ctx.fillStyle = 'rgba(176, 162, 118, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(142, 198, 214, 0.42)';
      ctx.lineWidth = 0.3;
      ctx.stroke();
    }

    ctx.restore();

    // 2c. Мягкая глубина внутри рва (поверх, только в центральной части канала рва — стыкуется с рекой!)
    if (hasWaterMoat) {
      ctx.save();
      ctx.beginPath();
      for (const pwh of moatPoly) {
        tracePolySubpath(ctx, pwh.outer);
        for (const h of pwh.holes) tracePolySubpath(ctx, h);
      }
      ctx.clip('evenodd');
      // Глубокая тень по середине канала рва (не создаёт перегородки!)
      for (const pwh of moatPoly) {
        for (const h of pwh.holes) {
          const midRing = offsetPoly(h, -1.6);
          if (midRing.length >= 3) {
            tracePoly(ctx, midRing);
            ctx.strokeStyle = 'rgba(20, 56, 82, 0.42)';
            ctx.lineWidth = 1.6;
            ctx.lineJoin = 'round';
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // --- СЛОЙ 3: Речные острова поверх воды ---
    for (const isl of river.islandPolys) {
      if (isl.length < 3) continue;
      ctx.save();
      tracePoly(ctx, isl);
      ctx.fillStyle = '#8b8162';
      ctx.fill();
      ctx.strokeStyle = 'rgba(34, 42, 44, 0.62)';
      ctx.lineWidth = 0.24;
      ctx.stroke();

      const innerLand = offsetPoly(isl, 0.65);
      if (innerLand.length >= 3) {
        tracePoly(ctx, innerLand);
        ctx.fillStyle = textures.courtyard ?? '#62704e';
        ctx.fill();
      }
      ctx.restore();
    }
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
      ctx.fillStyle = `rgba(8, 16, 24, ${0.46 * shadowIntensity})`;
      ctx.fillRect(-hl + 0.32, -hw + 0.42, br.length, br.width);
    }

    if (br.style === 'stone') {
      ctx.fillStyle = '#aba496';
      ctx.fillRect(-hl, -hw, br.length, br.width);

      ctx.strokeStyle = 'rgba(74, 68, 58, 0.35)';
      ctx.lineWidth = 0.06;
      for (let x = -hl + 0.55; x < hl; x += 0.58) {
        ctx.beginPath();
        ctx.moveTo(x, -hw + 0.32);
        ctx.lineTo(x, hw - 0.32);
        ctx.stroke();
      }

      const rail = 0.34;
      ctx.fillStyle = '#86827a';
      ctx.strokeStyle = '#2c2a27';
      ctx.lineWidth = 0.08;
      ctx.fillRect(-hl, -hw, br.length, rail);
      ctx.strokeRect(-hl, -hw, br.length, rail);
      ctx.fillRect(-hl, hw - rail, br.length, rail);
      ctx.strokeRect(-hl, hw - rail, br.length, rail);

      const posts = [-hl + 0.24, 0, hl - 0.24];
      ctx.fillStyle = '#9c988e';
      for (const px of posts) {
        ctx.fillRect(px - 0.24, -hw - 0.07, 0.48, 0.48);
        ctx.strokeRect(px - 0.24, -hw - 0.07, 0.48, 0.48);
        ctx.fillRect(px - 0.24, hw - 0.41, 0.48, 0.48);
        ctx.strokeRect(px - 0.24, hw - 0.41, 0.48, 0.48);
      }
    } else {
      ctx.fillStyle = '#8b633c';
      ctx.fillRect(-hl, -hw, br.length, br.width);

      ctx.strokeStyle = 'rgba(46, 28, 12, 0.45)';
      ctx.lineWidth = 0.06;
      for (let x = -hl + 0.35; x < hl; x += 0.38) {
        ctx.beginPath();
        ctx.moveTo(x, -hw);
        ctx.lineTo(x, hw);
        ctx.stroke();
      }

      const rail = 0.22;
      ctx.fillStyle = '#5c3c1e';
      ctx.strokeStyle = '#2a190a';
      ctx.lineWidth = 0.06;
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
  const stoneLen = isMain ? 0.5 : isAlley ? 0.44 : 0.48;
  const stoneWid = isMain ? 0.31 : isAlley ? 0.27 : 0.3;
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
        if (isAlley && rng.chance(0.32)) continue;
        const lateral = startOff + col * stoneWid * 1.1;
        if (Math.abs(lateral) > road.width * 0.43) continue;

        const pt = add(center, scale(normal, lateral));
        const shade = rng.int(-13, 14);
        const base = isMain ? 170 : isAlley ? 148 : 162;
        const alpha = isAlley ? 0.46 : 0.62;

        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(ang);
        ctx.fillStyle = `rgba(${base + shade}, ${base - 4 + shade}, ${base - 13 + shade}, ${alpha})`;
        ctx.beginPath();
        ctx.roundRect(-stoneLen * 0.44, -stoneWid * 0.42, stoneLen * 0.88, stoneWid * 0.84, 0.05);
        ctx.fill();
        ctx.restore();
      }
      d += stepAlong;
      rowIndex++;
    }
    carry = d - segLen;
  }

  if (isMain && detail > 0.35) {
    ctx.strokeStyle = 'rgba(72, 62, 48, 0.16)';
    ctx.lineWidth = 0.22;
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

function drawPlazaAccent(ctx: CanvasRenderingContext2D, plaza: Plaza, detail: number): void {
  if (detail < 0.2) return;
  ctx.save();
  const rOuter = Math.max(1.8, plaza.radius * 0.56);
  const rInner = Math.max(1.0, plaza.radius * 0.3);

  ctx.strokeStyle = 'rgba(92, 84, 72, 0.32)';
  ctx.lineWidth = 0.18;
  ctx.beginPath();
  ctx.arc(plaza.center.x, plaza.center.y, rOuter, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(224, 216, 198, 0.24)';
  ctx.lineWidth = 0.14;
  ctx.beginPath();
  ctx.arc(plaza.center.x, plaza.center.y, rInner, 0, Math.PI * 2);
  ctx.stroke();

  const rays = 8;
  ctx.strokeStyle = 'rgba(92, 84, 72, 0.2)';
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
      ctx.strokeStyle = 'rgba(136, 126, 108, 0.65)';
      ctx.lineWidth = 1.05;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [a, b] of blk.paths) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      ctx.strokeStyle = 'rgba(166, 156, 138, 0.55)';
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
      for (let r = 0.22; r <= 0.85; r += 0.26) {
        const s = add(p0, scale(down, r));
        const e = add(s, dir);
        ctx.strokeStyle = '#4e7839';
        ctx.lineWidth = 0.16;
        ctx.setLineDash([0.22, 0.14]);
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
  citadel: CitadelData,
  textures: TexturePack
): void {
  if (citadel.innerPoly.length < 3) return;
  ctx.save();
  tracePoly(ctx, citadel.innerPoly);
  ctx.fillStyle = textures.floors.stone_tile ?? '#9e998f';
  ctx.fill();
  ctx.fillStyle = 'rgba(92, 96, 82, 0.25)';
  ctx.fill();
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

  const shoulderColor = 'rgba(62, 54, 42, 0.45)';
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

  const kerbColor = '#4d463c';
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
  const fillStyle = unifiedPat ?? '#a0998b';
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

export function renderTerrain(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const { gridWidth: W, gridHeight: H, seed, shadowIntensity, moatType } = city.config;
  const rng = new RNG(seed ^ 0x1942ab);

  // 1. Внешняя трава
  ctx.fillStyle = textures.grass ?? '#4a5a3d';
  ctx.fillRect(0, 0, W, H);

  // 2. Поля и сады за стенами
  renderFarmFields(ctx, city.fields);

  // 3. Внутренняя земля дворов города
  if (city.wallInnerPoly.length >= 3) {
    tracePoly(ctx, city.wallInnerPoly);
    ctx.fillStyle = textures.courtyard ?? '#696c5a';
    ctx.fill();
  }

  // 4. Мощёный двор цитадели
  if (city.citadel) {
    renderCitadelCourtyard(ctx, city.citadel, textures);
  }

  // 5. Детали дворов кварталов
  drawCourtyardDetails(ctx, city.blocks);

  // 6. Единая водная система (бесшовное слияние водного рва и реки + острова)
  renderUnifiedWaterSystem(ctx, city.moatPoly, moatType, city.river, textures, seed);

  // 7. Бесшовная сеть дорог и площадей (обязательно поверх берегов, но НЕ внутри русла)
  // Чтобы дороги на подходах к мостам ложились аккуратно поверх берегов/острова,
  // а вода реки перекрывала только то, что не закрыто мостами, рисуем:
  // дороги -> водные пролёты под мостами уже нарисованы, поэтому прокладываем дороги с обрезкой по воде,
  // либо рисуем дороги ДО воды и мосты ПОСЛЕ воды!
  // Перерисовываем дороги на островах/суше поверх островов, не залезая в воду:
  renderRoadsOverLandAndIslands(ctx, city, rng);

  // 8. Мосты поверх воды (над рвом и над всеми рукавами реки)
  renderBridges(ctx, city.moatBridges, shadowIntensity);
  renderBridges(ctx, city.riverBridges, shadowIntensity);
}

/**
 * Рисует дороги поверх суши и островов, аккуратно вырезая водную гладь (чтобы сквозные
 * дороги-переправы на воде были закрыты мостами, а на острове и берегах лежала чистая брусчатка).
 */
function renderRoadsOverLandAndIslands(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  rng: RNG
): void {
  const { gridWidth: W, gridHeight: H, moatType } = city.config;
  const hasWaterMoat = moatType === 'water' && city.moatPoly.length > 0;
  const hasDryMoat = moatType === 'dry' && city.moatPoly.length > 0;
  const hasRiver = city.river !== null && city.river.waterPolys.length > 0;

  if (!hasWaterMoat && !hasDryMoat && !hasRiver) {
    renderSeamlessPavedNetwork(ctx, city, rng);
    return;
  }

  // Используем clip('evenodd'): внешний прямоугольник карты МИНУС водная гладь (ров и река),
  // но ПЛЮС речные острова (они — суша, по ним должны идти улицы!)
  ctx.save();
  ctx.beginPath();
  ctx.rect(-5, -5, W + 10, H + 10);

  if (hasWaterMoat || hasDryMoat) {
    for (const pwh of city.moatPoly) {
      tracePolySubpath(ctx, pwh.outer);
      for (const h of pwh.holes) tracePolySubpath(ctx, h);
    }
  }
  if (city.river) {
    for (const wp of city.river.waterPolys) {
      tracePolySubpath(ctx, wp);
    }
    // Вычитаем острова обратно из маски воды -> острова снова становятся открытыми для дорог!
    for (const isl of city.river.islandPolys) {
      tracePolySubpath(ctx, isl);
    }
  }

  ctx.clip('evenodd');
  renderSeamlessPavedNetwork(ctx, city, rng);
  ctx.restore();
}
