import { palettes } from './defaults';
import { createRng, randomSeed } from './rng';
import type { ConfettiStage } from './stage';
import type { BurstOptions, ConfettiHandle, EmitOptions } from './types';

/** Treat several effects as one. */
export function group(handles: readonly ConfettiHandle[]): ConfettiHandle {
  return {
    done: Promise.all(handles.map((h) => h.done)).then(() => undefined),
    stop: () => handles.forEach((h) => h.stop()),
    cancel: () => handles.forEach((h) => h.cancel()),
  };
}

/** Two cannons firing inward from the bottom corners. */
export function cannons(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  const base: BurstOptions = { count: 90, spread: 50, velocity: [900, 2300], ...options };
  return group([
    stage.burst({ origin: { x: 0, y: 1 }, angle: 60, ...base }),
    stage.burst({ origin: { x: 1, y: 1 }, angle: 120, ...base }),
  ]);
}

export interface FireworksOptions extends BurstOptions {
  /** Number of shells. Default 6. */
  shells?: number;
  /** Time between shells in ms. Default 320. */
  interval?: number;
}

/** A volley of shells bursting across the upper half of the stage. */
export function fireworks(stage: ConfettiStage, options: FireworksOptions = {}): ConfettiHandle {
  const { shells = 6, interval = 320, ...rest } = options;
  const rng = createRng(rest.seed ?? randomSeed());
  const colors = rest.colors ?? palettes.neon;
  const handles: ConfettiHandle[] = [];
  for (let i = 0; i < shells; i++) {
    const color = colors[Math.floor(rng() * colors.length)]!;
    handles.push(
      stage.burst({
        count: 110,
        spread: 360,
        velocity: [60, 760],
        gravity: 240,
        drag: [2.6, 3.4],
        lifetime: [1100, 2000],
        fade: 0.6,
        size: [3, 6],
        endScale: 0.4,
        shapes: ['circle'],
        sway: 0,
        flat: true,
        ...rest,
        colors: [color, color, `color-mix(in oklch, ${color}, white 65%)`],
        origin: { x: 0.12 + rng() * 0.76, y: 0.12 + rng() * 0.38 },
        delay: (rest.delay ?? 0) + i * interval * (0.7 + rng() * 0.6),
        seed: Math.floor(rng() * 2 ** 32),
      }),
    );
  }
  return group(handles);
}

/** Confetti falling from above the whole width of the stage. */
export function rain(stage: ConfettiStage, options: EmitOptions = {}): ConfettiHandle {
  return stage.emit({
    rate: 50,
    duration: 4000,
    origin: { x: -0.1, y: -0.05, width: 1.2 },
    angle: 270,
    spread: 40,
    velocity: [0, 220],
    velocityScale: 1,
    lifetime: [4500, 6500],
    ...options,
  });
}

/** Slow, drifting snowfall. */
export function snow(stage: ConfettiStage, options: EmitOptions = {}): ConfettiHandle {
  return stage.emit({
    rate: 28,
    duration: 8000,
    origin: { x: -0.1, y: -0.03, width: 1.2 },
    angle: 270,
    spread: 30,
    velocity: [0, 40],
    velocityScale: 1,
    gravity: 110,
    drag: [1.2, 2.2],
    wind: 18,
    lifetime: [9000, 14000],
    fade: 0.15,
    size: [3, 8],
    shapes: ['circle'],
    colors: palettes.snow,
    opacity: 0.9,
    spin: 0,
    sway: [14, 42],
    swayFrequency: [0.2, 0.5],
    flat: true,
    ...options,
  });
}

/** A slow burst of golden stars. */
export function stars(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  return stage.burst({
    count: 60,
    spread: 360,
    velocity: [200, 950],
    gravity: 340,
    size: [10, 22],
    shapes: ['star'],
    colors: palettes.gold,
    tumble: [0.3, 1.2],
    spin: [-200, 200],
    ...options,
  });
}

export interface EmojiOptions extends BurstOptions {
  /** Emoji to throw. */
  emojis?: readonly string[];
}

/** A burst of emoji. */
export function emoji(stage: ConfettiStage, options: EmojiOptions = {}): ConfettiHandle {
  const { emojis = ['🎉', '🥳', '✨', '🎊', '💖'], ...rest } = options;
  return stage.burst({
    count: 45,
    size: [22, 36],
    shapes: emojis,
    spin: [-200, 200],
    tumble: [0.2, 0.8],
    shading: 0,
    ...rest,
  });
}

/** Sustained streams from both sides, like stage confetti blowers. */
export function stream(stage: ConfettiStage, options: EmitOptions = {}): ConfettiHandle {
  const base: EmitOptions = { rate: 70, duration: 2500, spread: 45, velocity: [700, 1900], ...options };
  return group([
    stage.emit({ origin: { x: 0, y: 0.65 }, angle: 55, ...base }),
    stage.emit({ origin: { x: 1, y: 0.65 }, angle: 125, ...base }),
  ]);
}

