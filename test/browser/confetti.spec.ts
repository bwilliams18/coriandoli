import { expect, test, type Page } from '@playwright/test';

// These run the real library in Chromium, WebKit and Firefox. Stages are
// paused and stepped by hand, so every picture is of an exact instant and the
// results do not depend on how fast the machine is.

type Kind = 'webgpu' | 'webgl2' | 'canvas2d';
const KINDS: Kind[] = ['webgpu', 'webgl2', 'canvas2d'];
const COLS = 48;
const ROWS = 36;

declare global {
  interface Window {
    lib: typeof import('../../src/index');
    snap(stage: unknown, cols?: number, rows?: number): Promise<number[]>;
    settle(n?: number): Promise<void>;
    loaded?: boolean;
    stage?: import('../../src/index').ConfettiStage;
  }
}

async function open(page: Page) {
  await page.goto('/test/browser/fixture.html');
  await page.waitForFunction(() => window.loaded === true);
}

/** Draw the same seeded burst with one renderer and read the picture back. */
async function picture(page: Page, kind: Kind, material = 'paper') {
  return page.evaluate(
    async ({ kind, material }) => {
      const stage = window.lib.createConfetti({ renderer: kind, worker: false, maxPixelRatio: 1, colorSpace: 'srgb' });
      const got = await stage.ready;
      if (got !== kind) {
        stage.destroy();
        return { got, grid: null };
      }
      stage.pause();
      stage.burst({
        seed: 7,
        count: 400,
        shapes: ['rect', 'circle', 'star', 'streamer'],
        material: material as 'paper',
        blur: 0,
        reducedMotion: 'ignore',
      });
      await window.settle();
      stage.step(0.8);
      const grid = await window.snap(stage);
      stage.destroy();
      return { got, grid };
    },
    { kind, material },
  );
}

const coverage = (grid: number[]) => grid.reduce((sum, v, i) => (i % 4 === 0 ? sum + v : sum), 0) / (COLS * ROWS);

/** Mean absolute difference per channel between two pictures. */
function difference(a: number[], b: number[]) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}

test('every available renderer draws, and they agree with each other', async ({ page }, info) => {
  await open(page);
  const pictures = new Map<Kind, number[]>();
  for (const kind of KINDS) {
    const { got, grid } = await picture(page, kind);
    info.annotations.push({ type: 'renderer', description: `${kind}: ${grid ? 'ok' : `unavailable (got ${got})`}` });
    if (grid) pictures.set(kind, grid);
  }
  expect(pictures.has('canvas2d')).toBe(true);
  for (const [kind, grid] of pictures) {
    expect(coverage(grid), `${kind} drew something`).toBeGreaterThan(0.01);
  }
  const reference = pictures.get('canvas2d')!;
  for (const [kind, grid] of pictures) {
    if (kind === 'canvas2d') continue;
    const d = difference(grid, reference);
    info.annotations.push({ type: 'parity', description: `${kind} vs canvas2d: ${d.toFixed(5)}` });
    expect(d, `${kind} matches canvas2d`).toBeLessThan(0.012);
  }
  if (pictures.has('webgpu') && pictures.has('webgl2')) {
    // The two GPU tiers run the same shader source, so they should be near identical.
    expect(difference(pictures.get('webgpu')!, pictures.get('webgl2')!)).toBeLessThan(0.004);
  }
});

test('materials render on every renderer', async ({ page }) => {
  await open(page);
  for (const material of ['foil', 'holo', 'glitter']) {
    for (const kind of KINDS) {
      const { grid } = await picture(page, kind, material);
      if (grid) expect(coverage(grid), `${material} on ${kind}`).toBeGreaterThan(0.01);
    }
  }
});

test('a timeline seeks backwards and forwards to identical frames', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const stage = window.lib.createConfetti({ mode: 'timeline', maxPixelRatio: 1 });
    await stage.ready;
    stage.burst({ seed: 3, count: 300, reducedMotion: 'ignore' });
    stage.burst({ seed: 4, count: 100, delay: 600, origin: { x: 0.2, y: 0.5 }, reducedMotion: 'ignore' });
    await window.settle();
    stage.seek(900);
    const a = await window.snap(stage);
    stage.seek(2500);
    const later = await window.snap(stage);
    stage.seek(900);
    const b = await window.snap(stage);
    stage.seek(100);
    const early = await window.snap(stage);
    return { a, b, later, early, duration: stage.duration, worker: stage.worker };
  });
  expect(result.worker).toBe(false);
  expect(result.duration).toBeGreaterThan(2000);
  expect(difference(result.a, result.b)).toBe(0);
  expect(difference(result.a, result.later)).toBeGreaterThan(0.001);
  expect(difference(result.a, result.early)).toBeGreaterThan(0.001);
});

