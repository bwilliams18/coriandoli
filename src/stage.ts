import { parseColor, supportsHDR, supportsP3 } from './color';
import { mergeOptions, type ResolvedOptions } from './defaults';
import { Engine, clockAt, wallNow, type ClockState, type EngineInfo, type EngineLike } from './engine';
import { NEVER, buildParticles, lightFrom, type BuiltParticles, type Surface } from './particles';
import { RemoteEngine, supportsWorker } from './remote';
import type { Burst } from './renderers/renderer';
import { createRng, randomSeed, scaleRange, type Rng } from './rng';
import { atlasData, atlasVersion, resolveShape } from './shapes';
import { MAX_BOXES, MAX_PUFFS, PUFF_LIFE, PUFF_STRIDE } from './sim/pool';
import type {
  BurstOptions,
  ColorSpace,
  ConfettiHandle,
  EmitOptions,
  Origin,
  RendererKind,
  StageOptions,
} from './types';

/** Emitters queue particles in slices this long (s), so they can follow a moving origin. */
const CHUNK = 0.2;
/** Share of particles kept when the user prefers reduced motion. */
const REDUCED_DENSITY = 0.4;

const hasDOM = typeof document !== 'undefined';
const FINISHED: ConfettiHandle = Object.freeze({ done: Promise.resolve(), stop() {}, cancel() {} });

interface Tracked {
  burst: Burst;
  /** Seconds after the burst's start at which its last particle dies. */
  end: number;
  maxLife: number;
  finish(): void;
}

interface SimBatch {
  id: number;
  /** Stage-clock time at which its last piece dies. */
  end: number;
  finish(): void;
}

interface Emitter {
  options: EmitOptions;
  rng: Rng;
  rate: number;
  /** Stage-clock time of the next slice. */
  next: number;
  /** Stage-clock time at which emission ends. */
  until: number;
  /** Fractional particles carried between slices. */
  carry: number;
  emitting: boolean;
  /** Bursts and simulation batches still in the air. */
  pending: Set<Tracked | SimBatch>;
  settle(): void;
}

interface Cue {
  at: number;
  run(): void;
  fired: boolean;
}

/** Something that reports progress: a scroll/view/document timeline, or a function returning 0–1. */
export type TimeSource = AnimationTimeline | (() => number);

export interface CapturedFrame {
  /** Position on the timeline in ms. */
  time: number;
  bitmap: ImageBitmap;
}

