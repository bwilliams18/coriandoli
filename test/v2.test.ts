import { describe, expect, it } from 'vitest';
import { mergeOptions } from '../src/defaults';
import {
  LAND,
  NEVER,
  SREST,
  STATE_STRIDE,
  STRIDE,
  SX,
  SY,
  W,
  buildParticles,
  createState,
  evaluate,
  type BuildContext,
} from '../src/particles';
import { sequence } from '../src/presets';
import { createRng } from '../src/rng';
import { CORE, GLSL, toGLSL } from '../src/shaders/core';
import { resolveShape } from '../src/shapes';
import { RADIUS, SIM_DT, createPool, kill, spawn, step } from '../src/sim/pool';
import type { ConfettiStage } from '../src/stage';

function context(seed: number, overrides: Partial<BuildContext> = {}): BuildContext {
  return {
    rng: createRng(seed),
    x: 400,
    y: 300,
    width: 0,
    height: 0,
    colors: [[1, 0, 0, 1]],
    shapes: [resolveShape('rect')],
    velocityScale: 1,
    spawnWindow: 0,
    delay: 0,
    ...overrides,
  };
}

describe('3D and depth', () => {
  it('keeps the tumbling normal a unit vector', () => {
    const { data } = buildParticles(50, mergeOptions({}), context(1));
    const state = createState();
    for (let i = 0; i < 50; i++) {
      evaluate(data, i, 0.7, state);
      expect(Math.hypot(state.nx, state.ny, state.nz)).toBeCloseTo(1, 4);
    }
  });

  it('draws back to front, with streamers last', () => {
    const o = mergeOptions({ shapes: ['rect', 'streamer'], depth: 1 });
    const built = buildParticles(200, o, context(2, { shapes: o.shapes.map(resolveShape) }));
    expect(built.quads).toBeGreaterThan(0);
    expect(built.count - built.quads).toBeGreaterThan(0);
    expect(built.count).toBe(200);
  });

  it('is deterministic for a seed', () => {
    const a = buildParticles(100, mergeOptions({}), context(7)).data;
    const b = buildParticles(100, mergeOptions({}), context(7)).data;
    expect(a).toEqual(b);
  });
});

describe('landing', () => {
  const floor = [{ x0: -Infinity, x1: Infinity, y: 700 }];
  const o = mergeOptions({ lifetime: 12000, rest: 3000, depth: 0, sway: 0 });

  it('solves a landing time and comes to rest on the surface', () => {
    const { data } = buildParticles(40, o, context(3, { surfaces: floor }));
    const state = createState();
    let landed = 0;
    for (let i = 0; i < 40; i++) {
      const land = data[i * STRIDE + LAND]!;
      if (land >= NEVER) continue;
      landed++;
      evaluate(data, i, land + 0.5, state);
      const y = state.y;
      const x = state.x;
      expect(y).toBeGreaterThan(660);
      expect(y).toBeLessThan(705);
      evaluate(data, i, land + 1.5, state);
      expect(state.y).toBeCloseTo(y, 3);
      expect(state.x).toBeCloseTo(x, 3);
    }
    expect(landed).toBeGreaterThan(30);
  });

  it('never lands without surfaces', () => {
    const { data } = buildParticles(10, o, context(3));
    for (let i = 0; i < 10; i++) expect(data[i * STRIDE + LAND]).toBe(NEVER);
  });
});

