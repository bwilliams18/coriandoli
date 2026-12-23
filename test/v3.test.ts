import { describe, expect, it } from 'vitest';
import { AIR, airFlow, airShift } from '../src/air';
import { mergeOptions } from '../src/defaults';
import {
  AY,
  DRAG,
  FLUTTER,
  LENGTH,
  QX,
  SREST,
  STRIDE,
  SVX,
  SX,
  SY,
  buildParticles,
  createState,
  evaluate,
  type BuildContext, shade, lightFrom } from '../src/particles';
import { createRng } from '../src/rng';
import { resolveShape } from '../src/shapes';
import { PUFF_STRIDE, SIM_DT, createPool, spawn, step } from '../src/sim/pool';
import { ROPE_NODES, ROPE_STRIP, buildRopeMesh, killRopes, spawnRopes, stepRopes } from '../src/sim/rope';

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

const still = { depth: 0, motionBlur: 0, sway: 0, turbulence: 0, lifetime: 20000 } as const;

describe('flutter', () => {
  it('is the exact integral of the push along the face normal', () => {
    const lift = 0.7;
    const plain = buildParticles(6, mergeOptions({ ...still, flutter: 0 }), context(3)).data;
    const fluttering = buildParticles(6, mergeOptions({ ...still, flutter: lift }), context(3)).data;
    const a = createState();
    const b = createState();
    const T = 1.7;
    const dt = 5e-4;
    for (let i = 0; i < 6; i++) {
      const p = i * STRIDE;
      const k = plain[p + DRAG]!;
      const g = plain[p + AY]!;
      // ∫ (a·n) n dt by the trapezoid rule, reading the normal the engine draws with.
      let gx = 0;
      let gy = 0;
      let px = 0;
      let py = 0;
      for (let step = 0; step * dt <= T + 1e-9; step++) {
        evaluate(plain, i, step * dt, a);
        const fx = g * a.ny * a.nx;
        const fy = g * a.ny * a.ny;
        if (step) {
          gx += ((px + fx) / 2) * dt;
          gy += ((py + fy) / 2) * dt;
        }
        px = fx;
        py = fy;
      }
      evaluate(plain, i, T, a);
      evaluate(fluttering, i, T, b);
      const settle = 1 - Math.exp(-k * T);
      const amount = ((1.5 * lift) / (1 + lift) / k) * settle * settle;
      expect(b.x - a.x).toBeCloseTo(-amount * gx, 1);
      expect(b.y - a.y).toBeCloseTo(-amount * (gy - (g * T) / 3), 1);
    }
  });

  it('spreads a cloud sideways without changing how fast it falls on average', () => {
    const count = 4000;
    const fall = (flutter: number) => {
      const { data } = buildParticles(count, mergeOptions({ ...still, flutter, velocity: 0, drag: 3 }), context(8));
      const state = createState();
      let y = 0;
      let spread = 0;
      for (let i = 0; i < count; i++) {
        evaluate(data, i, 4, state);
        y += state.y - 300;
        spread += Math.abs(state.x - 400);
      }
      return { y: y / count, spread: spread / count };
    };
    const plain = fall(0);
    const fluttering = fall(0.8);
    expect(plain.spread).toBeLessThan(0.01);
    expect(fluttering.spread).toBeGreaterThan(20);
    expect(Math.abs(fluttering.y - plain.y) / plain.y).toBeLessThan(0.03);
  });

  it('leaves flat pieces and streamers alone', () => {
    const flat = buildParticles(4, mergeOptions({ flat: true }), context(1)).data;
    const ribbons = buildParticles(4, mergeOptions({}), context(1, { shapes: [resolveShape('streamer')] })).data;
    for (let i = 0; i < 4; i++) {
      expect(flat[i * STRIDE + FLUTTER]).toBe(0);
      expect(ribbons[i * STRIDE + FLUTTER]).toBe(0);
    }
  });
});

describe('turbulent air', () => {
  it('is a smooth field: neighbours feel the same air, distant pieces do not', () => {
    airFlow(300, 200, 1);
    const here = { ...AIR };
    airFlow(303, 201, 1);
    expect(Math.hypot(AIR.x - here.x, AIR.y - here.y)).toBeLessThan(0.1);
    airFlow(900, 700, 1);
    expect(Math.hypot(AIR.x - here.x, AIR.y - here.y)).toBeGreaterThan(0.3);
    airShift(300, 200, 1);
    expect(Number.isFinite(AIR.x + AIR.y)).toBe(true);
  });

  it('carries pieces without a jump at launch, and reproducibly', () => {
    const o = mergeOptions({ ...still, flutter: 0, turbulence: 80 });
    const calm = mergeOptions({ ...still, flutter: 0 });
    const a = buildParticles(10, o, context(6)).data;
    const b = buildParticles(10, o, context(6)).data;
    const plain = buildParticles(10, calm, context(6)).data;
    const s = createState();
    const t = createState();
    let moved = 0;
    for (let i = 0; i < 10; i++) {
      evaluate(a, i, 0, s);
      expect(s.x).toBeCloseTo(400, 3);
      expect(s.y).toBeCloseTo(300, 3);
      evaluate(a, i, 2.5, s);
      evaluate(b, i, 2.5, t);
      expect(t).toEqual(s);
      evaluate(plain, i, 2.5, t);
      moved += Math.hypot(s.x - t.x, s.y - t.y);
    }
    expect(moved / 10).toBeGreaterThan(10);
  });
});