function prefersReducedMotion(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * A surface confetti is drawn on: one canvas covering the page or a single
 * element. Create one with `createConfetti()`, or just call `confetti()`,
 * which manages a full-page stage for you.
 */
export class ConfettiStage {
  /** The canvas confetti is drawn on. (Replaced if the stage has to recover from a lost renderer.) */
  canvas!: HTMLCanvasElement;
  /** Resolves with the renderer in use once it has initialised. */
  ready: Promise<RendererKind | null>;

  #options: StageOptions;
  #mode: 'live' | 'timeline' = 'live';
  #target: Element | null = null;
  #layer: 'top' | 'inline' = 'top';
  #ownsCanvas = false;
  #popover = false;
  #restore: (() => void) | null = null;
  #colorSpace: ColorSpace = 'srgb';
  #observer: ResizeObserver | null = null;

  #engine: EngineLike | null = null;
  #info: EngineInfo = { kind: null, maxSize: 8192, hdr: false };
  #remote = false;
  #excluded: RendererKind[] = [];
  #atlasSent = -1;

  #tracked = new Map<number, Tracked>();
  #sims = new Map<number, SimBatch>();
  #emitters = new Set<Emitter>();
  #cues: Cue[] = [];
  #nextId = 1;

  #clock: ClockState = { base: 0, wall: 0, rate: 0 };
  #timeScale = 1;
  #started = false;
  #paused = false;
  #playing = false;
  #driver: (() => void) | null = null;
  #raf = 0;
  #destroyed = false;
  #shown = false;
  #running = false;
  #width = 0;
  #height = 0;

  #simEnabled = false;
  #colliders: readonly Element[] = [];
  #pointer = { x: 0, y: 0, lastX: 0, lastY: 0, lastTime: 0, vx: 0, vy: 0, inside: false, seen: false, puffX: 0, puffY: 0, puffTime: 0 };
  /** Disturbances in the air: x, y, velocity x, y, birth, radius, blast. */
  #puffs: number[][] = [];
  #hdrWanted = false;
  #listeners = new AbortController();

  constructor(options: StageOptions = {}) {
    this.#options = options;
    if (!hasDOM) {
      this.#destroyed = true;
      this.ready = Promise.resolve(null);
      return;
    }
    const target = options.target instanceof Element ? options.target : null;
    this.#target = target;
    this.#mode = options.mode ?? 'live';
    this.#layer = options.layer ?? (target ? 'inline' : 'top');
    this.#colliders = options.simulation?.colliders ?? [];
    const wantP3 = options.colorSpace === 'display-p3' || (options.colorSpace !== 'srgb' && supportsP3());
    this.#colorSpace = wantP3 ? 'display-p3' : 'srgb';
    this.#hdrWanted = options.hdr === true || (options.hdr !== false && supportsHDR());

    if (options.canvas) {
      this.canvas = options.canvas;
    } else {
      this.canvas = document.createElement('canvas');
      this.#ownsCanvas = true;
      this.#mount();
    }
    this.#observe();
    document.addEventListener('visibilitychange', () => this.#syncClock(), { signal: this.#listeners.signal });

    // A worker keeps confetti moving while the page is busy. Timeline stages
    // stay local, since scrubbing and frame capture need synchronous drawing.
    const worker = options.worker ?? 'auto';
    const useWorker =
      this.#mode === 'live' && supportsWorker() && (worker === true || (worker === 'auto' && this.#ownsCanvas));
    this.ready = this.#boot(useWorker);
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /** The renderer in use, or null until `ready` resolves. */
  get renderer(): RendererKind | null {
    return this.#info.kind;
  }

  /** Whether drawing happens in a worker. */
  get worker(): boolean {
    return this.#remote;
  }

  /** The colour space confetti is drawn in. */
  get colorSpace(): ColorSpace {
    return this.#colorSpace;
  }

  /** Whether highlights can be drawn brighter than white (an HDR display, on WebGPU). */
  get hdr(): boolean {
    return this.#info.hdr;
  }

  /**
   * Change the lighting or the simulation's settings on a running stage:
   * `light`, `hdrHeadroom`, and anything under `simulation` except
   * `maxParticles`.
   */
  set(options: Pick<StageOptions, 'light' | 'hdrHeadroom' | 'simulation'>): void {
    const simulation = { ...this.#options.simulation, ...options.simulation };
    this.#options = { ...this.#options, ...options, simulation };
    if (options.simulation?.colliders) this.#colliders = options.simulation.colliders;
    this.#sendLook();
    if (this.#simEnabled) {
      this.#engine?.simEnv({
        floor: simulation.floor ?? true,
        walls: simulation.walls ?? false,
        restitution: simulation.restitution ?? 0.2,
        friction: simulation.friction ?? 0.5,
      });
    }
  }

  #sendLook(): void {
    this.#engine?.setLook(lightFrom(this.#options.light ?? 120), this.#options.hdrHeadroom ?? 3);
  }

  get mode(): 'live' | 'timeline' {
    return this.#mode;
  }

  /** Whether anything is in the air or still being emitted. */
  get active(): boolean {
    return this.#tracked.size > 0 || this.#emitters.size > 0 || this.#sims.size > 0;
  }

  /** Analytic particles currently allocated (including ones waiting to spawn). */
  get particleCount(): number {
    let total = 0;
    for (const { burst } of this.#tracked.values()) total += burst.count;
    return total;
  }

  get paused(): boolean {
    return this.#paused;
  }

  /** Playback speed: 0.25 is slow motion, 2 is double speed. */
  get timeScale(): number {
    return this.#timeScale;
  }
  set timeScale(value: number) {
    this.#timeScale = Math.max(0, value);
    this.#syncClock();
  }

  /** The stage clock in ms. On a timeline stage this is the playhead. */
  get time(): number {
    return clockAt(this.#clock) * 1000;
  }

  /** When the last particle currently on the stage will be gone, in ms on the stage clock. */
  get duration(): number {
    let end = 0;
    for (const t of this.#tracked.values()) end = Math.max(end, t.burst.start + t.end);
    for (const s of this.#sims.values()) end = Math.max(end, s.end);
    return end * 1000;
  }

  /** Elements simulated pieces collide with. Re-measured every frame, so they can move. */
  get colliders(): readonly Element[] {
    return this.#colliders;
  }
  set colliders(elements: readonly Element[]) {
    this.#colliders = elements;
  }

  /** Fire a burst of confetti. */
  burst(options?: BurstOptions): ConfettiHandle {
    if (this.#destroyed) return FINISHED;
    const o = this.#resolve(options);
    if (!o || o.signal?.aborted) return FINISHED;
    this.#wake();

    let settle!: () => void;
    const done = new Promise<void>((resolve) => (settle = resolve));
    const rng = createRng(o.seed ?? randomSeed());
    const now = this.#now();
    const live = this.#mode === 'live';
    const count = Math.round(o.count);
    let handle: ConfettiHandle;

    if (o.simulate && this.#canSimulate()) {
      const batch = this.#spawnSim(o, count, rng, now + o.delay / 1000, o.duration / 1000, settle);
      if (!batch) return FINISHED;
      handle = { done, stop() {}, cancel: () => this.#removeSim(batch) };
    } else {
      const tracked = this.#spawn(o, count, rng, live ? now : 0, o.duration / 1000, o.delay / 1000, settle);
      if (!tracked) return FINISHED;
      handle = {
        done,
        stop: () => this.#cut(tracked),
        cancel: () => this.#remove(tracked),
      };
    }
    if (o.vibrate != null) this.cue(o.delay, () => this.#vibrate(o.vibrate!));
    o.signal?.addEventListener('abort', handle.cancel, { once: true });
    this.#syncRun();
    return handle;
  }

  /** Emit a continuous stream of confetti until stopped (or `duration` elapses). */
  emit(options: EmitOptions = {}): ConfettiHandle {
    if (this.#destroyed) return FINISHED;
    const merged = mergeOptions(this.#options.defaults, options);
    if (merged.signal?.aborted) return FINISHED;
    if (merged.reducedMotion === 'skip' && prefersReducedMotion()) return FINISHED;
    const rate = Math.max(0, options.rate ?? 40);
    const delay = (options.delay ?? 0) / 1000;

    if (this.#mode === 'timeline') {
      // A timeline needs every particle up front, so the stream is laid out whole.
      const span = (options.duration ?? 0) / 1000;
      if (!(span > 0) || !Number.isFinite(span)) {
        console.warn('[coriandoli] emit() on a timeline stage needs a finite duration.');
        return FINISHED;
      }
      return this.burst({ ...options, count: rate * span, duration: span * 1000, delay: delay * 1000 });
    }
    this.#wake();

    let settle!: () => void;
    const done = new Promise<void>((resolve) => (settle = resolve));
    const start = this.#now() + delay;
    const emitter: Emitter = {
      options,
      rng: createRng(merged.seed ?? randomSeed()),
      rate,
      next: start,
      until: start + (options.duration ?? Infinity) / 1000,
      carry: 0,
      emitting: true,
      pending: new Set(),
      settle,
    };
    this.#emitters.add(emitter);

    const handle: ConfettiHandle = {
      done,
      stop: () => {
        emitter.emitting = false;
        for (const item of emitter.pending) if ('burst' in item) this.#cut(item);
        this.#retire(emitter);
      },
      cancel: () => {
        emitter.emitting = false;
        for (const item of [...emitter.pending]) {
          if ('burst' in item) this.#remove(item);
          else this.#removeSim(item);
        }
        this.#retire(emitter);
      },
    };
    merged.signal?.addEventListener('abort', handle.cancel, { once: true });
    this.#syncRun();
    return handle;
  }

  /**
   * Run `callback` when the clock reaches a point in time: `ms` from now on a
   * live stage, or `ms` on the timeline. Use it to sync sound or haptics.
   * Returns a function that cancels the cue.
   */
  cue(ms: number, callback: () => void): () => void {
    if (this.#destroyed) return () => {};
    const base = this.#mode === 'live' ? this.#now() : 0;
    const cue: Cue = { at: base + ms / 1000, run: callback, fired: false };
    this.#cues.push(cue);
    this.#schedule();
    return () => {
      const index = this.#cues.indexOf(cue);
      if (index >= 0) this.#cues.splice(index, 1);
    };
  }

  /** Remove every particle and stop every emitter, now. */
  clear(): void {
    for (const emitter of this.#emitters) emitter.emitting = false;
    for (const tracked of [...this.#tracked.values()]) this.#remove(tracked);
    for (const batch of [...this.#sims.values()]) this.#removeSim(batch);
    for (const emitter of [...this.#emitters]) this.#retire(emitter);
    this.#engine?.simClear();
    this.#cues.length = 0;
    this.#update();
  }

  /** Freeze everything in mid-air. On a timeline stage, stop playback. */
  pause(): void {
    this.#paused = true;
    this.#playing = false;
    this.#syncClock();
  }

  /** Undo `pause()`. */
  resume(): void {
    this.#paused = false;
    this.#syncClock();
  }

  /**
   * Advance time by `seconds` and draw immediately, without waiting for a
   * frame. Works while paused, so you can single-step or drive the stage from
   * your own clock.
   */
  step(seconds: number): void {
    if (this.#destroyed) return;
    this.#setTime(this.#now() + Math.max(0, seconds));
    this.#update();
    this.#engine?.draw(true);
  }

  // ── Timeline stages ───────────────────────────────────────────────────────

  /** Timeline stages: move the playhead to `ms` and draw. Time can go backwards. */
  seek(ms: number): void {
    if (!this.#timeline('seek')) return;
    const seconds = Math.max(0, ms / 1000);
    for (const cue of this.#cues) if (cue.at > seconds) cue.fired = false;
    this.#setTime(seconds);
    this.#update();
    this.#engine?.draw();
  }

  /** Timeline stages: play from the current position (or from the start, if at the end). */
  play(): void {
    if (!this.#timeline('play')) return;
    if (this.time >= this.duration) this.seek(0);
    this.#paused = false;
    this.#playing = true;
    this.#syncClock();
  }

  /**
   * Timeline stages: bind the playhead to a scroll timeline, view timeline or
   * any function returning progress from 0 to 1, so the confetti scrubs with
   * it, forwards and backwards. Returns a function that unbinds it.
   */
  drive(source: TimeSource): () => void {
    if (!this.#timeline('drive')) return () => {};
    this.#playing = false;
    this.#syncClock();
    let last = -1;
    const driver = () => {
      let progress = 0;
      if (typeof source === 'function') {
        progress = source();
      } else {
        const now = source.currentTime as unknown;
        if (typeof now === 'number') progress = this.duration ? now / this.duration : 0;
        else if (now && typeof now === 'object') progress = (now as CSSUnitValue).value / 100;
      }
      const ms = Math.min(1, Math.max(0, progress || 0)) * this.duration;
      if (ms !== last) this.seek((last = ms));
    };
    this.#driver = driver;
    this.#schedule();
    return () => {
      if (this.#driver === driver) this.#driver = null;
    };
  }

  /**
   * Timeline stages: render the composition frame by frame, exactly, however
   * long each frame takes. Yields an `ImageBitmap` per frame, with
   * transparency, ready for `VideoEncoder`, a canvas or a PNG sequence.
   */
  async *frames(options: { fps?: number; from?: number; to?: number } = {}): AsyncGenerator<CapturedFrame> {
    if (!this.#timeline('frames')) return;
    await this.ready;
    const fps = options.fps ?? 60;
    const from = options.from ?? 0;
    const to = options.to ?? this.duration;
    for (let i = 0; from + (i * 1000) / fps <= to; i++) {
      const time = from + (i * 1000) / fps;
      this.seek(time);
      if (this.renderer === 'webgpu') {
        // Some browsers only let a WebGPU canvas be read once it has been
        // presented, so let the frame reach the screen, then draw it again
        // for those that only allow reading in the task that drew it.
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        this.seek(time);
      }
      yield { time, bitmap: await createImageBitmap(this.canvas) };
    }
  }

  /**
   * Timeline stages: play the composition once in real time and record it to
   * a video `Blob` with `MediaRecorder`. For frame-exact output use `frames()`.
   */
  async record(options: { fps?: number; mimeType?: string; videoBitsPerSecond?: number } = {}): Promise<Blob | null> {
    if (!this.#timeline('record') || typeof MediaRecorder === 'undefined') return null;
    await this.ready;
    const { fps = 60, ...rest } = options;
    const recorder = new MediaRecorder(this.canvas.captureStream(fps), rest);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
    this.seek(0);
    recorder.start();
    this.cue(this.duration, () => recorder.state !== 'inactive' && recorder.stop());
    this.play();
    await stopped;
    return new Blob(chunks, { type: recorder.mimeType });
  }

  /** Remove the canvas and release all resources. The stage cannot be reused. */
  destroy(): void {
    if (this.#destroyed) return;
    this.clear();
    this.#destroyed = true;
    cancelAnimationFrame(this.#raf);
    this.#listeners.abort();
    this.#observer?.disconnect();
    this.#engine?.destroy();
    this.#engine = null;
    if (this.#ownsCanvas) this.canvas.remove();
    this.#restore?.();
  }

  [Symbol.dispose](): void {
    this.destroy();
  }

  // ── Mounting ──────────────────────────────────────────────────────────────

  #mount(): void {
    const canvas = this.canvas;
    const target = this.#target;
    const z = String(this.#options.zIndex ?? (this.#layer === 'top' ? 2147483647 : 1));
    canvas.setAttribute('aria-hidden', 'true');
    canvas.setAttribute('data-coriandoli', '');
    let css =
      'pointer-events:none;margin:0;padding:0;border:0;outline:0;background:transparent;' +
      'max-width:none;max-height:none;overflow:hidden;contain:strict;';
    const hidden = `z-index:${z};display:none;`;

    if (target && this.#layer === 'inline') {
      css += 'position:absolute;inset:0;width:100%;height:100%;border-radius:inherit;' + hidden;
      const host = target as HTMLElement;
      // An absolutely positioned canvas needs a positioned host.
      if (!this.#restore && getComputedStyle(host).position === 'static') {
        const previous = host.style.position;
        host.style.position = 'relative';
        this.#restore = () => (host.style.position = previous);
      }
      canvas.style.cssText = css;
      host.append(canvas);
      return;
    }

    // A viewport stage is pinned to the screen; a top-layer element stage is
    // moved onto the element's box every frame by #track().
    css += target
      ? 'position:fixed;inset:auto;left:0;top:0;width:0;height:0;'
      : 'position:fixed;inset:0;width:100%;height:100%;';
    this.#popover = this.#layer === 'top' && typeof canvas.showPopover === 'function';
    if (this.#popover) canvas.popover = 'manual';
    else css += hidden;
    canvas.style.cssText = css;
    this.#home().append(canvas);
  }

  #home(): Element {
    if (this.#target && this.#layer === 'inline') return this.#target;
    return document.body ?? document.documentElement;
  }

  #show(): void {
    if (this.#shown || !this.#ownsCanvas) return;
    this.#shown = true;
    const canvas = this.canvas;
    if (!canvas.isConnected) this.#home().append(canvas);
    if (this.#popover) {
      // Showing again moves the canvas above anything opened since last time.
      try {
        canvas.showPopover();
      } catch {
        /* already open */
      }
    } else {
      canvas.style.display = 'block';
    }
  }

  #hide(): void {
    if (!this.#shown) return;
    this.#shown = false;
    if (this.#popover) {
      try {
        this.canvas.hidePopover();
      } catch {
        /* already closed */
      }
    } else {
      this.canvas.style.display = 'none';
    }
  }

  /** Keep a top-layer canvas glued to its target element. */
  #track(): void {
    if (!this.#target || this.#layer !== 'top' || !this.#ownsCanvas) return;
    const r = this.#target.getBoundingClientRect();
    const s = this.canvas.style;
    s.left = r.left + 'px';
    s.top = r.top + 'px';
    s.width = r.width + 'px';
    s.height = r.height + 'px';
  }

  #observe(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.#observer?.disconnect();
    this.#observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]!;
      const css = entry.contentBoxSize?.[0];
      const device = entry.devicePixelContentBoxSize?.[0];
      const width = css ? css.inlineSize : entry.contentRect.width;
      const height = css ? css.blockSize : entry.contentRect.height;
      const ratio = globalThis.devicePixelRatio || 1;
      this.#resize(width, height, device?.inlineSize ?? width * ratio, device?.blockSize ?? height * ratio);
    });
    try {
      // Exact device pixels, so the backing store never resamples.
      this.#observer.observe(this.canvas, { box: 'device-pixel-content-box' });
    } catch {
      this.#observer.observe(this.canvas);
    }
  }

  #measure(): void {
    const r = this.canvas.getBoundingClientRect();
    const ratio = globalThis.devicePixelRatio || 1;
    this.#resize(r.width, r.height, r.width * ratio, r.height * ratio);
  }

  #resize(width: number, height: number, deviceWidth: number, deviceHeight: number): void {
    this.#width = width;
    this.#height = height;
    if (!width || !height) return;
    const cap = Math.max(0.5, this.#options.maxPixelRatio ?? 2);
    const limit = this.#info.maxSize || 8192;
    const ratio = Math.min(deviceWidth / width, cap, limit / width, limit / height);
    const exact = ratio === deviceWidth / width;
    const pw = Math.max(1, Math.round(exact ? deviceWidth : width * ratio));
    const ph = Math.max(1, Math.round(exact ? deviceHeight : height * ratio));
    this.#engine?.resize(width, height, pw, ph);
  }

  // ── Engine ────────────────────────────────────────────────────────────────

  async #boot(useWorker: boolean): Promise<RendererKind | null> {
    const init = {
      colorSpace: this.#colorSpace,
      renderer: this.#options.renderer ?? 'auto',
      exclude: this.#excluded,
      simCapacity: Math.max(64, Math.round(this.#options.simulation?.maxParticles ?? 20000)),
      hdr: this.#hdrWanted,
    };
    let engine: EngineLike | null = null;
    if (useWorker) {
      try {
        engine = new RemoteEngine(this.canvas, init);
      } catch {
        // Could not start a worker (for example a strict CSP). The canvas may
        // already have been handed over, so start again with a fresh one.
        if (this.#ownsCanvas) this.#replaceCanvas();
      }
    }
    this.#remote = !!engine;
    engine ??= new Engine({ ...init, canvas: this.canvas });
    this.#engine = engine;
    this.#atlasSent = -1;
    engine.onLost = () => this.#recover(engine);

    // Anything fired before this engine existed is handed over now.
    if (this.#tracked.size) {
      this.#syncAtlas();
      for (const { burst } of this.#tracked.values()) engine.add(burst);
    }
    engine.setClock(this.#clock);
    this.#sendLook();
    if (this.#width) this.#measure();
    this.#simEnabled = false;

    const info = await engine.ready;
    if (this.#engine !== engine) return this.ready; // replaced while starting; defer to the new one
    this.#info = info;
    if (!info.kind) return null;
    this.#started = true;
    if (this.#width) this.#measure();
    this.#syncClock();
    this.#syncRun();
    return info.kind;
  }

  /** The renderer died: swap in a fresh canvas and carry on with the next best one. */
  #recover(failed: EngineLike): void {
    if (this.#destroyed || this.#engine !== failed) return;
    const lostKind = this.#info.kind;
    const wasRemote = this.#remote;
    failed.onLost = null;
    failed.destroy();
    this.#engine = null;
    this.#started = false;
    this.#running = false;
    this.#syncClock();
    // Simulation state lived with the renderer; those pieces are gone.
    for (const batch of [...this.#sims.values()]) this.#removeSim(batch);

    if (!this.#ownsCanvas) {
      this.#info = { kind: null, maxSize: 8192, hdr: false };
      this.clear();
      return;
    }
    // A worker that never started is retried on the page with the same
    // renderers; a renderer that was running and died is not tried again.
    if (lostKind) this.#excluded.push(lostKind);
    else if (!wasRemote) return;
    this.#info = { kind: null, maxSize: 8192, hdr: false };
    this.#replaceCanvas();
    this.ready = this.#boot(false);
  }

  #replaceCanvas(): void {
    const old = this.canvas;
    const fresh = document.createElement('canvas');
    const wasShown = this.#shown;
    this.#hide();
    this.canvas = fresh;
    this.#mount();
    if (old.isConnected) old.replaceWith(fresh);
    old.remove();
    this.#observe();
    if (wasShown) this.#show();
    this.#track();
    this.#measure();
  }

  #syncAtlas(): void {
    const version = atlasVersion();
    if (version === this.#atlasSent || !this.#engine) return;
    this.#atlasSent = version;
    this.#engine.setAtlas(atlasData());
  }

  // ── Clock ─────────────────────────────────────────────────────────────────

  #now(): number {
    return clockAt(this.#clock);
  }

  #setTime(seconds: number): void {
    this.#clock = { base: seconds, wall: wallNow(), rate: this.#clock.rate };
    this.#engine?.setClock(this.#clock);
  }

  /** Recompute how fast the clock runs, and tell the engine. */
  #syncClock(): void {
    const flowing =
      this.#started &&
      !this.#paused &&
      !this.#destroyed &&
      document.visibilityState !== 'hidden' &&
      (this.#mode === 'live' || this.#playing);
    this.#clock = { base: this.#now(), wall: wallNow(), rate: flowing ? this.#timeScale : 0 };
    this.#engine?.setClock(this.#clock);
    this.#syncRun();
  }

  /** The engine draws every frame only while something is moving. */
  #syncRun(): void {
    const run = this.active && this.#clock.rate > 0;
    if (run !== this.#running) {
      this.#running = run;
      this.#engine?.run(run);
    }
    if (run || this.#driver || this.#cues.length) this.#schedule();
    else if (this.active) this.#engine?.draw(); // paused or scrubbed: show the current instant
  }

  #timeline(method: string): boolean {
    if (this.#destroyed) return false;
    if (this.#mode === 'timeline') return true;
    console.warn(`[coriandoli] ${method}() needs a stage created with mode: 'timeline'.`);
    return false;
  }

  // ── Spawning ──────────────────────────────────────────────────────────────

  /** Merge options and apply the reduced-motion policy. Null means "fire nothing". */
  #resolve(options: BurstOptions | undefined): ResolvedOptions | null {
    const o = mergeOptions(this.#options.defaults, options);
    if (o.reducedMotion !== 'ignore' && prefersReducedMotion()) {
      if (o.reducedMotion === 'skip') return null;
      o.count = Math.max(1, o.count * REDUCED_DENSITY);
      o.velocity = scaleRange(o.velocity, 0.7);
      o.spin = scaleRange(o.spin, 0.3);
      o.tumble = scaleRange(o.tumble, 0.3);
      o.sway = scaleRange(o.sway, 0.3);
      o.motionBlur = 0;
    }
    return o;
  }

  #wake(): void {
    this.#show();
    this.#track();
    this.#measure();
  }

  /** Convert an `origin` option into a spawn box in stage px. */
  #box(origin: Origin): [x: number, y: number, width: number, height: number] {
    const value = typeof origin === 'function' ? origin() : origin;
    const w = this.#width;
    const h = this.#height;
    if (typeof Element !== 'undefined' && value instanceof Element) {
      const stage = this.canvas.getBoundingClientRect();
      const r = value.getBoundingClientRect();
      return [r.left + r.width / 2 - stage.left, r.top + r.height / 2 - stage.top, 0, 0];
    }
    if ('clientX' in value) {
      const stage = this.canvas.getBoundingClientRect();
      return [value.clientX - stage.left, value.clientY - stage.top, 0, 0];
    }
    const box = value as { x?: number; y?: number; width?: number; height?: number };
    return [(box.x ?? 0.5) * w, (box.y ?? 0.5) * h, (box.width ?? 0) * w, (box.height ?? 0) * h];
  }

  /** The edges named by `landOn`, in stage px. */
  #surfaces(landOn: readonly ('floor' | Element)[]): Surface[] {
    if (!landOn.length) return [];
    const stage = this.canvas.getBoundingClientRect();
    return landOn.map((item) => {
      if (item === 'floor') return { x0: -Infinity, x1: Infinity, y: this.#height };
      const r = item.getBoundingClientRect();
      return { x0: r.left - stage.left, x1: r.right - stage.left, y: r.top - stage.top };
    });
  }

  #build(
    o: ResolvedOptions,
    count: number,
    rng: Rng,
    spawnWindow: number,
    delay: number,
    simulated: boolean,
  ): BuiltParticles | null {
    if (count <= 0 || !o.colors.length || !o.shapes.length) return null;
    const [x, y, width, height] = this.#box(o.origin);
    const velocityScale =
      o.velocityScale === 'auto' ? Math.min(1.6, Math.max(0.3, this.#height / 800)) : o.velocityScale;
    return buildParticles(count, o, {
      rng,
      x,
      y,
      width,
      height,
      colors: o.colors.map((color) => parseColor(color, this.#colorSpace)),
      shapes: o.shapes.map(resolveShape),
      velocityScale,
      spawnWindow,
      delay,
      surfaces: simulated ? undefined : this.#surfaces(o.landOn),
      simulated,
    });
  }

  #spawn(
    o: ResolvedOptions,
    count: number,
    rng: Rng,
    start: number,
    spawnWindow: number,
    delay: number,
    finish: () => void,
  ): Tracked | null {
    const built = this.#build(o, count, rng, spawnWindow, delay, false);
    if (!built) return null;
    const burst: Burst = {
      id: this.#nextId++,
      data: built.data,
      count: built.count,
      quads: built.quads,
      shadows: built.shadows,
      start,
      cutoff: NEVER,
    };
    const tracked: Tracked = { burst, end: built.end, maxLife: built.maxLife, finish };
    this.#tracked.set(burst.id, tracked);
    this.#syncAtlas();
    this.#engine?.add(burst);
    return tracked;
  }

  /** Stop a burst launching anything it has not launched yet. */
  #cut(tracked: Tracked): void {
    const { burst } = tracked;
    burst.cutoff = Math.min(burst.cutoff, this.#now() - burst.start);
    this.#engine?.setCutoff(burst.id, burst.cutoff);
  }

  #remove(tracked: Tracked): void {
    if (!this.#tracked.delete(tracked.burst.id)) return;
    this.#engine?.remove(tracked.burst.id);
    tracked.finish();
    this.#schedule();
  }

  /** Resolve an emitter's promise once it has stopped and its particles are gone. */
  #retire(emitter: Emitter): void {
    if (emitter.emitting || emitter.pending.size || !this.#emitters.delete(emitter)) return;
    emitter.settle();
  }

  #pump(emitter: Emitter, now: number): void {
    while (emitter.emitting && now >= emitter.next) {
      const span = Math.min(CHUNK, emitter.until - emitter.next);
      const o = span > 0 ? this.#resolve(emitter.options) : null;
      if (!o) {
        emitter.emitting = false;
        break;
      }
      const calm = o.reducedMotion !== 'ignore' && prefersReducedMotion();
      const exact = emitter.rate * span * (calm ? REDUCED_DENSITY : 1) + emitter.carry;
      const count = Math.floor(exact);
      emitter.carry = exact - count;
      const finish = () => {
        emitter.pending.delete(item!);
        this.#retire(emitter);
      };
      const item: Tracked | SimBatch | null =
        o.simulate && this.#canSimulate()
          ? this.#spawnSim(o, count, emitter.rng, emitter.next, span, finish)
          : this.#spawn(o, count, emitter.rng, emitter.next, span, 0, finish);
      if (item) emitter.pending.add(item);
      emitter.next += span;
    }
    this.#retire(emitter);
  }

  #vibrate(pattern: number | readonly number[]): void {
    try {
      navigator.vibrate?.(pattern as number | number[]);
    } catch {
      /* not allowed here */
    }
  }

  // ── Simulation ────────────────────────────────────────────────────────────

  #canSimulate(): boolean {
    if (this.#mode === 'live') return true;
    console.warn('[coriandoli] simulate is not available on timeline stages; using the analytic engine.');
    return false;
  }

  #spawnSim(
    o: ResolvedOptions,
    count: number,
    rng: Rng,
    start: number,
    spawnWindow: number,
    finish: () => void,
  ): SimBatch | null {
    // Simulated spawn times are absolute, since every batch shares one pool.
    const built = this.#build(o, count, rng, spawnWindow, start, true);
    if (!built || !this.#engine) return null;
    this.#enableSim();
    const batch: SimBatch = { id: this.#nextId++, end: built.end, finish };
    this.#sims.set(batch.id, batch);
    this.#syncAtlas();
    this.#engine.simSpawn(batch.id, built.data, built.quads);
    if (spawnWindow < 0.05 && count >= 20) {
      // A burst shoves the air outward, so its cloud billows and nearby pieces are blown about.
      const [x, y, w, h] = this.#box(o.origin);
      const speed = typeof o.velocity === 'number' ? o.velocity : (o.velocity[0] + o.velocity[1]) / 2;
      const blast = this.#options.simulation?.blast ?? 1;
      if (blast > 0) this.#puffs.push([x + w / 2, y + h / 2, 0, 0, start, 130, blast * Math.min(420, Math.max(60, speed * 0.16))]);
    }
    return batch;
  }

  #removeSim(batch: SimBatch, kill = true): void {
    if (!this.#sims.delete(batch.id)) return;
    if (kill) this.#engine?.simKill(batch.id);
    batch.finish();
    this.#schedule();
  }

  #enableSim(): void {
    if (this.#simEnabled) return;
    this.#simEnabled = true;
    const sim = this.#options.simulation ?? {};
    this.#engine?.simEnv({
      floor: sim.floor ?? true,
      walls: sim.walls ?? false,
      restitution: sim.restitution ?? 0.2,
      friction: sim.friction ?? 0.5,
    });
    if (sim.pointer === false || this.#pointer.seen) return;
    this.#pointer.seen = true;
    const signal = this.#listeners.signal;
    const move = (event: PointerEvent) => {
      this.#pointer.x = event.clientX;
      this.#pointer.y = event.clientY;
      this.#pointer.inside = true;
    };
    const leave = () => (this.#pointer.inside = false);
    window.addEventListener('pointermove', move, { passive: true, signal });
    window.addEventListener('pointerdown', move, { passive: true, signal });
    window.addEventListener('pointerup', (e) => e.pointerType !== 'mouse' && leave(), { passive: true, signal });
    window.addEventListener('pointercancel', leave, { passive: true, signal });
    document.documentElement.addEventListener('pointerleave', leave, { passive: true, signal });
  }

  /** Send the simulation what it cannot see from a worker: the pointer and the colliders. */
  #syncSim(): void {
    if (!this.#sims.size || !this.#engine) return;
    const stage = this.canvas.getBoundingClientRect();
    const p = this.#pointer;
    const wall = performance.now();
    const dt = Math.max(1, wall - p.lastTime) / 1000;
    const x = p.x - stage.left;
    const y = p.y - stage.top;
    // Smooth the velocity so one jittery event does not fling pieces away.
    p.vx += ((p.inside && p.lastTime ? (x - p.lastX) / dt : 0) - p.vx) * 0.5;
    p.vy += ((p.inside && p.lastTime ? (y - p.lastY) / dt : 0) - p.vy) * 0.5;
    p.lastX = x;
    p.lastY = y;
    p.lastTime = wall;

    // A moving pointer stirs the air: it leaves a trail of puffs that carry pieces along.
    const now = this.#now();
    const sim = this.#options.simulation ?? {};
    if (sim.pointer !== false && p.inside) {
      const tune = typeof sim.pointer === 'object' ? sim.pointer : {};
      const radius = tune.radius ?? 90;
      const speed = Math.hypot(p.vx, p.vy);
      const moved = Math.hypot(x - p.puffX, y - p.puffY);
      if (speed > 40 && (moved > radius * 0.4 || now - p.puffTime > 0.08)) {
        // Air moves slower than the hand that pushes it.
        const k = ((tune.strength ?? 1) * Math.min(speed * 0.6, 1100)) / speed;
        this.#puffs.push([x, y, p.vx * k, p.vy * k, now, radius * 0.75, 0]);
        p.puffX = x;
        p.puffY = y;
        p.puffTime = now;
      }
    }
    this.#puffs = this.#puffs.filter((puff) => now - puff[4]! < PUFF_LIFE).slice(-MAX_PUFFS);
    const puffs = new Float32Array(MAX_PUFFS * PUFF_STRIDE);
    this.#puffs.forEach((puff, i) => puffs.set(puff, i * PUFF_STRIDE));

    const boxes = new Float32Array(MAX_BOXES * 4);
    const count = Math.min(this.#colliders.length, MAX_BOXES);
    for (let i = 0; i < count; i++) {
      const r = this.#colliders[i]!.getBoundingClientRect();
      boxes.set([r.left - stage.left, r.top - stage.top, r.right - stage.left, r.bottom - stage.top], i * 4);
    }
    this.#engine.simEnv({ boxes, boxCount: count, puffs, puffCount: this.#puffs.length });
  }

  // ── Bookkeeping loop ──────────────────────────────────────────────────────

  #schedule(): void {
    if (this.#raf || this.#destroyed) return;
    this.#raf = requestAnimationFrame(this.#tick);
  }

  #tick = (): void => {
    this.#raf = 0;
    if (this.#destroyed) return;
    this.#driver?.();
    this.#update();
    if (this.#running || this.#driver || this.#cues.length) this.#schedule();
  };

  /**
   * Everything the stage does per frame besides drawing (which is the
   * engine's job): feed emitters, retire what has finished, fire cues, follow
   * the target element, and go idle when nothing is left.
   */
  #update(): void {
    if (this.#destroyed) return;
    const now = this.#now();

    if (this.#mode === 'live') {
      for (const emitter of [...this.#emitters]) this.#pump(emitter, now);
      for (const tracked of [...this.#tracked.values()]) {
        const { burst } = tracked;
        // After stop(), nothing spawns past the cutoff, so the burst can retire early.
        if (now - burst.start >= Math.min(tracked.end, burst.cutoff + tracked.maxLife)) this.#remove(tracked);
      }
      for (const batch of [...this.#sims.values()]) if (now >= batch.end) this.#removeSim(batch, false);
    } else if (this.#playing && now * 1000 >= this.duration) {
      this.#playing = false;
      this.#setTime(this.duration / 1000);
      this.#syncClock();
    }

    for (const cue of [...this.#cues]) {
      if (cue.fired || now < cue.at) continue;
      cue.fired = true;
      if (this.#mode === 'live') this.#cues.splice(this.#cues.indexOf(cue), 1);
      cue.run();
    }

    this.#track();
    this.#syncSim();
    this.#syncRun();
    if (!this.active) {
      this.#engine?.draw(); // one last frame, to clear what was drawn
      this.#hide();
    }
  }
}

/** Create a stage covering the page, or a single element. */
export function createConfetti(options?: StageOptions): ConfettiStage {
  return new ConfettiStage(options);
}
