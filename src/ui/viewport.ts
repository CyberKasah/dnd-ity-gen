import { pointInPoly, polyBounds } from '../core/poly';
import { renderCityViewportHD } from '../render/renderer';
import { tracePoly } from '../render/terrain';
import type { Building, CityConfig, CityData, District, DryDockSlot, SecretLocation, Vec2 } from '../types';

export interface SelectionInfo {
  district: District | null;
  building: Building | null;
  dryDock?: DryDockSlot | null;
  secretLocation?: SecretLocation | null;
  worldPt: Vec2;
  screenX: number;
  screenY: number;
}

export type HoverInfo = SelectionInfo;

export class Viewport {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private buffer: HTMLCanvasElement | null = null;
  private config: CityConfig;
  private city: CityData | null = null;

  // Экранный HD-кэш: при сильном зуме перерисовывает видимый участок в 100% нативной векторной чёткости!
  private sharpCanvas: HTMLCanvasElement | null = null;
  private sharpValid = false;
  private sharpTimer = 0;

  private zoom = 1;
  private offsetX = 0;
  private offsetY = 0;

  private isPointerDown = false;
  private didDrag = false;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;

  // Выделение работает СТРОГО ПО КЛИКУ (а не мелькает при каждом движении мыши!)
  private selectedDistrictId: string | null = null;
  private selectedBuildingId: string | null = null;
  private selectedDryDockId: string | null = null;
  private selectedSecretId: string | null = null;
  private onSelectCb?: (info: SelectionInfo | null) => void;
  private onOpenBuildingCb?: (building: Building) => void;
  private lastRmbTime = 0;
  private lastRmbBuildingId: string | null = null;

