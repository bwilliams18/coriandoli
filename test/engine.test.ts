import { describe, expect, it } from 'vitest';
import { parseColor } from '../src/color';
import { defaults, mergeOptions } from '../src/defaults';
import {
  AY,
  DELAY,
  DRAG,
  H,
  LIFE,
  OX,
  OY,
  STRIDE,
  VX,
  VY,
  W,
  buildParticles,
  createState,
  evaluate,
  type BuildContext,
} from '../src/particles';
import { createRng, pick } from '../src/rng';
import { resolveShape } from '../src/shapes';
import { ConfettiStage } from '../src/stage';
import { confetti } from '../src/confetti';

function context(seed: number, overrides: Partial<BuildContext> = {}): BuildContext {
  return {
    rng: createRng(seed),
    x: 400,
    y: 300,
    width: 0,
    height: 0,
    colors: [[1, 0, 0, 1]],
    shapes: [resolveShape('rect'), resolveShape('circle')],
    velocityScale: 1,
    spawnWindow: 0,
    delay: 0,
    ...overrides,
  };
}

describe('rng', () => {
  it('is reproducible and stays in [0, 1)', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 1000; i++) {
      const v = a();
      expect(v).toBe(b());
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('picks from ranges', () => {
    const rng = createRng(1);
    expect(pick(5, rng)).toBe(5);
    for (let i = 0; i < 100; i++) {
      const v = pick([10, 20], rng);
      expect(v).toBeGreaterThanOrEqual(10);
      expect(v).toBeLessThan(20);
    }
  });
});

describe('options', () => {
  it('layers options and ignores undefined', () => {
    const o = mergeOptions({ count: 10, gravity: undefined }, { spread: 5 });
    expect(o.count).toBe(10);
    expect(o.spread).toBe(5);
    expect(o.gravity).toBe(defaults.gravity);
    expect(defaults.count).toBe(120);
  });
});

describe('buildParticles', () => {
  it('is deterministic for a seed', () => {
    const a = buildParticles(200, defaults, context(7)).data;
    const b = buildParticles(200, defaults, context(7)).data;
    const c = buildParticles(200, defaults, context(8)).data;
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a.length).toBe(200 * STRIDE);
  });

  it('launches inside the cone and the speed range', () => {
    const o = mergeOptions({ angle: 90, spread: 60, velocity: [100, 200] });
    const { data } = buildParticles(500, o, context(3));
    for (let i = 0; i < 500; i++) {
      const p = i * STRIDE;
      const speed = Math.hypot(data[p + VX]!, data[p + VY]!);
      expect(speed).toBeGreaterThanOrEqual(100 - 1e-3);
      expect(speed).toBeLessThanOrEqual(200 + 1e-3);
      const angle = (Math.atan2(-data[p + VY]!, data[p + VX]!) * 180) / Math.PI;
      expect(angle).toBeGreaterThanOrEqual(60 - 1e-3);
      expect(angle).toBeLessThanOrEqual(120 + 1e-3);
      expect(data[p + OX]).toBe(400);
      expect(data[p + OY]).toBe(300);
    }
  });

  it('spreads spawns over the window and reports when the burst ends', () => {
    const o = mergeOptions({ lifetime: 1000 });
    const { data, end, maxLife } = buildParticles(300, o, context(5, { spawnWindow: 2, delay: 0.5 }));
    let latest = 0;
    for (let i = 0; i < 300; i++) {
      const delay = data[i * STRIDE + DELAY]!;
      expect(delay).toBeGreaterThanOrEqual(0.5);
      expect(delay).toBeLessThan(2.5);
      latest = Math.max(latest, delay + data[i * STRIDE + LIFE]!);
    }
    expect(end).toBeCloseTo(latest, 5);
    expect(maxLife).toBeCloseTo(1, 5);
  });

  it('only stretches stretchable shapes', () => {
    const o = mergeOptions({ aspect: 0.5, size: 10 });
    const rect = buildParticles(1, o, context(1, { shapes: [resolveShape('rect')] })).data;
    const square = buildParticles(1, o, context(1, { shapes: [resolveShape('square')] })).data;
    expect(rect[W]).toBe(10);
    expect(rect[H]).toBe(5);
    expect(square[H]).toBe(10);
  });
});

