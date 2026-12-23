import { AIR, airShift } from './air';
import type { RGBA } from './color';
import type { ResolvedOptions } from './defaults';
import { pick, type Rng } from './rng';
import type { Shape } from './shapes';
import type { Material } from './types';

// A particle is 48 floats describing its entire flight. In the default
// (analytic) mode nothing is integrated frame by frame: position, orientation
// and opacity are closed-form functions of time, evaluated in the vertex
// shader on the GPU tiers or by `evaluate` here for Canvas 2D. That makes
// motion exact at any frame rate, reproducible from a seed, and seekable.
//
// `shaders/core.ts` mirrors the maths in this file; keep the two in step.

/** Floats per particle (twelve vec4 vertex attributes). */
export const STRIDE = 48;

// a0
export const OX = 0; //         origin (px)
export const OY = 1;
export const VX = 2; //         launch velocity (px/s)
export const VY = 3;
// a1
export const AX = 4; //         constant acceleration (px/s²)
export const AY = 5;
export const DRAG = 6; //       linear drag (1/s)
export const DELAY = 7; //      spawn time (s)
// a2
export const W = 8; //          width (px)
export const H = 9; //          height (px)
export const VZ = 10; //        launch velocity toward the viewer (px/s)
export const LAND = 11; //      seconds after spawn at which it lands
// a3: initial orientation quaternion
export const QX = 12;
export const QY = 13;
export const QZ = 14;
export const QW = 15;
// a4: tumble axis (unit) and angular speed (rad/s)
export const AXIS_X = 16;
export const AXIS_Y = 17;
export const AXIS_Z = 18;
export const TUMBLE = 19;
// a5
export const R = 20;
export const G = 21;
export const B = 22;
export const A = 23;
// a6
export const LIFE = 24; //      lifetime (s)
export const FADE = 25; //      fraction of life spent fading out
export const CELL_ID = 26; //   atlas cell
export const MATERIAL = 27; //  0 paper, 1 foil, 2 holo, 3 glitter
// a7
export const SWAY_AMP = 28; //  flutter amplitude (px)
export const SWAY_FREQ = 29; // flutter angular frequency (rad/s)
export const SWAY_PHASE = 30;
export const SHADE = 31; //     shading strength
// a8
export const END_SCALE = 32; // size multiplier at end of life
export const POP = 33; //       seconds to scale in from zero
export const STRETCH = 34; //   motion-blur shutter (s)
export const TINT = 35; //      1 = fill with colour, 0 = keep the atlas colour
// a9
export const SEED = 36; //      per-particle random in [0, 1)
export const LENGTH = 37; //    streamer length (px)
export const CURL = 38; //      streamer wave amplitude (px)
export const BLUR = 39; //      depth-of-field strength
// a10
export const FLUTTER = 40; //   how strongly the air pushes on the face (0–1)
export const BEND = 41; //      curl of the paper (rad)
export const TURB = 42; //      response to turbulent air (px/s)
export const SHADOW = 43; //    strength of the shadow cast on what it lands on
// a11
export const AIR_SCALE = 44; // size of the gusts and eddies (1 = default)
export const AIR_SPEED = 45; // how fast the air churns (1 = default)
export const SHINE = 46; //     brightness of highlights and reflections
export const SHADOW_SIZE = 47; // shadow radius multiplier

/** Floats of mutable state per simulated particle (two vec4s). */
export const STATE_STRIDE = 8;
export const SX = 0; //         position
export const SY = 1;
export const SVX = 2; //        velocity
export const SVY = 3;
export const SPHASE = 4; //     accumulated tumble angle
export const SREST = 5; //      0 airborne … 1 at rest

export const NEVER = 1e9;
/** Smallest drag allowed; below this float32 cancellation gets visible. */
export const MIN_DRAG = 0.1;
/** Virtual camera distance (px) for depth parallax. */
export const FOCAL = 900;
/** Segments along a streamer. */
export const RIBBON_SEGMENTS = 20;
/** Height (px) above a surface at which a piece's shadow starts to show. */
export const SHADOW_REACH = 170;
/** Seconds a piece takes to settle flat once it has landed. */
const SETTLE_TIME = 0.25;
/** How far back a resting piece is tilted (rad), as if seen from slightly above. */
const REST_TILT = 1.13;

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const MATERIALS: Record<Material, number> = { paper: 0, foil: 1, holo: 2, glitter: 3 };

