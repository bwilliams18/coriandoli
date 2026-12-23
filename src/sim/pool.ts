import { AIR, airFlow } from '../air';
import {
  AIR_SCALE,
  AIR_SPEED,
  AX,
  AXIS_X,
  AXIS_Y,
  AXIS_Z,
  AY,
  DELAY,
  DRAG,
  FLUTTER,
  LIFE,
  OX,
  OY,
  QW,
  QX,
  QY,
  QZ,
  SHADOW,
  SPHASE,
  SREST,
  STATE_STRIDE,
  STRIDE,
  SVX,
  SVY,
  SX,
  SY,
  TUMBLE,
  TURB,
  VX,
  VY,
  W,
} from '../particles';
import type { Rope } from './rope';

// The stateful simulation. Unlike the analytic engine, these pieces are
// integrated step by step, so they can collide with the floor, with boxes,
// and with pieces that have already come to rest. They also feel the air
// properly: drag is measured against moving air (turbulence, the wake of the
// pointer, the blast of a burst) and is far stronger face-on than edge-on,
// which is what makes paper flutter, glide and stall.
//
// One pool per stage holds every simulated piece, so separate bursts pile on
// each other. This file is the reference implementation, used on the WebGL2
// and Canvas 2D tiers; `gpu.ts` is the same algorithm as a compute shader.

/** Fixed simulation step (s). */
export const SIM_DT = 1 / 120;
/** Most substeps run per frame before the simulation is allowed to fall behind. */
export const MAX_STEPS = 6;
export const MAX_BOXES = 16;
/** Resting pieces indexed per grid cell (GPU). */
export const CELL_CAPACITY = 8;
export const MAX_CELLS = 65536;
/** Collision radius as a fraction of a piece's width. */
export const RADIUS = 0.36;
/** Pieces overlap a little, as flat paper does. */
export const OVERLAP = 0.9;
/** A piece counts as resting (and as an obstacle to others) above this. */
export const REST_SOLID = 0.15;
/** Disturbances in the air (pointer wake, burst blasts) alive at once. */
export const MAX_PUFFS = 12;
/** Floats per puff: x, y, air velocity x, y, birth time, radius, outward blast speed, unused. */
export const PUFF_STRIDE = 8;
/** Seconds a puff takes to die away. */
export const PUFF_LIFE = 1.6;

export interface SimEnv {
  /** Stage size in px. */
  width: number;
  height: number;
  floor: boolean;
  walls: boolean;
  restitution: number;
  friction: number;
  /** Axis-aligned boxes as x0, y0, x1, y1. */
  boxes: Float32Array;
  boxCount: number;
  /** Moving air, `PUFF_STRIDE` floats each. */
  puffs: Float32Array;
  puffCount: number;
}

export interface SimPool {
  capacity: number;
  /** Launch parameters, `STRIDE` floats per slot. Spawn times are absolute stage-clock seconds. */
  params: Float32Array;
  /** Mutable state, `STATE_STRIDE` floats per slot (authoritative on the CPU tiers). */
  state: Float32Array;
  /** Slot ranges written since the renderer last uploaded, as [first, count]. */
  writes: [number, number][];
  env: SimEnv;
  /** Next slot to write; the pool is a ring, so the oldest pieces are recycled. */
  head: number;
  /** Bumped per slot on every write, so a stale handle cannot kill a recycled slot. */
  generation: Uint32Array;
  /** Largest collision radius seen, which sets the grid cell size. */
  maxRadius: number;
  /** Stage-clock time at which the last piece or streamer dies. */
  end: number;
  /** Stage-clock time at which the last flat piece dies. */
  pieceEnd: number;
  /** Whether any piece in the pool casts a shadow. */
  shadows: boolean;
  /** Simulated streamers (always integrated on the CPU). */
  ropes: Rope[];
  /** The streamers laid out as one triangle strip, rebuilt every frame. */
  mesh: Float32Array;
  meshVertices: number;
  /** Simulation time already integrated. */
  time: number;
  /** Substeps the renderer should run this frame (GPU tier). */
  steps: number;
}

export function createEnv(): SimEnv {
  return {
    width: 0,
    height: 0,
    floor: true,
    walls: false,
    restitution: 0.2,
    friction: 0.5,
    boxes: new Float32Array(MAX_BOXES * 4),
    boxCount: 0,
    puffs: new Float32Array(MAX_PUFFS * PUFF_STRIDE),
    puffCount: 0,
  };
}