describe('evaluate', () => {
  const calm = mergeOptions({ depth: 0, motionBlur: 0, sway: 0, flutter: 0, turbulence: 0, lifetime: 5000 });

  it('matches a numerically integrated trajectory', () => {
    const { data } = buildParticles(20, calm, context(11));
    const state = createState();
    const dt = 1e-4;
    for (let i = 0; i < 20; i++) {
      const p = i * STRIDE;
      let x = data[p + OX]!;
      let y = data[p + OY]!;
      let vx = data[p + VX]!;
      let vy = data[p + VY]!;
      const k = data[p + DRAG]!;
      const g = data[p + AY]!;
      for (let step = 0; step < 20000; step++) {
        // midpoint method for dv/dt = a − k·v
        const mx = vx + (-k * vx) * (dt / 2);
        const my = vy + (g - k * vy) * (dt / 2);
        x += mx * dt;
        y += my * dt;
        vx += -k * mx * dt;
        vy += (g - k * my) * dt;
      }
      expect(evaluate(data, i, 2, state)).toBe(true);
      expect(state.x).toBeCloseTo(x, 0);
      expect(state.y).toBeCloseTo(y, 0);
    }
  });

  it('gives the same answer however time is sampled', () => {
    const { data } = buildParticles(1, defaults, context(2));
    const a = createState();
    const b = createState();
    evaluate(data, 0, 1.234, a);
    for (const t of [0.1, 3, 0.5, 1.234]) evaluate(data, 0, t, b);
    expect(b).toEqual(a);
  });

  it('settles at terminal velocity gravity ÷ drag', () => {
    const o = mergeOptions({ sway: 0, flutter: 0, turbulence: 0, depth: 0, lifetime: 20000, drag: 3, gravity: 600 });
    const { data } = buildParticles(1, o, context(4));
    const a = createState();
    const b = createState();
    evaluate(data, 0, 9, a);
    evaluate(data, 0, 10, b);
    expect(b.y - a.y).toBeCloseTo(200, 1);
    expect(b.x - a.x).toBeCloseTo(0, 1);
  });

  it('is alive only between its delay and its lifetime', () => {
    const o = mergeOptions({ lifetime: 1000 });
    const { data } = buildParticles(1, o, context(9, { delay: 0.5 }));
    const state = createState();
    expect(evaluate(data, 0, 0.49, state)).toBe(false);
    expect(evaluate(data, 0, 0.5, state)).toBe(true);
    expect(evaluate(data, 0, 1.49, state)).toBe(true);
    expect(evaluate(data, 0, 1.5, state)).toBe(false);
  });

  it('fades out over the final stretch and keeps flat pieces unshaded', () => {
    const o = mergeOptions({ lifetime: 1000, fade: 0.5, flat: true, motionBlur: 0 });
    const { data } = buildParticles(1, o, context(6));
    const state = createState();
    evaluate(data, 0, 0.4, state);
    expect(state.alpha).toBeCloseTo(1, 5);
    expect(state.nz).toBeCloseTo(1, 6);
    evaluate(data, 0, 0.75, state);
    expect(state.alpha).toBeCloseTo(0.5, 5);
  });
});

describe('colour', () => {
  it('parses hex without a canvas', () => {
    expect(parseColor('#ff0000')).toEqual([1, 0, 0, 1]);
    expect(parseColor('#0f0')).toEqual([0, 1, 0, 1]);
    expect(parseColor('#00000080')[3]).toBeCloseTo(0.5, 2);
  });
});

describe('without a DOM', () => {
  it('is a safe no-op on the server', async () => {
    const stage = new ConfettiStage();
    expect(await stage.ready).toBe(null);
    const handle = stage.burst();
    await handle.done;
    handle.cancel();
    stage.destroy();
    await confetti().done;
    await confetti.fireworks().done;
    await confetti.snow().done;
  });
});
