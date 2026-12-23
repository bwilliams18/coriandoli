import { createCanvas2DRenderer } from './renderers/canvas2d';
import type { AnyCanvas, Burst, Renderer, RendererInit } from './renderers/renderer';
import { createWebGL2Renderer } from './renderers/webgl2';
import { createWebGPURenderer } from './renderers/webgpu';
import type { AtlasData } from './shapes';
import { DEFAULT_LIGHT, STRIDE } from './particles';
import { MAX_STEPS, SIM_DT, createPool, kill, reset, spawn, step, type SimEnv, type SimPool } from './sim/pool';
import { buildRopeMesh, killRopes, spawnRopes, stepRopes } from './sim/rope';
import type { ColorSpace, RendererKind } from './types';

// The engine draws. It owns a canvas, a renderer, the bursts in the air and
// the simulation pool, and runs its own frame loop. It knows nothing about
// the DOM, so it runs equally on the main thread or inside a worker; the
// stage tells it what to draw through the small interface below.

/**
 * A clock both threads can read: `base` seconds at wall time `wall`, advancing
 * at `rate`. Deriving time from the wall clock (rather than counting frames)
 * keeps the page and a render worker in step even while the page is busy.
 */
export interface ClockState {
  base: number;
  wall: number;
  rate: number;
}

export const wallNow = (): number => (performance.timeOrigin + performance.now()) / 1000;
export const clockAt = (c: ClockState): number => c.base + (wallNow() - c.wall) * c.rate;

export interface EngineInit {
  canvas: AnyCanvas;
  colorSpace: ColorSpace;
  renderer: 'auto' | RendererKind;
  /** Renderers not to try (after one has failed on this stage). */
  exclude: readonly RendererKind[];
  simCapacity: number;
  /** Ask for an HDR canvas (the stage has checked the display can show one). */
  hdr: boolean;
}

export interface EngineInfo {
  kind: RendererKind | null;
  maxSize: number;
  /** Whether highlights can exceed white. */
  hdr: boolean;
}

/** What a stage needs from an engine, local or in a worker. */
export interface EngineLike {
  readonly ready: Promise<EngineInfo>;
  /** Called if the renderer dies (GPU device or context lost, worker crashed). */
  onLost: (() => void) | null;
  setAtlas(atlas: AtlasData): void;
  add(burst: Burst): void;
  remove(id: number): void;
  setCutoff(id: number, cutoff: number): void;
  setClock(clock: ClockState): void;
  resize(width: number, height: number, pixelWidth: number, pixelHeight: number): void;
  /** `data` holds `quads` flat pieces, then streamers. */
  simSpawn(id: number, data: Float32Array, quads: number): void;
  simKill(id: number): void;
  simEnv(env: Partial<SimEnv>): void;
  simClear(): void;
  /** Where the light is (a unit vector) and how bright HDR highlights may be. */
  setLook(light: readonly number[], headroom: number): void;
  /** Draw one frame now. `catchUp` lets the simulation run as many steps as the clock demands. */
  draw(catchUp?: boolean): void;
  /** Start or stop drawing every frame. */
  run(on: boolean): void;
  destroy(): void;
}

const GPU_TIMEOUT = 2000;

export class Engine implements EngineLike {
  readonly ready: Promise<EngineInfo>;
  onLost: (() => void) | null = null;

  #canvas: AnyCanvas;
  #renderer: Renderer | null = null;
  #atlas: AtlasData | null = null;
  #bursts: Burst[] = [];
  #byId = new Map<number, Burst>();
  #clock: ClockState = { base: 0, wall: 0, rate: 0 };
  #width = 0;
  #height = 0;
  #pool: SimPool | null = null;
  #simCapacity: number;
  #simBatches = new Map<number, { ranges: [number, number][]; generations: Uint32Array[] }>();
  #env: Partial<SimEnv> = {};
  #running = false;
  #raf = 0;
  #destroyed = false;

  constructor(init: EngineInit) {
    this.#canvas = init.canvas;
    this.#simCapacity = init.simCapacity;
    this.ready = this.#create(init);
  }

  async #create(init: EngineInit): Promise<EngineInfo> {
    const options: RendererInit = {
      canvas: init.canvas,
      colorSpace: init.colorSpace,
      hdr: init.hdr,
      atlas: () => this.#atlas!,
      onLost: () => this.#lost(),
    };
    const wants = (kind: RendererKind) =>
      (init.renderer === 'auto' || init.renderer === kind) && !init.exclude.includes(kind);
    let renderer: Renderer | null = null;
    if (wants('webgpu')) {
      const timeout = new Promise<null>((resolve) => setTimeout(resolve, GPU_TIMEOUT, null));
      renderer = await Promise.race([createWebGPURenderer(options), timeout]);
    }
    try {
      if (!renderer && wants('webgl2')) renderer = createWebGL2Renderer(options);
      // Canvas 2D is the floor: it is used whenever nothing better came up.
      renderer ??= createCanvas2DRenderer(options);
    } catch (error) {
      console.warn('[coriandoli] Could not create a renderer.', error);
    }
    if (this.#destroyed) {
      renderer?.destroy();
      return { kind: null, maxSize: 0, hdr: false };
    }
    this.#renderer = renderer;
    if (this.#running) this.#schedule();
    return { kind: renderer?.kind ?? null, maxSize: renderer?.maxSize ?? 0, hdr: renderer?.hdr ?? false };
  }