export function createPool(capacity: number): SimPool {
  return {
    capacity,
    params: new Float32Array(capacity * STRIDE),
    state: new Float32Array(capacity * STATE_STRIDE),
    writes: [],
    env: createEnv(),
    head: 0,
    generation: new Uint32Array(capacity),
    maxRadius: 4,
    end: 0,
    pieceEnd: 0,
    shadows: false,
    ropes: [],
    mesh: new Float32Array(0),
    meshVertices: 0,
    time: 0,
    steps: 0,
  };
}

/** Write built pieces into the ring. Returns the [first, count] ranges used. */
export function spawn(pool: SimPool, data: Float32Array): [number, number][] {
  const total = Math.min(data.length / STRIDE, pool.capacity);
  const ranges: [number, number][] = [];
  let read = data.length / STRIDE - total; // keep the newest if the burst exceeds the pool
  let left = total;
  while (left > 0) {
    const first = pool.head;
    const count = Math.min(left, pool.capacity - first);
    pool.params.set(data.subarray(read * STRIDE, (read + count) * STRIDE), first * STRIDE);
    for (let i = first; i < first + count; i++) {
      const p = i * STRIDE;
      const q = i * STATE_STRIDE;
      pool.state.fill(0, q, q + STATE_STRIDE);
      pool.state[q + SX] = pool.params[p + OX]!;
      pool.state[q + SY] = pool.params[p + OY]!;
      pool.state[q + SVX] = pool.params[p + VX]!;
      pool.state[q + SVY] = pool.params[p + VY]!;
      pool.generation[i]!++;
      pool.maxRadius = Math.max(pool.maxRadius, pool.params[p + W]! * RADIUS);
      pool.pieceEnd = Math.max(pool.pieceEnd, pool.params[p + DELAY]! + pool.params[p + LIFE]!);
      if (pool.params[p + SHADOW]! > 0) pool.shadows = true;
    }
    ranges.push([first, count]);
    pool.writes.push([first, count]);
    pool.head = (first + count) % pool.capacity;
    read += count;
    left -= count;
  }
  pool.end = Math.max(pool.end, pool.pieceEnd);
  return ranges;
}

/** End the life of the pieces in `ranges` (if they have not been recycled since). */
export function kill(pool: SimPool, ranges: readonly [number, number][], generations: readonly Uint32Array[]): void {
  ranges.forEach(([first, count], r) => {
    for (let i = 0; i < count; i++) {
      if (pool.generation[first + i] === generations[r]![i]) pool.params[(first + i) * STRIDE + LIFE] = 0;
    }
    pool.writes.push([first, count]);
  });
}

export function reset(pool: SimPool): void {
  pool.params.fill(0);
  pool.state.fill(0);
  pool.writes = [[0, pool.capacity]];
  pool.head = 0;
  pool.end = 0;
  pool.pieceEnd = 0;
  pool.shadows = false;
  pool.ropes = [];
  pool.meshVertices = 0;
  pool.maxRadius = 4;
}

export interface Grid {
  cell: number;
  cols: number;
  rows: number;
}

export function gridFor(pool: SimPool): Grid {
  let cell = Math.max(8, pool.maxRadius * 2);
  let cols = 1;
  let rows = 1;
  for (;;) {
    cols = Math.ceil(pool.env.width / cell) + 1;
    rows = Math.ceil(pool.env.height / cell) + 1;
    if (cols * rows <= MAX_CELLS) break;
    cell *= 1.5;
  }
  return { cell, cols, rows };
}

/** Result of `puffAir`: the air's velocity, and how firmly it grips (0…1+). */
export const WAKE = { x: 0, y: 0, grip: 0 };

/**
 * The air stirred up at (x, y): each puff is a jet along its own velocity
 * with a little return flow at its flanks, plus (for a burst) a blast outward.
 * Puffs spread and die away over `PUFF_LIFE`.
 */
export function puffAir(env: SimEnv, x: number, y: number, time: number): void {
  let jx = 0;
  let jy = 0;
  let grip = 0;
  const u = env.puffs;
  for (let i = 0; i < env.puffCount; i++) {
    const o = i * PUFF_STRIDE;
    const age = time - u[o + 4]!;
    if (age < 0 || age > PUFF_LIFE) continue;
    const vx = u[o + 2]!;
    const vy = u[o + 3]!;
    const drift = 0.3 * (1 - Math.exp(-2 * age));
    const dx = x - (u[o]! + vx * drift);
    const dy = y - (u[o + 1]! + vy * drift);
    const radius = u[o + 5]! * (1 + 0.6 * age);
    const far = (dx * dx + dy * dy) / (radius * radius);
    if (far > 4) continue;
    const g = Math.exp(-far) * Math.exp(-2.2 * age);
    const side = (vx * dy - vy * dx) / ((Math.hypot(vx, vy) + 1) * radius);
    const jet = g * (1 - 1.3 * side * side);
    const blast = (u[o + 6]! * g * 2) / radius;
    jx += vx * jet + dx * blast;
    jy += vy * jet + dy * blast;
    grip += g;
  }
  WAKE.x = jx;
  WAKE.y = jy;
  WAKE.grip = grip;
}

