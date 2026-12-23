import * as presets from './presets';
import { ConfettiStage, createConfetti } from './stage';
import type { BurstOptions, ConfettiHandle, EmitOptions, StageOptions } from './types';

let stage: ConfettiStage | null = null;
let stageOptions: StageOptions | undefined;

function defaultStage(): ConfettiStage {
  return (stage ??= new ConfettiStage(stageOptions));
}

export interface Confetti {
  /** Fire a burst on the shared full-page stage. */
  (options?: BurstOptions): ConfettiHandle;
  /** Emit a continuous stream until stopped. */
  emit(options?: EmitOptions): ConfettiHandle;
  cannons(options?: BurstOptions): ConfettiHandle;
  fireworks(options?: presets.FireworksOptions): ConfettiHandle;
  rain(options?: EmitOptions): ConfettiHandle;
  snow(options?: EmitOptions): ConfettiHandle;
  stars(options?: BurstOptions): ConfettiHandle;
  emoji(options?: presets.EmojiOptions): ConfettiHandle;
  stream(options?: EmitOptions): ConfettiHandle;
  streamers(options?: BurstOptions): ConfettiHandle;
  /** Simulated confetti that heaps up and reacts to the pointer. */
  pile(options?: EmitOptions): ConfettiHandle;
  foil(options?: BurstOptions): ConfettiHandle;
  glitter(options?: BurstOptions): ConfettiHandle;
  flutter(options?: EmitOptions): ConfettiHandle;
  gale(options?: EmitOptions): ConfettiHandle;
  popper(options?: BurstOptions): ConfettiHandle;
  goldRain(options?: EmitOptions): ConfettiHandle;
  finale(options?: BurstOptions): ConfettiHandle;
  /** Choreograph several effects and cues on one clock. */
  sequence(steps: readonly presets.SequenceStep[]): ConfettiHandle;
  /** Create a separate stage, for example one confined to an element. */
  create(options?: StageOptions): ConfettiStage;
  /** Configure the shared stage. Replaces it if it already exists. */
  configure(options: StageOptions): void;
  /** The shared full-page stage, created on first use. */
  stage(): ConfettiStage;
  /** Remove everything from the shared stage. */
  clear(): void;
  /** Destroy the shared stage and its canvas. The next call makes a new one. */
  reset(): void;
}

/**
 * Fire confetti over the whole page.
 *
 * ```ts
 * confetti();
 * confetti({ count: 200, origin: button, colors: ['gold', 'white'] });
 * await confetti.fireworks().done;
 * ```
 */
export const confetti: Confetti = Object.assign(
  (options?: BurstOptions) => defaultStage().burst(options),
  {
    emit: (options?: EmitOptions) => defaultStage().emit(options),
    cannons: (options?: BurstOptions) => presets.cannons(defaultStage(), options),
    fireworks: (options?: presets.FireworksOptions) => presets.fireworks(defaultStage(), options),
    rain: (options?: EmitOptions) => presets.rain(defaultStage(), options),
    snow: (options?: EmitOptions) => presets.snow(defaultStage(), options),
    stars: (options?: BurstOptions) => presets.stars(defaultStage(), options),
    emoji: (options?: presets.EmojiOptions) => presets.emoji(defaultStage(), options),
    stream: (options?: EmitOptions) => presets.stream(defaultStage(), options),
    streamers: (options?: BurstOptions) => presets.streamers(defaultStage(), options),
    pile: (options?: EmitOptions) => presets.pile(defaultStage(), options),
    foil: (options?: BurstOptions) => presets.foil(defaultStage(), options),
    glitter: (options?: BurstOptions) => presets.glitter(defaultStage(), options),
    flutter: (options?: EmitOptions) => presets.flutter(defaultStage(), options),
    gale: (options?: EmitOptions) => presets.gale(defaultStage(), options),
    popper: (options?: BurstOptions) => presets.popper(defaultStage(), options),
    goldRain: (options?: EmitOptions) => presets.goldRain(defaultStage(), options),
    finale: (options?: BurstOptions) => presets.finale(defaultStage(), options),
    sequence: (steps: readonly presets.SequenceStep[]) => presets.sequence(defaultStage(), steps),
    create: createConfetti,
    configure(options: StageOptions) {
      stageOptions = options;
      stage?.destroy();
      stage = null;
    },
    stage: defaultStage,
    clear: () => stage?.clear(),
    reset() {
      stage?.destroy();
      stage = null;
    },
  },
);