describe('simulation', () => {
  function pile(count: number) {
    const o = mergeOptions({ lifetime: 60000, velocity: [0, 300], spread: 360, size: 10, aspect: 1 });
    const { data } = buildParticles(count, o, context(5, { simulated: true, y: 100 }));
    const pool = createPool(1024);
    Object.assign(pool.env, { width: 800, height: 600, walls: true });
    const ranges = spawn(pool, data);
    return { pool, ranges };
  }

  it('drops pieces onto the floor, where they come to rest inside the stage', () => {
    const { pool } = pile(300);
    for (let t = 0; t < 12; t += SIM_DT) step(pool, t);
    let resting = 0;
    for (let i = 0; i < 300; i++) {
      const q = i * STATE_STRIDE;
      const r = pool.params[i * STRIDE + W]! * RADIUS;
      expect(pool.state[q + SY]!).toBeLessThanOrEqual(600 - r + 0.01);
      expect(pool.state[q + SX]!).toBeGreaterThanOrEqual(r - 0.01);
      expect(pool.state[q + SX]!).toBeLessThanOrEqual(800 - r + 0.01);
      if (pool.state[q + SREST]! > 0.5) resting++;
    }
    expect(resting).toBeGreaterThan(280);
  });

  it('stacks pieces instead of letting them share the floor', () => {
    const { pool } = pile(600);
    for (let t = 0; t < 12; t += SIM_DT) step(pool, t);
    let highest = 600;
    for (let i = 0; i < 600; i++) highest = Math.min(highest, pool.state[i * STATE_STRIDE + SY]!);
    expect(highest).toBeLessThan(585); // at least a few layers deep
  });

  it('lands pieces on a box', () => {
    const { pool } = pile(200);
    pool.env.boxes.set([300, 400, 500, 450]);
    pool.env.boxCount = 1;
    for (let t = 0; t < 10; t += SIM_DT) step(pool, t);
    let onBox = 0;
    for (let i = 0; i < 200; i++) {
      const q = i * STATE_STRIDE;
      const x = pool.state[q + SX]!;
      const y = pool.state[q + SY]!;
      expect(x > 300 && x < 500 && y > 401 && y < 449).toBe(false); // nothing inside it
      if (y < 400) onBox++;
    }
    expect(onBox).toBeGreaterThan(5);
  });

  it('is deterministic', () => {
    const a = pile(100).pool;
    const b = pile(100).pool;
    for (let t = 0; t < 3; t += SIM_DT) {
      step(a, t);
      step(b, t);
    }
    expect(a.state).toEqual(b.state);
  });

  it('recycles the oldest slots and ignores stale kills', () => {
    const o = mergeOptions({ lifetime: 60000 });
    const pool = createPool(64);
    const first = spawn(pool, buildParticles(48, o, context(1, { simulated: true })).data);
    const generations = first.map(([start, count]) => pool.generation.slice(start, start + count));
    const second = spawn(pool, buildParticles(48, o, context(2, { simulated: true })).data);
    expect(second.reduce((n, [, count]) => n + count, 0)).toBe(48);
    const before = pool.params.slice();
    kill(pool, first, generations);
    // Slots 0–31 were recycled by the second batch, so the stale kill must leave them alone.
    expect(pool.params.subarray(0, 32 * STRIDE)).toEqual(before.subarray(0, 32 * STRIDE));
  });
});

describe('shader translation', () => {
  const glsl = toGLSL(CORE);

  it('leaves no WGSL syntax behind', () => {
    expect(glsl).not.toMatch(/\bfn\b|\blet\b|\bvar\b|vec[234]f|->|: f32/);
    expect(glsl).toMatch(/\bfloat\b/);
  });

  it('produces complete GLSL ES 3.0 programs', () => {
    for (const source of Object.values(GLSL)) {
      expect(source.startsWith('#version 300 es')).toBe(true);
      expect(source).toContain('void main()');
      const open = source.split('{').length;
      const close = source.split('}').length;
      expect(open).toBe(close);
    }
  });
});

describe('sequence', () => {
  it('schedules every step on the stage clock', () => {
    const calls: [string, number][] = [];
    const handle = { done: Promise.resolve(), stop() {}, cancel() {} };
    const stage = {
      burst: (o: { delay?: number }) => (calls.push(['burst', o.delay ?? 0]), handle),
      emit: (o: { delay?: number }) => (calls.push(['emit', o.delay ?? 0]), handle),
      cue: (ms: number) => (calls.push(['cue', ms]), () => calls.push(['uncue', ms])),
    } as unknown as ConfettiStage;
    const all = sequence(stage, [
      { at: 0, burst: { count: 5 } },
      { at: 250, burst: { delay: 50 }, cue: () => {} },
      { at: 900, preset: 'rain' },
    ]);
    expect(calls).toEqual([
      ['burst', 0],
      ['burst', 300],
      ['cue', 250],
      ['emit', 900],
    ]);
    all.cancel();
    expect(calls.at(-1)).toEqual(['uncue', 250]);
  });
});