test('timeline cues fire once at their time and re-arm when scrubbed back', async ({ page }) => {
  await open(page);
  const fired = await page.evaluate(async () => {
    const stage = window.lib.createConfetti({ mode: 'timeline' });
    await stage.ready;
    stage.burst({ seed: 1, reducedMotion: 'ignore' });
    let count = 0;
    stage.cue(500, () => count++);
    const log: number[] = [];
    for (const ms of [100, 499, 500, 800, 1200, 200, 700]) {
      stage.seek(ms);
      log.push(count);
    }
    return log;
  });
  expect(fired).toEqual([0, 0, 1, 1, 1, 1, 2]);
});

test('frames() yields exact frames for export', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const stage = window.lib.createConfetti({ mode: 'timeline', maxPixelRatio: 1 });
    stage.burst({ seed: 2, count: 200, lifetime: 1000, reducedMotion: 'ignore' });
    await stage.ready;
    await window.settle();
    const times: number[] = [];
    let painted = 0;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    for await (const frame of stage.frames({ fps: 10, to: 500 })) {
      times.push(Math.round(frame.time));
      canvas.width = frame.bitmap.width;
      canvas.height = frame.bitmap.height;
      ctx.drawImage(frame.bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let any = false;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) { any = true; break; }
      if (any) painted++;
      frame.bitmap.close();
    }
    return { times, painted };
  });
  expect(result.times).toEqual([0, 100, 200, 300, 400, 500]);
  // The first frame is the instant of launch; every later one has confetti in it.
  expect(result.painted).toBeGreaterThanOrEqual(5);
});

test('reduced motion thins the burst, or skips it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const counts = await page.evaluate(async () => {
    const stage = window.lib.createConfetti({ worker: false });
    await stage.ready;
    stage.pause();
    stage.burst({ count: 100 });
    const reduced = stage.particleCount;
    stage.clear();
    stage.burst({ count: 100, reducedMotion: 'skip' });
    const skipped = stage.particleCount;
    stage.burst({ count: 100, reducedMotion: 'ignore' });
    return { reduced, skipped, ignored: stage.particleCount };
  });
  expect(counts).toEqual({ reduced: 40, skipped: 0, ignored: 100 });
});

test('a live burst animates, finishes, and hides its canvas', async ({ page }, info) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const stage = window.lib.createConfetti();
    const kind = await stage.ready;
    let ticks = 0;
    let running = true;
    const count = () => running && (ticks++, requestAnimationFrame(count));
    requestAnimationFrame(count);
    const start = performance.now();
    const handle = stage.burst({ count: 2000, lifetime: [900, 1200], reducedMotion: 'ignore' });
    const shown = stage.canvas.matches(':popover-open') || getComputedStyle(stage.canvas).display !== 'none';
    await handle.done;
    running = false;
    const seconds = (performance.now() - start) / 1000;
    await window.settle(3);
    const hidden = !stage.canvas.matches(':popover-open') && !stage.active;
    return { kind, worker: stage.worker, shown, hidden, seconds, fps: ticks / seconds };
  });
  info.annotations.push({
    type: 'live',
    description: `${result.kind}${result.worker ? ' in a worker' : ''}, page at ${result.fps.toFixed(0)} fps`,
  });
  expect(result.kind).not.toBeNull();
  expect(result.shown).toBe(true);
  expect(result.hidden).toBe(true);
  expect(result.seconds).toBeGreaterThan(0.8);
  expect(result.seconds).toBeLessThan(3);
  expect(result.fps).toBeGreaterThan(20);
});

