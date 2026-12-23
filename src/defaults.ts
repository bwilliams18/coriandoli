import type { BurstOptions, Material, Origin, Range, ShapeInput } from './types';

/** Ready-made colour sets. Chroma is pushed past sRGB where P3 can show it. */
export const palettes = {
  party: [
    'oklch(68% 0.26 22)',
    'oklch(80% 0.19 70)',
    'oklch(90% 0.19 102)',
    'oklch(78% 0.24 150)',
    'oklch(72% 0.17 235)',
    'oklch(62% 0.26 292)',
    'oklch(72% 0.27 345)',
  ],
  pastel: [
    'oklch(88% 0.08 15)',
    'oklch(91% 0.08 85)',
    'oklch(90% 0.09 150)',
    'oklch(88% 0.07 220)',
    'oklch(86% 0.08 300)',
  ],
  gold: [
    'oklch(88% 0.16 95)',
    'oklch(80% 0.16 82)',
    'oklch(70% 0.14 72)',
    'oklch(95% 0.07 98)',
  ],
  neon: [
    'oklch(90% 0.3 142)',
    'oklch(72% 0.32 328)',
    'oklch(85% 0.2 200)',
    'oklch(95% 0.22 108)',
    'oklch(68% 0.3 22)',
  ],
  snow: ['#ffffff', 'oklch(96% 0.02 230)', 'oklch(92% 0.04 235)'],
  pride: ['#e40303', '#ff8c00', '#ffed00', '#008026', '#24408e', '#732982'],
  mono: ['#ffffff', '#d4d4d8', '#71717a', '#27272a'],
} satisfies Record<string, readonly string[]>;

export interface ResolvedOptions {
  count: number;
  delay: number;
  duration: number;
  origin: Origin;
  angle: number;
  spread: number;
  velocity: Range;
  velocityScale: number | 'auto';
  gravity: number;
  drag: Range;
  wind: number;
  lifetime: Range;
  fade: number;
  size: Range;
  aspect: Range;
  scale: number;
  endScale: number;
  colors: readonly string[];
  shapes: readonly ShapeInput[];
  opacity: number;
  spin: Range;
  tumble: Range;
  flutter: number;
  turbulence: number;
  turbulenceScale: number;
  turbulenceSpeed: number;
  shadowSize: number;
  shine: number;
  sway: Range;
  bend: Range;
  shadow: number;
  swayFrequency: Range;
  shading: number;
  flat: boolean;
  material: Material | readonly Material[];
  depth: number;
  blur: number;
  motionBlur: number;
  landOn: readonly ('floor' | Element)[];
  rest: Range;
  streamerLength: Range;
  curl: Range;
  simulate: boolean;
  vibrate: number | readonly number[] | undefined;
  seed: number | undefined;
  signal: AbortSignal | undefined;
  reducedMotion: 'reduce' | 'skip' | 'ignore';
}

export const defaults: ResolvedOptions = {
  count: 120,
  delay: 0,
  duration: 0,
  origin: { x: 0.5, y: 0.55 },
  angle: 90,
  spread: 75,
  velocity: [450, 1500],
  velocityScale: 'auto',
  gravity: 750,
  drag: [2.2, 3.8],
  wind: 0,
  lifetime: [2600, 4200],
  fade: 0.3,
  size: [7, 13],
  aspect: [0.45, 1],
  scale: 1,
  endScale: 1,
  colors: palettes.party,
  shapes: ['rect', 'rect', 'circle'],
  opacity: 1,
  spin: [-540, 540],
  tumble: [1, 5],
  flutter: 0.75,
  turbulence: 45,
  turbulenceScale: 1,
  turbulenceSpeed: 1,
  shadowSize: 1,
  shine: 1,
  sway: [0, 5],
  bend: [0.1, 0.55],
  shadow: 0.55,
  swayFrequency: [0.6, 1.6],
  shading: 0.45,
  flat: false,
  material: 'paper',
  depth: 0.3,
  blur: 1,
  motionBlur: 0.5,
  landOn: [],
  rest: [1500, 3500],
  streamerLength: [90, 200],
  curl: [6, 18],
  simulate: false,
  vibrate: undefined,
  seed: undefined,
  signal: undefined,
  reducedMotion: 'reduce',
};

/** Layer option objects left to right, ignoring `undefined` values. */
export function mergeOptions(...layers: (BurstOptions | undefined)[]): ResolvedOptions {
  const out = { ...defaults } as Record<string, unknown>;
  for (const layer of layers) {
    if (!layer) continue;
    for (const key in layer) {
      const value = (layer as Record<string, unknown>)[key];
      if (value !== undefined) out[key] = value;
    }
  }
  return out as unknown as ResolvedOptions;
}