/** The plain default burst, for symmetry with the other presets. */
export function burst(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  return stage.burst(options);
}


/** Foil streamers and confetti fired from both bottom corners. */
export function streamers(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  const ribbons: BurstOptions = {
    count: 26,
    spread: 40,
    velocity: [1300, 2600],
    shapes: ['streamer'],
    material: 'foil',
    // Live stages give streamers real rope physics, so they drape and pile; timelines keep the seekable arc.
    simulate: stage.mode === 'live',
    lifetime: stage.mode === 'live' ? [6000, 9000] : [3200, 4600],
    fade: 0.12,
    ...options,
  };
  const pieces: BurstOptions = { count: 70, spread: 55, velocity: [900, 2300], ...options, shapes: options.shapes };
  if (!pieces.shapes) delete pieces.shapes;
  return group([
    stage.burst({ origin: { x: 0, y: 1 }, angle: 62, ...ribbons }),
    stage.burst({ origin: { x: 1, y: 1 }, angle: 118, ...ribbons }),
    stage.burst({ origin: { x: 0, y: 1 }, angle: 60, ...pieces }),
    stage.burst({ origin: { x: 1, y: 1 }, angle: 120, ...pieces }),
  ]);
}

/**
 * Simulated confetti that pours in, collides, and heaps up on the floor (and
 * on the stage's colliders), where the pointer can push it around.
 */
export function pile(stage: ConfettiStage, options: EmitOptions = {}): ConfettiHandle {
  return stage.emit({
    rate: 260,
    duration: 3500,
    origin: { x: 0.05, y: -0.05, width: 0.9 },
    angle: 270,
    spread: 50,
    velocity: [0, 260],
    velocityScale: 1,
    lifetime: [11000, 15000],
    fade: 0.08,
    simulate: true,
    ...options,
  });
}

/** Big sheets of mirror and holographic foil that flash as they turn, and land with shadows. */
export function foil(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  const base: BurstOptions = {
    count: 80,
    spread: 60,
    velocity: [900, 2200],
    size: [14, 26],
    aspect: [0.5, 0.8],
    shapes: ['rect'],
    material: ['foil', 'foil', 'holo'],
    colors: ['#ffd76a', '#f4f4f8', '#ff8fb3', '#8fd3ff'],
    tumble: [1.5, 4],
    bend: [0.3, 0.9],
    shine: 1.4,
    lifetime: [5200, 7000],
    landOn: ['floor'],
    shadow: 0.7,
    ...options,
  };
  return group([
    stage.burst({ origin: { x: 0.1, y: 1 }, angle: 68, ...base }),
    stage.burst({ origin: { x: 0.9, y: 1 }, angle: 112, ...base }),
  ]);
}

/** A cloud of fine glitter that hangs in the air and sparkles. */
export function glitter(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  return stage.burst({
    count: 900,
    origin: { x: 0.5, y: 0.42 },
    spread: 360,
    velocity: [80, 1100],
    gravity: 260,
    drag: [3.2, 5],
    size: [2.5, 6],
    shapes: ['rect', 'hexagon'],
    material: 'glitter',
    colors: palettes.gold,
    tumble: [3, 9],
    turbulence: 110,
    turbulenceScale: 0.6,
    shine: 1.6,
    lifetime: [3800, 6200],
    fade: 0.5,
    ...options,
  });
}

/** Large paper let go from above: it rocks, glides and takes its time, then settles. */
export function flutter(stage: ConfettiStage, options: EmitOptions = {}): ConfettiHandle {
  return stage.emit({
    rate: 34,
    duration: 3200,
    origin: { x: 0, y: -0.06, width: 1 },
    angle: 270,
    spread: 60,
    velocity: [0, 120],
    velocityScale: 1,
    gravity: 520,
    drag: [2.4, 3.6],
    size: [16, 30],
    aspect: [0.55, 0.9],
    shapes: ['rect'],
    tumble: [1, 3],
    flutter: 1,
    turbulence: 70,
    bend: [0.4, 1],
    lifetime: [9000, 12000],
    landOn: ['floor'],
    shadow: 0.7,
    shadowSize: 1.2,
    ...options,
  });
}

/** Confetti caught in a gale: wide gusts fling whole swathes of it sideways together. */
export function gale(stage: ConfettiStage, options: EmitOptions = {}): ConfettiHandle {
  return stage.emit({
    rate: 150,
    duration: 3500,
    origin: { x: -0.1, y: 0, height: 0.7 },
    angle: 350,
    spread: 50,
    velocity: [200, 900],
    velocityScale: 1,
    gravity: 380,
    wind: 520,
    drag: [2.2, 3.4],
    turbulence: 190,
    turbulenceScale: 1.8,
    turbulenceSpeed: 1.6,
    lifetime: [4200, 6000],
    ...options,
  });
}

