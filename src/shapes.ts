import type { BuiltinShape, ShapeInput } from './types';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** @internal How a shape is rasterised into the atlas. */
export type ShapeSource =
  | { kind: 'path'; d: string; viewBox: readonly [number, number, number, number]; fillRule: CanvasFillRule }
  | { kind: 'text'; text: string; font: string }
  | { kind: 'image'; image: CanvasImageSource }
  | { kind: 'draw'; draw: (ctx: Ctx2D, size: number) => void };

/** A particle shape. Create one with the `shapeFrom…` helpers. */
export interface Shape {
  /** @internal Atlas cell index. */
  readonly id: number;
  /** Height ÷ width. */
  readonly aspect: number;
  /** Whether the burst's `aspect` option may stretch this shape. */
  readonly stretch: boolean;
  /** Tinted shapes take the burst's colours; untinted ones keep their own. */
  readonly tinted: boolean;
  /** Drawn as a long trailing ribbon rather than a flat piece. */
  readonly streamer: boolean;
  /** @internal */
  readonly source: ShapeSource;
}

// ── Registry ────────────────────────────────────────────────────────────────

const registry: Shape[] = [];
let version = 0;

function register(source: ShapeSource, aspect: number, tinted: boolean, stretch = false, streamer = false): Shape {
  const shape: Shape = Object.freeze({ id: registry.length, aspect, stretch, tinted, streamer, source });
  registry.push(shape);
  version++;
  return shape;
}

export interface PathShapeOptions {
  /** The path's coordinate box as `[x, y, width, height]`. Default `[0, 0, 100, 100]`. */
  viewBox?: readonly [number, number, number, number];
  /** Height ÷ width when drawn. Defaults to the viewBox's proportions. */
  aspect?: number;
  fillRule?: CanvasFillRule;
}

/** A shape from SVG path data. It is filled with the burst's colours. */
export function shapeFromPath(d: string, options: PathShapeOptions = {}): Shape {
  const viewBox = options.viewBox ?? [0, 0, 100, 100];
  const aspect = options.aspect ?? viewBox[3] / viewBox[2];
  return register({ kind: 'path', d, viewBox, fillRule: options.fillRule ?? 'nonzero' }, aspect, true);
}

export interface TextShapeOptions {
  /** A CSS font-family (and optional weight/style), e.g. `'bold Georgia'`. */
  font?: string;
  /** Tint with the burst's colours. Default: false for emoji, true for other text. */
  tint?: boolean;
}

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const DEFAULT_FONT =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", system-ui, sans-serif';

/** A shape from an emoji or a short piece of text. */
export function shapeFromText(text: string, options: TextShapeOptions = {}): Shape {
  const tinted = options.tint ?? !EMOJI.test(text);
  return register({ kind: 'text', text, font: options.font ?? `bold ${DEFAULT_FONT}` }, 1, tinted);
}

export interface ImageShapeOptions {
  /** Height ÷ width. Default 1. */
  aspect?: number;
  /** Use the image's alpha as a mask and fill it with the burst's colours. */
  tint?: boolean;
}

/** A shape from an image, bitmap, canvas or video frame (captured now). */
export function shapeFromImage(image: CanvasImageSource, options: ImageShapeOptions = {}): Shape {
  return register({ kind: 'image', image }, options.aspect ?? 1, options.tint ?? false);
}

/** A shape drawn with Canvas 2D calls into a `size`×`size` box. */
export function shapeFromDraw(
  draw: (ctx: Ctx2D, size: number) => void,
  options: ImageShapeOptions = {},
): Shape {
  return register({ kind: 'draw', draw }, options.aspect ?? 1, options.tint ?? false);
}

// ── Built-ins ───────────────────────────────────────────────────────────────

function polygon(points: number, innerRatio = 1, rotation = -90): string {
  const steps = innerRatio === 1 ? points : points * 2;
  let d = '';
  for (let i = 0; i < steps; i++) {
    const r = 50 * (innerRatio !== 1 && i % 2 ? innerRatio : 1);
    const a = ((rotation + (360 / steps) * i) * Math.PI) / 180;
    d += `${i ? 'L' : 'M'}${(50 + r * Math.cos(a)).toFixed(2)} ${(50 + r * Math.sin(a)).toFixed(2)}`;
  }
  return d + 'Z';
}

const SQUARE = 'M0 0H100V100H0Z';
const builtinDefs: Record<BuiltinShape, () => Shape> = {
  rect: () => register({ kind: 'path', d: SQUARE, viewBox: [0, 0, 100, 100], fillRule: 'nonzero' }, 1, true, true),
  square: () => shapeFromPath(SQUARE),
  ribbon: () => shapeFromPath(SQUARE, { aspect: 0.22 }),
  // Falls back to a thin strip where streamers cannot be drawn (the simulation).
  streamer: () => register({ kind: 'path', d: SQUARE, viewBox: [0, 0, 100, 100], fillRule: 'nonzero' }, 0.2, true, false, true),
  circle: () => shapeFromPath('M50 0A50 50 0 1 1 50 100A50 50 0 1 1 50 0Z'),
  triangle: () => shapeFromPath('M50 6L100 94H0Z'),
  diamond: () => shapeFromPath('M50 0L100 50L50 100L0 50Z', { aspect: 1.3 }),
  hexagon: () => shapeFromPath(polygon(6)),
  star: () => shapeFromPath(polygon(5, 0.42)),
  heart: () =>
    shapeFromPath(
      'M50 96C50 96 2 62 2 31C2 13 15 3 28 3C38 3 46 9 50 17C54 9 62 3 72 3C85 3 98 13 98 31C98 62 50 96 50 96Z',
    ),
};

