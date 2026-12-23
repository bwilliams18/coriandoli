import { FOCAL, RIBBON_SEGMENTS } from '../particles';
import { INNER, MARGIN } from '../shapes';

// The engine's maths, written once in a strict subset of WGSL and translated
// to GLSL ES 3.0 for the WebGL2 tier by `toGLSL` below, so the two GPU tiers
// cannot drift apart. The subset: every `let`/`var`/`const` carries a type,
// float literals carry a decimal point, there are no pointers, no `select`,
// and no identifier reserved in either language.
//
// `particles.ts` holds the same maths in TypeScript for Canvas 2D.

const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

export const CORE = /* wgsl */ `
const TAU: f32 = 6.283185307;
const FOCAL: f32 = ${f(FOCAL)};
const LIGHT: vec3f = vec3f(-0.35, -0.6, 0.72);
const HALFWAY: vec3f = vec3f(-0.1887, -0.3235, 0.9272);
const SEGMENTS: f32 = ${f(RIBBON_SEGMENTS)};

struct Body {
  center: vec2f,
  velocity: vec2f,
  q: vec4f,
  scale: f32,
  alpha: f32,
  lod: f32,
  alive: f32,
}

struct QuadOut {
  position: vec4f,
  uv: vec2f,
  color: vec4f,
  normal: vec4f,
  local: vec2f,
  misc: vec4f,
}

struct RibbonOut {
  position: vec4f,
  color: vec4f,
  normal: vec4f,
  misc: vec4f,
}

fn qmul(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}

fn qrot(q: vec4f, v: vec3f) -> vec3f {
  return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

fn qaxis(axis: vec3f, angle: f32) -> vec4f {
  return vec4f(axis * sin(angle * 0.5), cos(angle * 0.5));
}

// The pose of a piece lying on a surface, seen from slightly above.
fn restPose(seed: f32) -> vec4f {
  return qmul(qaxis(vec3f(1.0, 0.0, 0.0), 1.13), qaxis(vec3f(0.0, 0.0, 1.0), seed * TAU));
}

// p(t) = p0 + v∞·t + (v0 − v∞)(1 − e^(−kt))/k, plus the sideways flutter.
fn pathPoint(a0: vec4f, a1: vec4f, a7: vec4f, tm: f32) -> vec2f {
  let k: f32 = a1.z;
  let settle: f32 = 1.0 - exp(-k * tm);
  let term: vec2f = a1.xy / k;
  var p: vec2f = a0.xy + term * tm + (a0.zw - term) * settle / k;
  p.x += a7.x * settle * sin(a7.y * tm + a7.z);
  return p;
}

fn pathVelocity(a0: vec4f, a1: vec4f, tm: f32) -> vec2f {
  let term: vec2f = a1.xy / a1.z;
  return term + (a0.zw - term) * exp(-a1.z * tm);
}

fn depthScale(a1: vec4f, a2: vec4f, tm: f32) -> f32 {
  let z: f32 = a2.z * (1.0 - exp(-a1.z * tm)) / a1.z;
  return clamp(FOCAL / (FOCAL - z), 0.35, 3.0);
}

fn orient(fly: vec4f, seed: f32, settle: f32) -> vec4f {
  var rest: vec4f = restPose(seed);
  if (dot(fly, rest) < 0.0) { rest = -rest; }
  return normalize(mix(fly, rest, settle * settle * (3.0 - 2.0 * settle)));
}

fn growth(a8: vec4f, t: f32, age: f32) -> f32 {
  var grow: f32 = 1.0 + (a8.x - 1.0) * age;
  if (a8.y > 0.0) { grow *= min(1.0, t / a8.y); }
  return grow;
}

// Analytic flight: everything about a piece at one instant, from its launch parameters.
fn flight(a0: vec4f, a1: vec4f, a2: vec4f, a3: vec4f, a4: vec4f, a5: vec4f, a6: vec4f,
          a7: vec4f, a8: vec4f, a9: vec4f, time: f32, cutoff: f32) -> Body {
  var b: Body;
  let t: f32 = time - a1.w;
  b.alive = 1.0;
  if (t < 0.0 || t >= a6.x || a1.w > cutoff) { b.alive = 0.0; }
  let tm: f32 = clamp(t, 0.0, a2.w);
  let s: f32 = depthScale(a1, a2, tm);
  b.center = a0.xy + (pathPoint(a0, a1, a7, tm) - a0.xy) * s;
  b.velocity = pathVelocity(a0, a1, tm) * s;
  if (t >= a2.w) { b.velocity = vec2f(0.0, 0.0); }
  let settle: f32 = clamp((t - a2.w) / 0.25, 0.0, 1.0);
  b.q = orient(qmul(qaxis(a4.xyz, a4.w * tm), a3), a9.x, settle);
  let age: f32 = clamp(t / a6.x, 0.0, 1.0);
  b.scale = growth(a8, t, age) * s;
  b.alpha = a5.w * min(1.0, (1.0 - age) / a6.y);
  b.lod = clamp(a9.w * abs(s - 1.0) * 5.0, 0.0, 3.0);
  return b;
}

// Simulated flight: position, velocity, tumble angle and rest come from state.
fn simBody(a1: vec4f, a3: vec4f, a4: vec4f, a5: vec4f, a6: vec4f, a7: vec4f, a8: vec4f,
           a9: vec4f, s0: vec4f, s1: vec4f, time: f32) -> Body {
  var b: Body;
  let t: f32 = time - a1.w;
  b.alive = 1.0;
  if (t < 0.0 || t >= a6.x) { b.alive = 0.0; }
  let airborne: f32 = 1.0 - s1.y;
  b.center = s0.xy;
  b.center.x += a7.x * airborne * min(1.0, t * 2.0) * sin(a7.y * t + a7.z);
  b.velocity = s0.zw * airborne;
  b.q = orient(qmul(qaxis(a4.xyz, s1.x), a3), a9.x, s1.y);
  let age: f32 = clamp(t / a6.x, 0.0, 1.0);
  b.scale = growth(a8, t, age);
  b.alpha = a5.w * min(1.0, (1.0 - age) / a6.y);
  b.lod = 0.0;
  return b;
}

fn clipSpace(p: vec2f, resolution: vec2f) -> vec4f {
  return vec4f(p.x / resolution.x * 2.0 - 1.0, 1.0 - p.y / resolution.y * 2.0, 0.0, 1.0);
}

// One corner of a piece: rotate in 3D, add a touch of perspective, smear along motion.
fn quadVertex(b: Body, a2: vec4f, a5: vec4f, a6: vec4f, a7: vec4f, a8: vec4f, a9: vec4f,
              corner: vec2f, resolution: vec2f, cols: f32, opacity: f32) -> QuadOut {
  var o: QuadOut;
  let margin: f32 = 1.0 + 2.0 * (${f(MARGIN)} + b.lod * 0.12);
  let size: vec2f = a2.xy * b.scale;
  let reach: f32 = max(size.x, size.y);
  var offset: vec3f = qrot(b.q, vec3f(corner * 0.5 * size * margin, 0.0));
  offset = vec3f(offset.xy / (1.0 - offset.z / (reach * 3.5 + 0.001)), offset.z);
  let speed: f32 = length(b.velocity);
  var smear: f32 = 0.0;
  if (speed > 1.0) {
    let along: vec2f = b.velocity / speed;
    smear = min(speed * a8.z / (reach * 0.5 + 0.001), 4.0);
    offset = vec3f(offset.xy + along * dot(offset.xy, along) * smear, offset.z);
  }
  o.position = clipSpace(b.center + offset.xy, resolution);
  if (b.alive < 0.5) { o.position = vec4f(2.0, 2.0, 2.0, 1.0); }
  let row: f32 = floor(a6.z / cols);
  o.uv = (vec2f(a6.z - row * cols, row) + 0.5 + corner * ${f(0.5 * INNER)} * margin) / cols;
  o.color = vec4f(a5.xyz, b.alpha * opacity / (1.0 + smear * 0.35));
  o.normal = vec4f(qrot(b.q, vec3f(0.0, 0.0, 1.0)), a7.w);
  o.local = corner * margin;
  o.misc = vec4f(a6.w, a8.w, a9.x, b.lod);
  return o;
}

// One vertex of a streamer. The body follows the path its head took, a fixed
// arc length behind, so it unrolls from the launch point, then trails and waves.
fn ribbonVertex(a0: vec4f, a1: vec4f, a2: vec4f, a5: vec4f, a6: vec4f, a7: vec4f, a9: vec4f,
                time: f32, cutoff: f32, along: f32, side: f32,
                resolution: vec2f, opacity: f32) -> RibbonOut {
  var o: RibbonOut;
  let t: f32 = time - a1.w;
  let tm: f32 = max(t, 0.0);
  let v0: f32 = length(pathVelocity(a0, a1, tm));
  let first: f32 = along * a9.y / max(v0, 60.0);
  let v1: f32 = length(pathVelocity(a0, a1, max(tm - first, 0.0)));
  let tp: f32 = max(tm - along * a9.y / max(0.5 * (v0 + v1), 60.0), 0.0);

  let velocity: vec2f = pathVelocity(a0, a1, tp);
  let speed: f32 = length(velocity);
  var tangent: vec2f = vec2f(0.0, 1.0);
  if (speed > 1.0) { tangent = velocity / speed; }
  let across: vec2f = vec2f(-tangent.y, tangent.x);

  let wave: f32 = a9.z * sin(a9.x * TAU + along * 7.0 - tm * 5.0) * along * (1.0 - exp(-2.0 * tm));
  let twist: f32 = a9.x * 40.0 + along * 9.0 + tm * 3.0;
  let c: f32 = cos(twist);
  var turn: f32 = max(abs(c), 0.2);
  if (c < 0.0) { turn = -turn; }
  let s: f32 = depthScale(a1, a2, tm);
  let p: vec2f = pathPoint(a0, a1, a7, tp) + across * (wave + side * a2.x * 0.5 * turn);
  o.position = clipSpace(a0.xy + (p - a0.xy) * s, resolution);
  if (t < 0.0 || t >= a6.x || a1.w > cutoff) { o.position = vec4f(2.0, 2.0, 2.0, 1.0); }

  let age: f32 = clamp(t / a6.x, 0.0, 1.0);
  o.color = vec4f(a5.xyz, a5.w * min(1.0, (1.0 - age) / a6.y) * opacity);
  o.normal = vec4f(across * sin(twist), c, a7.w);
  o.misc = vec4f(a6.w, side, a9.x, 0.0);
  return o;
}

fn hash3(p: vec2f) -> vec3f {
  return fract(sin(vec3f(dot(p, vec2f(127.1, 311.7)), dot(p, vec2f(269.5, 183.3)), dot(p, vec2f(419.2, 371.9)))) * 43758.5453);
}

// Lighting for every material. uv spans −1…1 across the piece.
fn shadeColor(base: vec3f, normal: vec3f, material: f32, amount: f32, uv: vec2f, seed: f32) -> vec3f {
  var facing: f32 = 1.0;
  if (normal.z < 0.0) { facing = -1.0; }
  let n: vec3f = normal * facing;
  let ndl: f32 = clamp(dot(n, LIGHT), 0.0, 1.0);
  let ndh: f32 = clamp(dot(n, HALFWAY), 0.0, 1.0);
  var light: f32 = 1.0 + amount * (ndl * 1.25 - 0.9);
  if (facing < 0.0) { light *= 1.0 - 0.25 * amount; }
  var color: vec3f = base * light + amount * 0.6 * pow(ndh, 40.0);

  if (material > 2.5) {
    // glitter: every facet catches the light at its own angle
    let facet: vec3f = hash3(floor(uv * 5.0) + seed * 91.7);
    let tilted: vec3f = normalize(n + vec3f((facet.xy - 0.5) * 1.2, 0.0));
    color += vec3f(2.5 * pow(clamp(dot(tilted, HALFWAY), 0.0, 1.0), 50.0));
  } else if (material > 1.5) {
    // holographic film: hue slides with the viewing angle
    let hue: f32 = dot(n.xy, vec2f(1.7, 1.1)) + uv.x * 0.35 + uv.y * 0.2 + seed;
    let rainbow: vec3f = 0.5 + 0.5 * cos(TAU * (hue + vec3f(0.0, 0.33, 0.67)));
    color = mix(base, rainbow, 0.7) * (0.65 + 0.6 * ndl) + vec3f(0.8 * pow(ndh, 60.0));
  } else if (material > 0.5) {
    // foil: mirror a simple sky-over-ground environment
    let bounce: vec3f = reflect(vec3f(0.0, 0.0, -1.0), n);
    let env: f32 = smoothstep(-0.25, 0.55, -bounce.y);
    let band: f32 = smoothstep(0.75, 1.0, sin(bounce.x * 9.0 + bounce.y * 6.0 + seed * TAU) * 0.5 + 0.5);
    color = base * (0.3 + env + 0.5 * band) + vec3f(1.6 * pow(ndh, 90.0));
  }
  return clamp(color, vec3f(0.0), vec3f(1.0));
}

// texel is a premultiplied atlas sample: a white mask for tinted shapes, full colour otherwise.
fn quadColor(texel: vec4f, color: vec4f, normal: vec4f, local: vec2f, misc: vec4f) -> vec4f {
  let base: vec3f = mix(texel.rgb / max(texel.a, 0.001), color.rgb, misc.y);
  let lit: vec3f = shadeColor(base, normalize(normal.xyz), misc.x, normal.w, local, misc.z);
  return vec4f(lit * texel.a, texel.a) * color.a;
}

// edgeWidth is fwidth of the across-ribbon coordinate, for an antialiased edge.
fn ribbonColor(color: vec4f, normal: vec4f, misc: vec4f, edgeWidth: f32) -> vec4f {
  let lit: vec3f = shadeColor(color.rgb, normalize(normal.xyz), misc.x, normal.w, vec2f(misc.y, 0.0), misc.z);
  let coverage: f32 = 1.0 - smoothstep(1.0 - edgeWidth * 1.5, 1.0, abs(misc.y));
  return vec4f(lit, 1.0) * (color.a * coverage);
}
`;

