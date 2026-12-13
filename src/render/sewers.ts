import { pointInPoly, polyBounds } from '../core/poly';
import { dist } from '../core/vec';
import type { CityData, SecretLocation, SewerChamber, SewerNode, Vec2 } from '../types';
import { drawProp } from './buildings';
import { tracePoly } from './terrain';
import { createTexturePack, type TexturePack } from './textures';

export interface UndergroundRenderOptions {
  showSurfaceGhost: boolean;
  showGrid: boolean;
  showLabels: boolean;
  showLighting: boolean;
  selectedChamberId?: string | null;
  selectedNodeId?: string | null;
}

export interface UndergroundHitResult {
  chamber: SewerChamber | null;
  secret: SecretLocation | null;
  node: SewerNode | null;
}

/** Определяет клик по любому подземному залу, скрытой локации, люку или решётке сброса! */
export function hitTestUnderground(worldPt: Vec2, city: CityData): UndergroundHitResult {
  const sw = city.sewers;
  if (!sw) return { chamber: null, secret: null, node: null };

  // 1. Сначала проверяем люки / решётки / потайные ходы (компактные точки)
  for (const nd of sw.nodes) {
    if (dist(worldPt, nd.pos) <= Math.max(1.25, nd.radius + 0.45)) {
      const ch = sw.chambers.find((c) => pointInPoly(worldPt, c.polygon)) ?? null;
      const sec = ch?.secretId
        ? sw.secretLocations.find((s) => s.id === ch.secretId) ?? null
        : sw.secretLocations.find((s) => dist(s.pos, nd.pos) < 3.0) ?? null;
      return { chamber: ch, secret: sec, node: nd };
    }
  }

  // 2. Затем проверяем просторные подземные залы (Чёрный рынок, Синдикат, Причал, Культ, Цистерна и др.)
  for (let i = sw.chambers.length - 1; i >= 0; i--) {
    const ch = sw.chambers[i];
    if (pointInPoly(worldPt, ch.polygon)) {
      const sec = ch.secretId
        ? sw.secretLocations.find((s) => s.id === ch.secretId) ?? null
        : null;
      return { chamber: ch, secret: sec, node: null };
    }
  }

  return { chamber: null, secret: null, node: null };
}

