/**
 * Детерминированный PRNG (mulberry32).
 * По одному целому числу seed всегда выдаёт идентичную последовательность.
 */
export class RNG {
  private state: number;

  constructor(seed: number) {
    this.state = (seed | 0) || 1;
  }

  /** Число в диапазоне [0, 1) */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Вещественное число в [min, max) */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Целое число в [min, max] включительно */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /** true с вероятностью p (0..1) */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Случайный элемент массива */
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }

  /** Взвешенный выбор */
  weightedPick<T>(items: readonly { value: T; weight: number }[]): T {
    let total = 0;
    for (const item of items) total += item.weight;
    let r = this.next() * total;
    for (const item of items) {
      r -= item.weight;
      if (r <= 0) return item.value;
    }
    return items[items.length - 1].value;
  }

  /** Перемешивает копию массива (Фишер–Йетс) */
  shuffle<T>(items: readonly T[]): T[] {
    const copy = items.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  /**
   * Создаёт независимый дочерний генератор с «солью».
   * Позволяет менять мебель или декор, не сбивая рандом улиц и домов.
   */
  fork(salt: number): RNG {
    const mixed = Math.imul(this.state ^ salt, 0x27d4eb2d) ^ (salt << 13);
    return new RNG(mixed);
  }
}