const TYPES: Record<string, string> = { f32: 'float', i32: 'int', u32: 'uint', vec2f: 'vec2', vec3f: 'vec3', vec4f: 'vec4' };

/** Translate the WGSL subset above to GLSL ES 3.0. */
export function toGLSL(wgsl: string): string {
  return wgsl
    .replace(/struct (\w+) \{([^}]*)\}/g, (_, name: string, body: string) => {
      const fields = body
        .split(',')
        .map((field) => field.trim())
        .filter(Boolean)
        .map((field) => {
          const [id, type] = field.split(':').map((part) => part.trim());
          return `  ${type} ${id};`;
        });
      return `struct ${name} {\n${fields.join('\n')}\n};`;
    })
    .replace(/fn (\w+)\(([^)]*)\) -> (\w+) \{/g, (_, name: string, args: string, ret: string) => {
      const params = args
        .split(',')
        .map((arg) => arg.trim())
        .filter(Boolean)
        .map((arg) => {
          const [id, type] = arg.split(':').map((part) => part.trim());
          return `${type} ${id}`;
        });
      return `${ret} ${name}(${params.join(', ')}) {`;
    })
    .replace(/\bconst (\w+): (\w+) =/g, 'const $2 $1 =')
    .replace(/\b(?:let|var) (\w+): (\w+)( =|;)/g, '$2 $1$3')
    .replace(/\b(f32|i32|u32|vec[234]f)\b/g, (type) => TYPES[type]!);
}