  private buildingBoundsCache: {
    b: Building;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }[] = [];
  private blockBoundsCache: {
    districtId: string;
    poly: Vec2[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }[] = [];

  constructor(
    canvas: HTMLCanvasElement,
    config: CityConfig,
    onSelect?: (info: SelectionInfo | null) => void,
    onOpenBuilding?: (building: Building) => void
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.config = config;
    this.onSelectCb = onSelect;
    this.onOpenBuildingCb = onOpenBuilding;

    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.attachEvents();
  }

  setData(
    buffer: HTMLCanvasElement,
    config: CityConfig,
    refit = false,
    city?: CityData
  ): void {
    this.buffer = buffer;
    this.config = config;
    this.sharpValid = false;
    window.clearTimeout(this.sharpTimer);

    if (city) {
      this.city = city;
      this.rebuildHitCaches(city);
    }
    if (refit) {
      this.fit();
    } else {
      this.draw();
      this.scheduleSharpRender();
    }
  }

  updateVisualConfig(config: CityConfig): void {
    this.config = config;
    this.draw();
  }


  focusWorldPoint(pt: Vec2, targetZoom = 22): void {
    const cw = this.canvas.clientWidth || 900;
    const ch = this.canvas.clientHeight || 650;
    this.zoom = Math.max(4, Math.min(64, targetZoom));
    this.offsetX = cw * 0.5 - pt.x * this.zoom;
    this.offsetY = ch * 0.5 - pt.y * this.zoom;
    this.sharpValid = false;
    this.draw();
    this.scheduleSharpRender();
  }

  clearSelection(): void {
    if (this.selectedDistrictId === null && this.selectedBuildingId === null) return;
    this.selectedDistrictId = null;
    this.selectedBuildingId = null;
    this.selectedDryDockId = null;
    this.selectedSecretId = null;
    this.onSelectCb?.(null);
    this.draw();
  }

  fit(): void {
    const W = this.config.gridWidth;
    const H = this.config.gridHeight;
    const cw = this.canvas.clientWidth || 800;
    const ch = this.canvas.clientHeight || 600;
    const pad = 28;
    const scaleX = (cw - pad * 2) / Math.max(1, W);
    const scaleY = (ch - pad * 2) / Math.max(1, H);
    this.zoom = Math.max(1.5, Math.min(scaleX, scaleY));
    this.offsetX = (cw - W * this.zoom) * 0.5;
    this.offsetY = (ch - H * this.zoom) * 0.5;
    this.sharpValid = false;
    this.draw();
    this.scheduleSharpRender();
  }

  private rebuildHitCaches(city: CityData): void {
    this.buildingBoundsCache = city.buildings.map((b) => {
      const bb = polyBounds(b.footprint);
      return { b, minX: bb.minX, maxX: bb.maxX, minY: bb.minY, maxY: bb.maxY };
    });
    this.blockBoundsCache = city.blocks.map((blk) => {
      const bb = polyBounds(blk.polygon);
      return {
        districtId: blk.districtId,
        poly: blk.polygon,
        minX: bb.minX,
        maxX: bb.maxX,
        minY: bb.minY,
        maxY: bb.maxY,
      };
    });
    this.selectedDistrictId = null;
    this.selectedBuildingId = null;
    this.selectedDryDockId = null;
    this.selectedSecretId = null;
    this.onSelectCb?.(null);
  }

  private resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = this.canvas.clientWidth || 800;
    const ch = this.canvas.clientHeight || 600;
    this.canvas.width = Math.max(1, Math.round(cw * dpr));
    this.canvas.height = Math.max(1, Math.round(ch * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.sharpValid = false;
    this.draw();
    this.scheduleSharpRender();
  }

  private screenToWorld(sx: number, sy: number): Vec2 {
    return {
      x: (sx - this.offsetX) / this.zoom,
      y: (sy - this.offsetY) / this.zoom,
    };
  }

  private hitTest(pt: Vec2): {
    district: District | null;
    building: Building | null;
    dryDock: DryDockSlot | null;
    secretLocation: SecretLocation | null;
  } {
    const city = this.city;
    if (!city) return { district: null, building: null, dryDock: null, secretLocation: null };

    const { gridWidth: W, gridHeight: H } = this.config;
    if (pt.x < 0 || pt.y < 0 || pt.x > W || pt.y > H) {
      return { district: null, building: null, dryDock: null, secretLocation: null };
    }

    // 0. Кликабельные ГМ-метки скрытых локаций (когда включён ГМ-слой `showSecretLocations`!)
    let hitSecret: SecretLocation | null = null;
    if (this.config.showSecretLocations && city.sewers && city.sewers.secretLocations.length > 0) {
      for (const sl of city.sewers.secretLocations) {
        if (Math.hypot(pt.x - sl.pos.x, pt.y - sl.pos.y) <= 2.2) {
          hitSecret = sl;
          break;
        }
      }
    }

    // 1. Кликабельные верфи-стапели (`sea.dryDocks`)!
    let hitDryDock: DryDockSlot | null = null;
    if (city.sea && city.sea.dryDocks && city.sea.dryDocks.length > 0) {
      for (const dd of city.sea.dryDocks) {
        if (pointInPoly(pt, dd.basinPoly) || pointInPoly(pt, dd.wallPoly)) {
          hitDryDock = dd;
          break;
        }
      }
    }

    // 2. Здания (включая Большой Маяк и портовые склады/мастерские)
    let hitBuilding: Building | null = null;
    if (!hitDryDock) {
      for (let i = this.buildingBoundsCache.length - 1; i >= 0; i--) {
        const item = this.buildingBoundsCache[i];
        if (pt.x < item.minX || pt.x > item.maxX || pt.y < item.minY || pt.y > item.maxY) {
          continue;
        }
        if (pointInPoly(pt, item.b.footprint)) {
          hitBuilding = item.b;
          break;
        }
      }
    }

    let districtId: string | null = hitDryDock?.districtId ?? hitBuilding?.districtId ?? null;

    // 3. Городские кварталы
    if (!districtId) {
      for (const blk of this.blockBoundsCache) {
        if (pt.x < blk.minX || pt.x > blk.maxX || pt.y < blk.minY || pt.y > blk.maxY) {
          continue;
        }
        if (pointInPoly(pt, blk.poly)) {
          districtId = blk.districtId;
          break;
        }
      }
    }

    // 4. Портовые подрайоны строго по их обрезанным `zonePolys` (0 перекрытия города!)
    if (!districtId) {
      for (const d of city.districts) {
        if (d.type === 'harbor' && d.zonePolys && d.zonePolys.some((zp) => pointInPoly(pt, zp))) {
          districtId = d.id;
          break;
        }
      }
    }

    const district = districtId
      ? city.districts.find((d) => d.id === districtId) ?? null
      : null;

    return { district, building: hitBuilding, dryDock: hitDryDock, secretLocation: hitSecret };
  }

  /**
   * Если пользователь приблизил карту сильнее разрешения обзорного буфера —
   * через 70ms после остановки зума/перетаскивания перерисовывает экран в нативном векторном HD!
   */
  private scheduleSharpRender(): void {
    window.clearTimeout(this.sharpTimer);
    if (!this.city || !this.buffer) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bufferPxPerCell = this.buffer.width / Math.max(1, this.config.gridWidth);
    const neededPxPerCell = this.zoom * dpr;

    if (neededPxPerCell <= bufferPxPerCell * 1.12) {
      this.sharpValid = false;
      return;
    }

    this.sharpTimer = window.setTimeout(() => {
      if (!this.city || this.isPointerDown) return;
      const cw = this.canvas.clientWidth || 800;
      const ch = this.canvas.clientHeight || 600;
      const curDpr = Math.min(window.devicePixelRatio || 1, 2);

      if (!this.sharpCanvas) {
        this.sharpCanvas = document.createElement('canvas');
      }
      const sw = Math.max(1, Math.round(cw * curDpr));
      const sh = Math.max(1, Math.round(ch * curDpr));
      if (this.sharpCanvas.width !== sw || this.sharpCanvas.height !== sh) {
        this.sharpCanvas.width = sw;
        this.sharpCanvas.height = sh;
      }

      const sctx = this.sharpCanvas.getContext('2d')!;
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.clearRect(0, 0, sw, sh);
      sctx.fillStyle = '#0d0f13';
      sctx.fillRect(0, 0, sw, sh);

      renderCityViewportHD(sctx, this.city, this.offsetX, this.offsetY, this.zoom, curDpr);
      this.sharpValid = true;
      this.draw();
    }, 75);
  }

  private attachEvents(): void {
    // Двойной ПКМ (2× ПКМ) по любому зданию открывает его детальный многоэтажный план во вкладке!
    this.canvas.addEventListener('contextmenu', (e) => {
      if (!this.city) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const worldPt = this.screenToWorld(sx, sy);
      const { building } = this.hitTest(worldPt);
      if (!building) return;

      e.preventDefault();
      const now = performance.now();
      if (this.lastRmbBuildingId === building.id && now - this.lastRmbTime < 460) {
        this.lastRmbTime = 0;
        this.lastRmbBuildingId = null;
        this.onOpenBuildingCb?.(building);
      } else {
        this.lastRmbTime = now;
        this.lastRmbBuildingId = building.id;
      }
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      this.isPointerDown = true;
      this.didDrag = false;
      this.downX = e.clientX;
      this.downY = e.clientY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isPointerDown) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 4) {
        this.didDrag = true;
      }
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.offsetX += dx;
      this.offsetY += dy;
      this.sharpValid = false;
      this.draw();
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.isPointerDown) return;
      const wasDrag = this.didDrag;
      this.isPointerDown = false;
      this.didDrag = false;

      if (wasDrag) {
        this.scheduleSharpRender();
        return;
      }

      // Это был чистый КЛИК без перетаскивания -> выделяем/снимаем район и здание!
      if (e.button !== 0 || !this.city) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) return;

      const worldPt = this.screenToWorld(sx, sy);
      const { district, building, dryDock, secretLocation } = this.hitTest(worldPt);
      const nextDistId = district?.id ?? null;
      const nextBldId = building?.id ?? null;
      const nextDockId = dryDock?.id ?? null;
      const nextSecId = secretLocation?.id ?? null;

      if (
        (!district && !building && !dryDock && !secretLocation) ||
        (nextDistId === this.selectedDistrictId &&
          nextBldId === this.selectedBuildingId &&
          nextDockId === this.selectedDryDockId &&
          nextSecId === this.selectedSecretId)
      ) {
        this.clearSelection();
        return;
      }

      this.selectedDistrictId = nextDistId;
      this.selectedBuildingId = nextBldId;
      this.selectedDryDockId = nextDockId;
      this.selectedSecretId = nextSecId;
      this.onSelectCb?.({ district, building, dryDock, secretLocation, worldPt, screenX: sx, screenY: sy });
      this.draw();
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        const worldBefore = this.screenToWorld(mx, my);
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        this.zoom = Math.max(1.2, Math.min(84, this.zoom * factor));
        this.offsetX = mx - worldBefore.x * this.zoom;
        this.offsetY = my - worldBefore.y * this.zoom;
        this.sharpValid = false;
        this.draw();
        this.scheduleSharpRender();
      },
      { passive: false }
    );
  }

  private drawSelectionHighlight(ctx: CanvasRenderingContext2D): void {
    const city = this.city;
    if (!city || (!this.selectedDistrictId && !this.selectedBuildingId && !this.selectedDryDockId)) {
      return;
    }

    ctx.save();
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.zoom, this.zoom);

    if (this.selectedDistrictId) {
      const d = city.districts.find((x) => x.id === this.selectedDistrictId);
      if (d) {
        for (const blk of city.blocks) {
          if (blk.districtId !== d.id) continue;
          tracePoly(ctx, blk.polygon);
          ctx.fillStyle = d.color;
          ctx.fill();
          ctx.strokeStyle = d.strokeColor;
          ctx.lineWidth = Math.max(0.32, 1.8 / this.zoom);
          ctx.stroke();
        }

        if (d.type === 'harbor' && d.zonePolys && d.zonePolys.length > 0) {
          for (const zp of d.zonePolys) {
            if (zp.length < 3) continue;
            tracePoly(ctx, zp);
            ctx.fillStyle = d.color;
            ctx.fill();
            ctx.strokeStyle = d.strokeColor;
            ctx.lineWidth = Math.max(0.36, 2.0 / this.zoom);
            ctx.setLineDash([1.1, 0.65]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }
    }

    if (this.selectedBuildingId) {
      const b = city.buildings.find((x) => x.id === this.selectedBuildingId);
      if (b) {
        tracePoly(ctx, b.footprint);
        ctx.fillStyle = 'rgba(255, 236, 138, 0.22)';
        ctx.fill();
        ctx.strokeStyle = '#ffe57a';
        ctx.lineWidth = Math.max(0.24, 2.2 / this.zoom);
        ctx.stroke();
      }
    }

    if (this.selectedDryDockId && city.sea && city.sea.dryDocks) {
      const dd = city.sea.dryDocks.find((x) => x.id === this.selectedDryDockId);
      if (dd) {
        for (const poly of [dd.wallPoly, dd.basinPoly]) {
          if (poly.length < 3) continue;
          tracePoly(ctx, poly);
          ctx.fillStyle = 'rgba(255, 224, 128, 0.22)';
          ctx.fill();
          ctx.strokeStyle = '#ffd966';
          ctx.lineWidth = Math.max(0.26, 2.2 / this.zoom);
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const { showGrid, gridOpacity, gridWidth: W, gridHeight: H } = this.config;
    if (!showGrid || gridOpacity <= 0.005 || this.zoom < 2.2) return;

    const x0 = this.offsetX;
    const y0 = this.offsetY;
    const x1 = x0 + W * this.zoom;
    const y1 = y0 + H * this.zoom;

    ctx.save();
    ctx.strokeStyle = `rgba(255, 255, 255, ${gridOpacity.toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let x = 0; x <= W; x++) {
      const sx = Math.round(x0 + x * this.zoom) + 0.5;
      ctx.moveTo(sx, y0);
      ctx.lineTo(sx, y1);
    }
    for (let y = 0; y <= H; y++) {
      const sy = Math.round(y0 + y * this.zoom) + 0.5;
      ctx.moveTo(x0, sy);
      ctx.lineTo(x1, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  private draw(): void {
    const ctx = this.ctx;
    const cw = this.canvas.clientWidth || 800;
    const ch = this.canvas.clientHeight || 600;

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#0d0f13';
    ctx.fillRect(0, 0, cw, ch);

    if (!this.buffer) return;

    if (this.sharpValid && this.sharpCanvas) {
      ctx.save();
      ctx.drawImage(this.sharpCanvas, 0, 0, cw, ch);
      ctx.restore();
    } else {
      const W = this.config.gridWidth;
      const H = this.config.gridHeight;
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.buffer, this.offsetX, this.offsetY, W * this.zoom, H * this.zoom);
      ctx.restore();
    }

    this.drawGrid(ctx);
    this.drawSelectionHighlight(ctx);
  }
}
