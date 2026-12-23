import type { Range } from './types';

/** A function returning a uniform random number in [0, 1). */
export type Rng = () => number;

/** mulberry32: tiny, fast, and good enough for scattering paper. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomSeed(): number {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    return crypto.getRandomValues(new Uint32Array(1))[0]!;
  }
  return (Math.random() * 4294967296) >>> 0;
}

/** Draw a value from a `Range` (a fixed number or a `[min, max]` pair). */
export function pick(range: Range, rng: Rng): number {
  if (typeof range === 'number') return range;
  return range[0] + (range[1] - range[0]) * rng();
}

export function scaleRange(range: Range, factor: number): Range {
  if (typeof range === 'number') return range * factor;
  return [range[0] * factor, range[1] * factor];
}
