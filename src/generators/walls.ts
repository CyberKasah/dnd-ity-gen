import { RNG } from '../core/rng';
import {
  cleanPoly,
  ensurePositiveWinding,
  offsetPoly,
  rectPoly,
} from '../core/poly';
import {
  add,
  angleOf,
  clamp,
  dist,
  lerp,
  norm,
  perp,
  scale,
  sub,
} from '../core/vec';
import type { CityConfig, Gate, Polygon, Tower, Vec2 } from '../types';

export interface WallsResult {
  wallOutline: Polygon;
  wallInnerPoly: Polygon;
  wallOuterPoly: Polygon;
  towers: Tower[];
  gates: Gate[];
}

function pickTowerShape(config: CityConfig, rng: RNG, isCorner: boolean): 'round' | 'square' {
  if (config.towerShape === 'round') return 'round';
  if (config.towerShape === 'square') return 'square';
  return isCorner ? 'round' : rng.chance(0.55) ? 'square' : 'round';
}

export function generateWalls(config: CityConfig, rng: RNG): WallsResult {
  const W = config.gridWidth;
  const H = config.gridHeight;

  if (!config.hasWalls) {
    const pad = 1.0;
    const rect = ensurePositiveWinding(rectPoly(pad, pad, W - pad * 2, H - pad * 2));
    return {
      wallOutline: rect,
      wallInnerPoly: rect,
      wallOuterPoly: rect,
      towers: [],
      gates: [],
    };
  }

  const margin = clamp(config.wallMargin, 2.5, Math.min(W, H) * 0.22);
  const left = margin;
  const right = W - margin;
  const top = margin;
  const bottom = H - margin;
  const innerW = right - left;
  const innerH = bottom - top;

  // Строим слегка ломаный многоугольник по периметру прямоугольника/квадрата
  const segTarget = 16;
  const topSteps = Math.max(2, Math.round(innerW / segTarget));
  const sideSteps = Math.max(2, Math.round(innerH / segTarget));
  const jitterAmp = config.wallJitter * Math.min(innerW, innerH) * 0.06;

  const rawPoints: Vec2[] = [];
  const cornerFlags: boolean[] = [];

  // Верхняя сторона (слева направо)
  for (let i = 0; i < topSteps; i++) {
    const t = i / topSteps;
    const isCorner = i === 0;
    const x = left + innerW * t + (isCorner ? jitterAmp * 0.4 : rng.range(-1.2, 1.2) * config.wallJitter);
    const y = top + (isCorner ? jitterAmp * 0.4 : rng.range(-jitterAmp, jitterAmp));
    rawPoints.push({ x, y });
    cornerFlags.push(isCorner);
  }
  // Правая сторона (сверху вниз)
  for (let i = 0; i < sideSteps; i++) {
    const t = i / sideSteps;
    const isCorner = i === 0;
    const x = right - (isCorner ? jitterAmp * 0.4 : rng.range(-jitterAmp, jitterAmp));
    const y = top + innerH * t + (isCorner ? jitterAmp * 0.4 : rng.range(-1.2, 1.2) * config.wallJitter);
    rawPoints.push({ x, y });
    cornerFlags.push(isCorner);
  }
  // Нижняя сторона (справа налево)
  for (let i = 0; i < topSteps; i++) {
    const t = i / topSteps;
    const isCorner = i === 0;
    const x = right - innerW * t - (isCorner ? jitterAmp * 0.4 : rng.range(-1.2, 1.2) * config.wallJitter);
    const y = bottom - (isCorner ? jitterAmp * 0.4 : rng.range(-jitterAmp, jitterAmp));
    rawPoints.push({ x, y });
    cornerFlags.push(isCorner);
  }
  // Левая сторона (снизу вверх)
  for (let i = 0; i < sideSteps; i++) {
    const t = i / sideSteps;
    const isCorner = i === 0;
    const x = left + (isCorner ? jitterAmp * 0.4 : rng.range(-jitterAmp, jitterAmp));
    const y = bottom - innerH * t - (isCorner ? jitterAmp * 0.4 : rng.range(-1.2, 1.2) * config.wallJitter);
    rawPoints.push({ x, y });
    cornerFlags.push(isCorner);
  }

  const wallOutline = ensurePositiveWinding(cleanPoly(rawPoints, 0.5));
  const halfT = Math.max(0.6, config.wallThickness * 0.5);

  const innerCandidate = offsetPoly(wallOutline, halfT);
  const outerCandidate = offsetPoly(wallOutline, -halfT);
  const wallInnerPoly = innerCandidate.length >= 3 ? innerCandidate : wallOutline;
  const wallOuterPoly = outerCandidate.length >= 3 ? outerCandidate : wallOutline;

  // --- Ворота ---
  // Выбираем стороны так, чтобы на вытянутой карте ворота сначала были слева и справа
  const isWide = W >= H * 1.15;
  const desiredDirs: Vec2[] = isWide
    ? [
        { x: -1, y: 0 }, // Запад
        { x: 1, y: 0 },  // Восток
        { x: 0, y: 1 },  // Юг
        { x: 0, y: -1 }, // Север
      ]
    : [
        { x: 0, y: 1 },  // Юг
        { x: 0, y: -1 }, // Север
        { x: -1, y: 0 }, // Запад
        { x: 1, y: 0 },  // Восток
      ];

  const gateCount = clamp(Math.round(config.gateCount), 2, 4);
  const gateWidth = Math.max(config.mainRoadWidth + 0.8, 4.4);
  const gates: Gate[] = [];
  const towers: Tower[] = [];
  const usedEdgeIndices = new Set<number>();

  const n = wallOutline.length;
  const center: Vec2 = { x: W * 0.5, y: H * 0.5 };

  for (let g = 0; g < gateCount; g++) {
    const targetDir = desiredDirs[g];
    let bestIdx = -1;
    let bestScore = -Infinity;

    for (let i = 0; i < n; i++) {
      if (usedEdgeIndices.has(i)) continue;
      const a = wallOutline[i];
      const b = wallOutline[(i + 1) % n];
      const edgeLen = dist(a, b);
      if (edgeLen < gateWidth + config.towerRadius * 1.6) continue;

      const edgeDir = norm(sub(b, a));
      // При положительном обходе в Y-вниз внутренняя нормаль = perp(edgeDir), наружная = -perp(edgeDir)
      const outNormal = scale(perp(edgeDir), -1);
      const align = outNormal.x * targetDir.x + outNormal.y * targetDir.y;

      const midPt = lerp(a, b, 0.5);
      // Предпочитаем рёбра ближе к центральной оси стороны
      const perpAxisDist =
        Math.abs(targetDir.x) > 0.5
          ? Math.abs(midPt.y - center.y) / H
          : Math.abs(midPt.x - center.x) / W;

      const score = align * 2.5 - perpAxisDist * 1.2 + rng.range(-0.15, 0.15);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) continue;
    usedEdgeIndices.add(bestIdx);

    const a = wallOutline[bestIdx];
    const b = wallOutline[(bestIdx + 1) % n];
    const edgeDir = norm(sub(b, a));
    const outNormal = scale(perp(edgeDir), -1);
    const t = rng.range(0.42, 0.58);
    const pos = lerp(a, b, t);
    const angle = angleOf(outNormal);

    const towerOffset = gateWidth * 0.5 + config.towerRadius * 0.65;
    const gtRadius = config.towerRadius * 1.05;
    const gtShape: 'round' | 'square' = config.towerShape === 'round' ? 'round' : 'square';

    const leftTower: Tower = {
      center: add(pos, scale(edgeDir, -towerOffset)),
      radius: gtRadius,
      shape: gtShape,
      angle: angleOf(edgeDir),
      isGatehouse: true,
    };
    const rightTower: Tower = {
      center: add(pos, scale(edgeDir, towerOffset)),
      radius: gtRadius,
      shape: gtShape,
      angle: angleOf(edgeDir),
      isGatehouse: true,
    };

    towers.push(leftTower, rightTower);
    gates.push({ pos, normal: outNormal, angle, width: gateWidth, leftTower, rightTower });
  }

  // --- Башни по периметру стены ---
  const minTowerDist = Math.max(config.towerRadius * 3.1, 7.0);
  const candidates: { pos: Vec2; angle: number; isCorner: boolean; priority: number }[] = [];

  for (let i = 0; i < n; i++) {
    const prev = wallOutline[(i - 1 + n) % n];
    const curr = wallOutline[i];
    const next = wallOutline[(i + 1) % n];
    const d1 = norm(sub(curr, prev));
    const d2 = norm(sub(next, curr));
    const turn = Math.abs(d1.x * d2.y - d1.y * d2.x);
    const isCorner = turn > 0.35 || (cornerFlags[i] ?? false);

    candidates.push({
      pos: curr,
      angle: angleOf(norm(add(d1, d2))),
      isCorner,
      priority: isCorner ? 10 + turn : 2 + rng.next(),
    });

    // Середины длинных пролётов тоже могут получить башню
    const edgeLen = dist(curr, next);
    if (edgeLen > minTowerDist * 1.8 && !usedEdgeIndices.has(i)) {
      candidates.push({
        pos: lerp(curr, next, 0.5),
        angle: angleOf(d2),
        isCorner: false,
        priority: 1 + rng.next(),
      });
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);

  let placed = 0;
  for (const cand of candidates) {
    if (placed >= config.towerCount) break;

    let tooClose = false;
    for (const g of gates) {
      if (dist(cand.pos, g.pos) < g.width * 0.5 + config.towerRadius * 2.6) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    for (const t of towers) {
      if (dist(cand.pos, t.center) < minTowerDist) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    towers.push({
      center: cand.pos,
      radius: config.towerRadius * (cand.isCorner ? 1.12 : 0.94),
      shape: pickTowerShape(config, rng, cand.isCorner),
      angle: cand.angle,
      isGatehouse: false,
    });
    placed++;
  }

  return { wallOutline, wallInnerPoly, wallOuterPoly, towers, gates };
}
