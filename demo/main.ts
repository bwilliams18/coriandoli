import '../src/auto';
import {
  confetti,
  createConfetti,
  palettes,
  sequence,
  type BurstOptions,
  type Material,
  type RendererKind,
} from '../src/index';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ── Sliders ─────────────────────────────────────────────────────────────────

interface Slider {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
}

const sliders: Slider[] = [
  { key: 'count', label: 'Count', min: 10, max: 2000, step: 10, value: 160 },
  { key: 'angle', label: 'Angle', min: 0, max: 360, step: 5, value: 90 },
  { key: 'spread', label: 'Spread', min: 0, max: 360, step: 5, value: 75 },
  { key: 'velocity', label: 'Velocity', min: 100, max: 3000, step: 50, value: 1500 },
  { key: 'gravity', label: 'Gravity', min: -400, max: 2000, step: 25, value: 750 },
  { key: 'drag', label: 'Drag', min: 0.5, max: 8, step: 0.1, value: 3 },
  { key: 'wind', label: 'Wind', min: -400, max: 400, step: 10, value: 0 },
  { key: 'size', label: 'Size', min: 2, max: 40, step: 1, value: 13 },
  { key: 'lifetime', label: 'Lifetime', min: 500, max: 10000, step: 100, value: 4200 },
  { key: 'tumble', label: 'Tumble', min: 0, max: 10, step: 0.1, value: 4.5 },
  { key: 'sway', label: 'Sway', min: 0, max: 60, step: 1, value: 18 },
  { key: 'shading', label: 'Shading', min: 0, max: 1, step: 0.05, value: 0.45 },
  { key: 'depth', label: 'Depth', min: 0, max: 1, step: 0.05, value: 0.3 },
  { key: 'motionBlur', label: 'Motion blur', min: 0, max: 2, step: 0.1, value: 0.5 },
];

const values: Record<string, number> = {};
const controls = $('controls');
for (const s of sliders) {
  values[s.key] = s.value;
  const label = document.createElement('label');
  label.className = 'slider';
  label.innerHTML = `${s.label}<input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.value}"><output>${s.value}</output>`;
  const input = label.querySelector('input')!;
  const output = label.querySelector('output')!;
  input.addEventListener('input', () => {
    values[s.key] = input.valueAsNumber;
    output.textContent = input.value;
    renderCode();
  });
  controls.append(label);
}

// ── Palette, shapes, toggles ────────────────────────────────────────────────

let palette: keyof typeof palettes = 'party';
const paletteSelect = $<HTMLSelectElement>('palette');
for (const name of Object.keys(palettes)) paletteSelect.add(new Option(name, name));
paletteSelect.addEventListener('change', () => {
  palette = paletteSelect.value as keyof typeof palettes;
  renderCode();
});

const shapeNames = ['rect', 'circle', 'triangle', 'star', 'heart', 'diamond', 'hexagon', 'ribbon', 'streamer', '🎉'];
const shapes = new Set(['rect', 'circle']);
for (const name of shapeNames) {
  const button = document.createElement('button');
  button.textContent = name;
  button.setAttribute('aria-pressed', String(shapes.has(name)));
  button.addEventListener('click', () => {
    if (shapes.has(name)) shapes.delete(name);
    else shapes.add(name);
    if (!shapes.size) shapes.add(name);
    button.setAttribute('aria-pressed', String(shapes.has(name)));
    renderCode();
  });
  $('shapes').append(button);
}

const materials = new Set<Material>(['paper']);
for (const name of ['paper', 'foil', 'holo', 'glitter'] as const) {
  const button = document.createElement('button');
  button.textContent = name;
  button.setAttribute('aria-pressed', String(materials.has(name)));
  button.addEventListener('click', () => {
    if (materials.has(name)) materials.delete(name);
    else materials.add(name);
    if (!materials.size) materials.add(name);
    button.setAttribute('aria-pressed', String(materials.has(name)));
    renderCode();
  });
  $('materials').append(button);
}

let flat = false;
let land = false;
let simulate = false;
function toggle(id: string, onChange: (on: boolean) => void) {
  const button = $(id);
  button.addEventListener('click', () => {
    const on = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(on));
    onChange(on);
  });
}
toggle('flat', (on) => ((flat = on), renderCode()));
toggle('land', (on) => ((land = on), renderCode()));
toggle('simulate', (on) => ((simulate = on), renderCode()));
toggle('pause', (on) => (on ? confetti.stage().pause() : confetti.stage().resume()));
toggle('slowmo', (on) => (confetti.stage().timeScale = on ? 0.2 : 1));

function options(): BurstOptions {
  return {
    count: values.count,
    angle: values.angle,
    spread: values.spread,
    velocity: [values.velocity! * 0.3, values.velocity!],
    gravity: values.gravity,
    drag: [values.drag! * 0.75, values.drag! * 1.25],
    wind: values.wind,
    size: [values.size! * 0.55, values.size!],
    lifetime: [values.lifetime! * 0.6, values.lifetime!],
    tumble: [values.tumble! * 0.25, values.tumble!],
    sway: [values.sway! * 0.2, values.sway!],
    shading: values.shading,
    depth: values.depth,
    motionBlur: values.motionBlur,
    material: [...materials],
    landOn: land ? ['floor'] : [],
    simulate,
    flat,
    colors: palettes[palette],
    shapes: [...shapes],
  };
}

