import { AIR, airFlow } from '../air';
import {
  A,
  AX,
  AIR_SCALE,
  AIR_SPEED,
  AY,
  SHINE,
  B,
  CURL,
  DELAY,
  DRAG,
  FADE,
  G,
  LENGTH,
  LIFE,
  MATERIAL,
  OX,
  OY,
  R,
  SEED,
  SHADE,
  STRIDE,
  TURB,
  VX,
  VY,
  W,
} from '../particles';
import { SIM_DT, WAKE, puffAir, type SimPool } from './pool';

// Simulated streamers. Each is a chain of points joined by lengths of paper
// that cannot stretch but fold freely, so a streamer unrolls behind its
// leading end, trails and whips in the moving air, drapes over whatever it
// lands on, and lies in a heap. There are only ever a few dozen, so they are
// integrated here on the CPU on every tier and handed to the renderer as a
// ready-made triangle strip.

/** Points along one streamer. */
export const ROPE_NODES = 18;
/** Floats per mesh vertex: x, y, side, shading | normal xyz, material | rgba | seed. */
export const ROPE_VERTEX = 16;
/** Vertices one streamer adds to the strip (two per point, plus two to jump to the next). */
export const ROPE_STRIP = ROPE_NODES * 2 + 2;

const ITERATIONS = 5;
const SKIN = 1.5;

export interface Rope {
  /** Batch it was fired in, for cancellation. */
  batch: number;
  params: Float32Array;
  /** x, y per point. */
  pos: Float32Array;
  prev: Float32Array;
  /** How firmly each point is lying on something (0…1). */
  down: Float32Array;
  /** Points that have left the launcher so far. */
  released: number;
  /** Length of paper between two points. */
  segment: number;
  /** Accumulated twist, which stops winding once the streamer lies still. */
  twist: number;
  started: boolean;
}

export function spawnRopes(pool: SimPool, batch: number, data: Float32Array): void {
  for (let i = 0; i < data.length / STRIDE; i++) {
    const params = data.slice(i * STRIDE, (i + 1) * STRIDE);
    pool.ropes.push({
      batch,
      params,
      pos: new Float32Array(ROPE_NODES * 2),
      prev: new Float32Array(ROPE_NODES * 2),
      down: new Float32Array(ROPE_NODES),
      released: 1,
      segment: params[LENGTH]! / (ROPE_NODES - 1),
      twist: 0,
      started: false,
    });
    pool.end = Math.max(pool.end, params[DELAY]! + params[LIFE]!);
  }
}

export function killRopes(pool: SimPool, batch: number): void {
  pool.ropes = pool.ropes.filter((rope) => rope.batch !== batch);
}