/** A horizontal edge pieces can land on, in stage px. */
export interface Surface {
  x0: number;
  x1: number;
  y: number;
}

export interface BuildContext {
  rng: Rng;
  /** Spawn box in stage px. */
  x: number;
  y: number;
  width: number;
  height: number;
  colors: readonly RGBA[];
  shapes: readonly Shape[];
  /** Final multiplier on launch velocity. */
  velocityScale: number;
  /** Seconds over which spawns are spread. */
  spawnWindow: number;
  /** Seconds added to every spawn time. */
  delay: number;
  /** Edges to land on (analytic mode). */
  surfaces?: readonly Surface[];
  /** Build for the stateful simulation: no depth or landing; streamers become ropes. */
  simulated?: boolean;
}

export interface BuiltParticles {
  data: Float32Array;
  count: number;
  /** The first `quads` particles are flat pieces; the rest are streamers. */
  quads: number;
  /** Seconds until the last particle has died. */
  end: number;
  /** Longest single lifetime in seconds. */
  maxLife: number;
  /** Whether any piece casts a shadow, so renderers can skip the pass. */
  shadows: boolean;
}

export function buildParticles(count: number, o: ResolvedOptions, c: BuildContext): BuiltParticles {
  const { rng } = c;
  const sim = !!c.simulated;
  const scratch = new Float32Array(count * STRIDE);
  const ribbon = new Uint8Array(count);
  const depthKey = new Float32Array(count);
  const materials = (Array.isArray(o.material) ? o.material : [o.material]) as readonly Material[];
  const surfaces = sim ? undefined : c.surfaces;
  let end = 0;
  let maxLife = 0;
  let ribbons = 0;
  let shadows = false;

  for (let i = 0; i < count; i++) {
    const p = i * STRIDE;
    const d = scratch;
    d[p + OX] = c.x + rng() * c.width;
    d[p + OY] = c.y + rng() * c.height;

    const dir = (o.angle + (rng() - 0.5) * o.spread) * DEG;
    const speed = pick(o.velocity, rng) * c.velocityScale;
    d[p + VX] = Math.cos(dir) * speed;
    d[p + VY] = -Math.sin(dir) * speed;

    const drag = Math.max(pick(o.drag, rng), MIN_DRAG);
    d[p + DRAG] = drag;
    d[p + AX] = o.wind * drag; // settles at `wind` px/s
    d[p + AY] = o.gravity;

    const delay = c.delay + rng() * c.spawnWindow;
    let life = Math.max(pick(o.lifetime, rng) / 1000, 0.016);
    d[p + DELAY] = delay;
    d[p + FADE] = Math.max(o.fade, 1e-4);

    const shape = c.shapes[Math.floor(rng() * c.shapes.length)]!;
    const isRibbon = !!shape.streamer;
    const size = pick(o.size, rng) * o.scale;
    if (isRibbon) {
      ribbon[i] = 1;
      ribbons++;
      d[p + W] = size * 0.55;
      d[p + H] = 0;
      d[p + LENGTH] = pick(o.streamerLength, rng) * o.scale;
      d[p + CURL] = pick(o.curl, rng);
    } else {
      d[p + W] = size;
      d[p + H] = size * shape.aspect * (shape.stretch ? pick(o.aspect, rng) : 1);
    }
    d[p + CELL_ID] = shape.id;
    d[p + TINT] = shape.tinted ? 1 : 0;
    d[p + MATERIAL] = MATERIALS[materials[Math.floor(rng() * materials.length)]!] ?? 0;

    // Depth: a z velocity gives parallax, size change and focus blur.
    const vz = sim ? 0 : speed * o.depth * (rng() * 2 - 1);
    d[p + VZ] = vz;
    depthKey[i] = vz / drag;
    d[p + BLUR] = sim ? 0 : o.blur;

    // Orientation: a random starting pose, then steady rotation about one axis.
    const spin = pick(o.spin, rng) * DEG;
    if (o.flat) {
      const half = rng() * Math.PI;
      d[p + QZ] = Math.sin(half);
      d[p + QW] = Math.cos(half);
      d[p + AXIS_Z] = 1;
      d[p + TUMBLE] = spin;
    } else {
      const u1 = rng();
      const u2 = rng() * TAU;
      const u3 = rng() * TAU;
      const s1 = Math.sqrt(1 - u1);
      const s2 = Math.sqrt(u1);
      d[p + QX] = s1 * Math.sin(u2);
      d[p + QY] = s1 * Math.cos(u2);
      d[p + QZ] = s2 * Math.sin(u3);
      d[p + QW] = s2 * Math.cos(u3);
      const tumble = pick(o.tumble, rng) * TAU;
      const heading = rng() * TAU;
      const wx = Math.cos(heading) * tumble;
      const wy = Math.sin(heading) * tumble;
      const rate = Math.hypot(wx, wy, spin);
      d[p + AXIS_X] = rate ? wx / rate : 0;
      d[p + AXIS_Y] = rate ? wy / rate : 0;
      d[p + AXIS_Z] = rate ? spin / rate : 1;
      d[p + TUMBLE] = rate;
    }

    d[p + SWAY_AMP] = pick(o.sway, rng);
    d[p + SWAY_FREQ] = pick(o.swayFrequency, rng) * TAU;
    d[p + SWAY_PHASE] = rng() * TAU;
    d[p + FLUTTER] = o.flat || isRibbon ? 0 : o.flutter;
    d[p + BEND] = o.flat || isRibbon ? 0 : pick(o.bend, rng);
    d[p + TURB] = o.turbulence;
    d[p + AIR_SCALE] = Math.max(o.turbulenceScale, 0.05);
    d[p + AIR_SPEED] = o.turbulenceSpeed;
    d[p + SHINE] = o.shine;
    d[p + SHADOW_SIZE] = o.shadowSize;

    const color = c.colors[Math.floor(rng() * c.colors.length)]!;
    d[p + R] = color[0];
    d[p + G] = color[1];
    d[p + B] = color[2];
    d[p + A] = color[3] * o.opacity;

    d[p + SHADE] = o.flat ? 0 : o.shading;
    d[p + END_SCALE] = o.endScale;
    d[p + POP] = 0.08;
    d[p + STRETCH] = o.motionBlur / 60;
    d[p + SEED] = rng();

    d[p + LAND] = NEVER;
    d[p + LIFE] = life;
    if (surfaces?.length && !isRibbon) {
      const landed = solveLanding(d, i, surfaces, life);
      if (landed < life) {
        d[p + LAND] = landed;
        life = landed + pick(o.rest, rng) / 1000;
        d[p + LIFE] = life;
        d[p + SHADOW] = o.shadow;
        if (o.shadow > 0) shadows = true;
      }
    }
    if (sim && !isRibbon && o.shadow > 0) {
      d[p + SHADOW] = o.shadow;
      shadows = true;
    }
    if (delay + life > end) end = delay + life;
    if (life > maxLife) maxLife = life;
  }

  // Flat pieces first, far to near, so nearer pieces paint over farther ones
  // (the order barely changes in flight, so one sort at launch is enough);
  // streamers last. The simulation pool keeps launch order.
  const order = Array.from({ length: count }, (_, i) => i);
  if (sim) order.sort((a, b) => ribbon[a]! - ribbon[b]! || a - b);
  else order.sort((a, b) => ribbon[a]! - ribbon[b]! || depthKey[a]! - depthKey[b]! || a - b);
  const data = new Float32Array(count * STRIDE);
  for (let i = 0; i < count; i++) {
    const from = order[i]! * STRIDE;
    data.set(scratch.subarray(from, from + STRIDE), i * STRIDE);
  }
  return { data, count, quads: count - ribbons, end, maxLife, shadows };
}

