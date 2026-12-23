/// <reference types="vite/client" />
import type { ClockState, EngineInfo, EngineInit, EngineLike } from './engine';
import type { Burst } from './renderers/renderer';
import type { AtlasData } from './shapes';
import type { SimEnv } from './sim/pool';
import type { RendererKind } from './types';
import EngineWorker from './worker?worker&inline';

const WORKER_TIMEOUT = 4000;

/** Whether this browser can render a canvas from a worker. */
export function supportsWorker(): boolean {
  return (
    typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    'transferControlToOffscreen' in HTMLCanvasElement.prototype
  );
}

/**
 * An engine living in a worker. The page hands the canvas over and from then
 * on only sends small messages, so confetti keeps animating even while the
 * main thread is blocked.
 */
export class RemoteEngine implements EngineLike {
  readonly ready: Promise<EngineInfo>;
  onLost: (() => void) | null = null;
  #worker: Worker;
  #atlasVersion = -1;
  #dead = false;

  constructor(canvas: HTMLCanvasElement, init: Omit<EngineInit, 'canvas'>) {
    const worker = (this.#worker = new EngineWorker());
    this.ready = new Promise<EngineInfo>((resolve) => {
      const fail = () => {
        if (this.#dead) return;
        resolve({ kind: null, maxSize: 0, hdr: false });
        this.#fail();
      };
      const timer = setTimeout(fail, WORKER_TIMEOUT);
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = (event: MessageEvent<[string, EngineInfo?]>) => {
        const [type, info] = event.data;
        if (type === 'ready') {
          clearTimeout(timer);
          if (info!.kind) resolve({ kind: info!.kind as RendererKind, maxSize: info!.maxSize, hdr: !!info!.hdr });
          else fail();
        } else if (type === 'lost') {
          this.#fail();
        }
      };
    });
    const offscreen = canvas.transferControlToOffscreen();
    worker.postMessage(['init', { ...init, canvas: offscreen }], [offscreen]);
  }

  #fail(): void {
    if (this.#dead) return;
    this.destroy();
    this.onLost?.();
  }

  #send(method: string, ...args: unknown[]): void {
    if (!this.#dead) this.#worker.postMessage([method, ...args]);
  }

  setAtlas(atlas: AtlasData): void {
    if (atlas.version === this.#atlasVersion || this.#dead) return;
    this.#atlasVersion = atlas.version;
    // Hand the worker its own copy of the atlas pixels.
    const source = atlas.image as OffscreenCanvas;
    const copy = new OffscreenCanvas(source.width, source.height);
    copy.getContext('2d')!.drawImage(source, 0, 0);
    const image = copy.transferToImageBitmap();
    this.#worker.postMessage(['setAtlas', { ...atlas, image }], [image]);
  }

  add(burst: Burst): void {
    this.#send('add', burst);
  }
  remove(id: number): void {
    this.#send('remove', id);
  }
  setCutoff(id: number, cutoff: number): void {
    this.#send('setCutoff', id, cutoff);
  }
  setClock(clock: ClockState): void {
    this.#send('setClock', clock);
  }
  resize(width: number, height: number, pixelWidth: number, pixelHeight: number): void {
    this.#send('resize', width, height, pixelWidth, pixelHeight);
  }
  simSpawn(id: number, data: Float32Array, quads: number): void {
    this.#send('simSpawn', id, data, quads);
  }
  simKill(id: number): void {
    this.#send('simKill', id);
  }
  simEnv(env: Partial<SimEnv>): void {
    this.#send('simEnv', env);
  }
  simClear(): void {
    this.#send('simClear');
  }
  setLook(light: readonly number[], headroom: number): void {
    this.#send('setLook', light, headroom);
  }
  draw(catchUp?: boolean): void {
    this.#send('draw', catchUp);
  }
  run(on: boolean): void {
    this.#send('run', on);
  }
  destroy(): void {
    if (this.#dead) return;
    this.#send('destroy');
    this.#dead = true;
    // Give the worker a moment to release GPU resources before it is torn down.
    setTimeout(() => this.#worker.terminate(), 200);
  }
}