/** Advance every streamer by one `SIM_DT` step ending at stage-clock `time`. */
export function stepRopes(pool: SimPool, time: number): void {
  const { env } = pool;
  const dt = SIM_DT;
  const slide = 1 - Math.min(1, env.friction * dt * 20);
  let expired = false;

  for (const rope of pool.ropes) {
    const d = rope.params;
    const t = time - d[DELAY]!;
    if (t >= d[LIFE]!) expired = true;
    if (t < 0 || t >= d[LIFE]!) continue;
    const { pos, prev, down, segment } = rope;
    const ox = d[OX]!;
    const oy = d[OY]!;
    if (!rope.started) {
      // Everything starts rolled up at the launch point; only the leading end moves.
      rope.started = true;
      for (let i = 0; i < ROPE_NODES; i++) {
        pos[i * 2] = prev[i * 2] = ox;
        pos[i * 2 + 1] = prev[i * 2 + 1] = oy;
      }
      prev[0] = ox - d[VX]! * dt;
      prev[1] = oy - d[VY]! * dt;
    }

    const k = d[DRAG]!;
    const turbulence = d[TURB]!;
    const last = rope.released - 1;
    let motion = 0;
    for (let i = 0; i <= last; i++) {
      const j = i * 2;
      const x = pos[j]!;
      const y = pos[j + 1]!;
      let vx = (x - prev[j]!) / dt + d[AX]! * dt;
      let vy = (y - prev[j + 1]!) / dt + d[AY]! * 0.85 * dt;

      airFlow(x / d[AIR_SCALE]!, y / d[AIR_SCALE]!, time * d[AIR_SPEED]!);
      const wx = AIR.x * turbulence * 1.6;
      const wy = AIR.y * turbulence * 1.6;
      puffAir(env, x, y, time);
      if (WAKE.grip > 0) {
        const pull = Math.min(1, WAKE.grip) * Math.min(1, dt * 14);
        vx += (WAKE.x / WAKE.grip - vx) * pull;
        vy += (WAKE.y / WAKE.grip - vy) * pull;
        if (Math.hypot(WAKE.x, WAKE.y) > 25) down[i] = 0;
      }

      let rx = vx - wx;
      let ry = vy - wy;
      if (i === 0 && last < ROPE_NODES - 1) {
        // Still unrolling: the leading end is the heavy roll, and cuts through the air.
        const decay = Math.exp(-k * 0.7 * dt);
        rx *= decay;
        ry *= decay;
      } else {
        // A ribbon slips through the air along its length but is held back
        // broadside, so it follows its leading end like a snake, then sinks
        // slowly, spread out, instead of dropping in a heap.
        const before = Math.max(i - 1, 0) * 2;
        const after = Math.min(i + 1, last) * 2;
        let tx = pos[after]! - pos[before]!;
        let ty = pos[after + 1]! - pos[before + 1]!;
        const length = Math.hypot(tx, ty);
        if (length > 1e-3) {
          tx /= length;
          ty /= length;
        } else {
          tx = 0;
          ty = 1;
        }
        const speed = Math.hypot(rx, ry);
        // Paper flaps: a wave runs down the ribbon while air is moving over it.
        const flap = d[CURL]! * 45 * Math.sin(d[SEED]! * 6.283 + i * 0.9 - t * 7) * Math.min(1, speed / 160) * dt;
        const along = (rx * tx + ry * ty) * Math.exp(-k * 0.3 * dt);
        const across = (ry * tx - rx * ty) * Math.exp(-k * 1.8 * dt) + flap * (1 - down[i]!);
        rx = along * tx - across * ty;
        ry = along * ty + across * tx;
      }
      vx = wx + rx;
      vy = wy + ry;
      if (down[i]! > 0.5) {
        vx *= slide;
        vy *= slide;
      }
      prev[j] = x;
      prev[j + 1] = y;
      pos[j] = x + vx * dt;
      pos[j + 1] = y + vy * dt;
      motion += Math.abs(vx) + Math.abs(vy);
    }

    for (let pass = 0; pass < ITERATIONS; pass++) {
      // Pay out more paper as the leading end pulls away from the roll.
      while (rope.released < ROPE_NODES) {
        const end = (rope.released - 1) * 2;
        if (Math.hypot(pos[end]! - ox, pos[end + 1]! - oy) <= segment) break;
        rope.released++;
      }
      for (let i = 1; i < rope.released; i++) {
        const a = (i - 1) * 2;
        const b = i * 2;
        const dx = pos[b]! - pos[a]!;
        const dy = pos[b + 1]! - pos[a + 1]!;
        const length = Math.hypot(dx, dy);
        if (length <= segment) continue; // paper folds, it does not push
        const excess = (length - segment) / length;
        // The leading end is heavy: while it unrolls nothing holds it back, and after that not much.
        const lead = i > 1 ? 0.5 : rope.released < ROPE_NODES ? 0 : 0.15;
        pos[a] = pos[a]! + dx * excess * lead;
        pos[a + 1] = pos[a + 1]! + dy * excess * lead;
        pos[b] = pos[b]! - dx * excess * (1 - lead);
        pos[b + 1] = pos[b + 1]! - dy * excess * (1 - lead);
      }
      for (let i = 0; i < rope.released; i++) collide(pool, rope, i, pass === ITERATIONS - 1);
    }

    rope.twist += dt * 3 * Math.min(1, motion / (rope.released * 260));
  }
  if (expired) pool.ropes = pool.ropes.filter((rope) => time - rope.params[DELAY]! < rope.params[LIFE]!);
}