test('falls back to the next renderer when the graphics context is lost', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const stage = window.lib.createConfetti({ renderer: 'webgl2', worker: false, maxPixelRatio: 1 });
    const before = await stage.ready;
    if (before !== 'webgl2') return { before, after: null, coverage: 0 };
    stage.pause();
    stage.burst({ seed: 1, count: 300, reducedMotion: 'ignore' });
    await window.settle();
    stage.step(0.5);
    const first = stage.canvas;
    // The same canvas hands back the context the stage is drawing with.
    first.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
    for (let i = 0; i < 100 && stage.renderer !== 'canvas2d'; i++) await new Promise((r) => setTimeout(r, 50));
    const after = await stage.ready;
    await window.settle();
    const grid = await window.snap(stage);
    let coverage = 0;
    for (let i = 0; i < grid.length; i += 4) coverage += grid[i]!;
    return { before, after, coverage, swapped: stage.canvas !== first, kept: stage.particleCount };
  });
  test.skip(result.before !== 'webgl2', 'WebGL2 is not available in this browser');
  expect(result.after).toBe('canvas2d');
  expect(result.swapped).toBe(true);
  expect(result.kept).toBe(300);
  expect(result.coverage).toBeGreaterThan(1);
});

test('simulated pieces fall, stay in the stage, and heap up on the floor', async ({ page }, info) => {
  await open(page);
  for (const kind of KINDS) {
    const result = await page.evaluate(async (kind) => {
      const stage = window.lib.createConfetti({
        renderer: kind,
        worker: false,
        maxPixelRatio: 1,
        simulation: { walls: true, pointer: false },
      });
      const got = await stage.ready;
      if (got !== kind) return (stage.destroy(), null);
      stage.pause();
      stage.burst({
        seed: 9,
        count: 1200,
        simulate: true,
        lifetime: 60000,
        origin: { x: 0.5, y: 0.3 },
        spread: 360,
        velocity: [0, 500],
        reducedMotion: 'ignore',
      });
      await window.settle();
      for (let i = 0; i < 80; i++) stage.step(0.1);
      // On the WebGPU tier the compute passes are queued; let them finish.
      await window.settle(3);
      const grid = await window.snap(stage, 8, 6);
      stage.destroy();
      const rows = Array.from({ length: 6 }, (_, y) => {
        let sum = 0;
        for (let x = 0; x < 8; x++) sum += grid[(y * 8 + x) * 4]!;
        return sum / 8;
      });
      return rows;
    }, kind);
    if (!result) continue;
    info.annotations.push({ type: 'sim', description: `${kind}: ${result.map((v) => v.toFixed(3)).join(' ')}` });
    const top = result[0]! + result[1]! + result[2]!;
    expect(top, `${kind}: nothing left in the air`).toBeLessThan(0.01);
    expect(result[5]!, `${kind}: a heap on the floor`).toBeGreaterThan(0.2);
  }
});

test('a worker stage renders off the main thread', async ({ page, browserName }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const supported = 'transferControlToOffscreen' in HTMLCanvasElement.prototype && typeof Worker === 'function';
    const stage = window.lib.createConfetti();
    const kind = await stage.ready;
    window.stage = stage;
    stage.pause();
    stage.burst({ seed: 5, count: 1500, size: [14, 22], reducedMotion: 'ignore' });
    stage.step(0.7);
    return { supported, kind, worker: stage.worker };
  });
  expect(result.kind).not.toBeNull();
  expect(result.worker).toBe(result.supported);
  // Playwright's WebKit build leaves a worker-drawn canvas blank in screenshots.
  // Safari itself draws it (checked by hand with test/browser/safari.html), so
  // the pixel check is skipped there.
  if (browserName === 'webkit') return;
  // The page cannot read a worker's canvas, so look at the real screen.
  await page.waitForTimeout(500);
  const png = await page.screenshot();
  const lit = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! > 150) lit++;
    return lit / (data.length / 4);
  }, png.toString('base64'));
  expect(lit).toBeGreaterThan(0.02);
});

test('data-confetti and <confetti-burst> fire without any script', async ({ page }) => {
  await open(page);
  const count = () => page.evaluate(() => window.lib.confetti.stage().particleCount);
  await page.evaluate(() => window.lib.confetti.stage().pause());
  await page.click('#plain');
  expect(await count()).toBeGreaterThan(0);
  await page.evaluate(() => window.lib.confetti.clear());
  await page.click('#stars');
  expect(await count()).toBeGreaterThan(0);
  await page.evaluate(() => window.lib.confetti.clear());
  await page.click('#trigger');
  const n = await count();
  expect([33, 13]).toContain(n); // 13 if this browser profile prefers reduced motion
});