// ── Flight ──────────────────────────────────────────────────────────────────

/** Result of `pathAt`. */
let PX = 0;
let PY = 0;

/**
 * Where a piece is `tm` seconds after it spawned, before perspective. Three
 * things are layered on the drag-and-gravity arc, each a closed form in time:
 * the old sinusoidal sway, the glide of a tumbling plate, and the turbulent air.
 */
function pathAt(d: Float32Array, p: number, tm: number): void {
  const k = d[p + DRAG]!;
  const settle = 1 - Math.exp(-k * tm);
  const ax = d[p + AX]!;
  const ay = d[p + AY]!;
  let x =
    d[p + OX]! +
    (ax / k) * tm +
    ((d[p + VX]! - ax / k) * settle) / k +
    d[p + SWAY_AMP]! * settle * Math.sin(d[p + SWAY_FREQ]! * tm + d[p + SWAY_PHASE]!);
  let y = d[p + OY]! + (ay / k) * tm + ((d[p + VY]! - ay / k) * settle) / k;

  const lift = d[p + FLUTTER]!;
  if (lift > 0) {
    glide(d, p, tm);
    const amount = ((1.5 * lift) / (1 + lift) / k) * settle * settle;
    x -= amount * (GX - (ax * tm) / 3);
    y -= amount * (GY - (ay * tm) / 3);
  }
  const turbulence = d[p + TURB]!;
  if (turbulence > 0) {
    const scale = d[p + AIR_SCALE]!;
    airShift(x / scale, y / scale, (tm + d[p + DELAY]!) * d[p + AIR_SPEED]!);
    x += AIR.x * turbulence * settle;
    y += AIR.y * turbulence * settle;
  }
  PX = x;
  PY = y;
}

