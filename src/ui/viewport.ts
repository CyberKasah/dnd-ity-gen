import { renderTacticalGrid } from '../render/renderer';
import type { CityConfig } from '../types';

export class Viewport {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private buffer: HTMLCanvasElement | null = null;
  private config: CityConfig;

  private camX = 0;
  private camY = 0;
  private zoom = 10; // экранных px на 1 клетку
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private rafId = 0;

  constructor(canvas: HTMLCanvasElement, initialConfig: CityConfig) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.config = { ...initialConfig };

    this.bindEvents();
    this.handleResize();
  }

  setData(buffer: HTMLCanvasElement, config: CityConfig, refit = false): void {
    this.buffer = buffer;
    this.config = { ...config };
    if (refit) {
      this.fit();
    } else {
      this.requestDraw();
    }
  }

  updateVisualConfig(config: CityConfig): void {
    this.config = { ...config };
    this.requestDraw();
  }

  fit(): void {
    const dpr = window.devicePixelRatio || 1;
    const viewW = this.canvas.width / dpr;
    const viewH = this.canvas.height / dpr;
    const pad = 32;
    const zx = (viewW - pad * 2) / this.config.gridWidth;
    const zy = (viewH - pad * 2) / this.config.gridHeight;
    this.zoom = Math.max(2, Math.min(zx, zy));
    this.camX = (viewW - this.config.gridWidth * this.zoom) * 0.5;
    this.camY = (viewH - this.config.gridHeight * this.zoom) * 0.5;
    this.requestDraw();
  }

  requestDraw(): void {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.draw();
    });
  }

  private handleResize(): void {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.requestDraw();
  }

  private draw(): void {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const viewW = this.canvas.width / dpr;
    const viewH = this.canvas.height / dpr;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Фон вокруг карты
    ctx.fillStyle = '#0d0f13';
    ctx.fillRect(0, 0, viewW, viewH);

    if (this.buffer) {
      ctx.save();
      ctx.translate(this.camX, this.camY);
      ctx.scale(this.zoom, this.zoom);

      // Тень «листа» карты на тёмном фоне
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 24;
      ctx.drawImage(this.buffer, 0, 0, this.config.gridWidth, this.config.gridHeight);
      ctx.shadowBlur = 0;

      // Чёткая векторная сетка поверх буфера
      if (this.config.showGrid) {
        const crispLine = Math.max(0.018, 0.85 / this.zoom);
        renderTacticalGrid(
          ctx,
          this.config.gridWidth,
          this.config.gridHeight,
          this.config.gridOpacity,
          crispLine
        );
      }

      // Рамка границы карты
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1.2 / this.zoom;
      ctx.strokeRect(0, 0, this.config.gridWidth, this.config.gridHeight);

      ctx.restore();
    }

    ctx.restore();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.handleResize());

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
        const nextZoom = Math.max(2, Math.min(110, this.zoom * factor));
        this.camX = mx - (mx - this.camX) * (nextZoom / this.zoom);
        this.camY = my - (my - this.camY) * (nextZoom / this.zoom);
        this.zoom = nextZoom;
        this.requestDraw();
      },
      { passive: false }
    );

    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.dragging) return;
      this.camX += e.clientX - this.lastX;
      this.camY += e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.requestDraw();
    });

    window.addEventListener('mouseup', () => {
      this.dragging = false;
    });

    this.canvas.addEventListener('dblclick', () => this.fit());
  }
}