describe('simulated aerodynamics', () => {
  /** One piece, held at a fixed orientation (no tumble), dropped from rest. */
  function drop(q: [number, number, number, number], flutter = 0.8) {
    const o = mergeOptions({ lifetime: 60000, velocity: 0, tumble: 0, spin: 0, turbulence: 0, flutter, drag: 3 });
    const { data } = buildParticles(1, o, context(2, { simulated: true, y: 0 }));
    data.set(q, QX);
    const pool = createPool(4);
    Object.assign(pool.env, { width: 4000, height: 100000 });
    spawn(pool, data);
    for (let t = 0; t < 2; t += SIM_DT) step(pool, t);
    return pool;
  }
  const h = Math.SQRT1_2;

  it('falls slower face-on than edge-on, and the same without flutter', () => {
    const faceOn = drop([-h, 0, 0, h]).state[SY]!; //  normal straight down
    const edgeOn = drop([0, 0, 0, 1]).state[SY]!; //   normal toward the viewer
    expect(edgeOn).toBeGreaterThan(faceOn * 1.8);
    expect(drop([-h, 0, 0, h], 0).state[SY]!).toBeCloseTo(drop([0, 0, 0, 1], 0).state[SY]!, 3);
  });

  it('slides a tilted piece sideways, toward the way its face leans', () => {
    // normal (√½, √½, 0): rotate the face-down pose 45° about the view axis
    const c = Math.cos(-Math.PI / 8);
    const s = Math.sin(-Math.PI / 8);
    const tilted = drop([-h * c, -h * s, h * s, h * c]);
    expect(Math.abs(tilted.state[SX]! - 400)).toBeGreaterThan(40);
    expect(Math.abs(drop([-h, 0, 0, h]).state[SX]! - 400)).toBeLessThan(0.01);
  });

  it('lets a wake pick a resting piece up and carry it', () => {
    const o = mergeOptions({ lifetime: 60000, velocity: 0, turbulence: 0, size: 10 });
    const { data } = buildParticles(1, o, context(2, { simulated: true, x: 400, y: 590 }));
    const pool = createPool(4);
    Object.assign(pool.env, { width: 800, height: 600 });
    spawn(pool, data);
    let t = 0;
    for (; t < 3; t += SIM_DT) step(pool, t);
    expect(pool.state[SREST]!).toBeGreaterThan(0.9);
    const x0 = pool.state[SX]!;
    pool.env.puffs.set([380, 590, 900, 0, t, 70, 0], 0 * PUFF_STRIDE);
    pool.env.puffCount = 1;
    let fastest = 0;
    for (const end = t + 0.6; t < end; t += SIM_DT) {
      step(pool, t);
      fastest = Math.max(fastest, pool.state[SVX]!);
    }
    expect(fastest).toBeGreaterThan(100);
    expect(pool.state[SX]!).toBeGreaterThan(x0 + 30);
  });
});

