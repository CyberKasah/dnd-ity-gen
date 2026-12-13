import { RNG } from '../core/rng';
import { polyCentroid } from '../core/poly';
import type { BiomePreset, CityConfig, CityData, SeasonOverride, WeatherMode } from '../types';

export type SeasonKind = 'winter' | 'spring' | 'summer' | 'autumn';
export type ResolvedWeather = 'clear' | 'rain' | 'storm' | 'snow' | 'fog';

const MONTHS_RU: { name: string; days: number }[] = [
  { name: 'января', days: 31 },
  { name: 'февраля', days: 28 },
  { name: 'марта', days: 31 },
  { name: 'апреля', days: 30 },
  { name: 'мая', days: 31 },
  { name: 'июня', days: 30 },
  { name: 'июля', days: 31 },
  { name: 'августа', days: 31 },
  { name: 'сентября', days: 30 },
  { name: 'октября', days: 31 },
  { name: 'ноября', days: 30 },
  { name: 'декабря', days: 31 },
];

export const SEASON_LABELS_RU: Record<SeasonKind, string> = {
  winter: 'Зима',
  spring: 'Весна',
  summer: 'Лето',
  autumn: 'Осень',
};

export const WEATHER_LABELS_RU: Record<ResolvedWeather, string> = {
  clear: 'Ясно',
  rain: 'Дождь',
  storm: 'Гроза',
  snow: 'Снегопад',
  fog: 'Туман',
};

export function clampDayOfYear(day?: number): number {
  const d = Math.round(day ?? 172);
  return ((d - 1 + 3650) % 365) + 1;
}

export function getSeasonForConfig(config: Pick<CityConfig, 'dayOfYear' | 'seasonMode' | 'biome'>): SeasonKind {
  const ov: SeasonOverride = config.seasonMode ?? 'auto';
  if (ov !== 'auto') return ov;
  const d = clampDayOfYear(config.dayOfYear);
  if (d >= 335 || d <= 59) return 'winter';
  if (d <= 151) return 'spring';
  if (d <= 243) return 'summer';
  return 'autumn';
}

export function formatCalendarDate(dayOfYear?: number): string {
  let rem = clampDayOfYear(dayOfYear);
  for (const m of MONTHS_RU) {
    if (rem <= m.days) return `${rem} ${m.name}`;
    rem -= m.days;
  }
  return '31 декабря';
}