function colLetter(idx: number): string {
  let n = idx;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Полноценный тактический VTT-рендер ПОДЗЕМНОЙ КАРТЫ КАНАЛИЗАЦИИ (v77 — стиль Eldritch Arcanum / Hand-Inked):
 * - Глубокая тёмно-сланцевая подземная порода;
 * - Сырые зеленовато-серые каменные мостки (`sewerWalkway`) с чёткой тёмной обводкой кладки;
 * - Мутная изумрудно-бирюзовая вода с каустикой (`sewerWater`) и белой пеной вдоль каменных бортов;
 * - Каменные арки и грубые деревянные дощатые переправы (`plank`), стеновые сливные трубы со всплесками;
 * - Тёплые световые пятна-решётки от верхних уличных люков + факелы в просторных залах!
 */
export function renderUndergroundBattlemap(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack,
  opts: UndergroundRenderOptions
): void {
  const sw = city.sewers;
  if (!sw) return;
  const { gridWidth: W, gridHeight: H } = city.config;
  const biome = textures.biome;

  ctx.save();

  // 1. Глубокая тёмная подземная порода
  ctx.fillStyle = '#111618';
  ctx.fillRect(0, 0, W, H);
  if (textures.moatCliff) {
    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = textures.moatCliff;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  // 2. Едва заметный «призрак» города сверху (стены, река, очертания домов для точной привязки люков!)
  if (opts.showSurfaceGhost) {
    ctx.save();
    ctx.fillStyle = 'rgba(26, 62, 74, 0.24)';
    for (const pwh of city.unifiedWater) {
      ctx.beginPath();
      tracePoly(ctx, pwh.outer);
      ctx.fill();
    }
    if (city.wallOutline.length >= 3) {
      tracePoly(ctx, city.wallOutline);
      ctx.strokeStyle = 'rgba(136, 156, 178, 0.18)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(110, 130, 152, 0.05)';
    ctx.strokeStyle = 'rgba(132, 152, 174, 0.13)';
    ctx.lineWidth = 0.12;
    for (const b of city.buildings) {
      if (b.footprint.length < 3) continue;
      tracePoly(ctx, b.footprint);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3. СВОДЧАТЫЕ КАМЕННЫЕ КОЛЛЕКТОРЫ В СТИЛЕ ELDRITCH ARCANUM!
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const mainTunnels = sw.tunnels.filter((t) => t.kind !== 'secret_passage');
  const secretTunnels = sw.tunnels.filter((t) => t.kind === 'secret_passage');

  const traceTunnel = (pts: { x: number; y: number }[]) => {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  };

  // 3a. Внешние массивные каменные стены туннелей с чёткой тёмной обводкой (hand-inked!)
  for (const t of mainTunnels) {
    if (t.points.length < 2) continue;
    ctx.strokeStyle = '#080b0d';
    ctx.lineWidth = t.width + 1.85;
    traceTunnel(t.points);
    ctx.strokeStyle = textures.fortressWall ?? '#555d59';
    ctx.lineWidth = t.width + 1.25;
    traceTunnel(t.points);
  }
  for (const st of secretTunnels) {
    if (st.points.length < 2) continue;
    ctx.strokeStyle = '#080b0d';
    ctx.lineWidth = st.width + 1.25;
    traceTunnel(st.points);
    ctx.strokeStyle = textures.houseStoneWall ?? '#525654';
    ctx.lineWidth = st.width + 0.78;
    traceTunnel(st.points);
  }

  // 3b. Сырые каменные боковые дорожки-мостки (`sewerWalkway` — плитка с мхом!)
  for (const t of mainTunnels) {
    if (t.points.length < 2) continue;
    ctx.strokeStyle = '#14191b';
    ctx.lineWidth = t.width + 0.24;
    traceTunnel(t.points);
    ctx.strokeStyle = textures.sewerWalkway ?? textures.floors.stone_tile ?? '#7d8680';
    ctx.lineWidth = t.width;
    traceTunnel(t.points);
  }
  for (const st of secretTunnels) {
    if (st.points.length < 2) continue;
    ctx.strokeStyle = textures.sewerWalkway ?? textures.floors.stone_tile ?? '#707472';
    ctx.lineWidth = st.width;
    traceTunnel(st.points);
    // Лёгкий аметистовый пунктир внутри потайных ходов, чтобы мастер видел их сразу
    ctx.strokeStyle = 'rgba(186, 128, 255, 0.34)';
    ctx.lineWidth = 0.24;
    ctx.setLineDash([0.9, 0.8]);
    traceTunnel(st.points);
    ctx.setLineDash([]);
  }

  // 3c. Углублённый сточный канал: тёмный каменный бортик -> белая пена кромки -> изумрудная вода (`sewerWater`)!
  for (const t of mainTunnels) {
    if (t.points.length < 2) continue;
    // Глубокая тень ступени канала
    ctx.strokeStyle = '#121c1c';
    ctx.lineWidth = t.width * 0.56;
    traceTunnel(t.points);
    // Белая полоска пены и влажного ила у самой кромки каменного борта (фишка референсов!)
    ctx.strokeStyle = 'rgba(202, 228, 222, 0.38)';
    ctx.lineWidth = t.width * 0.48;
    traceTunnel(t.points);
    // Живая изумрудно-бирюзовая вода с каустикой (`sewer_water.webp`)!
    ctx.strokeStyle = textures.sewerWater ?? '#326b62';
    ctx.lineWidth = t.width * 0.42;
    traceTunnel(t.points);
  }

  // 3d. Стеновые чугунные сливные трубы со всплесками пены в канал (как в Eldritch Arcanum!)
  for (const pp of sw.pipes ?? []) {
    ctx.save();
    ctx.translate(pp.pos.x, pp.pos.y);
    ctx.rotate(pp.angle);
    // Всплеск пены в воде перед трубой
    ctx.strokeStyle = 'rgba(220, 244, 238, 0.58)';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    ctx.arc(0.45, 0, 0.38, -1.1, 1.1);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0.62, 0, 0.56, -0.85, 0.85);
    ctx.stroke();
    // Чугунный цилиндр трубы с фланцем-кольцом
    ctx.fillStyle = '#384046';
    ctx.strokeStyle = '#14181b';
    ctx.lineWidth = 0.07;
    ctx.beginPath();
    ctx.roundRect(-0.52, -pp.width * 0.5, 0.82, pp.width, 0.08);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#58626a';
    ctx.fillRect(-0.22, -pp.width * 0.58, 0.16, pp.width * 1.16);
    ctx.strokeRect(-0.22, -pp.width * 0.58, 0.16, pp.width * 1.16);
    ctx.restore();
  }

  // 3e. Мостики через сточный канал: каменные арки И сколоченные деревянные доски (как на референсах!)
  for (const br of sw.bridges) {
    ctx.save();
    ctx.translate(br.pos.x, br.pos.y);
    ctx.rotate(br.angle + Math.PI * 0.5);
    // Тень мостика на воду
    ctx.fillStyle = 'rgba(8, 16, 18, 0.52)';
    ctx.fillRect(-br.length * 0.5 + 0.12, -br.width * 0.5 + 0.14, br.length, br.width);

    if (br.kind === 'plank') {
      // Деревянные перекидные доски с неровными торцами и перекладинами
      ctx.fillStyle = textures.dockWood ?? '#7a5838';
      ctx.fillRect(-br.length * 0.5, -br.width * 0.5, br.length, br.width);
      ctx.strokeStyle = '#24180c';
      ctx.lineWidth = 0.07;
      ctx.strokeRect(-br.length * 0.5, -br.width * 0.5, br.length, br.width);
      // Доски поперёк
      ctx.strokeStyle = 'rgba(34, 22, 12, 0.55)';
      ctx.lineWidth = 0.05;
      for (let x = -br.length * 0.5 + 0.34; x < br.length * 0.5 - 0.15; x += 0.34) {
        ctx.beginPath();
        ctx.moveTo(x, -br.width * 0.5);
        ctx.lineTo(x, br.width * 0.5);
        ctx.stroke();
      }
    } else {
      // Каменный сводчатый мостик с парапетами
      ctx.fillStyle = textures.sewerWalkway ?? '#8e9690';
      ctx.fillRect(-br.length * 0.5, -br.width * 0.5, br.length, br.width);
      ctx.strokeStyle = '#181e20';
      ctx.lineWidth = 0.08;
      ctx.strokeRect(-br.length * 0.5, -br.width * 0.5, br.length, br.width);
      ctx.fillStyle = '#5e6662';
      ctx.fillRect(-br.length * 0.5, -br.width * 0.5, br.length, 0.22);
      ctx.fillRect(-br.length * 0.5, br.width * 0.5 - 0.22, br.length, 0.22);
    }
    ctx.restore();
  }
  ctx.restore();

  // 4. ОГРОМНЫЕ ПРОХОДИМЫЕ ПОДЗЕМНЫЕ ЗАЛЫ (Чёрный рынок, Синдикат, Причал контрабандистов, Культ, Цистерны!)
  const colSpr = textures.propSprites.column ?? null;
  const boatSpr = textures.shipSprites.boat ?? null;

  for (const ch of sw.chambers) {
    renderChamberInterior(ctx, ch, textures, biome, colSpr, boatSpr, opts.selectedChamberId === ch.id);
  }

  // 5. Узлы канализации: люки-лестницы (со световым узором решётки сверху!), решётки сброса и потайные лазы!
  for (const nd of sw.nodes) {
    const isSel = opts.selectedNodeId === nd.id;
    ctx.save();
    if (nd.kind === 'manhole') {
      // Тёплый световой кружок от решётки уличного люка сверху (фишка Eldritch Arcanum!)
      const lg = ctx.createRadialGradient(nd.pos.x, nd.pos.y, 0.1, nd.pos.x, nd.pos.y, 1.85);
      lg.addColorStop(0, 'rgba(246, 232, 164, 0.36)');
      lg.addColorStop(0.55, 'rgba(218, 206, 146, 0.12)');
      lg.addColorStop(1, 'rgba(200, 196, 140, 0)');
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.arc(nd.pos.x, nd.pos.y, 1.85, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#242a2e';
      ctx.strokeStyle = isSel ? '#ffe680' : '#8ed6c0';
      ctx.lineWidth = isSel ? 0.16 : 0.1;
      ctx.beginPath();
      ctx.arc(nd.pos.x, nd.pos.y, 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Ступеньки железной лестницы на поверхность
      ctx.strokeStyle = '#dbe4ec';
      ctx.lineWidth = 0.08;
      for (const dy of [-0.3, 0, 0.3]) {
        ctx.beginPath();
        ctx.moveTo(nd.pos.x - 0.3, nd.pos.y + dy);
        ctx.lineTo(nd.pos.x + 0.3, nd.pos.y + dy);
        ctx.stroke();
      }
    } else if (nd.kind === 'outfall') {
      // Массивная железная решётка сброса в реку/море
      ctx.fillStyle = '#1b2226';
      ctx.strokeStyle = isSel ? '#ffe680' : '#94b8c2';
      ctx.lineWidth = isSel ? 0.18 : 0.13;
      ctx.beginPath();
      ctx.arc(nd.pos.x, nd.pos.y, 0.98, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#cedee4';
      ctx.lineWidth = 0.09;
      for (const d of [-0.45, 0, 0.45]) {
        ctx.beginPath();
        ctx.moveTo(nd.pos.x + d, nd.pos.y - 0.68);
        ctx.lineTo(nd.pos.x + d, nd.pos.y + 0.68);
        ctx.moveTo(nd.pos.x - 0.68, nd.pos.y + d);
        ctx.lineTo(nd.pos.x + 0.68, nd.pos.y + d);
        ctx.stroke();
      }
    } else if (nd.kind === 'secret_hatch') {
      ctx.fillStyle = '#4e2476';
      ctx.strokeStyle = isSel ? '#ffe680' : '#e6b8ff';
      ctx.lineWidth = isSel ? 0.16 : 0.1;
      ctx.beginPath();
      ctx.roundRect(nd.pos.x - 0.5, nd.pos.y - 0.5, 1.0, 1.0, 0.14);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // 6. АТМОСФЕРНЫЙ СВЕТ ФАКЕЛОВ И АРКАННЫХ ПЕЧАТЕЙ В ПОДЗЕМЕЛЬЕ
  if (opts.showLighting) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (const ch of sw.chambers) {
      for (const tp of ch.torches) {
        const r = 4.6;
        const g = ctx.createRadialGradient(tp.x, tp.y, 0.08, tp.x, tp.y, r);
        g.addColorStop(0, 'rgba(255, 206, 112, 0.52)');
        g.addColorStop(0.45, 'rgba(242, 146, 52, 0.20)');
        g.addColorStop(1, 'rgba(220, 100, 24, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (ch.kind === 'cult_sanctum') {
        const pg = ctx.createRadialGradient(ch.center.x, ch.center.y, 0.2, ch.center.x, ch.center.y, 6.4);
        pg.addColorStop(0, 'rgba(224, 134, 255, 0.54)');
        pg.addColorStop(0.5, 'rgba(148, 56, 238, 0.22)');
        pg.addColorStop(1, 'rgba(110, 28, 200, 0)');
        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.arc(ch.center.x, ch.center.y, 6.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 7. Тактическая сетка 5×5 фт
  if (opts.showGrid) {
    ctx.save();
    ctx.strokeStyle = 'rgba(210, 232, 242, 0.10)';
    ctx.lineWidth = 0.04;
    ctx.beginPath();
    for (let x = 0; x <= W; x++) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    for (let y = 0; y <= H; y++) {
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();

    ctx.fillStyle = 'rgba(180, 202, 224, 0.45)';
    ctx.font = '600 0.7px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let x = 0; x < W; x += 5) {
      ctx.fillText(colLetter(x), x + 0.5, 0.85);
    }
    for (let y = 1; y < H; y += 5) {
      ctx.fillText(String(y), 0.9, y + 0.5);
    }
    ctx.restore();
  }

  // 8. Подписи подземных залов
  if (opts.showLabels) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const ch of sw.chambers) {
      const bb = polyBounds(ch.polygon);
      const label = `[${ch.code}] ${ch.title}`;
      ctx.font = '700 0.92px Inter, sans-serif';
      const tw = ctx.measureText(label).width + 1.1;
      const ly = bb.minY - 0.95;

      ctx.fillStyle = 'rgba(12, 16, 22, 0.90)';
      ctx.beginPath();
      ctx.roundRect(ch.center.x - tw * 0.5, ly - 0.68, tw, 1.36, 0.3);
      ctx.fill();
      ctx.strokeStyle = opts.selectedChamberId === ch.id ? '#ffe680' : 'rgba(136, 206, 184, 0.65)';
      ctx.lineWidth = 0.09;
      ctx.stroke();

      ctx.fillStyle = '#f2faf6';
      ctx.fillText(label, ch.center.x, ly + 0.04);
    }
    ctx.restore();
  }

  ctx.restore();
}

function renderChamberInterior(
  ctx: CanvasRenderingContext2D,
  ch: SewerChamber,
  textures: TexturePack,
  biome: TexturePack['biome'],
  colSpr: HTMLImageElement | null,
  boatSpr: HTMLImageElement | null,
  isSelected: boolean
): void {
  if (ch.polygon.length < 3) return;
  ctx.save();

  tracePoly(ctx, ch.polygon);
  ctx.strokeStyle = '#070a0c';
  ctx.lineWidth = 1.65;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.strokeStyle = isSelected ? '#ffe072' : (textures.fortressWall ?? '#565d59');
  ctx.lineWidth = 1.05;
  ctx.stroke();

  ctx.save();
  tracePoly(ctx, ch.polygon);
  ctx.fillStyle =
    ch.kind === 'cult_sanctum'
      ? (textures.specialFloors.arcane ?? '#363d52')
      : (textures.sewerWalkway ?? textures.floors.stone_tile ?? '#7d8680');
  ctx.fill();
  ctx.clip();

  ctx.fillStyle = 'rgba(10, 14, 18, 0.20)';
  ctx.fill();

  if (ch.waterPoly && ch.waterPoly.length >= 3) {
    ctx.save();
    tracePoly(ctx, ch.waterPoly);
    ctx.fillStyle = textures.sewerWater ?? textures.water ?? '#2d665c';
    ctx.fill();
    ctx.strokeStyle = 'rgba(206, 232, 224, 0.42)';
    ctx.lineWidth = 0.38;
    ctx.stroke();
    ctx.strokeStyle = '#182424';
    ctx.lineWidth = 0.16;
    ctx.stroke();
    ctx.restore();
  }

  if (ch.dockPoly && ch.dockPoly.length >= 3) {
    ctx.save();
    tracePoly(ctx, ch.dockPoly);
    ctx.fillStyle = textures.dockWood ?? '#86623e';
    ctx.fill();
    ctx.strokeStyle = '#2c1e12';
    ctx.lineWidth = 0.14;
    ctx.stroke();
    ctx.restore();

    if (boatSpr) {
      ctx.drawImage(boatSpr, ch.center.x - 2.6, ch.center.y + 1.0, 4.6, 2.2);
    }
  }

  tracePoly(ctx, ch.polygon);
  ctx.strokeStyle = 'rgba(6, 10, 12, 0.62)';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  for (const pr of ch.props) {
    drawProp(ctx, pr, 0.85, biome, textures);
  }

  for (const pil of ch.pillars) {
    if (colSpr) {
      ctx.drawImage(colSpr, pil.x - 0.58, pil.y - 0.58, 1.16, 1.16);
    } else {
      ctx.fillStyle = '#8b8478';
      ctx.beginPath();
      ctx.arc(pil.x, pil.y, 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const tp of ch.torches) {
    ctx.fillStyle = '#34302c';
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffd268';
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, 0.13, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
  ctx.restore();
}

export async function exportUndergroundPNG(
  city: CityData,
  opts: UndergroundRenderOptions
): Promise<void> {
  const { gridWidth: W, gridHeight: H, seed } = city.config;
  const pxPerCell = Math.min(48, Math.floor(6400 / Math.max(W, H)));
  const outW = Math.round(W * pxPerCell);
  const outH = Math.round(H * pxPerCell);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const textures = createTexturePack(ctx, city.config);
  ctx.save();
  ctx.scale(pxPerCell, pxPerCell);
  renderUndergroundBattlemap(ctx, city, textures, opts);
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((bl) => resolve(bl), 'image/png'));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dnd_underground_sewers_seed${seed}_${W}x${H}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function renderSewersAndSecrets(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  textures: TexturePack,
  selectedSecretId: string | null = null
): void {
  const sw = city.sewers;
  if (!sw) return;

  const isUndergroundView = (city.config.activeFloorLevel ?? 0) <= -2;
  if (isUndergroundView) {
    renderUndergroundBattlemap(ctx, city, textures, {
      showSurfaceGhost: true,
      showGrid: false,
      showLabels: true,
      showLighting: true,
      selectedChamberId: null,
    });
    return;
  }

  const showSewers = Boolean(city.config.showSewers);
  const showSecrets = Boolean(city.config.showSecretLocations);

  // Уличные чугунные люки (точно совпадают с точками люков в подземелье!)
  const manholeSpr = textures.propSprites.manhole ?? null;
  ctx.save();
  for (const nd of sw.nodes) {
    if (nd.kind !== 'manhole') continue;
    if (manholeSpr) {
      const sz = 0.88;
      ctx.globalAlpha = showSewers ? 0.96 : 0.72;
      ctx.drawImage(manholeSpr, nd.pos.x - sz * 0.5, nd.pos.y - sz * 0.5, sz, sz);
    }
  }
  ctx.restore();

  if (showSewers) {
    ctx.save();
    ctx.globalAlpha = 0.90;
    renderUndergroundBattlemap(ctx, city, textures, {
      showSurfaceGhost: true,
      showGrid: false,
      showLabels: true,
      showLighting: true,
      selectedChamberId: null,
    });
    ctx.restore();
  }

  if (showSecrets && sw.secretLocations.length > 0) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const catColor = (cat: SecretLocation['category']): string => {
      switch (cat) {
        case 'cult': return '#8c2848';
        case 'black_market': return '#7c4824';
        case 'smuggler': return '#24667a';
        case 'underground': return '#582c88';
        default: return '#6a388c';
      }
    };

    for (const sl of sw.secretLocations) {
      const isSel = selectedSecretId === sl.id;
      const r = isSel ? 1.55 : 1.25;
      const fill = sl.discovered ? '#2d7a4c' : catColor(sl.category);

      const glow = ctx.createRadialGradient(sl.pos.x, sl.pos.y, 0.2, sl.pos.x, sl.pos.y, r * 2.1);
      glow.addColorStop(0, isSel ? 'rgba(255, 224, 112, 0.55)' : 'rgba(186, 116, 255, 0.36)');
      glow.addColorStop(1, 'rgba(160, 80, 240, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sl.pos.x, sl.pos.y, r * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(sl.pos.x, sl.pos.y - r);
      ctx.lineTo(sl.pos.x + r, sl.pos.y);
      ctx.lineTo(sl.pos.x, sl.pos.y + r);
      ctx.lineTo(sl.pos.x - r, sl.pos.y);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffe680' : '#f4e4ff';
      ctx.lineWidth = isSel ? 0.18 : 0.12;
      ctx.stroke();

      ctx.font = '700 1.05px Inter, sans-serif';
      const tag = sl.discovered ? `✓ ${sl.code}` : sl.code;
      const tw = ctx.measureText(tag).width + 0.7;
      ctx.fillStyle = 'rgba(16, 14, 24, 0.88)';
      ctx.beginPath();
      ctx.roundRect(sl.pos.x - tw * 0.5, sl.pos.y + r + 0.18, tw, 1.45, 0.3);
      ctx.fill();
      ctx.strokeStyle = isSel ? '#ffe680' : 'rgba(218, 174, 255, 0.55)';
      ctx.lineWidth = 0.08;
      ctx.stroke();

      ctx.fillStyle = sl.discovered ? '#b8f4cc' : '#f8edff';
      ctx.fillText(tag, sl.pos.x, sl.pos.y + r + 0.92);

      ctx.fillStyle = '#fff5dc';
      ctx.beginPath();
      ctx.arc(sl.pos.x, sl.pos.y, 0.34, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}