describe('streamer ropes', () => {
  function launch(boxes: number[] = [], x = 100, y = 580) {
    const o = mergeOptions({ lifetime: 60000, velocity: 1400, angle: 70, spread: 0, streamerLength: 170, turbulence: 0 });
    const built = buildParticles(3, o, context(9, { simulated: true, x, y, shapes: [resolveShape('streamer')] }));
    const pool = createPool(8);
    Object.assign(pool.env, { width: 800, height: 600, walls: true });
    pool.env.boxes.set(boxes);
    pool.env.boxCount = boxes.length / 4;
    spawnRopes(pool, 7, built.data);
    return { pool, built };
  }

  it('routes streamers to ropes, not to the piece pool', () => {
    const { built } = launch();
    expect(built.quads).toBe(0);
    expect(built.count).toBe(3);
  });

  it('unrolls, never stretches, and comes to rest on the floor', () => {
    const { pool } = launch();
    let peak = 600;
    for (let t = 0; t < 8; t += SIM_DT) {
      stepRopes(pool, t);
      peak = Math.min(peak, pool.ropes[0]!.pos[1]!);
    }
    expect(peak).toBeLessThan(350); // it really flew
    for (const rope of pool.ropes) {
      expect(rope.released).toBe(ROPE_NODES);
      const segment = rope.params[LENGTH]! / (ROPE_NODES - 1);
      let down = 0;
      for (let i = 0; i < ROPE_NODES; i++) {
        expect(rope.pos[i * 2 + 1]!).toBeLessThanOrEqual(600);
        expect(rope.pos[i * 2]!).toBeGreaterThanOrEqual(0);
        expect(rope.pos[i * 2]!).toBeLessThanOrEqual(800);
        if (rope.down[i]! > 0.5) down++;
        if (!i) continue;
        const length = Math.hypot(rope.pos[i * 2]! - rope.pos[i * 2 - 2]!, rope.pos[i * 2 + 1]! - rope.pos[i * 2 - 1]!);
        expect(length).toBeLessThan(segment * 1.08);
      }
      expect(down).toBeGreaterThan(ROPE_NODES * 0.7);
    }
  });

  it('drapes over a box instead of passing through it', () => {
    const { pool } = launch([150, 430, 520, 470], 300, 380);
    for (let t = 0; t < 10; t += SIM_DT) stepRopes(pool, t);
    let onTop = 0;
    for (const rope of pool.ropes) {
      for (let i = 0; i < ROPE_NODES; i++) {
        const x = rope.pos[i * 2]!;
        const y = rope.pos[i * 2 + 1]!;
        expect(x > 151 && x < 519 && y > 431 && y < 469).toBe(false);
        if (y < 431 && x > 150 && x < 520) onTop++;
      }
    }
    expect(onTop).toBeGreaterThan(3);
  });

  it('lays out one strip per streamer and forgets cancelled batches', () => {
    const { pool } = launch();
    for (let t = 0; t < 1; t += SIM_DT) stepRopes(pool, t);
    buildRopeMesh(pool, 1);
    expect(pool.meshVertices).toBe(3 * ROPE_STRIP);
    for (let i = 0; i < pool.meshVertices * 16; i++) expect(Number.isFinite(pool.mesh[i]!)).toBe(true);
    killRopes(pool, 7);
    buildRopeMesh(pool, 1);
    expect(pool.meshVertices).toBe(0);
  });
});

describe('shadows', () => {
  it('appear as a piece nears the surface it lands on, and stay under it', () => {
    const o = mergeOptions({ ...still, velocity: [600, 900], lifetime: 9000, rest: 3000, shadow: 0.5 });
    const built = buildParticles(30, o, context(4, { surfaces: [{ x0: -1e9, x1: 1e9, y: 600 }] }));
    expect(built.shadows).toBe(true);
    const s = createState();
    let seen = 0;
    for (let i = 0; i < 30; i++) {
      evaluate(built.data, i, 0.3, s);
      expect(s.shadow).toBeLessThan(0.05); // still high in the air
      let last = 0;
      for (let t = 0.5; t < 6; t += 0.05) {
        if (!evaluate(built.data, i, t, s) || s.shadow <= 0) continue;
        expect(s.sy).toBeGreaterThan(560);
        expect(s.sy).toBeLessThan(640);
        last = Math.max(last, s.shadow);
      }
      if (last > 0.3) seen++;
    }
    expect(seen).toBeGreaterThan(25);
  });

  it('are not cast by pieces that never land', () => {
    const built = buildParticles(10, mergeOptions({ shadow: 0.5 }), context(4));
    expect(built.shadows).toBe(false);
    const s = createState();
    evaluate(built.data, 0, 1, s);
    expect(s.shadow).toBe(0);
  });
});

describe('knobs', () => {
  const at = (options: object, t: number) => {
    const built = buildParticles(1, mergeOptions({ ...still, flutter: 0, ...options }), context(6));
    const s = createState();
    evaluate(built.data, 0, t, s);
    return [s.x, s.y];
  };

  it('turbulence scale and speed change where the air carries a piece', () => {
    const base = at({ turbulence: 120 }, 1.5);
    expect(at({ turbulence: 120 }, 1.5)).toEqual(base);
    expect(at({ turbulence: 120, turbulenceScale: 2.5 }, 1.5)).not.toEqual(base);
    expect(at({ turbulence: 120, turbulenceSpeed: 3 }, 1.5)).not.toEqual(base);
    // Still air ignores both.
    expect(at({ turbulence: 0, turbulenceScale: 2.5, turbulenceSpeed: 3 }, 1.5)).toEqual(at({ turbulence: 0 }, 1.5));
  });

  it('shine scales highlights and the light can be moved', () => {
    const lit = (shine: number, degrees: number, nx: number) => {
      const out = [0, 0, 0];
      const nz = Math.sqrt(1 - nx * nx - 0.36);
      shade(out, 0.5, 0.1, 0.1, nx, -0.6, nz, 0, 0.6, 3, shine, lightFrom(degrees));
      return out[0]! + out[1]! + out[2]!;
    };
    // A face tilted up and to the left catches a light from the upper left, not one from the right.
    expect(lit(1, 120, -0.35)).toBeGreaterThan(lit(1, 0, -0.35));
    expect(lit(1, 60, 0.35)).toBeGreaterThan(lit(1, 180, 0.35));
    expect(lit(2, 120, -0.35)).toBeGreaterThan(lit(1, 120, -0.35));
    expect(lit(0, 120, -0.35)).toBeLessThan(lit(1, 120, -0.35));
    const [x, y, z] = lightFrom(120);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 3);
  });
});