let GX = 0;
let GY = 0;

/**
 * A falling plate is pushed along its own normal: air resists it face-on far
 * more than edge-on. So a tilted piece slides sideways, a face-on piece hangs
 * and an edge-on piece drops. Near terminal velocity that push is
 * `(a·n) n`, and because the normal of a steadily tumbling piece is
 * `n(t) = P + C cos ωt + S sin ωt`, its integral over time is exact. Writes
 * `∫ (a·n) n dt` (x and y) to GX, GY.
 */
function glide(d: Float32Array, p: number, tm: number): void {
  const qx = d[p + QX]!;
  const qy = d[p + QY]!;
  const qz = d[p + QZ]!;
  const qw = d[p + QW]!;
  const nx = 2 * (qx * qz + qy * qw);
  const ny = 2 * (qy * qz - qx * qw);
  const nz = 1 - 2 * (qx * qx + qy * qy);
  const ux = d[p + AXIS_X]!;
  const uy = d[p + AXIS_Y]!;
  const uz = d[p + AXIS_Z]!;
  const along = ux * nx + uy * ny + uz * nz;
  const px = ux * along;
  const py = uy * along;
  const cx = nx - px;
  const cy = ny - py;
  const sx = uy * nz - uz * ny;
  const sy = uz * nx - ux * nz;
  const ax = d[p + AX]!;
  const ay = d[p + AY]!;
  const pa = px * ax + py * ay;
  const ca = cx * ax + cy * ay;
  const sa = sx * ax + sy * ay;
  const w = Math.max(Math.abs(d[p + TUMBLE]!), 0.05);
  const th = w * tm;
  const sin = Math.sin(th);
  const s1 = sin / w;
  const s2 = (1 - Math.cos(th)) / w;
  const h = Math.sin(2 * th) / (4 * w);
  const s3 = (sin * sin) / (2 * w);
  const even = tm * 0.5 + h;
  const odd = tm * 0.5 - h;
  GX = px * pa * tm + (px * ca + cx * pa) * s1 + (px * sa + sx * pa) * s2 + cx * ca * even + sx * sa * odd + (cx * sa + sx * ca) * s3;
  GY = py * pa * tm + (py * ca + cy * pa) * s1 + (py * sa + sy * pa) * s2 + cy * ca * even + sy * sa * odd + (cy * sa + sy * ca) * s3;
}

function pathX(d: Float32Array, p: number, tm: number): number {
  pathAt(d, p, tm);
  return PX;
}

function pathY(d: Float32Array, p: number, tm: number): number {
  pathAt(d, p, tm);
  return PY;
}

