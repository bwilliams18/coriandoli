// The air. A handful of travelling shear waves, summed, make a flow field with
// no divergence: gusts wide enough to carry a whole cloud, eddies small enough
// to buffet single pieces. It is a pure function of place and time, so the
// analytic engine can use it without giving up seeking, and neighbouring
// pieces feel the same air and move together.
//
// Each wave is [heading (rad), wavelength (px), speed (rad/s), phase,
// displacement weight (s), velocity weight].

const WAVES: readonly (readonly number[])[] = [
  [0.4, 1900, 0.5, 0.0, 1.1, 1.0],
  [2.1, 620, 0.9, 1.7, 0.5, 0.75],
  [3.7, 290, 1.7, 4.1, 0.24, 0.5],
  [5.3, 130, 3.1, 2.6, 0.1, 0.35],
];

/** kx, ky, speed, phase, displacement weight, velocity weight; the push is along (−ky, kx). */
const MODES = WAVES.map(([heading, length, speed, phase, shift, flow]) => {
  const k = (Math.PI * 2) / length!;
  return [Math.cos(heading!) * k, Math.sin(heading!) * k, speed!, phase!, shift!, flow!] as const;
});

/** Result of `airShift` / `airFlow`. */
export const AIR = { x: 0, y: 0 };

function sum(x: number, y: number, time: number, weight: 4 | 5): void {
  let ox = 0;
  let oy = 0;
  for (const m of MODES) {
    const s = Math.sin(m[0] * x + m[1] * y + m[2] * time + m[3]) * m[weight];
    const n = 1 / Math.hypot(m[0], m[1]);
    ox -= m[1] * n * s;
    oy += m[0] * n * s;
  }
  AIR.x = ox;
  AIR.y = oy;
}

/** How far unit-strength air has carried a piece at (x, y), in px per px/s. Writes `AIR`. */
export function airShift(x: number, y: number, time: number): void {
  sum(x, y, time, 4);
}

/** Unit-strength air velocity at (x, y). Writes `AIR`. */
export function airFlow(x: number, y: number, time: number): void {
  sum(x, y, time, 5);
}

const f = (n: number) => {
  const s = String(Math.round(n * 1e7) / 1e7);
  return /[.e]/.test(s) ? s : `${s}.0`;
};

const body = (weight: 4 | 5) =>
  MODES.map((m) => {
    const n = 1 / Math.hypot(m[0], m[1]);
    return `  o += vec2f(${f(-m[1] * n * m[weight])}, ${f(m[0] * n * m[weight])}) * sin(dot(pos, vec2f(${f(m[0])}, ${f(m[1])})) + ${f(m[2])} * time + ${f(m[3])});`;
  }).join('\n');

/** The same field in the WGSL subset `toGLSL` understands. */
export const AIR_WGSL = /* wgsl */ `
fn airShift(pos: vec2f, time: f32) -> vec2f {
  var o: vec2f = vec2f(0.0, 0.0);
${body(4)}
  return o;
}

fn airFlow(pos: vec2f, time: f32) -> vec2f {
  var o: vec2f = vec2f(0.0, 0.0);
${body(5)}
  return o;
}
`;
