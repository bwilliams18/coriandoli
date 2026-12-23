import type { ColorSpace } from './types';

/** Non-premultiplied, gamma-encoded components in 0–1. */
export type RGBA = readonly [r: number, g: number, b: number, a: number];

const WHITE: RGBA = [1, 1, 1, 1];
const cache = new Map<string, RGBA>();
const probes = new Map<ColorSpace, CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null>();

type Probe = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function probe(space: ColorSpace): Probe | null {
  const cached = probes.get(space);
  if (cached !== undefined) return cached;
  let ctx: Probe | null = null;
  try {
    const settings = { colorSpace: space, willReadFrequently: true } as const;
    if (typeof OffscreenCanvas !== 'undefined') {
      ctx = new OffscreenCanvas(1, 1).getContext('2d', settings) as Probe | null;
    } else if (typeof document !== 'undefined') {
      ctx = document.createElement('canvas').getContext('2d', settings) as Probe | null;
    }
  } catch {
    ctx = null;
  }
  probes.set(space, ctx);
  return ctx;
}

function parseHex(input: string): RGBA | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(input.trim());
  if (!m) return null;
  let hex = m[1]!;
  if (hex.length <= 4) hex = [...hex].map((c) => c + c).join('');
  const n = parseInt(hex.padEnd(8, 'f'), 16);
  return [((n >>> 24) & 255) / 255, ((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * Parse any CSS colour into the given colour space. The browser does the
 * work, so everything it understands is supported: `oklch()`, `color-mix()`,
 * `color(display-p3 …)`, named colours, relative colours and so on.
 */
export function parseColor(input: string, space: ColorSpace = 'srgb'): RGBA {
  const key = space + '|' + input;
  const hit = cache.get(key);
  if (hit) return hit;

  let out: RGBA | null = null;
  const ctx = probe(space);
  if (ctx) {
    // An invalid colour leaves fillStyle untouched; two sentinels expose it.
    ctx.fillStyle = '#000001';
    ctx.fillStyle = input;
    const first = ctx.fillStyle;
    ctx.fillStyle = '#000002';
    ctx.fillStyle = input;
    if (first === ctx.fillStyle) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1, { colorSpace: space }).data;
      out = [d[0]! / 255, d[1]! / 255, d[2]! / 255, d[3]! / 255];
    }
  } else {
    out = parseHex(input);
  }

  if (!out) {
    console.warn(`[coriandoli] Could not parse colour "${input}"; using white.`);
    out = WHITE;
  }
  cache.set(key, out);
  return out;
}

/** True when the screen and the browser can both show Display-P3. */
export function supportsP3(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(color-gamut: p3)').matches;
  } catch {
    return false;
  }
}

/** Whether the display can show colours brighter than standard white. */
export function supportsHDR(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(dynamic-range: high)').matches;
}
