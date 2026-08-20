/**
 * Deterministic pseudo-random number generator (mulberry32).
 *
 * Every value in the synthetic dataset comes from here. `Math.random()`,
 * `Date.now()` and random UUIDs are banned in generator code — the same seed
 * must reproduce byte-identical output on any machine, forever.
 */

/** FNV-1a, 32-bit. Turns a stream label into a stable seed offset. */
function hashLabel(label: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < label.length; i += 1) {
    hash ^= label.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export class Prng {
  private state: number;
  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.state = this.seed;
  }

  /** Uniform in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform integer in [min, max], both inclusive. */
  int(min: number, max: number): number {
    if (max < min) throw new RangeError(`int(${min}, ${max}): empty range`);
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(probability = 0.5): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError("pick() on an empty array");
    return items[this.int(0, items.length - 1)] as T;
  }

  /** Weighted choice. Weights need not sum to 1; they must be positive. */
  weighted<T>(entries: ReadonlyArray<readonly [T, number]>): T {
    if (entries.length === 0) throw new RangeError("weighted() on an empty array");
    let total = 0;
    for (const [, weight] of entries) {
      if (weight <= 0) throw new RangeError("weighted() requires positive weights");
      total += weight;
    }
    let roll = this.next() * total;
    for (const [value, weight] of entries) {
      roll -= weight;
      if (roll < 0) return value;
    }
    return entries[entries.length - 1]?.[0] as T;
  }

  /** Fisher-Yates, in place, deterministic. Returns the same array. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i -= 1) {
      const j = this.int(0, i);
      const a = items[i] as T;
      const b = items[j] as T;
      items[i] = b;
      items[j] = a;
    }
    return items;
  }

  /**
   * A named sub-stream derived from this generator's seed.
   *
   * Use one per generation stage so that adding a stage later cannot shift the
   * numbers every other stage draws — the property that keeps committed
   * fixtures stable as the generator grows.
   */
  fork(label: string): Prng {
    return new Prng((this.seed ^ hashLabel(label)) >>> 0);
  }
}
