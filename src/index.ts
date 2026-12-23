export { confetti, type Confetti } from './confetti';
export { confetti as default } from './confetti';
export { ConfettiStage, createConfetti, type CapturedFrame, type TimeSource } from './stage';
export { defaults, palettes, type ResolvedOptions } from './defaults';
export * as presets from './presets';
export { sequence } from './presets';
export type { EmojiOptions, FireworksOptions, PresetName, SequenceStep } from './presets';
export {
  shapeFromDraw,
  shapeFromImage,
  shapeFromPath,
  shapeFromText,
  type ImageShapeOptions,
  type PathShapeOptions,
  type Shape,
  type TextShapeOptions,
} from './shapes';
export { parseColor, type RGBA } from './color';
export { createRng, type Rng } from './rng';
export { STRIDE, buildParticles, createState, evaluate, type ParticleState } from './particles';
export type {
  BuiltinShape,
  BurstOptions,
  ClientPoint,
  ColorSpace,
  ConfettiHandle,
  EmitOptions,
  Material,
  Origin,
  OriginBox,
  OriginValue,
  ParticleOptions,
  Range,
  RendererKind,
  ShapeInput,
  SimulationOptions,
  StageOptions,
} from './types';