/** Keep point `i` out of the floor and the walls, and on top of any box it falls onto. */
function collide(pool: SimPool, rope: Rope, i: number, settle: boolean): void {
  const { env } = pool;
  const { pos, prev, down } = rope;
  const j = i * 2;
  let x = pos[j]!;
  let y = pos[j + 1]!;
  let landed = false;

  // Touching counts as landed, so a point that was put on a surface stays settled.
  if (env.floor && y > env.height - SKIN - 0.05) {
    y = env.height - SKIN;
    landed = true;
  }
  if (env.walls) x = Math.min(Math.max(x, SKIN), Math.max(SKIN, env.width - SKIN));
  for (let b = 0; b < env.boxCount; b++) {
    const x0 = env.boxes[b * 4]! - SKIN;
    const y0 = env.boxes[b * 4 + 1]! - SKIN;
    const x1 = env.boxes[b * 4 + 2]! + SKIN;
    const y1 = env.boxes[b * 4 + 3]! + SKIN;
    if (x <= x0 || x >= x1) continue;
    // Swinging in from the side (the hanging end of a draped streamer): stay outside.
    const px = prev[j]!;
    if (y > y0 + 0.05 && y < y1 && (px <= x0 || px >= x1)) {
      x = px <= x0 ? x0 : x1;
      continue;
    }
    // Boxes are ledges to a streamer: it lands on top of one and drapes over
    // the edges, but one launched from below passes in front, as a streamer
    // thrown past furniture would.
    if (Math.abs(y - y0) < 0.05) landed = true;
    else if (y > y0 && y < y1 && prev[j + 1]! <= y0 + SKIN * 2) {
      y = y0;
      landed = true;
    }
  }
  if (landed) prev[j + 1] = Math.max(prev[j + 1]!, y); // no bounce: paper just flops
  pos[j] = x;
  pos[j + 1] = y;
  if (settle) down[i] = landed ? Math.min(1, down[i]! + SIM_DT * 6) : Math.max(0, down[i]! - SIM_DT * 6);
}

/**
 * Lay every live streamer out as one triangle strip in `pool.mesh`. The
 * ribbon's width is turned by its twist, which flattens out where it is
 * lying on something.
 */
export function buildRopeMesh(pool: SimPool, time: number): void {
  const need = pool.ropes.length * ROPE_STRIP * ROPE_VERTEX;
  if (pool.mesh.length < need) pool.mesh = new Float32Array(Math.max(need, pool.mesh.length * 2));
  const m = pool.mesh;
  let v = 0;
  const put = (x: number, y: number, side: number, nx: number, ny: number, nz: number, alpha: number, d: Float32Array) => {
    const o = v++ * ROPE_VERTEX;
    m[o] = x;
    m[o + 1] = y;
    m[o + 2] = side;
    m[o + 3] = d[SHADE]!;
    m[o + 4] = nx;
    m[o + 5] = ny;
    m[o + 6] = nz;
    m[o + 7] = d[MATERIAL]!;
    m[o + 8] = d[R]!;
    m[o + 9] = d[G]!;
    m[o + 10] = d[B]!;
    m[o + 11] = alpha;
    m[o + 12] = d[SEED]!;
    m[o + 13] = d[SHINE]!;
  };

  for (const rope of pool.ropes) {
    const d = rope.params;
    const t = time - d[DELAY]!;
    const life = d[LIFE]!;
    if (t < 0 || t >= life || !rope.started || rope.released < 2) continue;
    const alpha = d[A]! * Math.min(1, (1 - t / life) / d[FADE]!);
    const { pos, down } = rope;
    const last = rope.released - 1;
    for (let i = 0; i < ROPE_NODES; i++) {
      // Points still on the roll sit at the end of the paper that has been paid out.
      const n = Math.min(i, last);
      const before = Math.max(n - 1, 0) * 2;
      const after = Math.min(n + 1, last) * 2;
      let tx = pos[after]! - pos[before]!;
      let ty = pos[after + 1]! - pos[before + 1]!;
      const length = Math.hypot(tx, ty) || 1;
      tx /= length;
      ty /= length;
      const twist = d[SEED]! * 40 + i * 0.55 + rope.twist;
      const cos = Math.cos(twist);
      const flat = down[n]!;
      const turn = cos + ((cos < 0 ? -1 : 1) - cos) * flat;
      const half = d[W]! * 0.5 * (turn < 0 ? -1 : 1) * Math.max(Math.abs(turn), 0.2);
      const sin = Math.sin(twist) * (1 - flat);
      const x = pos[n * 2]!;
      const y = pos[n * 2 + 1]!;
      const hx = -ty * half;
      const hy = tx * half;
      if (i === 0) put(x - hx, y - hy, -1, -ty * sin, tx * sin, turn, alpha, d); // jump here from the last strip
      put(x - hx, y - hy, -1, -ty * sin, tx * sin, turn, alpha, d);
      put(x + hx, y + hy, 1, -ty * sin, tx * sin, turn, alpha, d);
      if (i === ROPE_NODES - 1) put(x + hx, y + hy, 1, -ty * sin, tx * sin, turn, alpha, d);
    }
  }
  pool.meshVertices = v;
}