/** A party popper: streamers and confetti thrown from one point. */
export function popper(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  const live = stage.mode === 'live';
  const at: BurstOptions = { origin: { x: 0.5, y: 0.85 }, angle: 90, ...options };
  return group([
    stage.burst({
      count: 16,
      spread: 70,
      velocity: [1100, 2300],
      shapes: ['streamer'],
      streamerLength: [160, 320],
      simulate: live,
      lifetime: live ? [7000, 10000] : [3200, 4600],
      fade: 0.12,
      ...at,
    }),
    stage.burst({ count: 120, spread: 80, velocity: [500, 2000], size: [5, 11], ...at, shapes: options.shapes ?? ['rect', 'circle', 'triangle'] }),
  ]);
}

/** A slow fall of gold foil that gathers on the floor. */
export function goldRain(stage: ConfettiStage, options: EmitOptions = {}): ConfettiHandle {
  return stage.emit({
    rate: 60,
    duration: 4000,
    origin: { x: -0.05, y: -0.05, width: 1.1 },
    angle: 270,
    spread: 40,
    velocity: [0, 200],
    velocityScale: 1,
    gravity: 600,
    size: [8, 16],
    material: 'foil',
    colors: palettes.gold,
    shine: 1.3,
    lifetime: [8000, 11000],
    landOn: ['floor'],
    rest: [3000, 5000],
    shadow: 0.7,
    ...options,
  });
}

/** Everything at once: cannons, then foil, fireworks, streamers and glitter. */
export function finale(stage: ConfettiStage, options: BurstOptions = {}): ConfettiHandle {
  return sequence(stage, [
    { at: 0, preset: 'cannons', options },
    { at: 350, preset: 'foil', options },
    { at: 700, preset: 'fireworks', options },
    { at: 1100, preset: 'streamers', options },
    { at: 1900, preset: 'glitter', options },
    { at: 2400, preset: 'cannons', options },
  ]);
}

const named = {
  burst,
  cannons,
  fireworks,
  rain,
  snow,
  stars,
  emoji,
  stream,
  streamers,
  pile,
  foil,
  glitter,
  flutter,
  gale,
  popper,
  goldRain,
  finale,
};

/** The name of a built-in preset. */
export type PresetName = keyof typeof named;

/** Run a preset by name. Unknown names fire the default burst. */
export function run(stage: ConfettiStage, name: string | null | undefined, options?: BurstOptions): ConfettiHandle {
  const preset = (named as Record<string, (stage: ConfettiStage, options?: BurstOptions) => ConfettiHandle>)[name ?? ''];
  return (preset ?? burst)(stage, options);
}

export interface SequenceStep {
  /** When this step happens, in ms from the start of the sequence. */
  at: number;
  /** A burst to fire. */
  burst?: BurstOptions;
  /** A stream to start. */
  emit?: EmitOptions;
  /** A preset to run, with `options`. */
  preset?: PresetName;
  options?: BurstOptions & EmitOptions;
  /** Called at this moment: play a sound, trigger haptics, update the page. */
  cue?: () => void;
}

/**
 * Choreograph effects on one clock. Everything is scheduled on the stage's
 * own time, so steps stay in sync with each other through pauses, slow
 * motion and scrubbing, and cues fire on the frame their step starts.
 *
 * ```ts
 * sequence(stage, [
 *   { at: 0, preset: 'cannons', cue: () => pop.play() },
 *   { at: 400, burst: { count: 200, material: 'foil' } },
 *   { at: 900, preset: 'fireworks', options: { shells: 4 } },
 * ]);
 * ```
 */
export function sequence(stage: ConfettiStage, steps: readonly SequenceStep[]): ConfettiHandle {
  const handles: ConfettiHandle[] = [];
  const cues: (() => void)[] = [];
  for (const step of steps) {
    const delay = (options: { delay?: number } = {}) => ({ ...options, delay: step.at + (options.delay ?? 0) });
    if (step.burst) handles.push(stage.burst(delay(step.burst)));
    if (step.emit) handles.push(stage.emit(delay(step.emit)));
    if (step.preset) handles.push(run(stage, step.preset, delay(step.options)));
    if (step.cue) cues.push(stage.cue(step.at, step.cue));
  }
  const all = group(handles);
  return {
    done: all.done,
    stop: all.stop,
    cancel() {
      cues.forEach((cancel) => cancel());
      all.cancel();
    },
  };
}
