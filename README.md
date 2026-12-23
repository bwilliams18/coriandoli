# coriandoli

A confetti engine for the web.

- **Three renderers**: WebGPU, WebGL2 and Canvas 2D. The best one available is chosen, and they draw the same picture.
- **Paper that behaves like paper**: air pushes on the face of each piece, so it flutters, glides sideways, hangs and drops as it tumbles, carried by turbulent air that moves neighbouring pieces together.
- **Light that behaves like light**: curled paper with rolling highlights, mirror foil reflecting a studio, holographic film and glitter, with glints brighter than white on HDR displays, and soft shadows where pieces land.
- **Streamers** with rope physics that unroll, whip, drape over your elements and lie in heaps, and pieces that **land** on the floor or on your elements.
- **A timeline** you can seek, play backwards, bind to scroll, sync to sound, and export frame by frame.
- **A simulation** (a WebGPU compute pass, with a CPU fallback) where pieces collide, heap up, and are stirred by the wake of the pointer and the blast of each burst.
- **Off the main thread**: drawing happens in a worker where the browser supports it.
- Works over the whole page or inside any element, with wrappers for React, a custom element and a plain HTML attribute.

**[Try the playground](https://bwilliams18.github.io/coriandoli/)**

```bash
npm install coriandoli
```

```ts
import { confetti } from 'coriandoli';

confetti();
```

## Developing

```bash
npm install
```

```bash
npm run dev
```

The playground opens at the address Vite prints. Other commands:

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests (physics, landing, simulation, shader translation) |
| `npm run test:browsers` | The same library driven in Chromium, WebKit and Firefox with Playwright |
| `npm run build` | Builds `dist/` with type declarations |

## Bursts

Every option has a default, and every default can be changed.

```ts
confetti({
  count: 200,
  origin: button,              // an element, a pointer event, or { x, y } as fractions of the stage
  angle: 90,                   // degrees, 90 is straight up
  spread: 75,
  velocity: [450, 1500],       // any number can be a [min, max] range
  colors: ['gold', 'oklch(70% 0.25 330)', '#fff'],
  shapes: ['rect', 'circle', 'star', 'streamer', '🎉'],
  material: ['paper', 'foil'], // 'paper' | 'foil' | 'holo' | 'glitter'
  flutter: 0.75,               // how hard the air pushes on each face (0 = plain ballistic fall)
  turbulence: 45,              // gusts and eddies, in px/s (0 = still air)
  turbulenceScale: 1,          // how wide the gusts are
  turbulenceSpeed: 1,          // how fast the air churns
  bend: [0.1, 0.55],           // how curled the paper is, in radians
  shine: 1,                    // brightness of highlights, glints and reflections
  shadow: 0.55,                // darkness of the shadow under pieces that land
  shadowSize: 1,               // how far the shadow spreads
  depth: 0.3,                  // how far pieces fly toward and away from the viewer
  motionBlur: 0.5,
  landOn: ['floor', card],     // pieces settle on these, rest, then fade
  seed: 42,                    // same seed, same confetti
});
```

`confetti()` returns a handle: `await handle.done`, `handle.stop()` (let what is in the air finish) or `handle.cancel()`.

Presets: `confetti.cannons()`, `.fireworks()`, `.streamers()`, `.stars()`, `.emoji()`, `.rain()`, `.snow()`, `.stream()`, `.pile()`, `.foil()`, `.glitter()`, `.flutter()`, `.gale()`, `.popper()`, `.goldRain()`, `.finale()`. Continuous streams: `confetti.emit({ rate: 60, duration: 3000 })`.

Custom shapes come from `shapeFromPath`, `shapeFromText`, `shapeFromImage` and `shapeFromDraw`.

## Stages

`confetti()` uses one shared stage over the whole page. Make your own to confine confetti to an element:

```ts
import { createConfetti } from 'coriandoli';

const stage = createConfetti({ target: card });          // canvas inside the element, clipped to it
const above = createConfetti({ target: card, layer: 'top' }); // tracks the element from the top layer
stage.burst({ origin: button });
```

Stage options include `renderer` (`'auto'`, `'webgpu'`, `'webgl2'`, `'canvas2d'`), `worker`, `colorSpace`, `maxPixelRatio`, `defaults`, `mode` and `simulation`. A stage can be paused, slowed (`timeScale`), stepped by hand (`step(seconds)`) and destroyed.

## Timelines

A stage created with `mode: 'timeline'` holds a composition instead of playing live. Because every particle's position is a formula of time rather than the result of a simulation, any instant can be drawn directly.

```ts
import { createConfetti, sequence } from 'coriandoli';

const stage = createConfetti({ target: hero, mode: 'timeline' });

sequence(stage, [
  { at: 0, preset: 'cannons', cue: () => pop.play() },
  { at: 400, burst: { count: 200, material: 'foil', vibrate: 30 } },
  { at: 900, preset: 'fireworks', options: { shells: 4 } },
]);

stage.seek(1200);                       // jump anywhere, forwards or backwards
stage.play();
stage.drive(new ScrollTimeline());      // or any function returning progress from 0 to 1

for await (const { time, bitmap } of stage.frames({ fps: 60 })) {
  // exact frames with transparency, for VideoEncoder or a PNG sequence
}
const video = await stage.record();     // or a real-time recording as a Blob
```

`sequence()` and `cue()` also work on live stages, where they follow the stage's clock through pauses and slow motion.

## Simulation

Add `simulate: true` and pieces are integrated step by step instead: they collide with the floor, the walls, your elements and each other. Moving the pointer leaves a wake in the air that carries pieces along, and each burst blows the air outward.

```ts
const stage = createConfetti({
  simulation: { walls: true, colliders: [...document.querySelectorAll('.card')] },
});
stage.burst({ simulate: true, count: 800, lifetime: 12000 });
```

Simulated `'streamer'` shapes become ropes: chains of paper that cannot stretch but fold freely, so they unroll behind their leading end, drape over the tops of your colliders and pile on the floor. `confetti.streamers()` uses them on live stages.

On WebGPU the simulation of flat pieces runs in a compute pass; on WebGL2 and Canvas 2D the same algorithm runs on the CPU. Streamers are always integrated on the CPU (there are only ever a few dozen). Simulated pieces have no depth, and the simulation is not available on timeline stages.

## How the motion works

In the default (analytic) mode nothing is integrated: every position is a closed-form function of time, which is what makes bursts seekable and reproducible. Flutter keeps that property. A plate falling through air is resisted far more face-on than edge-on, so near terminal velocity it is pushed along its own normal by `(a·n) n`. The normal of a steadily tumbling piece is `n(t) = P + C cos ωt + S sin ωt`, so that push has an exact integral, and the glide is added to the path with no stepping. Turbulence is a divergence-free sum of travelling waves, also a pure function of place and time.

In the simulation the same model is integrated properly: drag is measured against the moving air and split into a part along the face normal and a part in every direction, so pieces stall, slide and are swept by wakes. The split is chosen so the average fall speed of a cloud does not change with `flutter`.

Timelines therefore get the closed-form version; live simulated pieces get the full one.

## Light and live tuning

The light comes from up and to the left. Move it with the stage option `light`, an angle in degrees (90 is straight above, 0 from the right); highlights, foil reflections and paper shading all follow.

`stage.set()` changes the lighting and the simulation on a running stage, including what is already in the air:

```ts
stage.set({
  light: 45,
  hdrHeadroom: 4,
  simulation: { pointer: { radius: 140, strength: 2 }, blast: 1.5, friction: 0.8, restitution: 0.4 },
});
```

## HDR

On an HDR display with WebGPU, the canvas is configured for extended tone mapping and highlights on foil, holo and glitter are drawn up to three times brighter than white. `stage.hdr` tells you whether it is active; pass `hdr: false` to turn it off, or `hdrHeadroom` to change how bright. On WebGL2 and Canvas 2D highlights clip at white.

## Without a build step, and in React

```html
<script type="module">import 'coriandoli/auto';</script>

<button data-confetti>Like</button>
<button data-confetti="fireworks" data-confetti-options='{"shells": 3}'>Launch</button>

<button id="buy">Buy</button>
<confetti-burst for="buy" preset="cannons" colors="gold, white"></confetti-burst>
```

```tsx
import { useConfetti } from 'coriandoli/react';

function Card() {
  const { ref, fire } = useConfetti<HTMLDivElement>();
  return (
    <div ref={ref}>
      <button onClick={(event) => fire({ origin: event.currentTarget })}>Ship it</button>
    </div>
  );
}
```

## Accessibility

When the visitor prefers reduced motion, bursts are thinned and slowed by default. Set `reducedMotion: 'skip'` to fire nothing, or `'ignore'` to opt out. The canvas is hidden from assistive technology and never intercepts pointer events.

## What has been tested

`npm run test:browsers` runs 14 tests in each of Chromium, WebKit and Firefox (Playwright's builds, on macOS):

| | Chromium | WebKit | Firefox |
| --- | --- | --- | --- |
| WebGPU | yes | yes | not available in this build |
| WebGL2 | yes | yes | yes |
| Canvas 2D | yes | yes | yes |
| Worker rendering | yes | yes, pixels checked by hand | yes |

They cover renderer parity (the same seeded burst compared between renderers), materials, seeking, cues, frame export, reduced motion, recovery from a lost graphics context, the simulation, rope streamers and shadows on every renderer, live playback, the HTML wrappers and inline stages.

Known limits:

- **Safari and workers.** Playwright's WebKit build leaves a worker-drawn canvas blank in screenshots, so that one pixel check is skipped there. In Safari 27 itself, worker rendering was checked by eye with `test/browser/safari.html` and works on all three renderers. Older Safari versions have not been checked; pass `worker: false` if you see a blank canvas.
- **Canvas 2D materials** are approximations of the shader versions; paper matches closely. Canvas 2D has no paper curl, and its shadows are flat ellipses rather than soft ones.
- **HDR** was confirmed to switch on in Chromium on an HDR display (`stage.hdr === true`), but how bright the highlights look has only been judged by eye, and it has not been tried in Safari.
- **The reflections on foil** are of a built-in studio (a bright ceiling, a key light and a strip light), not of your page.
- **Shadows** fall on the surface a piece lands on. Simulated pieces in the air only cast one onto the floor, not onto colliders below them.
- **Streamers** treat colliders as ledges: they land on top and drape over the edges, but pass in front of a box they are thrown up past.
- **Bundle size.** The worker is inlined, which roughly doubles the bundle to about 63 kB gzipped.
- The React hook is type-checked but has no automated test.