// ── WGSL entry points ───────────────────────────────────────────────────────

const attrs = (n: number, prefix = 'a', first = 0) =>
  Array.from({ length: n }, (_, i) => `@location(${first + i}) ${prefix}${i}: vec4f`).join(', ');

export const WGSL = /* wgsl */ `
struct Uniforms {
  resolution: vec2f,
  time: f32,
  cutoff: f32,
  cols: f32,
  opacity: f32,
  pad: vec2f,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var atlasSampler: sampler;
@group(0) @binding(2) var atlasTexture: texture_2d<f32>;
${CORE}
struct QuadIO {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
  @location(2) normal: vec4f,
  @location(3) local: vec2f,
  @location(4) misc: vec4f,
};

struct RibbonIO {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
  @location(1) normal: vec4f,
  @location(2) misc: vec4f,
};

fn quadIO(b: Body, a2: vec4f, a5: vec4f, a6: vec4f, a7: vec4f, a8: vec4f, a9: vec4f, vertex: u32) -> QuadIO {
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let o = quadVertex(b, a2, a5, a6, a7, a8, a9, corner, u.resolution, u.cols, u.opacity);
  return QuadIO(o.position, o.uv, o.color, o.normal, o.local, o.misc);
}

@vertex
fn vsQuad(@builtin(vertex_index) vertex: u32, ${attrs(10)}) -> QuadIO {
  let b = flight(a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, u.time, u.cutoff);
  return quadIO(b, a2, a5, a6, a7, a8, a9, vertex);
}

@vertex
fn vsSim(@builtin(vertex_index) vertex: u32, ${attrs(10)}, ${attrs(2, 's', 10)}) -> QuadIO {
  let b = simBody(a1, a3, a4, a5, a6, a7, a8, a9, s0, s1, u.time);
  return quadIO(b, a2, a5, a6, a7, a8, a9, vertex);
}

@fragment
fn fsQuad(in: QuadIO) -> @location(0) vec4f {
  let texel = textureSampleBias(atlasTexture, atlasSampler, in.uv, in.misc.w);
  return quadColor(texel, in.color, in.normal, in.local, in.misc);
}

@vertex
fn vsRibbon(@builtin(vertex_index) vertex: u32, ${attrs(10)}) -> RibbonIO {
  let along = f32(vertex >> 1u) / SEGMENTS;
  let side = f32(vertex & 1u) * 2.0 - 1.0;
  let o = ribbonVertex(a0, a1, a2, a5, a6, a7, a9, u.time, u.cutoff, along, side, u.resolution, u.opacity);
  return RibbonIO(o.position, o.color, o.normal, o.misc);
}

@fragment
fn fsRibbon(in: RibbonIO) -> @location(0) vec4f {
  return ribbonColor(in.color, in.normal, in.misc, fwidth(in.misc.y));
}
`;