function depthScale(d: Float32Array, p: number, tm: number): number {
  const k = d[p + DRAG]!;
  const z = (d[p + VZ]! * (1 - Math.exp(-k * tm))) / k;
  return Math.min(3, Math.max(0.35, FOCAL / (FOCAL - z)));
}

function screenY(d: Float32Array, p: number, tm: number): number {
  const oy = d[p + OY]!;
  return oy + (pathY(d, p, tm) - oy) * depthScale(d, p, tm);
}

function screenX(d: Float32Array, p: number, tm: number): number {
  const ox = d[p + OX]!;
  return ox + (pathX(d, p, tm) - ox) * depthScale(d, p, tm);
}

/**
 * When, if ever, particle `index` first falls onto one of `surfaces`. There is
 * no closed form once sway and depth are involved, so walk the path in coarse
 * steps and bisect the crossing. Runs once per particle, at launch.
 */
function solveLanding(d: Float32Array, index: number, surfaces: readonly Surface[], life: number): number {
  const p = index * STRIDE;
  const step = 1 / 15;
  // Pieces come to rest at slightly different heights, so they look strewn.
  const jitter = (d[p + SEED]! - 0.5) * d[p + W]! * 0.8 - d[p + H]! * 0.2;
  let prev = screenY(d, p, 0);
  for (let t = step; t < life + step; t += step) {
    const y = screenY(d, p, t);
    let best = NEVER;
    for (const s of surfaces) {
      const target = s.y + jitter;
      if (prev >= target || y < target) continue;
      let lo = t - step;
      let hi = t;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if (screenY(d, p, mid) < target) lo = mid;
        else hi = mid;
      }
      const x = screenX(d, p, hi);
      if (x >= s.x0 && x <= s.x1 && hi < best) best = hi;
    }
    if (best < NEVER) return best;
    prev = y;
  }
  return NEVER;
}

export interface ParticleState {
  x: number;
  y: number;
  /** 2×2 screen transform of the piece's unit axes (rotation and motion stretch). */
  a: number;
  b: number;
  c: number;
  d: number;
  /** Surface normal in view space. */
  nx: number;
  ny: number;
  nz: number;
  /** Size multiplier (growth and depth). */
  scale: number;
  alpha: number;
  /** Shadow opacity (0 when there is none), centre and radius. */
  shadow: number;
  sx: number;
  sy: number;
  sr: number;
}

export function createState(): ParticleState {
  return { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1, nx: 0, ny: 0, nz: 1, scale: 1, alpha: 1, shadow: 0, sx: 0, sy: 0, sr: 0 };
}

/** Orientation: tumble by `angle`, blend toward the resting pose by `settle`, then stretch along velocity. */
function pose(
  d: Float32Array,
  p: number,
  angle: number,
  settle: number,
  vx: number,
  vy: number,
  scale: number,
  out: ParticleState,
): void {
  // fly = axisAngle(axis, angle) ⊗ q0
  const sh = Math.sin(angle / 2);
  const ax = d[p + AXIS_X]! * sh;
  const ay = d[p + AXIS_Y]! * sh;
  const az = d[p + AXIS_Z]! * sh;
  const aw = Math.cos(angle / 2);
  const bx = d[p + QX]!;
  const by = d[p + QY]!;
  const bz = d[p + QZ]!;
  const bw = d[p + QW]!;
  let x = aw * bx + bw * ax + (ay * bz - az * by);
  let y = aw * by + bw * ay + (az * bx - ax * bz);
  let z = aw * bz + bw * az + (ax * by - ay * bx);
  let w = aw * bw - (ax * bx + ay * by + az * bz);

  if (settle > 0) {
    const sx = Math.sin(REST_TILT / 2);
    const cx = Math.cos(REST_TILT / 2);
    const yaw = d[p + SEED]! * Math.PI;
    const sz = Math.sin(yaw);
    const cz = Math.cos(yaw);
    let rx = cz * sx;
    let ry = -sx * sz;
    let rz = cx * sz;
    let rw = cx * cz;
    if (x * rx + y * ry + z * rz + w * rw < 0) {
      rx = -rx;
      ry = -ry;
      rz = -rz;
      rw = -rw;
    }
    const m = settle * settle * (3 - 2 * settle);
    x += (rx - x) * m;
    y += (ry - y) * m;
    z += (rz - z) * m;
    w += (rw - w) * m;
    const n = 1 / Math.hypot(x, y, z, w);
    x *= n;
    y *= n;
    z *= n;
    w *= n;
  }

  let a = 1 - 2 * (y * y + z * z);
  let b = 2 * (x * y + z * w);
  let c = 2 * (x * y - z * w);
  let dd = 1 - 2 * (x * x + z * z);
  out.nx = 2 * (x * z + y * w);
  out.ny = 2 * (y * z - x * w);
  out.nz = 1 - 2 * (x * x + y * y);

  // Motion blur: smear the piece along its screen velocity.
  const speed = Math.hypot(vx, vy);
  if (speed > 1) {
    const reach = Math.max(d[p + W]!, d[p + H]!) * scale;
    const smear = Math.min((speed * d[p + STRETCH]!) / (reach * 0.5 + 0.001), 4);
    const ux = vx / speed;
    const uy = vy / speed;
    const pa = (ux * a + uy * b) * smear;
    const pc = (ux * c + uy * dd) * smear;
    a += ux * pa;
    b += uy * pa;
    c += ux * pc;
    dd += uy * pc;
    out.alpha /= 1 + smear * 0.35;
  }
  out.a = a;
  out.b = b;
  out.c = c;
  out.d = dd;
}