let heads = new Int32Array(0);
let links = new Int32Array(0);

/** Advance the pool by one `SIM_DT` step ending at stage-clock `time`. */
export function step(pool: SimPool, time: number): void {
  const { params: d, state: s, env, capacity } = pool;
  const dt = SIM_DT;
  const grid = gridFor(pool);
  const cells = grid.cols * grid.rows;
  if (heads.length < cells) heads = new Int32Array(cells);
  if (links.length < capacity) links = new Int32Array(capacity);
  heads.fill(-1, 0, cells);

  const cellOf = (x: number, y: number) => {
    const cx = Math.min(grid.cols - 1, Math.max(0, Math.floor(x / grid.cell)));
    const cy = Math.min(grid.rows - 1, Math.max(0, Math.floor(y / grid.cell)));
    return cy * grid.cols + cx;
  };

  // Index the pieces at rest: they are what everything else collides with.
  for (let i = 0; i < capacity; i++) {
    const q = i * STATE_STRIDE;
    if (s[q + SREST]! < REST_SOLID) continue;
    const t = time - d[i * STRIDE + DELAY]!;
    if (t < 0 || t >= d[i * STRIDE + LIFE]!) continue;
    const cell = cellOf(s[q + SX]!, s[q + SY]!);
    links[i] = heads[cell]!;
    heads[cell] = i;
  }

  const slide = 1 - Math.min(1, env.friction * dt * 12);
  for (let i = 0; i < capacity; i++) {
    const p = i * STRIDE;
    const q = i * STATE_STRIDE;
    const t = time - d[p + DELAY]!;
    if (t < 0 || t >= d[p + LIFE]!) continue;

    let x = s[q + SX]!;
    let y = s[q + SY]!;
    let vx = s[q + SVX]!;
    let vy = s[q + SVY]!;
    let rest = s[q + SREST]!;
    const r = d[p + W]! * RADIUS;

    // The air here: the turbulent field, plus whatever has been stirred up.
    const scale = d[p + AIR_SCALE]!;
    airFlow(x / scale, y / scale, time * d[p + AIR_SPEED]!);
    const turbulence = d[p + TURB]!;
    const wx = AIR.x * turbulence;
    const wy = AIR.y * turbulence;
    puffAir(env, x, y, time);
    if (WAKE.grip > 0) {
      if (Math.hypot(WAKE.x, WAKE.y) > 25) rest = 0;
      const pull = Math.min(1, WAKE.grip) * Math.min(1, dt * 12);
      vx += (WAKE.x / WAKE.grip - vx) * pull;
      vy += (WAKE.y / WAKE.grip - vy) * pull;
    }

    // Gravity and drag against that air, integrated exactly over the step.
    // Drag is split: a part that acts in every direction, and a larger part
    // that acts only along the face normal. Their average over all
    // orientations is the plain `drag`, so flutter does not change how fast
    // a cloud falls, only how each piece gets there.
    const k = d[p + DRAG]!;
    const lift = d[p + FLUTTER]! * (1 - rest);
    const kt = k * (1 - 0.5 * lift);
    const decay = Math.exp(-kt * dt);
    const tvx = wx + d[p + AX]! / kt;
    const tvy = wy + d[p + AY]! / kt;
    vx = tvx + (vx - tvx) * decay;
    vy = tvy + (vy - tvy) * decay;
    let airspeed = 1;
    if (lift > 0) {
      // n(phase) = P + C cos + S sin, the same decomposition the analytic glide uses.
      const qx = d[p + QX]!;
      const qy = d[p + QY]!;
      const qz = d[p + QZ]!;
      const qw = d[p + QW]!;
      const n0x = 2 * (qx * qz + qy * qw);
      const n0y = 2 * (qy * qz - qx * qw);
      const n0z = 1 - 2 * (qx * qx + qy * qy);
      const ux = d[p + AXIS_X]!;
      const uy = d[p + AXIS_Y]!;
      const uz = d[p + AXIS_Z]!;
      const along = ux * n0x + uy * n0y + uz * n0z;
      const phase = s[q + SPHASE]!;
      const cos = Math.cos(phase);
      const sin = Math.sin(phase);
      const nx = ux * along + (n0x - ux * along) * cos + (uy * n0z - uz * n0y) * sin;
      const ny = uy * along + (n0y - uy * along) * cos + (uz * n0x - ux * n0z) * sin;
      const rx = vx - wx;
      const ry = vy - wy;
      const press = (rx * nx + ry * ny) * (1 - Math.exp(-1.5 * lift * k * dt));
      vx -= press * nx;
      vy -= press * ny;
      // Air rushing past is what keeps a piece turning.
      const terminal = Math.hypot(d[p + AX]!, d[p + AY]!) / k;
      if (terminal > 1) airspeed = 1 + lift * (Math.min(2, Math.max(0.3, Math.hypot(rx, ry) / terminal)) - 1);
    }

    const damp = 1 - rest * 0.6;
    vx *= damp;
    vy *= damp;
    x += vx * dt;
    y += vy * dt;
    let supported = false;

    if (env.floor && y > env.height - r) {
      y = env.height - r;
      if (vy > 0) vy = vy > 80 ? -vy * env.restitution : 0;
      vx *= slide;
      supported = true;
    }
    if (env.walls) {
      if (x < r) {
        x = r;
        if (vx < 0) vx = -vx * env.restitution;
      } else if (x > env.width - r) {
        x = env.width - r;
        if (vx > 0) vx = -vx * env.restitution;
      }
    }

    for (let b = 0; b < env.boxCount; b++) {
      const x0 = env.boxes[b * 4]!;
      const y0 = env.boxes[b * 4 + 1]!;
      const x1 = env.boxes[b * 4 + 2]!;
      const y1 = env.boxes[b * 4 + 3]!;
      const cx = Math.min(x1, Math.max(x0, x));
      const cy = Math.min(y1, Math.max(y0, y));
      let nx = x - cx;
      let ny = y - cy;
      let dist = Math.hypot(nx, ny);
      if (dist >= r) continue;
      if (dist < 1e-4) {
        // Inside the box: leave through the nearest face.
        const left = x - x0;
        const right = x1 - x;
        const up = y - y0;
        const down = y1 - y;
        const m = Math.min(left, right, up, down);
        nx = m === left ? -1 : m === right ? 1 : 0;
        ny = m === up ? -1 : m === down ? 1 : 0;
        if (nx !== 0) ny = 0;
        dist = -m;
      } else {
        nx /= dist;
        ny /= dist;
      }
      x += nx * (r - dist);
      y += ny * (r - dist);
      const vn = vx * nx + vy * ny;
      if (vn < 0) {
        const bounce = vn < -80 ? 1 + env.restitution : 1;
        vx -= bounce * vn * nx;
        vy -= bounce * vn * ny;
      }
      if (ny < -0.5) {
        vx *= slide;
        supported = true;
      }
    }

    // Pieces at rest are obstacles: land on them, and nudge apart if overlapping.
    const cx = Math.min(grid.cols - 1, Math.max(0, Math.floor(x / grid.cell)));
    const cy = Math.min(grid.rows - 1, Math.max(0, Math.floor(y / grid.cell)));
    for (let gy = Math.max(0, cy - 1); gy <= Math.min(grid.rows - 1, cy + 1); gy++) {
      for (let gx = Math.max(0, cx - 1); gx <= Math.min(grid.cols - 1, cx + 1); gx++) {
        for (let j = heads[gy * grid.cols + gx]!; j >= 0; j = links[j]!) {
          if (j === i) continue;
          const oq = j * STATE_STRIDE;
          const dx = x - s[oq + SX]!;
          const dy = y - s[oq + SY]!;
          const reach = (r + d[j * STRIDE + W]! * RADIUS) * OVERLAP;
          const dist = Math.hypot(dx, dy);
          if (dist >= reach || dist < 1e-4) continue;
          const nx = dx / dist;
          const ny = dy / dist;
          const push = (reach - dist) * (rest >= REST_SOLID ? 0.3 : 0.8);
          x += nx * push;
          y += ny * push;
          const vn = vx * nx + vy * ny;
          if (vn < 0) {
            vx -= vn * nx;
            vy -= vn * ny;
          }
          if (ny < -0.3) {
            vx *= slide;
            supported = true;
          }
        }
      }
    }

    // Neighbours may have nudged the piece out of bounds; the stage edges win.
    if (env.floor) y = Math.min(y, env.height - r);
    if (env.walls) x = Math.min(Math.max(x, r), Math.max(r, env.width - r));

    rest = supported && Math.hypot(vx, vy) < 60 ? Math.min(1, rest + dt * 3) : Math.max(0, rest - dt * 5);
    s[q + SX] = x;
    s[q + SY] = y;
    s[q + SVX] = vx;
    s[q + SVY] = vy;
    s[q + SPHASE] = s[q + SPHASE]! + d[p + TUMBLE]! * dt * (1 - rest) * airspeed;
    s[q + SREST] = rest;
  }
}