export function formatTimeOfDay(hours?: number): string {
  const hNorm = (((hours ?? 13.5) % 24) + 24) % 24;
  const hh = Math.floor(hNorm);
  const mm = Math.floor((hNorm - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Автоматически подстраивает визуальный биом под 365-дневный календарь:
 * - Зимой (или при ручном режиме "Зима") включает заснеженный город,
 * - Осенью — тёплую золотую листву (steppe),
 * - При этом особые биомы (Болото, Скверна, Северный тракт) уважаются, если не выбрана зима.
 */
export function resolveEffectiveBiome(
  config: Pick<CityConfig, 'biome' | 'dayOfYear' | 'seasonMode' | 'weatherMode'>
): BiomePreset {
  const season = getSeasonForConfig(config);
  const raw = config.biome ?? 'summer';
  if (season === 'winter' || config.weatherMode === 'snow') {
    return 'winter';
  }
  if (raw === 'swamp' || raw === 'corrupted' || raw === 'northern') {
    return raw;
  }
  if (season === 'autumn') {
    return 'steppe';
  }
  return 'summer';
}

export function resolveEffectiveWeather(
  config: Pick<CityConfig, 'seed' | 'dayOfYear' | 'seasonMode' | 'weatherMode' | 'biome'>
): ResolvedWeather {
  const mode: WeatherMode = config.weatherMode ?? 'auto';
  if (mode !== 'auto') return mode;

  const season = getSeasonForConfig(config);
  const d = clampDayOfYear(config.dayOfYear);
  // Плавные 3-дневные погодные фронты по календарю 365 дней!
  const frontIdx = Math.floor(d / 3);
  const h = Math.abs(Math.sin(frontIdx * 12.9898 + (config.seed % 997) * 78.233) * 43758.5453) % 1;

  if (season === 'winter') {
    if (h < 0.42) return 'snow';
    if (h < 0.56) return 'fog';
    return 'clear';
  }
  if (season === 'autumn') {
    if (h < 0.34) return 'rain';
    if (h < 0.46) return 'storm';
    if (h < 0.64) return 'fog';
    return 'clear';
  }
  if (season === 'spring') {
    if (h < 0.28) return 'rain';
    if (h < 0.40) return 'fog';
    return 'clear';
  }
  // Summer
  if (h < 0.14) return 'rain';
  if (h < 0.20) return 'storm';
  return 'clear';
}

/** Возвращает коэффициент темноты ночи (0 = день, 1 = глубокая ночь) */
export function getNightFactor(timeOfDay?: number): number {
  const t = (((timeOfDay ?? 13.5) % 24) + 24) % 24;
  if (t >= 8.0 && t <= 17.5) return 0;
  if (t >= 21.5 || t <= 4.5) return 1;
  if (t > 17.5 && t < 21.5) {
    // Плавный закат -> ночь
    return (t - 17.5) / 4.0;
  }
  // Плавный рассвет (4.5 -> 8.0)
  return 1 - (t - 4.5) / 3.5;
}

/**
 * Рендерит живую атмосферу карты:
 * - Рассвет / День / Закат / Ночь с зажиганием всех фонарей, каминов, окон и фиолетовых печатей магов!
 * - Дождь и грозу (косые капли + круги на воде + влажная прохлада),
 * - Снегопад (падающие снежинки разной глубины + морозная дымка),
 * - Туман над рекой и низинами,
 * - Осенний листопад / весеннюю свежесть!
 */
export function renderAtmosphereAndWeather(
  ctx: CanvasRenderingContext2D,
  city: CityData,
  animPhase = 0
): void {
  const { gridWidth: W, gridHeight: H, seed, timeOfDay } = city.config;
  const season = getSeasonForConfig(city.config);
  const weather = resolveEffectiveWeather(city.config);
  const t = (((timeOfDay ?? 13.5) % 24) + 24) % 24;
  const night = getNightFactor(t);

  ctx.save();

  // 1. Сезонная атмосферная цветокоррекция
  if (season === 'autumn') {
    ctx.fillStyle = 'rgba(196, 132, 48, 0.08)';
    ctx.fillRect(0, 0, W, H);
  } else if (season === 'spring') {
    ctx.fillStyle = 'rgba(164, 212, 138, 0.05)';
    ctx.fillRect(0, 0, W, H);
  } else if (season === 'winter') {
    ctx.fillStyle = 'rgba(176, 206, 238, 0.07)';
    ctx.fillRect(0, 0, W, H);
  }

  // 2. Пасмурный покров дождя / грозы
  if (weather === 'rain' || weather === 'storm') {
    ctx.fillStyle = weather === 'storm' ? 'rgba(18, 28, 48, 0.34)' : 'rgba(26, 40, 62, 0.20)';
    ctx.fillRect(0, 0, W, H);
  }

  // 3. Рассвет (5:00-8:30) и Закат (17:00-20:30) — тёплый золотой час!
  const dawnGlow = t >= 4.8 && t <= 8.6 ? Math.sin(((t - 4.8) / 3.8) * Math.PI) : 0;
  const duskGlow = t >= 17.0 && t <= 20.8 ? Math.sin(((t - 17.0) / 3.8) * Math.PI) : 0;
  const goldenHour = Math.max(dawnGlow, duskGlow);
  if (goldenHour > 0.02) {
    const gGrad = ctx.createLinearGradient(0, 0, W, H);
    if (dawnGlow >= duskGlow) {
      gGrad.addColorStop(0, `rgba(255, 192, 132, ${(0.24 * goldenHour).toFixed(3)})`);
      gGrad.addColorStop(1, `rgba(116, 84, 152, ${(0.14 * goldenHour).toFixed(3)})`);
    } else {
      gGrad.addColorStop(0, `rgba(255, 148, 72, ${(0.28 * goldenHour).toFixed(3)})`);
      gGrad.addColorStop(1, `rgba(42, 34, 88, ${(0.22 * goldenHour).toFixed(3)})`);
    }
    ctx.fillStyle = gGrad;
    ctx.fillRect(0, 0, W, H);
  }

  // 4. Ночной лунный мрак + ЗАЖИГАНИЕ ВСЕХ ОГНЕЙ ГОРОДА!
  if (night > 0.04) {
    ctx.fillStyle = `rgba(10, 18, 42, ${(0.56 * night).toFixed(3)})`;
    ctx.fillRect(0, 0, W, H);

    // Аддитивное (screen) свечение всех фонарей, каминов, окон и ФИОЛЕТОВЫХ башен магов!
    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    // 4a. Уличные фонари
    for (const pr of city.streetProps) {
      if (pr.kind !== 'lamp') continue;
      const r = 5.4;
      const g = ctx.createRadialGradient(pr.pos.x, pr.pos.y, 0.1, pr.pos.x, pr.pos.y, r);
      g.addColorStop(0, `rgba(255, 224, 132, ${(0.72 * night).toFixed(3)})`);
      g.addColorStop(0.35, `rgba(255, 178, 72, ${(0.36 * night).toFixed(3)})`);
      g.addColorStop(1, 'rgba(240, 132, 36, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(pr.pos.x, pr.pos.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4b. Жаровни на надвратных башнях
    for (const tw of city.towers) {
      if (!tw.isGatehouse) continue;
      const r = 4.8;
      const g = ctx.createRadialGradient(tw.center.x, tw.center.y, 0.1, tw.center.x, tw.center.y, r);
      g.addColorStop(0, `rgba(255, 198, 96, ${(0.62 * night).toFixed(3)})`);
      g.addColorStop(1, 'rgba(240, 120, 30, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(tw.center.x, tw.center.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4c. Очаги, канделябры, окна домов и ФИОЛЕТОВОЕ сияние Башни Магов!
    const activeLvl = city.config.activeFloorLevel ?? 0;
    for (const b of city.buildings) {
      const fl = b.floors.find((f) => f.level === activeLvl) ?? b.floors[0];
      if (!fl) continue;

      // Фиолетовое магическое сияние Башни Магов в ночи!
      if (b.type === 'mages_guild') {
        const mc = polyCentroid(b.footprint);
        const mr = 8.2;
        const mg = ctx.createRadialGradient(mc.x, mc.y, 0.3, mc.x, mc.y, mr);
        mg.addColorStop(0, `rgba(218, 124, 255, ${(0.82 * night).toFixed(3)})`);
        mg.addColorStop(0.42, `rgba(156, 62, 245, ${(0.44 * night).toFixed(3)})`);
        mg.addColorStop(1, 'rgba(110, 32, 210, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.arc(mc.x, mc.y, mr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Свет из окон домов на улицу
      for (const w of fl.windows) {
        const wx = (w.a.x + w.b.x) * 0.5;
        const wy = (w.a.y + w.b.y) * 0.5;
        const wr = 2.1;
        const wg = ctx.createRadialGradient(wx, wy, 0.05, wx, wy, wr);
        wg.addColorStop(0, `rgba(255, 214, 122, ${(0.42 * night).toFixed(3)})`);
        wg.addColorStop(1, 'rgba(255, 168, 64, 0)');
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.arc(wx, wy, wr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Очаги, люстры и арканные печати внутри комнат
      for (const room of fl.rooms) {
        for (const pr of room.props) {
          if (pr.kind === 'hearth' || pr.kind === 'chandelier' || pr.kind === 'candelabra') {
            const lr = pr.kind === 'hearth' ? 4.4 : pr.kind === 'chandelier' ? 4.8 : 2.8;
            const lg = ctx.createRadialGradient(pr.pos.x, pr.pos.y, 0.08, pr.pos.x, pr.pos.y, lr);
            lg.addColorStop(0, `rgba(255, 206, 108, ${(0.56 * night).toFixed(3)})`);
            lg.addColorStop(1, 'rgba(240, 130, 38, 0)');
            ctx.fillStyle = lg;
            ctx.beginPath();
            ctx.arc(pr.pos.x, pr.pos.y, lr, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    ctx.restore();
  }

  const intensity = Math.max(0.1, Math.min(1.0, city.config.weatherIntensity ?? 0.65));
  const windRad = ((city.config.windAngle ?? 18) * Math.PI) / 180;
  const windSin = Math.sin(windRad);
  const windCos = Math.cos(windRad);

  // 5. Стелющийся туман и дымка над рекой/низинами (`fog` или рассветная прохлада)
  if (weather === 'fog' || (dawnGlow > 0.35 && season !== 'summer')) {
    const fogAlpha = (weather === 'fog' ? 0.34 : 0.14) * intensity;
    const fRng = new RNG(seed ^ 0xf0911);
    const drift = (animPhase * 1.4) % W;
    const count = Math.max(18, Math.round((W * H) / 1150));
    for (let i = 0; i < count; i++) {
      const fx = (fRng.range(0, W) + drift) % W;
      const fy = fRng.range(0, H);
      const rx = fRng.range(18, 46);
      const ry = rx * fRng.range(0.45, 0.72);
      ctx.save();
      ctx.translate(fx, fy);
      ctx.rotate(windRad * 0.35);
      const fg = ctx.createRadialGradient(0, 0, 1, 0, 0, rx);
      fg.addColorStop(0, `rgba(218, 232, 244, ${fogAlpha.toFixed(3)})`);
      fg.addColorStop(0.55, `rgba(202, 218, 234, ${(fogAlpha * 0.44).toFixed(3)})`);
      fg.addColorStop(1, 'rgba(196, 214, 232, 0)');
      ctx.fillStyle = fg;
      ctx.scale(1, ry / rx);
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // 6. КИНЕМАТОГРАФИЧЕСКИЙ ДОЖДЬ И ГРОЗА (v70 — градиентные штрихи в 3 слоях глубины, влажный блеск и лужи-круги!)
  if (weather === 'rain' || weather === 'storm') {
    const isStorm = weather === 'storm';
    const rRng = new RNG(seed ^ 0x7a14 + Math.floor(animPhase * 6));
    const baseCount = Math.round(((W * H) / (isStorm ? 14 : 24)) * intensity);
    const dropCount = Math.min(2600, Math.max(120, baseCount));

    // Влажный прохладный блик на мостовой и крышах + грозовая туча по краям
    const cloudVig = ctx.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.25, W * 0.5, H * 0.5, Math.hypot(W, H) * 0.65);
    cloudVig.addColorStop(0, isStorm ? `rgba(14, 24, 44, ${(0.12 * intensity).toFixed(3)})` : 'rgba(20, 32, 52, 0.04)');
    cloudVig.addColorStop(1, isStorm ? `rgba(10, 18, 36, ${(0.42 * intensity).toFixed(3)})` : `rgba(16, 28, 48, ${(0.24 * intensity).toFixed(3)})`);
    ctx.fillStyle = cloudVig;
    ctx.fillRect(0, 0, W, H);

    // Косые градиентные дождевые нити в 3 планах глубины (дальние тонкие -> ближние длинные размытые!)
    ctx.save();
    ctx.lineCap = 'round';
    const layers = [
      { ratio: 0.45, lenMin: 1.1, lenMax: 2.0, lw: 0.055, al: 0.18 },
      { ratio: 0.38, lenMin: 2.0, lenMax: 3.5, lw: 0.085, al: 0.28 },
      { ratio: 0.17, lenMin: 3.4, lenMax: 5.4, lw: 0.135, al: 0.36 },
    ];
    for (const lay of layers) {
      const n = Math.round(dropCount * lay.ratio);
      ctx.lineWidth = lay.lw;
      for (let i = 0; i < n; i++) {
        const x = rRng.range(0, W);
        const y = rRng.range(0, H);
        const len = rRng.range(lay.lenMin, lay.lenMax) * (isStorm ? 1.25 : 1.0);
        const dx = -windSin * len;
        const dy = windCos * len;
        const grad = ctx.createLinearGradient(x, y, x + dx, y + dy);
        grad.addColorStop(0, 'rgba(216, 236, 255, 0)');
        grad.addColorStop(0.7, `rgba(210, 232, 252, ${(lay.al * 0.72).toFixed(3)})`);
        grad.addColorStop(1, `rgba(236, 248, 255, ${lay.al.toFixed(3)})`);
        ctx.strokeStyle = grad;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + dx, y + dy);
        ctx.stroke();
      }
    }

    // Двойные концентрические круги всплесков дождя по лужам и воде
    const rippleCount = Math.round((isStorm ? 110 : 65) * intensity);
    for (let i = 0; i < rippleCount; i++) {
      const rx = rRng.range(0, W);
      const ry = rRng.range(0, H);
      const rad = rRng.range(0.28, 0.85);
      ctx.strokeStyle = 'rgba(222, 242, 255, 0.28)';
      ctx.lineWidth = 0.055;
      ctx.beginPath();
      ctx.arc(rx, ry, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(222, 242, 255, 0.14)';
      ctx.beginPath();
      ctx.arc(rx, ry, rad * 1.55, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 7. КИНЕМАТОГРАФИЧЕСКИЙ СНЕГОПАД / МЕТЕЛЬ (v70 — мягкие боке-снежинки в 3 планах глубины!)
  if (weather === 'snow') {
    const sRng = new RNG(seed ^ 0x5408 + Math.floor(animPhase * 4));
    const flakeCount = Math.min(2200, Math.max(150, Math.round(((W * H) / 18) * intensity)));

    // Морозная голубоватая дымка по краям экрана
    const frostVig = ctx.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.35, W * 0.5, H * 0.5, Math.hypot(W, H) * 0.65);
    frostVig.addColorStop(0, 'rgba(220, 236, 255, 0)');
    frostVig.addColorStop(1, `rgba(186, 212, 242, ${(0.22 * intensity).toFixed(3)})`);
    ctx.fillStyle = frostVig;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    for (let i = 0; i < flakeCount; i++) {
      const x = sRng.range(0, W);
      const y = sRng.range(0, H);
      const depth = sRng.next();
      if (depth < 0.55) {
        // Дальний план — мелкая хрустящая снежная пыль
        const r = sRng.range(0.06, 0.13);
        ctx.fillStyle = `rgba(244, 249, 255, ${sRng.range(0.32, 0.62).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (depth < 0.88) {
        // Средний план — мягкие пушистые снежинки с ореолом
        const r = sRng.range(0.16, 0.28);
        const sg = ctx.createRadialGradient(x, y, 0, x, y, r);
        sg.addColorStop(0, 'rgba(255, 255, 255, 0.82)');
        sg.addColorStop(0.55, 'rgba(232, 244, 255, 0.38)');
        sg.addColorStop(1, 'rgba(220, 238, 255, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Передний план — крупные мягкие боке-хлопья снега, летящие по ветру!
        const r = sRng.range(0.34, 0.62);
        const sg = ctx.createRadialGradient(x, y, 0, x, y, r);
        sg.addColorStop(0, 'rgba(255, 255, 255, 0.58)');
        sg.addColorStop(0.5, 'rgba(236, 246, 255, 0.24)');
        sg.addColorStop(1, 'rgba(224, 240, 255, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // 8. Осенний листопад при ясной осени
  if (season === 'autumn' && weather === 'clear') {
    const lRng = new RNG(seed ^ 0xa070);
    const leafCols = ['rgba(206, 128, 42, 0.68)', 'rgba(182, 82, 38, 0.65)', 'rgba(224, 174, 58, 0.62)'];
    for (let i = 0; i < Math.min(460, Math.round(((W * H) / 80) * intensity)); i++) {
      const x = lRng.range(0, W);
      const y = lRng.range(0, H);
      ctx.fillStyle = leafCols[i % leafCols.length];
      ctx.beginPath();
      ctx.ellipse(x, y, 0.17, 0.09, lRng.range(0, Math.PI), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}