/**
 * Where particle `index` is at `time` seconds into its burst. Returns false
 * (leaving `out` undefined) when the particle is not alive at that time.
 *
 * Motion under gravity `a` and linear drag `k` has the exact solution
 * `p(t) = p₀ + v∞·t + (v₀ − v∞)(1 − e^(−kt))/k`, where `v∞ = a/k`.
 */
export function evaluate(d: Float32Array, index: number, time: number, out: ParticleState): boolean {
  const p = index * STRIDE;
  const t = time - d[p + DELAY]!;
  const life = d[p + LIFE]!;
  if (t < 0 || t >= life) return false;

  const land = d[p + LAND]!;
  const tm = Math.min(t, land);
  const s = depthScale(d, p, tm);
  const ox = d[p + OX]!;
  const oy = d[p + OY]!;
  pathAt(d, p, tm);
  out.x = ox + (PX - ox) * s;
  out.y = oy + (PY - oy) * s;

  const age = t / life;
  const pop = d[p + POP]!;
  out.scale = (1 + (d[p + END_SCALE]! - 1) * age) * (pop > 0 ? Math.min(1, t / pop) : 1) * s;
  out.alpha = d[p + A]! * Math.min(1, (1 - age) / d[p + FADE]!);

  let vx = 0;
  let vy = 0;
  if (t < land) {
    const k = d[p + DRAG]!;
    const decay = Math.exp(-k * tm);
    const tx = d[p + AX]! / k;
    const ty = d[p + AY]! / k;
    vx = (tx + (d[p + VX]! - tx) * decay) * s;
    vy = (ty + (d[p + VY]! - ty) * decay) * s;
  }
  const settle = Math.min(1, Math.max(0, (t - land) / SETTLE_TIME));
  pose(d, p, d[p + TUMBLE]! * tm, settle, vx, vy, out.scale, out);

  out.shadow = 0;
  if (d[p + SHADOW]! > 0 && land < NEVER) {
    let floor = out.y;
    if (t < land) {
      pathAt(d, p, land);
      floor = oy + (PY - oy) * depthScale(d, p, land);
    }
    castShadow(d, p, out, floor, 0);
  }
  return true;
}