  #lost(): void {
    if (this.#destroyed || !this.#renderer) return;
    this.#renderer = null;
    for (const burst of this.#bursts) burst.gpu = undefined;
    this.onLost?.();
  }

  setAtlas(atlas: AtlasData): void {
    this.#atlas = atlas;
  }

  add(burst: Burst): void {
    this.#bursts.push(burst);
    this.#byId.set(burst.id, burst);
  }

  remove(id: number): void {
    const burst = this.#byId.get(id);
    if (!burst) return;
    this.#byId.delete(id);
    this.#bursts.splice(this.#bursts.indexOf(burst), 1);
    this.#renderer?.release(burst);
  }

  setCutoff(id: number, cutoff: number): void {
    const burst = this.#byId.get(id);
    if (burst) burst.cutoff = cutoff;
  }

  setClock(clock: ClockState): void {
    this.#clock = clock;
  }

  resize(width: number, height: number, pixelWidth: number, pixelHeight: number): void {
    this.#width = width;
    this.#height = height;
    const canvas = this.#canvas;
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      // Resizing clears the canvas; repaint if nothing else is about to.
      if (!this.#raf) this.draw();
    }
  }

  simSpawn(id: number, data: Float32Array, quads: number): void {
    const pool = (this.#pool ??= createPool(this.#simCapacity));
    const clock = clockAt(this.#clock);
    if (clock >= pool.end) pool.time = clock; // waking from idle: nothing to catch up on
    const ranges = spawn(pool, data.subarray(0, quads * STRIDE));
    spawnRopes(pool, id, data.subarray(quads * STRIDE));
    const generations = ranges.map(([first, count]) => pool.generation.slice(first, first + count));
    this.#simBatches.set(id, { ranges, generations });
  }

  simKill(id: number): void {
    const batch = this.#simBatches.get(id);
    if (!batch || !this.#pool) return;
    this.#simBatches.delete(id);
    kill(this.#pool, batch.ranges, batch.generations);
    killRopes(this.#pool, id);
  }

  simEnv(env: Partial<SimEnv>): void {
    Object.assign(this.#env, env);
  }

  simClear(): void {
    this.#simBatches.clear();
    if (this.#pool) reset(this.#pool);
  }

  #light: readonly number[] = DEFAULT_LIGHT;
  #headroom = 3;
  setLook(light: readonly number[], headroom: number): void {
    this.#light = light;
    this.#headroom = headroom;
    if (!this.#raf) this.draw();
  }

  draw(catchUp = false): void {
    const renderer = this.#renderer;
    if (!renderer || this.#destroyed) return;
    const clock = clockAt(this.#clock);
    const pool = this.#pool;
    let sim: SimPool | null = null;
    if (pool && clock < pool.end) {
      sim = pool;
      Object.assign(pool.env, this.#env, { width: this.#width, height: this.#height });
      let steps = Math.floor((clock - pool.time) / SIM_DT);
      if (!catchUp && steps > MAX_STEPS) {
        // Too far behind (a stall, or a slow device): drop time rather than spiral.
        pool.time = clock - MAX_STEPS * SIM_DT;
        steps = MAX_STEPS;
      }
      // Flat pieces step on the GPU where the renderer can; streamers always step here.
      const pieces = clock < pool.pieceEnd;
      if (renderer.simulates && pieces) pool.steps += steps;
      for (; steps > 0; steps--) {
        pool.time += SIM_DT;
        if (pieces && !renderer.simulates) step(pool, pool.time);
        if (pool.ropes.length) stepRopes(pool, pool.time);
      }
      buildRopeMesh(pool, clock);
    } else if (pool && this.#simBatches.size) {
      this.simClear();
    }
    renderer.render({
      bursts: this.#bursts,
      sim,
      clock,
      width: this.#width,
      height: this.#height,
      light: this.#light,
      headroom: this.#headroom,
    });
  }

  run(on: boolean): void {
    this.#running = on;
    if (on) this.#schedule();
  }

  #schedule(): void {
    if (this.#raf || !this.#running || !this.#renderer) return;
    this.#raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(this.#frame)
        : (setTimeout(this.#frame, 16) as unknown as number);
  }

  #frame = (): void => {
    this.#raf = 0;
    if (!this.#running) return;
    this.draw();
    this.#schedule();
  };

  destroy(): void {
    this.#destroyed = true;
    this.#running = false;
    this.#renderer?.destroy();
    this.#renderer = null;
    this.#bursts = [];
    this.#byId.clear();
  }
}
