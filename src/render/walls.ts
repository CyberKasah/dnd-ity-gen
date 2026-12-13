import { offsetPoly, pointInPoly } from '../core/poly';
import { add, angleOf, dist, dot, lerp, norm, perp, pointToSegmentDist, scale, sub } from '../core/vec';
import type {
  Bastion,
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

function drawTower(
  ctx: CanvasRenderingContext2D,
  t: Tower,
  isWood: boolean,
  shadowIntensity: number,
  textures?: TexturePack
): void {
  ctx.save();
  ctx.translate(t.center.x, t.center.y);

  const r = t.radius;



  // 2. Трёхслойная мягкая прохладная тень TacticalMap на ЮВ
  if (shadowIntensity > 0.02) {
    for (const [m, al] of [[0.45, 0.16], [0.88, 0.14], [1.3, 0.10]] as [number, number][]) {
      ctx.save();
      ctx.translate(0.55 * m, 0.65 * m);
      ctx.rotate(t.angle);
      ctx.fillStyle = `rgba(14, 18, 34, ${(al * shadowIntensity).toFixed(3)})`;
      ctx.beginPath();
      if (t.shape === 'round') {
        ctx.arc(0, 0, r * 1.05, 0, Math.PI * 2);
      } else {
        ctx.roundRect(-r * 1.02, -r * 1.02, r * 2.04, r * 2.04, 0.18);
      }
      ctx.fill();
      ctx.restore();
    }
  }

  // 3. Живописный 256×256 растровый спрайт башни (зубцы, каменный пол, люк — 0 плоских серых кружочков!)
  ctx.rotate(t.angle);
  const spr = textures
    ? isWood
      ? t.shape === 'round'
        ? textures.towerSprites.roundWood
        : textures.towerSprites.squareWood
      : t.shape === 'round'
        ? textures.towerSprites.roundStone
        : textures.towerSprites.squareStone
    : null;

  if (spr) {
    const drawSz = r * 2.28;
    ctx.drawImage(spr, -drawSz * 0.5, -drawSz * 0.5, drawSz, drawSz);
  } else {
    ctx.fillStyle = isWood ? '#8b5c34' : '#968f83';
    ctx.beginPath();
    if (t.shape === 'round') ctx.arc(0, 0, r, 0, Math.PI * 2);
    else ctx.roundRect(-r, -r, r * 2, r * 2, 0.15);
    ctx.fill();
  }

  // 4. Тёплая жаровня-факел на надвратных башнях (живой акцент у входов в город!)
  if (t.isGatehouse) {
    const bx = r * 0.42;
    const by = -r * 0.36;
    const glow = ctx.createRadialGradient(bx, by, 0.04, bx, by, r * 0.95);
    glow.addColorStop(0, 'rgba(255, 226, 146, 0.55)');
    glow.addColorStop(0.45, 'rgba(248, 164, 62, 0.22)');
    glow.addColorStop(1, 'rgba(240, 120, 32, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(bx, by, r * 0.95, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#5c4b3c';
    ctx.beginPath();
    ctx.arc(bx, by, Math.max(0.14, r * 0.09), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 224, 138, 0.92)';
    ctx.beginPath();
    ctx.arc(bx, by, Math.max(0.08, r * 0.055), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawBastion(
  ctx: CanvasRenderingContext2D,
  bs: Bastion,
  textures: TexturePack,
  shadowIntensity: number
): void {
  if (bs.polygon.length < 3) return;
  ctx.save();

  // 1. Скально-каменная насыпь (талус) у внешнего подножия бастиона (как на референсах фортов!)
  const talusOuter = offsetPoly(bs.polygon, -0.95);
  if (talusOuter.length >= 3) {
    ctx.save();
    tracePoly(ctx, talusOuter);
    ctx.fillStyle = textures.moatCliff ?? textures.dirt ?? '#58524a';
    ctx.fill();
    ctx.strokeStyle = 'rgba(26, 24, 20, 0.46)';
    ctx.lineWidth = 0.22;
    ctx.stroke();
    ctx.restore();
  }

  // 2. Длинная драматичная тень бастиона на ров / землю (NW -> SE)
  if (shadowIntensity > 0.02) {
    for (const [m, al] of [[0.55, 0.20], [1.15, 0.16], [1.8, 0.10]] as [number, number][]) {
      ctx.save();
      ctx.translate(0.75 * m, 0.90 * m);
      tracePoly(ctx, bs.polygon);
      ctx.fillStyle = `rgba(10, 16, 28, ${(al * shadowIntensity).toFixed(3)})`;
      ctx.fill();
      ctx.restore();
    }
  }

  // 3. Широкая боевая площадка бастиона из тёсаных плит (`rampartPavers`!)
  tracePoly(ctx, bs.polygon);
  ctx.fillStyle = textures.rampartPavers ?? textures.fortressWall ?? '#969084';
  ctx.fill();

  // 4. Толстый зубчатый наружный парапет с орудийными амбразурами по всему внешнему контуру!
  ctx.save();
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = 'rgba(28, 26, 22, 0.72)';
  ctx.lineWidth = 0.88;
  ctx.stroke();
  ctx.strokeStyle = textures.fortressWall ?? '#847e74';
  ctx.lineWidth = 0.68;
  ctx.stroke();
  ctx.restore();

  // Мерлоны (зубцы) и амбразуры вдоль граней бастиона + гарнизонные пушки!
  const cannonSpr = textures.propSprites.cannon ?? null;
  const n = bs.polygon.length;
  const bsCenter = bs.center;

  for (let i = 0; i < n; i++) {
    const a = bs.polygon[i];
    const b = bs.polygon[(i + 1) % n];
    const segLen = dist(a, b);
    if (segLen < 1.2) continue;
    const dir = norm(sub(b, a));
    const ang = angleOf(dir);
    let outN = perp(dir);
    const edgeMid = lerp(a, b, 0.5);
    if (dot(outN, sub(edgeMid, bsCenter)) < 0) outN = scale(outN, -1);
    const inN = scale(outN, -1);

    const mStep = 1.45;
    for (let d = 0.72; d < segLen - 0.55; d += mStep) {
      const p = add(a, scale(dir, d));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgba(20, 18, 16, 0.34)';
      ctx.fillRect(-0.42 + 0.06, -0.32 + 0.07, 0.84, 0.64);
      ctx.fillStyle = '#aba498';
      ctx.strokeStyle = 'rgba(38, 34, 28, 0.62)';
      ctx.lineWidth = 0.055;
      ctx.beginPath();
      ctx.roundRect(-0.42, -0.32, 0.84, 0.64, 0.05);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(244, 238, 226, 0.24)';
      ctx.fillRect(-0.36, -0.26, 0.72, 0.18);
      ctx.restore();
    }

    if (cannonSpr && segLen >= 3.2) {
      const cannonPos = add(edgeMid, scale(inN, 1.15));
      if (pointInPoly(cannonPos, bs.polygon)) {
        ctx.save();
        ctx.translate(cannonPos.x, cannonPos.y);
        ctx.rotate(angleOf(outN));
        ctx.drawImage(cannonSpr, -0.82, -0.52, 1.64, 1.04);
        ctx.restore();
      }
    }
  }

  // 5. Живой утопленный гарнизонный дворик бастиона (каменные плиты + утоптанный гравий + ящики/бочки + жаровня!)
  if (bs.innerPoly.length >= 3) {
    ctx.save();
    tracePoly(ctx, bs.innerPoly);
    ctx.fillStyle = textures.bridgeStone ?? textures.floors.stone_tile ?? '#a89f90';
    ctx.fill();
    if (textures.dirt) {
      ctx.globalAlpha = 0.36;
      ctx.fillStyle = textures.dirt;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.clip();

    // Глубокая тень внутрь дворика от высоких стен бастиона
    tracePoly(ctx, bs.innerPoly);
    ctx.strokeStyle = 'rgba(16, 14, 12, 0.48)';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Гарнизонный инвентарь внутри дворика: бочки с порохом, ящики боеприпасов и тёплая жаровня
    const crateSpr = textures.propSprites.crate ?? null;
    const barrelSpr = textures.propSprites.barrel ?? null;
    const bc = bs.center;
    if (crateSpr) {
      ctx.drawImage(crateSpr, bc.x - 1.1, bc.y - 0.85, 0.86, 0.86);
    }
    if (barrelSpr) {
      ctx.drawImage(barrelSpr, bc.x + 0.32, bc.y - 0.72, 0.72, 0.72);
      ctx.drawImage(barrelSpr, bc.x + 0.48, bc.y + 0.08, 0.68, 0.68);
    }
    // Центральная каменная чаша-жаровня гарнизона
    const bg = ctx.createRadialGradient(bc.x, bc.y + 0.25, 0.05, bc.x, bc.y + 0.25, 1.45);
    bg.addColorStop(0, 'rgba(255, 204, 108, 0.38)');
    bg.addColorStop(1, 'rgba(240, 128, 36, 0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(bc.x, bc.y + 0.25, 1.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#48433d';
    ctx.beginPath();
    ctx.arc(bc.x, bc.y + 0.25, 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffcf6b';
    ctx.beginPath();
    ctx.arc(bc.x, bc.y + 0.25, 0.13, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    tracePoly(ctx, bs.innerPoly);
    ctx.strokeStyle = 'rgba(42, 38, 32, 0.68)';
    ctx.lineWidth = 0.22;
    ctx.stroke();
  }

  ctx.restore();
}

function drawWallCircuit(
  ctx: CanvasRenderingContext2D,
  outline: Polygon,
  thickness: number,
  isPalisade: boolean,
  gates: Gate[],
  watergates: { pos: Vec2; angle?: number; width: number }[],
  textures: TexturePack,
  shadowIntensity: number
): void {
  if (outline.length < 3) return;
  const n = outline.length;

  const gaps: { pos: Vec2; halfW: number; dir?: Vec2 }[] = [
    ...gates.map((g) => ({ pos: g.pos, halfW: g.width * 0.5 })),
    ...watergates.map((wg) => ({
      pos: wg.pos,
      halfW: wg.width * 0.5,
      dir: wg.angle !== undefined ? { x: Math.cos(wg.angle), y: Math.sin(wg.angle) } : undefined,
    })),
  ];

  const segments: [Vec2, Vec2][] = [];
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    const len = dist(a, b);
    if (len < 0.4) continue;
    const dir = norm(sub(b, a));

    const cuts: [number, number][] = [];
    for (const gp of gaps) {
      // Водные ворота режут ТОЛЬКО свою сонаправленную грань стены (0 разрывов на соседнем изломе угла! — v56)
      if (gp.dir && Math.abs(dot(dir, gp.dir)) < 0.85) continue;
      if (pointToSegmentDist(gp.pos, a, b) > thickness * 0.8 + 0.9) continue;
      const proj = (gp.pos.x - a.x) * dir.x + (gp.pos.y - a.y) * dir.y;
      const lo = Math.max(0, proj - gp.halfW);
      const hi = Math.min(len, proj + gp.halfW);
      if (hi > lo) cuts.push([lo, hi]);
    }
    cuts.sort((x, y) => x[0] - y[0]);

    let cur = 0;
    for (const [lo, hi] of cuts) {
      if (lo > cur + 0.25) {
        segments.push([add(a, scale(dir, cur)), add(a, scale(dir, lo))]);
      }
      cur = Math.max(cur, hi);
    }
    if (len > cur + 0.25) {
      segments.push([add(a, scale(dir, cur)), b]);
    }
  }

  // Сшиваем смежные отрезки стены в единые непрерывные цепочки (v36):
  // теперь `ctx.lineJoin = 'round'` работает на КАЖДОМ изломе стены -> НОЛЬ треугольных V-дырочек на углах!
  const wallChains: { pts: Vec2[]; closed: boolean }[] = [];
  for (const [sA, sB] of segments) {
    const last = wallChains[wallChains.length - 1];
    if (last && dist(last.pts[last.pts.length - 1], sA) < 0.08) {
      last.pts.push(sB);
    } else {
      wallChains.push({ pts: [sA, sB], closed: false });
    }
  }
  if (wallChains.length >= 2) {
    const first = wallChains[0];
    const last = wallChains[wallChains.length - 1];
    if (dist(last.pts[last.pts.length - 1], first.pts[0]) < 0.08) {
      last.pts.push(...first.pts.slice(1));
      wallChains.shift();
    }
  }
  if (wallChains.length === 1 && wallChains[0].pts.length >= 4) {
    const pts = wallChains[0].pts;
    if (dist(pts[0], pts[pts.length - 1]) < 0.08) {
      pts.pop();
      wallChains[0].closed = true;
    }
  }

  const strokeWallChains = () => {
    for (const ch of wallChains) {
      if (ch.pts.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(ch.pts[0].x, ch.pts[0].y);
      for (let i = 1; i < ch.pts.length; i++) {
        ctx.lineTo(ch.pts[i].x, ch.pts[i].y);
      }
      if (ch.closed) ctx.closePath();
      ctx.stroke();
    }
  };

  ctx.save();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';

  if (shadowIntensity > 0.02) {
    // Драматичная многослойная длинная тень крепостных стен (как в AtaraxianBear / Silver Compass!)
    for (const [m, al] of [[0.48, 0.22], [1.05, 0.16], [1.65, 0.09]] as [number, number][]) {
      ctx.save();
      ctx.translate(0.68 * m, 0.82 * m);
      ctx.strokeStyle = `rgba(10, 16, 30, ${(al * shadowIntensity).toFixed(3)})`;
      ctx.lineWidth = thickness + 0.26;
      strokeWallChains();
      ctx.restore();
    }
  }

  if (isPalisade) {
    ctx.strokeStyle = 'rgba(72, 54, 34, 0.58)';
    ctx.lineWidth = thickness + 0.55;
    strokeWallChains();

    ctx.strokeStyle = '#754e2c';
    ctx.lineWidth = thickness * 0.72;
    strokeWallChains();

    const logR = Math.max(0.32, thickness * 0.27);
    const step = logR * 1.72;
    for (const [sA, sB] of segments) {
      const len = dist(sA, sB);
      const dir = norm(sub(sB, sA));
      const count = Math.max(1, Math.floor(len / step));
      for (let k = 0; k <= count; k++) {
        const p = add(sA, scale(dir, (k / Math.max(1, count)) * len));
        ctx.fillStyle = '#5a3d22';
        ctx.beginPath();
        ctx.arc(p.x, p.y, logR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#9b7146';
        ctx.beginPath();
        ctx.arc(p.x - 0.05, p.y - 0.05, logR * 0.74, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#c49b6c';
        ctx.beginPath();
        ctx.arc(p.x - 0.07, p.y - 0.07, logR * 0.36, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    // 1. Скально-каменная отсыпка (талус) у основания крепостной стены (как на референсах!)
    if (textures.moatCliff ?? textures.dirt) {
      ctx.save();
      ctx.globalAlpha = 0.62;
      ctx.strokeStyle = textures.moatCliff ?? textures.dirt!;
      ctx.lineWidth = thickness + 1.45;
      strokeWallChains();
      ctx.restore();
    }

    // 2. Мощная каменная кладка-фундамент и широкая боевая галерея из тёсаных плит (`rampartPavers`!)
    ctx.strokeStyle = 'rgba(30, 28, 24, 0.78)';
    ctx.lineWidth = thickness + 0.26;
    strokeWallChains();

    ctx.strokeStyle = textures.fortressWall ?? textures.stoneWall ?? '#7e786e';
    ctx.lineWidth = thickness;
    strokeWallChains();

    // 3. Широкий вымощенный боевой ход с мягким теневым заглублением под парапетами
    ctx.strokeStyle = 'rgba(24, 22, 20, 0.38)';
    ctx.lineWidth = thickness * 0.72;
    strokeWallChains();

    ctx.strokeStyle = textures.rampartPavers ?? textures.bridgeStone ?? '#a8a195';
    ctx.lineWidth = thickness * 0.62;
    strokeWallChains();

    // 4. Рельефные 3D каменные зубцы-мерлоны вдоль парапета с тенями!
    for (const [sA, sB] of segments) {
      const len = dist(sA, sB);
      if (len < 1.2) continue;
      const dir = norm(sub(sB, sA));
      const ang = angleOf(dir);
      const nVec = perp(dir);
      const merlonStep = 1.45;
      const merlonW = 0.76;
      const merlonT = Math.max(0.30, thickness * 0.22);
      const offsetOut = thickness * 0.38;
      // Отступаем от углов и стыков стен, чтобы мерлоны НИКОГДА не налезали друг на друга на поворотах!
      const cornerPad = Math.max(1.15, thickness * 0.72);
      if (len < cornerPad * 2 + 0.4) continue;

      for (let d = cornerPad; d <= len - cornerPad; d += merlonStep) {
        const p = add(sA, scale(dir, d));
        // Наружный и внутренний ряд зубцов (для массивных стен)
        for (const sideSgn of [-1, 1]) {
          const mp = add(p, scale(nVec, sideSgn * offsetOut));
          ctx.save();
          ctx.translate(mp.x, mp.y);
          ctx.rotate(ang);
          ctx.fillStyle = 'rgba(22, 20, 18, 0.32)';
          ctx.fillRect(-merlonW * 0.5 + 0.06, -merlonT * 0.5 + 0.07, merlonW, merlonT);
          ctx.fillStyle = sideSgn < 0 ? '#9c9589' : '#8d867a';
          ctx.strokeStyle = 'rgba(42, 38, 32, 0.55)';
          ctx.lineWidth = 0.05;
          ctx.beginPath();
          ctx.roundRect(-merlonW * 0.5, -merlonT * 0.5, merlonW, merlonT, 0.05);
          ctx.fill();
          ctx.stroke();
          // Солнечная фаска зубца
          ctx.fillStyle = 'rgba(240, 234, 222, 0.22)';
          ctx.fillRect(-merlonW * 0.44, -merlonT * 0.44, merlonW * 0.88, merlonT * 0.32);
          ctx.restore();
        }
      }
    }
  }

  for (const g of gates) {
    const dir = perp(g.normal);
    ctx.save();
    ctx.translate(g.pos.x, g.pos.y);
    ctx.rotate(angleOf(dir));
    ctx.fillStyle = isPalisade ? '#6b4524' : '#736d64';
    ctx.strokeStyle = '#1f1c18';
    ctx.lineWidth = 0.1;
    ctx.fillRect(-g.width * 0.5, -thickness * 0.22, g.width, thickness * 0.44);
    ctx.strokeRect(-g.width * 0.5, -thickness * 0.22, g.width, thickness * 0.44);
    ctx.restore();
  }

  ctx.restore();
}

function drawWatergates(
  ctx: CanvasRenderingContext2D,
  watergates: { pos: Vec2; angle: number; width: number }[]
): void {
  const endpoints: Vec2[] = [];
  for (const wg of watergates) {
    const dir: Vec2 = { x: Math.cos(wg.angle), y: Math.sin(wg.angle) };
    const halfSpan = wg.width * 0.5;
    endpoints.push(add(wg.pos, scale(dir, -halfSpan)), add(wg.pos, scale(dir, halfSpan)));

    ctx.save();
    ctx.translate(wg.pos.x, wg.pos.y);
    ctx.rotate(wg.angle);

    // Небольшой нахлёст (+0.35 кл. с каждой стороны), чтобы решётка входила в каменную стену БЕЗ щелей (v56)!
    const drawW = wg.width + 0.7;
    ctx.fillStyle = '#7c766d';
    ctx.strokeStyle = 'rgba(36, 32, 26, 0.65)';
    ctx.lineWidth = 0.13;
    ctx.fillRect(-drawW * 0.5, -0.82, drawW, 1.64);
    ctx.strokeRect(-drawW * 0.5, -0.82, drawW, 1.64);

    // Решётка-герса водных ворот
    ctx.strokeStyle = '#262a30';
    ctx.lineWidth = 0.12;
    for (let x = -wg.width * 0.44; x <= wg.width * 0.44; x += 0.72) {
      ctx.beginPath();
      ctx.moveTo(x, -0.8);
      ctx.lineTo(x, 0.8);
      ctx.stroke();
    }

    // Каменные устои-быки по обоим краям водных ворот (маскируют стык со стеной!)
    ctx.fillStyle = '#9d978c';
    ctx.strokeStyle = 'rgba(36, 32, 26, 0.65)';
    ctx.lineWidth = 0.13;
    for (const sx of [-halfSpan - 0.15, halfSpan + 0.15]) {
      ctx.fillRect(sx - 0.48, -1.08, 0.96, 2.16);
      ctx.strokeRect(sx - 0.48, -1.08, 0.96, 2.16);
    }
    ctx.restore();
  }

  // Если двое водных ворот встречаются на угловом изломе стены в воде — ставим связующий каменный бык-опору!
  for (let i = 0; i < endpoints.length; i++) {
    for (let j = i + 1; j < endpoints.length; j++) {
      const d = dist(endpoints[i], endpoints[j]);
      if (d > 0.05 && d < 2.6) {
        const c = { x: (endpoints[i].x + endpoints[j].x) * 0.5, y: (endpoints[i].y + endpoints[j].y) * 0.5 };
        ctx.save();
        ctx.fillStyle = '#9d978c';
        ctx.strokeStyle = 'rgba(36, 32, 26, 0.65)';
        ctx.lineWidth = 0.14;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 1.35, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#b6b0a4';
        ctx.beginPath();
        ctx.arc(c.x, c.y, 0.85, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }
}

function drawOuterDefense(
  ctx: CanvasRenderingContext2D,
  od: OuterDefenseData,
  city: CityData,
  textures: TexturePack,
  shadowIntensity: number
): void {
  for (const rav of od.ravelins) {
    drawBastion(ctx, rav, textures, shadowIntensity);
  }
  if (od.palisadeOutline.length >= 3) {
    const isStone = od.type === 'outer_stone';
    const sea = city.sea;
    const river = city.river;
    const quaySafe =
      sea && sea.quayPoly.length >= 3 ? offsetPoly(sea.quayPoly, -3.0) : [];

    // Запрещаем только море/портовую плиту и дорожные проёмы ворот!
    // Реку внешняя стена/частокол перекрывает сплошь (с водной решёткой поверх воды — 0 огрызков на островках!)
    // Вычисляем линию стыка внешней стены с портовыми крыльями, чтобы убрать «висячие огрызки» в траве!
    let harborCutS = Infinity;
    let seaOutDirOD: Vec2 = { x: 0, y: 1 };
    if (sea && od.harborSeaWings && od.harborSeaWings.length > 0) {
      seaOutDirOD =
        sea.side === 'south'
          ? { x: 0, y: 1 }
          : sea.side === 'north'
            ? { x: 0, y: -1 }
            : sea.side === 'east'
              ? { x: 1, y: 0 }
              : { x: -1, y: 0 };
      let minJoinS = Infinity;
      for (const wing of od.harborSeaWings) {
        if (wing.length > 0) {
          const js = wing[0].x * seaOutDirOD.x + wing[0].y * seaOutDirOD.y;
          if (js < minJoinS) minJoinS = js;
        }
      }
      if (minJoinS < Infinity) harborCutS = minJoinS + 0.15;
    }

    const isForbidden = (pt: Vec2): boolean => {
      if (sea) {
        if (pointInPoly(pt, sea.waterPoly) || pointInPoly(pt, sea.beachPoly)) return true;
        if (quaySafe.length >= 3 && pointInPoly(pt, quaySafe)) return true;
        if (harborCutS < Infinity) {
          const ps = pt.x * seaOutDirOD.x + pt.y * seaOutDirOD.y;
          if (ps > harborCutS) return true;
        }
      }
      // Внешняя стена НИКОГДА не режет приграничные форты и цитадели!
      for (const cit of city.citadels) {
        if (cit.outerPoly.length >= 3 && pointInPoly(pt, cit.outerPoly)) return true;
      }
      for (const gg of od.gateGaps) {
        if (dist(pt, gg.pos) <= gg.width * 0.5) return true;
      }
      const allBr = [...city.moatBridges, ...city.riverBridges, ...(city.portBridges ?? [])];
      for (const br of allBr) {
        if (pointInPoly(pt, br.polygon)) return true;
      }
      return false;
    };

    const isInRiverWater = (pt: Vec2): boolean => {
      if (!river) return false;
      if (river.islandPolys.some((isl) => pointInPoly(pt, isl))) return false;
      return river.waterPolys.some((wp) => pointInPoly(pt, wp));
    };

    const outline = od.palisadeOutline;
    const n = outline.length;
    const solidRuns: [Vec2, Vec2][] = [];
    const riverBridgeRuns: [Vec2, Vec2][] = [];

    for (let i = 0; i < n; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % n];
      const len = dist(a, b);
      const steps = Math.max(4, Math.ceil(len / 0.6));

      let runStart: Vec2 | null = null;
      let runIsWet = false;
      let prevPt = a;

      const flushRun = (endPt: Vec2) => {
        if (runStart && dist(runStart, endPt) > 0.5) {
          if (runIsWet) riverBridgeRuns.push([runStart, endPt]);
          else solidRuns.push([runStart, endPt]);
        }
        runStart = null;
      };

      for (let s = 0; s <= steps; s++) {
        const pt = lerp(a, b, s / steps);
        if (isForbidden(pt)) {
          flushRun(prevPt);
        } else {
          const wet = isInRiverWater(pt);
          if (!runStart) {
            runStart = pt;
            runIsWet = wet;
          } else if (wet !== runIsWet) {
            flushRun(pt);
            runStart = pt;
            runIsWet = wet;
          }
        }
        prevPt = pt;
      }
      flushRun(b);
    }

    const thickness = isStone ? 1.85 : 1.15;
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    // 1. Тень внешней стены
    if (shadowIntensity > 0.02) {
      ctx.save();
      ctx.translate(0.35, 0.44);
      ctx.strokeStyle = `rgba(12, 14, 18, ${(0.36 * shadowIntensity).toFixed(3)})`;
      ctx.lineWidth = thickness + 0.22;
      for (const [sA, sB] of [...solidRuns, ...riverBridgeRuns]) {
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (!isStone) {
      // Деревянный внешний частокол (и сплошные брёвна-боны поверх реки!)
      ctx.strokeStyle = 'rgba(72, 54, 34, 0.56)';
      ctx.lineWidth = thickness + 0.5;
      for (const [sA, sB] of solidRuns) {
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
      }

      ctx.strokeStyle = '#754e2c';
      ctx.lineWidth = thickness * 0.72;
      for (const [sA, sB] of [...solidRuns, ...riverBridgeRuns]) {
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
      }

      const logR = 0.34;
      const step = logR * 1.72;
      ctx.fillStyle = '#9a683a';
      ctx.strokeStyle = '#261608';
      ctx.lineWidth = 0.08;
      for (const [sA, sB] of [...solidRuns, ...riverBridgeRuns]) {
        const len = dist(sA, sB);
        const dir = norm(sub(sB, sA));
        const count = Math.max(1, Math.floor(len / step));
        for (let k = 0; k <= count; k++) {
          const p = add(sA, scale(dir, (k / Math.max(1, count)) * len));
          ctx.beginPath();
          ctx.arc(p.x, p.y, logR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    } else {
      // ВНЕШНЯЯ КАМЕННАЯ СТЕНА — 1-в-1 в дизайне основной и внутренней каменных стен!
      // (тёмный контур + каменная кладка + светлый верхний боевой ход + поперечные зубцы-мерлоны!)
      ctx.strokeStyle = 'rgba(36, 32, 26, 0.65)';
      ctx.lineWidth = thickness + 0.26;
      for (const [sA, sB] of solidRuns) {
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
      }

      ctx.strokeStyle = textures.fortressWall ?? textures.stoneWall ?? '#969084';
      ctx.lineWidth = thickness;
      for (const [sA, sB] of solidRuns) {
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
      }

      ctx.strokeStyle = textures.floors.stone_tile ?? '#b4aea2';
      ctx.lineWidth = thickness * 0.54;
      for (const [sA, sB] of solidRuns) {
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(34, 30, 26, 0.42)';
      ctx.lineWidth = 0.1;
      for (const [sA, sB] of solidRuns) {
        const len = dist(sA, sB);
        const dir = norm(sub(sB, sA));
        const nVec = perp(dir);
        for (let d = 1.0; d < len - 0.5; d += 1.45) {
          const p = add(sA, scale(dir, d));
          const p1 = add(p, scale(nVec, -thickness * 0.48));
          const p2 = add(p, scale(nVec, thickness * 0.48));
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }
      }

      // Каменные водные ворота с железной решёткой-герсой на участках поверх реки!
      for (const [rA, rB] of riverBridgeRuns) {
        const len = dist(rA, rB);
        const midPt = lerp(rA, rB, 0.5);
        const ang = angleOf(sub(rB, rA));
        drawWatergates(ctx, [{ pos: midPt, angle: ang, width: len + 0.5 }]);
      }
    }
    ctx.restore();

    // Защитные крылья внешней стены, огибающие порт и выходящие в море (v57)!
    if (od.harborSeaWings && od.harborSeaWings.length > 0) {
      const wThick = isStone ? 2.05 : 1.35;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const traceWings = () => {
        for (const wing of od.harborSeaWings ?? []) {
          if (wing.length < 2) continue;
          ctx.beginPath();
          ctx.moveTo(wing[0].x, wing[0].y);
          for (let i = 1; i < wing.length; i++) ctx.lineTo(wing[i].x, wing[i].y);
          ctx.stroke();
        }
      };

      if (shadowIntensity > 0.02) {
        ctx.save();
        ctx.translate(0.4, 0.5);
        ctx.strokeStyle = `rgba(8, 18, 28, ${(0.42 * shadowIntensity).toFixed(3)})`;
        ctx.lineWidth = wThick + 0.35;
        traceWings();
        ctx.restore();
      }

      if (isStone) {
        ctx.strokeStyle = 'rgba(32, 28, 24, 0.72)';
        ctx.lineWidth = wThick + 0.26;
        traceWings();
        ctx.strokeStyle = textures.fortressWall ?? textures.stoneWall ?? '#8e887d';
        ctx.lineWidth = wThick;
        traceWings();
        ctx.strokeStyle = textures.rampartPavers ?? textures.bridgeStone ?? '#b8b1a4';
        ctx.lineWidth = wThick * 0.60;
        traceWings();

        // 3D каменные зубцы-мерлоны вдоль защитных крыльев порта (в едином стиле с крепостными стенами!)
        for (const wing of od.harborSeaWings ?? []) {
          for (let i = 0; i < wing.length - 1; i++) {
            const sA = wing[i];
            const sB = wing[i + 1];
            const len = dist(sA, sB);
            if (len < 2.2) continue;
            const dir = norm(sub(sB, sA));
            const ang = angleOf(dir);
            const nVec = perp(dir);
            for (let d = 1.4; d <= len - 1.4; d += 1.45) {
              const p = add(sA, scale(dir, d));
              for (const sideSgn of [-1, 1]) {
                const mp = add(p, scale(nVec, sideSgn * wThick * 0.38));
                ctx.save();
                ctx.translate(mp.x, mp.y);
                ctx.rotate(ang);
                ctx.fillStyle = '#a49d90';
                ctx.strokeStyle = 'rgba(38, 34, 28, 0.62)';
                ctx.lineWidth = 0.05;
                ctx.beginPath();
                ctx.roundRect(-0.36, -0.22, 0.72, 0.44, 0.04);
                ctx.fill();
                ctx.stroke();
                ctx.restore();
              }
            }
          }
        }
      } else {
        // Деревянный частокол к порту — 1-в-1 в едином стиле с основным частоколом (бревенчатый ряд + деревянный помост!)
        ctx.strokeStyle = 'rgba(46, 32, 18, 0.56)';
        ctx.lineWidth = wThick + 0.24;
        traceWings();
        ctx.strokeStyle = textures.dockWood ?? '#7a5634';
        ctx.lineWidth = wThick * 0.88;
        traceWings();

        const logR = 0.34;
        const step = logR * 1.65;
        for (const wing of od.harborSeaWings ?? []) {
          for (let i = 0; i < wing.length - 1; i++) {
            const sA = wing[i];
            const sB = wing[i + 1];
            const len = dist(sA, sB);
            if (len < 0.2) continue;
            const dir = norm(sub(sB, sA));
            const count = Math.max(1, Math.floor(len / step));
            for (let k = 0; k <= count; k++) {
              const p = add(sA, scale(dir, (k / Math.max(1, count)) * len));
              ctx.fillStyle = '#5c3f24';
              ctx.beginPath();
              ctx.arc(p.x, p.y, logR, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = '#9c7248';
              ctx.beginPath();
              ctx.arc(p.x - 0.05, p.y - 0.05, logR * 0.72, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = '#c49b6c';
              ctx.beginPath();
              ctx.arc(p.x - 0.07, p.y - 0.07, logR * 0.36, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
      ctx.restore();

      for (const st of od.harborSeaTowers ?? []) {
        drawTower(ctx, st, !isStone, shadowIntensity, textures);
      }
    }

    const towersAreWood = isStone ? false : od.towerShape === 'wood';
    for (const wt of od.watchtowers) {
      drawTower(ctx, wt, towersAreWood, shadowIntensity, textures);
    }
  }
}

function drawInnerWall(
  ctx: CanvasRenderingContext2D,
  iw: InnerWallData,
  textures: TexturePack,
  shadowIntensity: number,
  city: CityData
): void {
  const isPal = iw.wallType === 'palisade';
  const iwBridgeGaps = [...city.riverBridges, ...city.moatBridges].map((br) => ({
    pos: br.center,
    width: Math.max(br.width + 1.8, 3.8),
  }));
  drawWallCircuit(ctx, iw.outline, iw.thickness, isPal, iw.gates, iwBridgeGaps, textures, shadowIntensity);
  for (const bs of iw.bastions) {
    drawBastion(ctx, bs, textures, shadowIntensity);
  }
  for (const t of iw.towers) {
    drawTower(ctx, t, isPal, shadowIntensity, textures);
  }
}

export function renderCityWalls(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack
): void {
  const { wallType, hasWalls, wallThickness, shadowIntensity } = city.config;

  if (city.outerDefense) {
    drawOuterDefense(ctx, city.outerDefense, city, textures, shadowIntensity);
  }

  if (hasWalls && wallType !== 'none' && city.wallOutline.length >= 3) {
    const isPal = wallType === 'palisade';
    const wgs = city.river?.watergates ?? [];
    drawWallCircuit(
      ctx,
      city.wallOutline,
      wallThickness,
      isPal,
      city.gates,
      wgs,
      textures,
      shadowIntensity
    );
    if (wgs.length > 0) drawWatergates(ctx, wgs);
    for (const bs of city.bastions) {
      drawBastion(ctx, bs, textures, shadowIntensity);
    }
    for (const t of city.towers) {
      drawTower(ctx, t, isPal, shadowIntensity, textures);
    }
  }

  if (city.innerWall) {
    drawInnerWall(ctx, city.innerWall, textures, shadowIntensity, city);
  }

  for (const cit of city.citadels) {
    if (cit.hasWalls !== false && cit.wallOutline.length >= 3) {
      const citWallT =
        cit.era === 'romanesque'
          ? 2.0
          : cit.era === 'gothic'
            ? 1.55
            : cit.isPrimary
              ? 1.7
              : 1.4;
      drawWallCircuit(
        ctx,
        cit.wallOutline,
        citWallT,
        false,
        [cit.gate],
        [],
        textures,
        shadowIntensity
      );
    }
    // Башни (и на крепостных стенах, и угловые башенки-турели у замков БЕЗ стен!)
    for (const t of cit.towers) {
      drawTower(ctx, t, false, shadowIntensity, textures);
    }
  }

  // Большой Маяк в v32 стал полноценным входимым знаковым зданием (`isLighthouse`)
  // и рисуется в `render/buildings.ts` (в режиме интерьеров — залы и винтовая лестница, в режиме крыш — фонарь и луч!).
  void drawGrandLighthouse;
}

/**
 * УНИКАЛЬНЫЙ БОЛЬШОЙ МАЯК ГАВАНИ (v31):
 * - Восьмиугольный массивный каменный фундамент-бастион;
 * - Высокая белёная башня с багрово-красной морской полосой;
 * - Железная круговая смотровая галерея с перилами;
 * - Стеклянный фонарный купол с ярким золотым огнём и мягким лучом света в открытое море!
 */
function drawGrandLighthouse(
  ctx: CanvasRenderingContext2D,
  beacon: Tower,
  seaSide: CityData['config']['seaSide'],
  shadowIntensity: number
): void {
  const { x, y } = beacon.center;
  const r = beacon.radius;
  const beamAngle =
    seaSide === 'south'
      ? Math.PI * 0.5
      : seaSide === 'north'
        ? -Math.PI * 0.5
        : seaSide === 'east'
          ? 0
          : Math.PI;

  ctx.save();
  ctx.translate(x, y);

  // 1. Мягкий светящийся луч Маяка, уходящий далеко в открытое море
  ctx.save();
  ctx.rotate(beamAngle + 0.18);
  const beamLen = r * 5.8;
  const beamGrad = ctx.createRadialGradient(0, 0, r * 0.3, 0, 0, beamLen);
  beamGrad.addColorStop(0.0, 'rgba(255, 240, 168, 0.42)');
  beamGrad.addColorStop(0.45, 'rgba(255, 224, 128, 0.18)');
  beamGrad.addColorStop(1.0, 'rgba(255, 214, 108, 0.0)');
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, beamLen, -0.34, 0.34);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 2. Глубокая тень башни Маяка на воду и каменный мол
  if (shadowIntensity > 0.02) {
    ctx.fillStyle = `rgba(8, 16, 26, ${(0.52 * shadowIntensity).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(0.95, 1.15, r * 1.24, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Восьмиугольный массивный каменный фундамент-цоколь
  const octR = r * 1.24;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const px = Math.cos(a) * octR;
    const py = Math.sin(a) * octR;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#9c968b';
  ctx.fill();
  ctx.strokeStyle = 'rgba(36, 32, 26, 0.65)';
  ctx.lineWidth = 0.2;
  ctx.stroke();

  // 4. Внешняя белёная каменная башня Маяка
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.94, 0, Math.PI * 2);
  ctx.fillStyle = '#e6dfd0';
  ctx.fill();
  ctx.strokeStyle = '#26231e';
  ctx.lineWidth = 0.16;
  ctx.stroke();

  // 5. Контрастное бордово-красное морское кольцо
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.74, 0, Math.PI * 2);
  ctx.fillStyle = '#9e342d';
  ctx.fill();
  ctx.strokeStyle = '#2e1614';
  ctx.lineWidth = 0.12;
  ctx.stroke();

  // 6. Круговая кованая смотровая галерея (тёмное железо + радиальные стойки)
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.56, 0, Math.PI * 2);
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
    ctx.moveTo(Math.cos(a) * r * 0.34, Math.sin(a) * r * 0.34);
    ctx.lineTo(Math.cos(a) * r * 0.56, Math.sin(a) * r * 0.56);
    ctx.stroke();
  }

  // 7. Стеклянная фонарная камера с сияющим золотым огнём маяка!
  const glowGrad = ctx.createRadialGradient(0, 0, 0.08, 0, 0, r * 0.44);
  glowGrad.addColorStop(0.0, '#fffce0');
  glowGrad.addColorStop(0.45, '#ffd454');
  glowGrad.addColorStop(0.85, '#e88b22');
  glowGrad.addColorStop(1.0, '#784118');
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.36, 0, Math.PI * 2);
  ctx.fillStyle = glowGrad;
  ctx.fill();
  ctx.strokeStyle = '#241e18';
  ctx.lineWidth = 0.1;
  ctx.stroke();

  // Медный шпиль-навершие в самом центре фонаря
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.1, 0, Math.PI * 2);
  ctx.fillStyle = '#384c46';
  ctx.fill();

  ctx.restore();
}