/** As `evaluate`, for a simulated particle whose position lives in `state`. */
export function evaluateSim(
  d: Float32Array,
  state: Float32Array,
  index: number,
  time: number,
  out: ParticleState,
  floorY = NEVER,
): boolean {
  const p = index * STRIDE;
  const q = index * STATE_STRIDE;
  const t = time - d[p + DELAY]!;
  const life = d[p + LIFE]!;
  if (t < 0 || t >= life) return false;
  const rest = state[q + SREST]!;
  const airborne = 1 - rest;
  out.x =
    state[q + SX]! +
    d[p + SWAY_AMP]! * airborne * Math.min(1, t * 2) * Math.sin(d[p + SWAY_FREQ]! * t + d[p + SWAY_PHASE]!);
  out.y = state[q + SY]!;
  const age = t / life;
  const pop = d[p + POP]!;
  out.scale = (1 + (d[p + END_SCALE]! - 1) * age) * (pop > 0 ? Math.min(1, t / pop) : 1);
  out.alpha = d[p + A]! * Math.min(1, (1 - age) / d[p + FADE]!);
  pose(d, p, state[q + SPHASE]!, rest, state[q + SVX]! * airborne, state[q + SVY]! * airborne, out.scale, out);
  out.shadow = 0;
  if (d[p + SHADOW]! > 0) castShadow(d, p, out, floorY, rest);
  return true;
}

/** The soft shadow a piece at `out` throws on a surface at height `floor`; `rest` pins it under the piece. */
function castShadow(d: Float32Array, p: number, out: ParticleState, floor: number, rest: number): void {
  let height = Math.max(floor - out.y, 0);
  let near = 1 - smoothstep(0, SHADOW_REACH, height);
  if (rest > 0.02) {
    // Lying on something (which may not be the floor): the shadow is right underneath.
    near = Math.max(rest, near * (1 - smoothstep(0, 12, height)));
    height = 0;
  }
  const reach = Math.max(d[p + W]!, d[p + H]!) * out.scale * d[p + SHADOW_SIZE]!;
  out.shadow = d[p + SHADOW]! * near * out.alpha;
  out.sx = out.x + reach * 0.08 + height * 0.25;
  out.sy = out.y + height + reach * 0.24;
  out.sr = reach * (0.85 + height / 130);
}

// ── Shading ─────────────────────────────────────────────────────────────────

/** Where the light comes from by default: up and to the left, toward the viewer. */
export const DEFAULT_LIGHT: readonly [number, number, number] = [-0.35, -0.6, 0.72];

/** A unit vector toward a light `degrees` round the screen (90 = from above), raised toward the viewer. */
export function lightFrom(degrees: number): [number, number, number] {
  const a = (degrees * Math.PI) / 180;
  return [Math.cos(a) * 0.694, -Math.sin(a) * 0.694, 0.72];
}

