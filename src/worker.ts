import { Engine, type EngineInit } from './engine';

// The render worker: an Engine driven by messages. Each message is
// `[method, ...args]`, applied straight to the engine, so the protocol is the
// EngineLike interface itself.

export type WorkerRequest = ['init', EngineInit] | [method: string, ...args: unknown[]];
export type WorkerReply = ['ready', { kind: string | null; maxSize: number; hdr: boolean }] | ['lost'];

let engine: Engine | null = null;
const reply = (message: WorkerReply) => (self as unknown as Worker).postMessage(message);

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const [method, ...args] = event.data;
  if (method === 'init') {
    engine = new Engine(args[0] as EngineInit);
    engine.onLost = () => reply(['lost']);
    void engine.ready.then((info) => reply(['ready', info]));
    return;
  }
  if (!engine) return;
  (engine as unknown as Record<string, (...a: unknown[]) => void>)[method]!(...args);
  if (method === 'destroy') self.close();
};
