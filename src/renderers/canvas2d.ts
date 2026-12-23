import {
  A,
  B,
  CELL_ID,
  DELAY,
  FADE,
  G,
  H,
  LIFE,
  MATERIAL,
  R,
  RIBBON_SEGMENTS,
  SEED,
  SHADE,
  DEFAULT_LIGHT,
  SHINE,
  STRIDE,
  TINT,
  W,
  createRibbonPoint,
  createState,
  evaluate,
  evaluateSim,
  ribbonPoint,
  shade,
  type ParticleState,
} from '../particles';
import { CELL, INNER, type AtlasData } from '../shapes';
import { ROPE_VERTEX } from '../sim/rope';
import type { SimPool } from '../sim/pool';
import type { Burst, Frame, Renderer, RendererInit } from './renderer';

interface PathEntry {
  path: Path2D;
  fillRule: CanvasFillRule;
  vw: number;
  vh: number;
  tx: number;
  ty: number;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const SPRITE = CELL * INNER;
const MAX_SPRITES = 256;

/** The last-resort renderer: the same maths as the shaders, drawn with Path2D. */
export function createCanvas2DRenderer(init: RendererInit): Renderer | null {
  const { canvas, colorSpace } = init;
  let ctx: Ctx | null = null;
  try {
    ctx = canvas.getContext('2d', { colorSpace }) as Ctx | null;
  } catch {
    ctx = canvas.getContext('2d') as Ctx | null;
  }
  if (!ctx) return null;
  const c = ctx;

  const state = createState();
  const head = createRibbonPoint();
  const tail = createRibbonPoint();
  const rgb = [0, 0, 0];
  let light: readonly number[] = DEFAULT_LIGHT;
  let paths: (PathEntry | null | undefined)[] = [];
  let atlas: AtlasData | null = null;
  const fills = new Map<number, string>();
  const sprites = new Map<string, OffscreenCanvas>();

  function useAtlas(): AtlasData {
    const next = init.atlas();
    if (next.version !== atlas?.version) {
      paths = [];
      sprites.clear();
    }
    return (atlas = next);
  }

  function pathFor(id: number): PathEntry | null {
    let entry = paths[id];
    if (entry !== undefined) return entry;
    const src = atlas!.paths[id];
    if (src) {
      const [vx, vy, vw, vh] = src.viewBox;
      entry = { path: new Path2D(src.d), fillRule: src.fillRule, vw, vh, tx: -vx - vw / 2, ty: -vy - vh / 2 };
    } else {
      entry = null;
    }
    paths[id] = entry;
    return entry;
  }

  function fill(r: number, g: number, b: number): string {
    const key = (r << 16) | (g << 8) | b;
    let value = fills.get(key);
    if (!value) {
      value =
        colorSpace === 'display-p3'
          ? `color(display-p3 ${(r / 255).toFixed(4)} ${(g / 255).toFixed(4)} ${(b / 255).toFixed(4)})`
          : `rgb(${r} ${g} ${b})`;
      if (fills.size > 8192) fills.clear();
      fills.set(key, value);
    }
    return value;
  }

  /** A text or image mask filled with one colour, cached per shape and colour. */
  function tintedSprite(id: number, sx: number, sy: number, color: string): OffscreenCanvas {
    const key = id + color;
    let sprite = sprites.get(key);
    if (!sprite) {
      sprite = new OffscreenCanvas(SPRITE, SPRITE);
      const sc = sprite.getContext('2d')!;
      sc.drawImage(atlas!.image, sx, sy, SPRITE, SPRITE, 0, 0, SPRITE, SPRITE);
      sc.globalCompositeOperation = 'source-in';
      sc.fillStyle = color;
      sc.fillRect(0, 0, SPRITE, SPRITE);
      if (sprites.size >= MAX_SPRITES) sprites.clear();
      sprites.set(key, sprite);
    }
    return sprite;
  }

  function drawPiece(d: Float32Array, p: number, s: ParticleState, scale: number, pw: number, ph: number) {
    const x = s.x * scale;
    const y = s.y * scale;
    const w = d[p + W]! * s.scale * scale;
    const h = d[p + H]! * s.scale * scale;
    const reach = (w > h ? w : h) * 3;
    if (x < -reach || y < -reach || x > pw + reach || y > ph + reach) return;
    c.globalAlpha = Math.min(1, s.alpha);

    const id = d[p + CELL_ID]!;
    const entry = pathFor(id);
    if (entry) {
      shade(rgb, d[p + R]!, d[p + G]!, d[p + B]!, s.nx, s.ny, s.nz, d[p + MATERIAL]!, d[p + SHADE]!, d[p + SEED]!, d[p + SHINE]!, light);
      const kx = w / entry.vw;
      const ky = h / entry.vh;
      const a = s.a * kx;
      const b = s.b * kx;
      const cc = s.c * ky;
      const dd = s.d * ky;
      c.setTransform(a, b, cc, dd, x + a * entry.tx + cc * entry.ty, y + b * entry.tx + dd * entry.ty);
      c.fillStyle = fill(rgb[0]!, rgb[1]!, rgb[2]!);
      c.fill(entry.path, entry.fillRule);
      return;
    }

    // Bitmap shape (emoji, text, image): a unit box centred on the particle.
    const a = s.a * w;
    const b = s.b * w;
    const cc = s.c * h;
    const dd = s.d * h;
    c.setTransform(a, b, cc, dd, x - a / 2 - cc / 2, y - b / 2 - dd / 2);
    const pad = (CELL - SPRITE) / 2;
    const sx = (id % atlas!.cols) * CELL + pad;
    const sy = Math.floor(id / atlas!.cols) * CELL + pad;
    if (d[p + TINT]!) {
      const color = fill(Math.round(d[p + R]! * 255), Math.round(d[p + G]! * 255), Math.round(d[p + B]! * 255));
      c.drawImage(tintedSprite(id, sx, sy, color), 0, 0, 1, 1);
    } else {
      c.drawImage(atlas!.image, sx, sy, SPRITE, SPRITE, 0, 0, 1, 1);
    }
  }

  /** A flat dark ellipse: the nearest Canvas 2D gets to the shaders' soft shadow. */
  function drawShadow(s: ParticleState, scale: number) {
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.globalAlpha = Math.min(1, s.shadow * 0.3);
    c.fillStyle = '#000';
    c.beginPath();
    c.ellipse(s.sx, s.sy, s.sr * 0.7, s.sr * 0.35, 0, 0, Math.PI * 2);
    c.fill();
  }

  /** Simulated streamers arrive as a triangle strip; fill it a segment at a time. */
  function drawRopes(pool: SimPool, scale: number) {
    const m = pool.mesh;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    for (let v = 1; v + 3 < pool.meshVertices; v += 2) {
      const a = v * ROPE_VERTEX;
      const b = a + ROPE_VERTEX;
      const e = b + ROPE_VERTEX;
      const f = e + ROPE_VERTEX;
      // Skip the joins between streamers, which are zero-area by construction.
      if (m[a + 2] !== -1 || m[b + 2] !== 1 || m[e + 2] !== -1 || m[f + 2] !== 1 || m[a + 12] !== m[f + 12]) continue;
      shade(rgb, m[a + 8]!, m[a + 9]!, m[a + 10]!, m[a + 4]!, m[a + 5]!, m[a + 6]!, m[a + 7]!, m[a + 3]!, m[a + 12]!, m[a + 13]!, light);
      c.globalAlpha = Math.min(1, m[a + 11]!);
      c.fillStyle = fill(rgb[0]!, rgb[1]!, rgb[2]!);
      c.beginPath();
      c.moveTo(m[a]!, m[a + 1]!);
      c.lineTo(m[b]!, m[b + 1]!);
      c.lineTo(m[f]!, m[f + 1]!);
      c.lineTo(m[e]!, m[e + 1]!);
      c.fill();
    }
  }

  function drawRibbon(d: Float32Array, index: number, t: number, scale: number) {
    const p = index * STRIDE;
    const life = d[p + LIFE]!;
    if (t < 0 || t >= life) return;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.globalAlpha = Math.min(1, d[p + A]! * Math.min(1, (1 - t / life) / d[p + FADE]!));
    let a = head;
    let b = tail;
    ribbonPoint(d, index, t, 0, a);
    for (let i = 1; i <= RIBBON_SEGMENTS; i++) {
      ribbonPoint(d, index, t, i / RIBBON_SEGMENTS, b);
      shade(rgb, d[p + R]!, d[p + G]!, d[p + B]!, a.nx, a.ny, a.nz, d[p + MATERIAL]!, d[p + SHADE]!, d[p + SEED]!, d[p + SHINE]!, light);
      c.fillStyle = fill(rgb[0]!, rgb[1]!, rgb[2]!);
      c.beginPath();
      c.moveTo(a.x - a.hx, a.y - a.hy);
      c.lineTo(a.x + a.hx, a.y + a.hy);
      c.lineTo(b.x + b.hx, b.y + b.hy);
      c.lineTo(b.x - b.hx, b.y - b.hy);
      c.fill();
      const swap = a;
      a = b;
      b = swap;
    }
  }

  function drawBurst(burst: Burst, time: number, scale: number, pw: number, ph: number) {
    const d = burst.data;
    if (burst.shadows) {
      for (let i = 0; i < burst.quads; i++) {
        if (d[i * STRIDE + DELAY]! > burst.cutoff) continue;
        if (evaluate(d, i, time, state) && state.shadow > 0.004) drawShadow(state, scale);
      }
    }
    for (let i = 0; i < burst.count; i++) {
      const p = i * STRIDE;
      if (d[p + DELAY]! > burst.cutoff) continue;
      if (i >= burst.quads) drawRibbon(d, i, time - d[p + DELAY]!, scale);
      else if (evaluate(d, i, time, state)) drawPiece(d, p, state, scale, pw, ph);
    }
  }

  return {
    kind: 'canvas2d',
    maxSize: 8192,
    simulates: false,
    hdr: false,
    render(frame: Frame) {
      light = frame.light;
      const pw = canvas.width;
      const ph = canvas.height;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, pw, ph);
      if (!pw || !frame.width) return;
      const scale = pw / frame.width;
      if (frame.bursts.length || frame.sim) useAtlas();
      c.imageSmoothingQuality = 'high';
      for (const burst of frame.bursts) drawBurst(burst, frame.clock - burst.start, scale, pw, ph);
      const sim = frame.sim;
      if (sim && frame.clock < sim.pieceEnd) {
        const floorY = sim.env.floor ? frame.height : undefined;
        if (sim.shadows) {
          for (let i = 0; i < sim.capacity; i++) {
            if (evaluateSim(sim.params, sim.state, i, frame.clock, state, floorY) && state.shadow > 0.004) {
              drawShadow(state, scale);
            }
          }
        }
        for (let i = 0; i < sim.capacity; i++) {
          if (evaluateSim(sim.params, sim.state, i, frame.clock, state)) {
            drawPiece(sim.params, i * STRIDE, state, scale, pw, ph);
          }
        }
      }
      if (sim?.meshVertices) drawRopes(sim, scale);
      c.globalAlpha = 1;
    },
    release() {},
    destroy() {
      sprites.clear();
      fills.clear();
    },
  };
}