function renderCode() {
  const o = options();
  const lines = Object.entries(o)
    .filter(([key]) => key !== 'colors')
    .map(([key, value]) => `  ${key}: ${JSON.stringify(value).replaceAll(',', ', ')},`);
  lines.push(`  colors: palettes.${palette},`);
  $('code').textContent = `import { confetti, palettes } from 'coriandoli';\n\nconfetti({\n${lines.join('\n')}\n});`;
}
renderCode();

// ── Firing ──────────────────────────────────────────────────────────────────

$('fire').addEventListener('click', () => confetti(options()));
$('clear').addEventListener('click', () => confetti.clear());
$('stress').addEventListener('click', () =>
  confetti({ ...options(), count: 50_000, spread: 360, velocity: [100, 2600], size: [3, 7], origin: { x: 0.5, y: 0.45 } }),
);

const presetNames = ['cannons', 'fireworks', 'stars', 'emoji', 'stream', 'streamers', 'pile', 'rain', 'snow'] as const;
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
  const name = button.dataset.preset as (typeof presetNames)[number];
  button.addEventListener('click', () => confetti[name]());
}

// Clicking empty page fires from the pointer; a MouseEvent is a valid origin.
document.addEventListener('pointerdown', (event) => {
  if ((event.target as Element).closest('button, input, select, section, canvas')) return;
  confetti({ ...options(), origin: event, spread: 360, count: Math.min(values.count!, 120), velocity: [80, 700] });
});

// ── Component stages ────────────────────────────────────────────────────────

const inlineStage = createConfetti({ target: $('card-inline') });
$('like').addEventListener('click', (event) =>
  inlineStage.burst({ origin: event, shapes: ['heart'], colors: ['#ff3b6b', '#ff8fab', '#ffd6e0'], spread: 100, count: 50, size: [8, 16] }),
);

const topStage = createConfetti({ target: $('card-top'), layer: 'top' });
$('ship').addEventListener('click', () => topStage.burst({ origin: $('ship'), count: 70, colors: palettes.gold }));

// ── Timeline stage ──────────────────────────────────────────────────────────

const timeline = createConfetti({ target: $('card-timeline'), mode: 'timeline' });
sequence(timeline, [
  { at: 0, burst: { origin: { x: 0, y: 1 }, angle: 60, count: 70, velocity: [300, 800], velocityScale: 1, seed: 1 } },
  { at: 300, burst: { origin: { x: 1, y: 1 }, angle: 120, count: 70, velocity: [300, 800], velocityScale: 1, seed: 2 } },
  {
    at: 900,
    burst: { origin: { x: 0.5, y: 0.9 }, count: 40, shapes: ['streamer'], material: 'foil', velocity: [400, 900], seed: 3 },
  },
  { at: 1500, burst: { origin: { x: 0.5, y: 0.5 }, spread: 360, count: 90, material: 'holo', velocity: [100, 500], seed: 4 } },
]);
const scrub = $<HTMLInputElement>('scrub');
const showPlayhead = () => {
  scrub.value = String(timeline.duration ? (timeline.time / timeline.duration) * 1000 : 0);
  $('scrub-time').textContent = `${Math.round(timeline.time)} ms`;
};
scrub.addEventListener('input', () => {
  timeline.pause();
  timeline.seek((scrub.valueAsNumber / 1000) * timeline.duration);
  showPlayhead();
});
$('tl-play').addEventListener('click', () => timeline.play());
let unbind: (() => void) | null = null;
toggle('tl-scroll', (on) => {
  unbind?.();
  const root = document.documentElement;
  unbind = on ? timeline.drive(() => root.scrollTop / Math.max(1, root.scrollHeight - root.clientHeight)) : null;
});
$('tl-record').addEventListener('click', async () => {
  $('tl-status').textContent = 'recording…';
  const blob = await timeline.record();
  if (!blob) return void ($('tl-status').textContent = 'recording is not supported here');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'confetti.webm';
  link.textContent = `download (${Math.round(blob.size / 1024)} kB)`;
  link.style.color = 'inherit';
  $('tl-status').replaceChildren(link);
});
void timeline.ready.then(() => timeline.seek(700));

// ── Renderer switch and stats ───────────────────────────────────────────────

let kind: RendererKind | 'auto' = 'auto';
let worker = true;
function configure() {
  confetti.configure({
    renderer: kind,
    worker: worker ? 'auto' : false,
    // Simulated pieces land on the component cards.
    simulation: { walls: true, colliders: [...document.querySelectorAll('.card')] },
  });
  void showRenderer();
}
async function showRenderer() {
  const stage = confetti.stage();
  const name = (await stage.ready) ?? 'none';
  $('renderer').textContent = name + (stage.worker ? ' · worker' : '');
  $('colorspace').textContent = stage.colorSpace;
}
const kindSelect = $<HTMLSelectElement>('kind');
for (const name of ['auto', 'webgpu', 'webgl2', 'canvas2d']) kindSelect.add(new Option(name, name));
kindSelect.addEventListener('change', () => {
  kind = kindSelect.value as RendererKind | 'auto';
  configure();
});
toggle('worker', (on) => ((worker = on), configure()));
configure();

let frames = 0;
let since = performance.now();
function tick(now: number) {
  frames++;
  if (now - since >= 500) {
    $('fps').textContent = String(Math.round((frames * 1000) / (now - since)));
    $('particles').textContent = confetti.stage().particleCount.toLocaleString();
    showPlayhead();
    frames = 0;
    since = now;
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// Handy for poking at from the console.
Object.assign(window, { confetti, createConfetti, sequence, inlineStage, topStage, timeline });
