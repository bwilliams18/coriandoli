import type { Shape } from './shapes';

/** A fixed value, or a `[min, max]` pair sampled uniformly per particle. */
export type Range = number | readonly [min: number, max: number];

export type ColorSpace = 'srgb' | 'display-p3';
export type RendererKind = 'webgpu' | 'webgl2' | 'canvas2d';

/**
 * How a piece catches the light. `paper` is matte; `foil` is mirror-like
 * metallic film; `holo` shifts hue as it turns; `glitter` sparkles.
 */
export type Material = 'paper' | 'foil' | 'holo' | 'glitter';

/** A box in stage fractions: `0` is the left/top edge, `1` the right/bottom. */
export interface OriginBox {
  x?: number;
  y?: number;
  /** Spawn across this width (stage fraction) instead of from a point. */
  width?: number;
  /** Spawn across this height (stage fraction) instead of from a point. */
  height?: number;
}

/** Anything with viewport coordinates, such as a `MouseEvent` or `Touch`. */
export interface ClientPoint {
  clientX: number;
  clientY: number;
}

export type OriginValue = Element | OriginBox | ClientPoint;

/**
 * Where particles spawn: stage fractions, an element (its centre), a pointer
 * event, or a function returning any of those (re-read as an emitter runs).
 */
export type Origin = OriginValue | (() => OriginValue);

/** A built-in shape name, an emoji or short text, or a custom `Shape`. */
export type ShapeInput = BuiltinShape | Shape | (string & {});

export type BuiltinShape =
  | 'rect'
  | 'square'
  | 'circle'
  | 'triangle'
  | 'diamond'
  | 'hexagon'
  | 'star'
  | 'heart'
  | 'ribbon'
  | 'streamer';

export interface ParticleOptions {
  /** Where particles spawn. Default: `{ x: 0.5, y: 0.55 }`. */
  origin?: Origin;
  /** Launch direction in degrees: 90 is up, 0 is right, 270 is down. */
  angle?: number;
  /** Width of the launch cone in degrees. 360 fires in every direction. */
  spread?: number;
  /** Launch speed in px/s. */
  velocity?: Range;
  /**
   * Multiplier on `velocity`. `'auto'` (default) scales with stage height so
   * the same options look proportionate on a full page and on a small card.
   */
  velocityScale?: number | 'auto';
  /** Downward acceleration in px/s². Negative values float upward. */
  gravity?: number;
  /** Air resistance in 1/s. Terminal fall speed is `gravity / drag`. */
  drag?: Range;
  /** Sideways drift speed in px/s that particles settle into. */
  wind?: number;
  /** How long each particle lives, in ms. */
  lifetime?: Range;
  /** Fraction of the lifetime, at the end, spent fading out (0–1). */
  fade?: number;
  /** Particle width in px. */
  size?: Range;
  /** Height ÷ width for stretchable shapes such as `rect`. */
  aspect?: Range;
  /** Multiplier on `size`. */
  scale?: number;
  /** Size multiplier reached at the end of life. 1 keeps the size constant. */
  endScale?: number;
  /** Any CSS colours: hex, `oklch()`, `color(display-p3 …)`, named, etc. */
  colors?: readonly string[];
  /** Shapes to pick from. Repeat an entry to weight it. */
  shapes?: readonly ShapeInput[];
  /** Overall opacity (0–1). */
  opacity?: number;
  /** In-plane rotation speed in degrees/s. */
  spin?: Range;
  /** Flip speed in revolutions/s (the 3D paper tumble). */
  tumble?: Range;
  /**
   * How strongly the air pushes on the face of a piece (0–1). This is what
   * makes paper flutter: a tilted piece slides sideways, a face-on piece hangs
   * in the air and an edge-on piece drops. 0 gives a plain ballistic fall.
   */
  flutter?: number;
  /**
   * Strength of the turbulent air, in px/s: gusts and eddies that carry
   * neighbouring pieces together. 0 gives still air.
   */
  turbulence?: number;
  /** Size of the gusts and eddies: 2 makes them twice as wide, 0.5 half. Default 1. */
  turbulenceScale?: number;
  /** How fast the air churns: 0 freezes the pattern, 2 doubles its pace. Default 1. */
  turbulenceSpeed?: number;
  /** An extra, purely sinusoidal side-to-side sway, in px. */
  sway?: Range;
  /** Sway frequency in Hz. */
  swayFrequency?: Range;
  /** How curled each piece of paper is, in radians, so highlights roll across it. */
  bend?: Range;
  /**
   * Darkness of the soft shadow a piece casts on the surface it lands on
   * (0–1). Only pieces that land (`landOn`, or `simulate`) cast one.
   */
  shadow?: number;
  /** Size of that shadow relative to the piece. Default 1. */
  shadowSize?: number;
  /** Brightness of highlights, glints and reflections. Default 1; 0 is matte. */
  shine?: number;
  /** Strength of the light/dark shading as a piece flips (0–1). */
  shading?: number;
  /** Disable the 3D tumble and shading: particles stay face-on. */
  flat?: boolean;
  /** Surface finish. Pass several to mix them. */
  material?: Material | readonly Material[];
  /**
   * How much of the launch speed goes toward or away from the viewer (0–1).
   * Nearer pieces look bigger, move faster and drift out of focus.
   */
  depth?: number;
  /** Strength of the out-of-focus blur on near and far pieces. 0 disables it. */
  blur?: number;
  /** Smear fast pieces along their motion. 1 is a full 60 Hz shutter, 0 disables it. */
  motionBlur?: number;
  /**
   * Edges pieces come to rest on: `'floor'` (the bottom of the stage) and/or
   * elements, whose top edges are measured at launch.
   */
  landOn?: readonly ('floor' | Element)[];
  /** How long a landed piece rests before it is gone, in ms. */
  rest?: Range;
  /** Length of `'streamer'` shapes in px. */
  streamerLength?: Range;
  /** How far streamers wave from side to side, in px. */
  curl?: Range;
  /**
   * Run these pieces in the stateful simulation instead of the analytic
   * engine: they collide with the floor, colliders and each other, pile up,
   * and react to the pointer. Not available on timeline stages.
   */
  simulate?: boolean;
  /** Vibrate the device at launch (ms, or a pattern), where supported. */
  vibrate?: number | readonly number[];
  /** Seed for reproducible bursts. Random by default. */
  seed?: number;
  /** Cancels the effect when aborted. */
  signal?: AbortSignal;
  /**
   * What to do when the user prefers reduced motion. `'reduce'` (default)
   * fires fewer, calmer particles; `'skip'` fires none; `'ignore'` opts out.
   */
  reducedMotion?: 'reduce' | 'skip' | 'ignore';
}

