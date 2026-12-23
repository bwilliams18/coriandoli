import { AX, AY, DELAY, DRAG, LIFE, STRIDE, TUMBLE, W } from '../particles';
import { CELL_CAPACITY, MAX_BOXES, OVERLAP, RADIUS, REST_SOLID } from './pool';

/** Bytes in the simulation uniform block. */
export const SIM_UNIFORM_SIZE = 80 + MAX_BOXES * 16;

// The simulation as a WebGPU compute shader: `step` in pool.ts, restated.
// Each substep is two dispatches. `bin` drops every resting piece into a
// uniform grid using an atomic counter per cell; `integrate` then moves every
// piece, reading its neighbours from the grid. State ping-pongs between two
// buffers, so every piece sees the same snapshot of the others.
export const SIM_WGSL = /* wgsl */ `
struct SimUniforms {
  size: vec2f,
  time: f32,
  dt: f32,
  pointer: vec4f,     // position, velocity
  pointerCfg: vec4f,  // radius, strength, active
  cfg: vec4f,         // floor, walls, restitution, friction
  grid: vec4f,        // cell size, columns, rows, box count
  boxes: array<vec4f, ${MAX_BOXES}>,
};

@group(0) @binding(0) var<uniform> su: SimUniforms;
@group(0) @binding(1) var<storage, read> params: array<f32>;
@group(0) @binding(2) var<storage, read> stateIn: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> stateOut: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> cells: array<u32>;

fn cellCoord(p: vec2f) -> vec2i {
  return clamp(vec2i(floor(p / su.grid.x)), vec2i(0, 0), vec2i(i32(su.grid.y) - 1, i32(su.grid.z) - 1));
}

fn alive(i: u32) -> bool {
  let t = su.time - params[i * ${STRIDE}u + ${DELAY}u];
  return t >= 0.0 && t < params[i * ${STRIDE}u + ${LIFE}u];
}

@compute @workgroup_size(64)
fn bin(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&stateIn) / 2u) { return; }
  if (stateIn[i * 2u + 1u].y < ${REST_SOLID} || !alive(i)) { return; }
  let c = cellCoord(stateIn[i * 2u].xy);
  let cell = u32(c.y) * u32(su.grid.y) + u32(c.x);
  let slot = atomicAdd(&counts[cell], 1u);
  if (slot < ${CELL_CAPACITY}u) { cells[cell * ${CELL_CAPACITY}u + slot] = i; }
}

@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&stateOut) / 2u) { return; }
  let s0 = stateIn[i * 2u];
  let s1 = stateIn[i * 2u + 1u];
  if (!alive(i)) {
    stateOut[i * 2u] = s0;
    stateOut[i * 2u + 1u] = s1;
    return;
  }
  let p = i * ${STRIDE}u;
  let dt = su.dt;
  var pos = s0.xy;
  var vel = s0.zw;
  var rest = s1.y;
  let r = params[p + ${W}u] * ${RADIUS};
  let restitution = su.cfg.z;
  let slide = 1.0 - min(1.0, su.cfg.w * dt * 12.0);

  // Gravity and drag, integrated exactly over the step.
  let k = params[p + ${DRAG}u];
  let terminal = vec2f(params[p + ${AX}u], params[p + ${AY}u]) / k;
  vel = terminal + (vel - terminal) * exp(-k * dt);

  // The pointer drags nearby pieces along with it and pushes them aside.
  if (su.pointerCfg.z > 0.5) {
    let away = pos - su.pointer.xy;
    let dist = length(away);
    if (dist < su.pointerCfg.x) {
      let f = pow(1.0 - dist / su.pointerCfg.x, 2.0) * su.pointerCfg.y;
      vel += (su.pointer.zw - vel) * min(1.0, f * dt * 14.0);
      if (dist > 0.001) { vel += away / dist * f * 260.0 * dt; }
      if (length(su.pointer.zw) > 20.0) { rest = 0.0; }
    }
  }

  vel *= 1.0 - rest * 0.6;
  pos += vel * dt;
  var supported = false;

  if (su.cfg.x > 0.5 && pos.y > su.size.y - r) {
    pos.y = su.size.y - r;
    if (vel.y > 0.0) {
      if (vel.y > 80.0) { vel.y = -vel.y * restitution; } else { vel.y = 0.0; }
    }
    vel.x *= slide;
    supported = true;
  }
  if (su.cfg.y > 0.5) {
    if (pos.x < r) {
      pos.x = r;
      if (vel.x < 0.0) { vel.x = -vel.x * restitution; }
    } else if (pos.x > su.size.x - r) {
      pos.x = su.size.x - r;
      if (vel.x > 0.0) { vel.x = -vel.x * restitution; }
    }
  }

  let boxCount = u32(su.grid.w);
  for (var b = 0u; b < boxCount; b++) {
    let box = su.boxes[b];
    let nearest = clamp(pos, box.xy, box.zw);
    var n = pos - nearest;
    var dist = length(n);
    if (dist >= r) { continue; }
    if (dist < 0.0001) {
      // Inside the box: leave through the nearest face.
      let left = pos.x - box.x;
      let right = box.z - pos.x;
      let up = pos.y - box.y;
      let down = box.w - pos.y;
      let m = min(min(left, right), min(up, down));
      if (m == left) { n = vec2f(-1.0, 0.0); }
      else if (m == right) { n = vec2f(1.0, 0.0); }
      else if (m == up) { n = vec2f(0.0, -1.0); }
      else { n = vec2f(0.0, 1.0); }
      dist = -m;
    } else {
      n = n / dist;
    }
    pos += n * (r - dist);
    let vn = dot(vel, n);
    if (vn < 0.0) {
      var bounce = 1.0;
      if (vn < -80.0) { bounce = 1.0 + restitution; }
      vel -= bounce * vn * n;
    }
    if (n.y < -0.5) {
      vel.x *= slide;
      supported = true;
    }
  }

  // Pieces at rest are obstacles: land on them, and nudge apart if overlapping.
  let home = cellCoord(pos);
  let cols = i32(su.grid.y);
  let rows = i32(su.grid.z);
  for (var gy = max(0, home.y - 1); gy <= min(rows - 1, home.y + 1); gy++) {
    for (var gx = max(0, home.x - 1); gx <= min(cols - 1, home.x + 1); gx++) {
      let cell = u32(gy * cols + gx);
      let n = min(atomicLoad(&counts[cell]), ${CELL_CAPACITY}u);
      for (var slot = 0u; slot < n; slot++) {
        let j = cells[cell * ${CELL_CAPACITY}u + slot];
        if (j == i) { continue; }
        let d = pos - stateIn[j * 2u].xy;
        let reach = (r + params[j * ${STRIDE}u + ${W}u] * ${RADIUS}) * ${OVERLAP};
        let dist = length(d);
        if (dist >= reach || dist < 0.0001) { continue; }
        let dir = d / dist;
        var share = 0.8;
        if (rest >= ${REST_SOLID}) { share = 0.3; }
        pos += dir * (reach - dist) * share;
        let vn = dot(vel, dir);
        if (vn < 0.0) { vel -= vn * dir; }
        if (dir.y < -0.3) {
          vel.x *= slide;
          supported = true;
        }
      }
    }
  }

  // Neighbours may have nudged the piece out of bounds; the stage edges win.
  if (su.cfg.x > 0.5) { pos.y = min(pos.y, su.size.y - r); }
  if (su.cfg.y > 0.5) { pos.x = clamp(pos.x, r, max(r, su.size.x - r)); }

  if (supported && length(vel) < 60.0) {
    rest = min(1.0, rest + dt * 3.0);
  } else {
    rest = max(0.0, rest - dt * 5.0);
  }
  stateOut[i * 2u] = vec4f(pos, vel);
  stateOut[i * 2u + 1u] = vec4f(s1.x + params[p + ${TUMBLE}u] * dt * (1.0 - rest), rest, 0.0, 0.0);
}
`;
