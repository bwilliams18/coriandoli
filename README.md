# coriandoli

A confetti engine for the web.

- **Three renderers**: WebGPU, WebGL2 and Canvas 2D. The best one available is chosen, and they draw the same picture.
- **Paper that behaves like paper**: pieces tumble in 3D with perspective, depth of field and motion blur, in paper, foil, holographic or glitter.
- **Streamers** that unroll and curl, and pieces that **land** on the floor or on your elements.
- **A timeline** you can seek, play backwards, bind to scroll, sync to sound, and export frame by frame.
- **A simulation** (a WebGPU compute pass, with a CPU fallback) where pieces collide, heap up and get pushed around by the pointer.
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
  depth: 0.3,                  // how far pieces fly toward and away from the viewer
  motionBlur: 0.5,
  landOn: ['floor', card],     // pieces settle on these, rest, then fade
  seed: 42,                    // same seed, same confetti
});
```

`confetti()` returns a handle: `await handle.done`, `handle.stop()` (let what is in the air finish) or `handle.cancel()`.

Presets: `confetti.cannons()`, `.fireworks()`, `.streamers()`, `.stars()`, `.emoji()`, `.rain()`, `.snow()`, `.stream()`, `.pile()`. Continuous streams: `confetti.emit({ rate: 60, duration: 3000 })`.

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

Add `simulate: true` and pieces are integrated step by step instead: they collide with the floor, the walls, your elements and each other, and the pointer pushes them around.

```ts
const stage = createConfetti({
  simulation: { walls: true, colliders: [...document.querySelectorAll('.card')] },
});
stage.burst({ simulate: true, count: 800, lifetime: 12000 });
```

On WebGPU the simulation runs in a compute pass; on WebGL2 and Canvas 2D the same algorithm runs on the CPU. Simulated pieces are drawn flat (no depth or streamers), and are not available on timeline stages.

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

`npm run test:browsers` runs 12 tests in each of Chromium, WebKit and Firefox (Playwright's builds, on macOS):

| | Chromium | WebKit | Firefox |
| --- | --- | --- | --- |
| WebGPU | yes | yes | not available in this build |
| WebGL2 | yes | yes | yes |
| Canvas 2D | yes | yes | yes |
| Worker rendering | yes | yes, pixels checked by hand | yes |

They cover renderer parity (the same seeded burst compared between renderers), materials, seeking, cues, frame export, reduced motion, recovery from a lost graphics context, the simulation on every renderer, live playback, the HTML wrappers and inline stages.

Known limits:

- **Safari and workers.** Playwright's WebKit build leaves a worker-drawn canvas blank in screenshots, so that one pixel check is skipped there. In Safari 27 itself, worker rendering was checked by eye with `test/browser/safari.html` and works on all three renderers. Older Safari versions have not been checked; pass `worker: false` if you see a blank canvas.
- **Canvas 2D materials** are approximations of the shader versions; paper matches closely.
- **Bundle size.** The worker is inlined, which roughly doubles the bundle to about 49 kB gzipped.
- The React hook is type-checked but has no automated test.