// ── GLSL programs ───────────────────────────────────────────────────────────

const glslCore = toGLSL(CORE);
const glslAttrs = (n: number, prefix = 'a', first = 0) =>
  Array.from({ length: n }, (_, i) => `layout(location = ${first + i}) in vec4 ${prefix}${i};`).join('\n');
const GLSL_HEAD = `#version 300 es
precision highp float;
uniform vec4 u0; // resolution.xy, time, cutoff
uniform vec4 u1; // cols, opacity
`;

const quadVertexGLSL = (sim: boolean) => `${GLSL_HEAD}
${glslAttrs(10)}
${sim ? glslAttrs(2, 's', 10) : ''}
out vec2 vUv;
out vec4 vColor;
out vec4 vNormal;
out vec2 vLocal;
out vec4 vMisc;
${glslCore}
void main() {
  Body b = ${
    sim
      ? 'simBody(a1, a3, a4, a5, a6, a7, a8, a9, s0, s1, u0.z)'
      : 'flight(a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, u0.z, u0.w)'
  };
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  QuadOut o = quadVertex(b, a2, a5, a6, a7, a8, a9, corner, u0.xy, u1.x, u1.y);
  gl_Position = o.position;
  vUv = o.uv;
  vColor = o.color;
  vNormal = o.normal;
  vLocal = o.local;
  vMisc = o.misc;
}
`;