const builtins = new Map<string, Shape>();
const texts = new Map<string, Shape>();

/** Turn a shape name, emoji, text or `Shape` into a registered `Shape`. */
export function resolveShape(input: ShapeInput): Shape {
  if (typeof input !== 'string') return input;
  let shape = builtins.get(input);
  if (shape) return shape;
  if (Object.hasOwn(builtinDefs, input)) {
    shape = builtinDefs[input as BuiltinShape]();
    builtins.set(input, shape);
    return shape;
  }
  shape = texts.get(input);
  if (!shape) texts.set(input, (shape = shapeFromText(input)));
  return shape;
}

// ── Atlas ───────────────────────────────────────────────────────────────────
// Every shape is rasterised once into a grid cell. Tinted shapes are stored as
// white masks; untinted ones (emoji, images) in full colour.

/** Cell edge in px. */
export const CELL = 256;
/** Fraction of a cell the shape occupies; the rest is room for blur and against bleed. */
export const INNER = 0.5;
/** Extra quad margin (in shape widths) so antialiased edges are not cut off. */
export const MARGIN = 0.1;
/** Mip levels uploaded to the GPU (256 px cells down to 8 px). */
export const MIP_LEVELS = 6;

export interface Atlas {
  readonly canvas: OffscreenCanvas | HTMLCanvasElement;
  readonly cols: number;
  readonly version: number;
}

let atlas: Atlas | null = null;

function makeCanvas(size: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(size, size);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  return canvas;
}

function drawShape(ctx: Ctx2D, shape: Shape, size: number): void {
  const src = shape.source;
  ctx.fillStyle = '#fff';
  switch (src.kind) {
    case 'path': {
      const [vx, vy, vw, vh] = src.viewBox;
      ctx.scale(size / vw, size / vh);
      ctx.translate(-vx, -vy);
      ctx.fill(new Path2D(src.d), src.fillRule);
      break;
    }
    case 'text': {
      ctx.font = `100px ${src.font}`;
      ctx.textBaseline = 'alphabetic';
      const m = ctx.measureText(src.text);
      const w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight || m.width;
      const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent || 100;
      const k = Math.min(size / w, size / h);
      ctx.translate(size / 2, size / 2);
      ctx.scale(k, k);
      ctx.fillText(src.text, m.actualBoundingBoxLeft - w / 2, m.actualBoundingBoxAscent - h / 2);
      break;
    }
    case 'image':
      ctx.drawImage(src.image, 0, 0, size, size);
      break;
    case 'draw':
      src.draw(ctx, size);
      break;
  }
}

/** The current atlas, rebuilt lazily whenever a shape has been registered. */
export function getAtlas(): Atlas {
  if (atlas && atlas.version === version) return atlas;
  const cols = registry.length <= 16 ? 4 : registry.length <= 64 ? 8 : 16;
  if (registry.length > cols * cols) {
    console.warn(`[coriandoli] More than ${cols * cols} shapes registered; extras will reuse cells.`);
  }
  const canvas = makeCanvas(cols * CELL);
  const ctx = canvas.getContext('2d') as Ctx2D;
  const inner = CELL * INNER;
  const pad = (CELL - inner) / 2;
  const cells = Math.min(registry.length, cols * cols);
  for (let i = 0; i < cells; i++) {
    ctx.save();
    ctx.translate((i % cols) * CELL + pad, Math.floor(i / cols) * CELL + pad);
    try {
      drawShape(ctx, registry[i]!, inner);
    } catch (error) {
      console.warn('[coriandoli] Failed to draw a shape.', error);
    }
    ctx.restore();
  }
  atlas = { canvas, cols, version };
  return atlas;
}

/** Bumped whenever a shape is registered, so renderers know to re-upload. */
export function atlasVersion(): number {
  return version;
}

/** @internal */
export function shapeById(id: number): Shape | undefined {
  return registry[id];
}

/** @internal What a renderer needs to draw shapes; plain data, so it can cross to a worker. */
export interface AtlasData {
  image: OffscreenCanvas | HTMLCanvasElement | ImageBitmap;
  cols: number;
  version: number;
  /** Vector outlines by shape id, for Canvas 2D; null for bitmap shapes. */
  paths: ({ d: string; viewBox: readonly [number, number, number, number]; fillRule: CanvasFillRule } | null)[];
}

/** @internal */
export function atlasData(): AtlasData {
  const { canvas, cols, version } = getAtlas();
  return {
    image: canvas,
    cols,
    version,
    paths: registry.map((shape) => {
      const src = shape.source;
      return src.kind === 'path' ? { d: src.d, viewBox: src.viewBox, fillRule: src.fillRule } : null;
    }),
  };
}