function smoothstep(lo: number, hi: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

/**
 * Per-piece version of the fragment shader's lighting: writes 0–255 RGB into
 * `out`. Exact for paper; foil, holo and glitter are approximated, since
 * Canvas 2D cannot vary colour across a piece.
 */
export function shade(
  out: Uint8ClampedArray | number[],
  r: number,
  g: number,
  b: number,
  nx: number,
  ny: number,
  nz: number,
  material: number,
  amount: number,
  seed: number,
  shine = 1,
  light: readonly number[] = DEFAULT_LIGHT,
): void {
  const facing = nz < 0 ? -1 : 1;
  const fx = nx * facing;
  const fy = ny * facing;
  const fz = nz * facing;
  const LX = light[0]!;
  const LY = light[1]!;
  const LZ = light[2]!;
  const hn = 1 / Math.hypot(LX, LY, LZ + 1);
  const HX = LX * hn;
  const HY = LY * hn;
  const HZ = (LZ + 1) * hn;
  const ndl = Math.min(1, Math.max(0, fx * LX + fy * LY + fz * LZ));
  const ndh = Math.min(1, Math.max(0, fx * HX + fy * HY + fz * HZ));
  let lit = 1 + amount * (ndl * 1.25 - 0.9);
  if (facing < 0) lit *= 1 - 0.25 * amount;
  let add = amount * 0.6 * shine * ndh ** 40;

  if (material === 1) {
    // foil: reflect the view ray into a simple sky-over-ground environment
    const ry = -2 * fz * fy;
    const rx = -2 * fz * fx;
    const env = smoothstep(-0.25, 0.55, -ry);
    const band = smoothstep(0.75, 1, Math.sin(rx * 9 + ry * 6 + seed * TAU) * 0.5 + 0.5);
    lit = 0.35 + (env + 0.5 * band) * 1.15 * shine;
    add = 1.6 * shine * ndh ** 90;
  } else if (material === 2) {
    const hue = fx * 1.7 + fy * 1.1 + seed;
    const k = 0.65 + 0.6 * ndl;
    r = (r + (0.5 + 0.5 * Math.cos(TAU * hue) - r) * 0.7) * k;
    g = (g + (0.5 + 0.5 * Math.cos(TAU * (hue + 0.33)) - g) * 0.7) * k;
    b = (b + (0.5 + 0.5 * Math.cos(TAU * (hue + 0.67)) - b) * 0.7) * k;
    lit = 1;
    add = 0.8 * shine * ndh ** 60;
  } else if (material === 3) {
    const jx = fx + (((seed * 7919) % 1) - 0.5) * 1.2;
    const jy = fy + (((seed * 104729) % 1) - 0.5) * 1.2;
    const jn = Math.hypot(jx, jy, fz) || 1;
    add += 2.5 * shine * Math.min(1, Math.max(0, (jx * HX + jy * HY + fz * HZ) / jn)) ** 50;
  }
  out[0] = Math.round(Math.min(1, r * lit + add) * 255);
  out[1] = Math.round(Math.min(1, g * lit + add) * 255);
  out[2] = Math.round(Math.min(1, b * lit + add) * 255);
}

// ── Streamers ───────────────────────────────────────────────────────────────

export interface RibbonPoint {
  /** Centre line. */
  x: number;
  y: number;
  /** Half-width vector (already twisted and depth-scaled). */
  hx: number;
  hy: number;
  /** Surface normal, for shading. */
  nx: number;
  ny: number;
  nz: number;
}

export function createRibbonPoint(): RibbonPoint {
  return { x: 0, y: 0, hx: 0, hy: 0, nx: 0, ny: 0, nz: 1 };
}

function speedAt(d: Float32Array, p: number, tm: number): number {
  const k = d[p + DRAG]!;
  const decay = Math.exp(-k * tm);
  const tx = d[p + AX]! / k;
  const ty = d[p + AY]! / k;
  return Math.hypot(tx + (d[p + VX]! - tx) * decay, ty + (d[p + VY]! - ty) * decay);
}

/**
 * A point `along` (0 head … 1 tail) a streamer at `t` seconds after it
 * spawned. The body follows the path its head took, a fixed arc length
 * behind, so it unrolls out of the launch point and then trails and waves.
 */
export function ribbonPoint(d: Float32Array, index: number, t: number, along: number, out: RibbonPoint): void {
  const p = index * STRIDE;
  const length = d[p + LENGTH]!;
  const v0 = speedAt(d, p, t);
  const first = (along * length) / Math.max(v0, 60);
  const v1 = speedAt(d, p, Math.max(t - first, 0));
  const tp = Math.max(t - (along * length) / Math.max(0.5 * (v0 + v1), 60), 0);

  const k = d[p + DRAG]!;
  const decay = Math.exp(-k * tp);
  const tx = d[p + AX]! / k;
  const ty = d[p + AY]! / k;
  const vx = tx + (d[p + VX]! - tx) * decay;
  const vy = ty + (d[p + VY]! - ty) * decay;
  const speed = Math.hypot(vx, vy);
  const ux = speed > 1 ? vx / speed : 0;
  const uy = speed > 1 ? vy / speed : 1;
  const nx = -uy;
  const ny = ux;

  const seed = d[p + SEED]!;
  const wave = d[p + CURL]! * Math.sin(seed * TAU + along * 7 - t * 5) * along * (1 - Math.exp(-2 * t));
  const twist = seed * 40 + along * 9 + t * 3;
  const c = Math.cos(twist);
  const half = d[p + W]! * 0.5 * (c < 0 ? -1 : 1) * Math.max(Math.abs(c), 0.2);
  const s = depthScale(d, p, t);
  const ox = d[p + OX]!;
  const oy = d[p + OY]!;
  out.x = ox + (pathX(d, p, tp) + nx * wave - ox) * s;
  out.y = oy + (pathY(d, p, tp) + ny * wave - oy) * s;
  out.hx = nx * half * s;
  out.hy = ny * half * s;
  const sn = Math.sin(twist);
  out.nx = nx * sn;
  out.ny = ny * sn;
  out.nz = c;
}