export const GLSL = {
  quadVertex: quadVertexGLSL(false),
  simVertex: quadVertexGLSL(true),
  quadFragment: `${GLSL_HEAD}
uniform sampler2D atlas;
in vec2 vUv;
in vec4 vColor;
in vec4 vNormal;
in vec2 vLocal;
in vec4 vMisc;
out vec4 fragColor;
${glslCore}
void main() {
  fragColor = quadColor(texture(atlas, vUv, vMisc.w), vColor, vNormal, vLocal, vMisc);
}
`,
  ribbonVertex: `${GLSL_HEAD}
${glslAttrs(10)}
out vec4 vColor;
out vec4 vNormal;
out vec4 vMisc;
${glslCore}
void main() {
  float along = float(gl_VertexID >> 1) / SEGMENTS;
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  RibbonOut o = ribbonVertex(a0, a1, a2, a5, a6, a7, a9, u0.z, u0.w, along, side, u0.xy, u1.y);
  gl_Position = o.position;
  vColor = o.color;
  vNormal = o.normal;
  vMisc = o.misc;
}
`,
  ribbonFragment: `${GLSL_HEAD}
in vec4 vColor;
in vec4 vNormal;
in vec4 vMisc;
out vec4 fragColor;
${glslCore}
void main() {
  fragColor = ribbonColor(vColor, vNormal, vMisc, fwidth(vMisc.y));
}
`,
};