export interface BurstOptions extends ParticleOptions {
  /** Number of particles. */
  count?: number;
  /** Wait this long before the first particle, in ms. */
  delay?: number;
  /** Spread the launches over this many ms instead of all at once. */
  duration?: number;
}

export interface EmitOptions extends ParticleOptions {
  /** Particles per second. */
  rate?: number;
  /** Wait this long before starting, in ms. */
  delay?: number;
  /** How long to keep emitting, in ms. Default: until stopped. */
  duration?: number;
}

export interface StageOptions {
  /**
   * What to cover. Omit (or pass `'viewport'`) for the whole page, or pass an
   * element to confine confetti to that component.
   */
  target?: Element | 'viewport';
  /**
   * `'top'` renders in the browser's top layer, above every z-index, dialog
   * and stacking context. `'inline'` inserts the canvas inside the target so
   * it clips and stacks with it. Default: `'top'` for the viewport,
   * `'inline'` for elements.
   */
  layer?: 'top' | 'inline';
  /** z-index for `'inline'` canvases (and the no-Popover fallback). */
  zIndex?: number | string;
  /** Render into your own canvas. You own its size, position and lifetime. */
  canvas?: HTMLCanvasElement;
  /** `'auto'` (default) picks the best available: WebGPU, then WebGL2, then Canvas 2D. */
  renderer?: 'auto' | RendererKind;
  /**
   * Render from a worker so confetti keeps moving while the main thread is
   * busy. `'auto'` (default) uses one when the browser supports it and the
   * stage owns its canvas; live stages only.
   */
  worker?: boolean | 'auto';
  /**
   * `'live'` (default) plays effects as they are fired. `'timeline'` makes
   * the stage a scrubbable composition: effects are placed on a timeline
   * starting at zero and you control time with `seek`, `play` and `drive`.
   */
  mode?: 'live' | 'timeline';
  /** Settings for pieces fired with `simulate: true`. */
  simulation?: SimulationOptions;
  /** `'auto'` (default) uses Display-P3 on wide-gamut screens. */
  colorSpace?: 'auto' | ColorSpace;
  /**
   * Let highlights on foil, holo and glitter shine brighter than white on HDR
   * displays. `'auto'` (default) turns it on where the display and renderer
   * support it (WebGPU only).
   */
  hdr?: boolean | 'auto';
  /** How many times brighter than white an HDR highlight may be. Default 3. */
  hdrHeadroom?: number;
  /**
   * Where the light comes from, in degrees round the screen: 90 is straight
   * above, 180 from the left, 0 from the right. Default 120 (up and to the left).
   */
  light?: number;
  /** Cap on device pixel ratio. Default: 2. */
  maxPixelRatio?: number;
  /** Defaults applied to every burst and emitter on this stage. */
  defaults?: BurstOptions;
}

export interface ConfettiHandle {
  /** Resolves when every particle has finished, or on cancel. Never rejects. */
  readonly done: Promise<void>;
  /** Stop launching new particles and let the ones in the air finish. */
  stop(): void;
  /** Remove everything immediately. */
  cancel(): void;
}

export interface SimulationOptions {
  /** Most simulated pieces alive at once; the oldest are recycled. Default 20000. */
  maxParticles?: number;
  /** Pieces land on the bottom edge of the stage. Default true. */
  floor?: boolean;
  /** Pieces bounce off the left and right edges. Default false. */
  walls?: boolean;
  /** Elements pieces collide with. Re-measured every frame, so they can move. */
  colliders?: readonly Element[];
  /**
   * Let the pointer stir the air: moving it leaves a wake that carries pieces
   * along and curls them aside. `true` (default) uses a 90 px radius; pass an
   * object to tune it, or `false` to disable.
   */
  pointer?: boolean | { radius?: number; strength?: number };
  /** How hard each burst shoves the air outward. Default 1; 0 turns it off. */
  blast?: number;
  /** Bounciness on impact, 0–1. Default 0.2. */
  restitution?: number;
  /** How quickly sliding pieces stop, 0–1. Default 0.5. */
  friction?: number;
}
