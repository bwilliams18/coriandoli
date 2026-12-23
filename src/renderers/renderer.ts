import type { SimPool } from '../sim/pool';
import type { AtlasData } from '../shapes';
import type { ColorSpace, RendererKind } from '../types';

/** @internal */
export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

/** @internal One batch of analytic particles sharing a start time. */
export interface Burst {
  id: number;
  data: Float32Array;
  count: number;
  /** The first `quads` particles are flat pieces; the rest are streamers. */
  quads: number;
  /** Stage-clock time (s) at which this burst's own clock reads zero. */
  start: number;
  /** Particles spawning later than this (s after `start`) are suppressed. */
  cutoff: number;
  /** Renderer-private resources. */
  gpu?: unknown;
}

/** @internal */
export interface Frame {
  bursts: readonly Burst[];
  /** The stateful simulation, when it has anything alive. */
  sim: SimPool | null;
  /** Stage clock in seconds. */
  clock: number;
  /** Stage size in CSS px. */
  width: number;
  height: number;
}

/** @internal */
export interface RendererInit {
  canvas: AnyCanvas;
  colorSpace: ColorSpace;
  atlas: () => AtlasData;
  onLost: () => void;
}

/** @internal */
export interface Renderer {
  readonly kind: RendererKind;
  /** Largest backing-store edge this renderer can draw to. */
  readonly maxSize: number;
  /** True when this renderer advances the simulation itself (on the GPU). */
  readonly simulates: boolean;
  render(frame: Frame): void;
  /** Free anything held for a burst that has finished. */
  release(burst: Burst): void;
  destroy(): void;
}