test('an inline stage stays inside its element', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const box = document.getElementById('box')!;
    const stage = window.lib.createConfetti({ target: box, worker: false });
    await stage.ready;
    stage.pause();
    stage.burst({ reducedMotion: 'ignore' });
    await window.settle();
    const r = stage.canvas.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    return {
      parent: stage.canvas.parentElement === box,
      same: r.left === b.left && r.top === b.top && r.width === b.width && r.height === b.height,
      position: getComputedStyle(box).position,
    };
  });
  expect(result).toEqual({ parent: true, same: true, position: 'absolute' });
});

test('simulated streamers fly, then come down and lie on the floor', async ({ page }, info) => {
  await open(page);
  for (const kind of KINDS) {
    const result = await page.evaluate(async (kind) => {
      const stage = window.lib.createConfetti({
        renderer: kind,
        worker: false,
        maxPixelRatio: 1,
        simulation: { walls: true, pointer: false },
      });
      const got = await stage.ready;
      if (got !== kind) return (stage.destroy(), null);
      stage.pause();
      stage.burst({
        seed: 5,
        count: 40,
        shapes: ['streamer'],
        simulate: true,
        lifetime: 60000,
        origin: { x: 0.5, y: 0.95 },
        spread: 70,
        velocity: [1400, 2400],
        velocityScale: 1,
        scale: 2,
        reducedMotion: 'ignore',
      });
      await window.settle();
      const rows = (grid: number[]) =>
        Array.from({ length: 6 }, (_, y) => {
          let sum = 0;
          for (let x = 0; x < 8; x++) sum += grid[(y * 8 + x) * 4]!;
          return sum / 8;
        });
      for (let i = 0; i < 8; i++) stage.step(0.1);
      const flying = rows(await window.snap(stage, 8, 6));
      for (let i = 0; i < 140; i++) stage.step(0.1);
      const landed = rows(await window.snap(stage, 8, 6));
      stage.destroy();
      return { flying, landed };
    }, kind);
    if (!result) continue;
    const show = (rows: number[]) => rows.map((v) => v.toFixed(4)).join(' ');
    info.annotations.push({ type: 'ropes', description: `${kind}: flying ${show(result.flying)} | landed ${show(result.landed)}` });
    const aloft = result.flying.slice(0, 5).reduce((a, b) => a + b, 0);
    expect(aloft, `${kind}: streamers in the air`).toBeGreaterThan(0.004);
    expect(result.landed.slice(0, 4).reduce((a, b) => a + b, 0), `${kind}: nothing left in the air`).toBeLessThan(0.0005);
    expect(result.landed[5]!, `${kind}: streamers on the floor`).toBeGreaterThan(0.001);
  }
});

test('landing pieces cast a shadow on every renderer', async ({ page }, info) => {
  await open(page);
  for (const kind of KINDS) {
    const result = await page.evaluate(async (kind) => {
      const ink = async (shadow: number) => {
        const stage = window.lib.createConfetti({ renderer: kind, worker: false, maxPixelRatio: 1, colorSpace: 'srgb' });
        const got = await stage.ready;
        if (got !== kind) return (stage.destroy(), null);
        stage.pause();
        stage.burst({
          seed: 12,
          count: 30,
          size: [14, 20],
          landOn: ['floor'],
          origin: { x: 0.5, y: 0.8 },
          spread: 150,
          velocity: [300, 1100],
          velocityScale: 1,
          rest: 20000,
          lifetime: 30000,
          shadow,
          blur: 0,
          reducedMotion: 'ignore',
        });
        await window.settle();
        stage.step(6);
        const grid = await window.snap(stage, 8, 6);
        stage.destroy();
        return grid.reduce((sum, v, i) => (i % 4 === 0 ? sum + v : sum), 0);
      };
      const without = await ink(0);
      const withShadow = await ink(1);
      return without === null || withShadow === null ? null : { without, withShadow };
    }, kind);
    if (!result) continue;
    info.annotations.push({ type: 'shadow', description: `${kind}: ${result.without.toFixed(4)} → ${result.withShadow.toFixed(4)}` });
    expect(result.without, `${kind}: pieces on the floor`).toBeGreaterThan(0.01);
    expect(result.withShadow, `${kind}: shadows add ink`).toBeGreaterThan(result.without * 1.03);
  }
});
