import { RIBBON_SEGMENTS, STATE_STRIDE, STRIDE } from '../particles';
import { WGSL } from '../shaders/core';
import { CELL, MIP_LEVELS } from '../shapes';
import { SIM_BOXES_AT, SIM_PUFFS_AT, SIM_UNIFORM_SIZE, SIM_WGSL } from '../sim/gpu';
import { CELL_CAPACITY, MAX_CELLS, MAX_PUFFS, PUFF_STRIDE, SIM_DT, gridFor, type SimPool } from '../sim/pool';
import { ROPE_VERTEX } from '../sim/rope';
import type { ColorSpace } from '../types';
import type { Burst, Frame, Renderer, RendererInit } from './renderer';

/** The render pipelines, which depend on the canvas format (SDR or HDR). */
interface Pipes {
  quads: GPURenderPipeline;
  ribbons: GPURenderPipeline;
  simQuads: GPURenderPipeline;
  shadows: GPURenderPipeline;
  simShadows: GPURenderPipeline;
  ropes: GPURenderPipeline;
}

interface Shared {
  device: GPUDevice;
  format: GPUTextureFormat;
  layout: GPUBindGroupLayout;
  pipes: (format: GPUTextureFormat) => Promise<Pipes>;
  simLayout: GPUBindGroupLayout;
  bin: GPUComputePipeline;
  integrate: GPUComputePipeline;
  sampler: GPUSampler;
  atlases: Map<ColorSpace, { texture: GPUTexture; view: GPUTextureView; version: number; cols: number }>;
  lost: Set<() => void>;
}

interface BurstGPU {
  vertices: GPUBuffer;
  uniforms: GPUBuffer;
  bindGroup: GPUBindGroup | null;
  atlasView: GPUTextureView | null;
}

interface SimGPU {
  capacity: number;
  params: GPUBuffer;
  state: [GPUBuffer, GPUBuffer];
  counts: GPUBuffer;
  cells: GPUBuffer;
  uniforms: GPUBuffer;
  /** [read A write B, read B write A] */
  step: [GPUBindGroup, GPUBindGroup];
  current: 0 | 1;
}

const UNIFORM_SIZE = 48;
/** How far above white highlights may go on an HDR canvas. */
let shared: Promise<Shared | null> | null = null;

async function init(): Promise<Shared | null> {
  const gpu = typeof navigator !== 'undefined' ? navigator.gpu : undefined;
  if (!gpu) return null;
  const adapter = await gpu.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const format = gpu.getPreferredCanvasFormat();

  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    ],
  });
  const module = device.createShaderModule({ code: WGSL });
  const blend: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
  const attributes = (count: number, first: number) =>
    Array.from({ length: count }, (_, i) => ({
      shaderLocation: first + i,
      offset: i * 16,
      format: 'float32x4' as const,
    }));
  const params: GPUVertexBufferLayout = {
    arrayStride: STRIDE * 4,
    stepMode: 'instance',
    attributes: attributes(STRIDE / 4, 0),
  };
  const state: GPUVertexBufferLayout = {
    arrayStride: STATE_STRIDE * 4,
    stepMode: 'instance',
    attributes: attributes(STATE_STRIDE / 4, STRIDE / 4),
  };
  const rope: GPUVertexBufferLayout = {
    arrayStride: ROPE_VERTEX * 4,
    stepMode: 'vertex',
    attributes: attributes(ROPE_VERTEX / 4, 0),
  };
  const render = (format: GPUTextureFormat, vertex: string, fragment: string, buffers: GPUVertexBufferLayout[]) =>
    device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: vertex, buffers },
      fragment: { module, entryPoint: fragment, targets: [{ format, blend: { color: blend, alpha: blend } }] },
      primitive: { topology: 'triangle-strip' },
    });

  const storage = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
    binding,
    visibility: GPUShaderStage.COMPUTE,
    buffer: { type },
  });
  const simLayout = device.createBindGroupLayout({
    entries: [
      storage(0, 'uniform'),
      storage(1, 'read-only-storage'),
      storage(2, 'read-only-storage'),
      storage(3, 'storage'),
      storage(4, 'storage'),
      storage(5, 'storage'),
    ],
  });
  const simModule = device.createShaderModule({ code: SIM_WGSL });
  const compute = (entryPoint: string) =>
    device.createComputePipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [simLayout] }),
      compute: { module: simModule, entryPoint },
    });

  const sets = new Map<GPUTextureFormat, Promise<Pipes>>();
  const pipes = (target: GPUTextureFormat) => {
    let set = sets.get(target);
    if (!set) {
      set = Promise.all([
        render(target, 'vsQuad', 'fsQuad', [params]),
        render(target, 'vsRibbon', 'fsRibbon', [params]),
        render(target, 'vsSim', 'fsQuad', [params, state]),
        render(target, 'vsShadow', 'fsShadow', [params]),
        render(target, 'vsSimShadow', 'fsShadow', [params, state]),
        render(target, 'vsRope', 'fsRibbon', [rope]),
      ]).then(([quads, ribbons, simQuads, shadows, simShadows, ropes]) => ({
        quads,
        ribbons,
        simQuads,
        shadows,
        simShadows,
        ropes,
      }));
      sets.set(target, set);
    }
    return set;
  };
  const [bin, integrate] = await Promise.all([compute('bin'), compute('integrate'), pipes(format)]);
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });

  const result: Shared = {
    device,
    format,
    layout,
    pipes,
    simLayout,
    bin,
    integrate,
    sampler,
    atlases: new Map(),
    lost: new Set(),
  };
  void device.lost.then(() => {
    shared = null;
    for (const notify of [...result.lost]) notify();
  });
  return result;
}

/**
 * The WebGPU renderer: one instanced draw call per burst, with the particle
 * buffer uploaded once and never touched again, and the stateful simulation
 * run as a compute pass. Resolves to null when WebGPU is unavailable.
 */
export async function createWebGPURenderer(options: RendererInit): Promise<Renderer | null> {
  const { canvas, colorSpace } = options;
  let s: Shared | null;
  try {
    s = await (shared ??= init());
  } catch (error) {
    console.warn('[coriandoli] WebGPU unavailable; falling back.', error);
    shared = Promise.resolve(null);
    return null;
  }
  if (!s) return null;
  const { device } = s;
  const gpu = s;

  const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
  if (!context) return null;
  // HDR: a float canvas whose values above 1 are shown brighter than white.
  // Not every browser has it, so ask, then check what was actually granted.
  let hdr = false;
  let format = gpu.format;
  if (options.hdr) {
    try {
      context.configure({
        device,
        format: 'rgba16float',
        alphaMode: 'premultiplied',
        colorSpace,
        toneMapping: { mode: 'extended' },
      } as GPUCanvasConfiguration);
      const granted = (context as unknown as { getConfiguration?: () => { toneMapping?: { mode?: string } } | null })
        .getConfiguration?.();
      hdr = granted?.toneMapping?.mode === 'extended';
    } catch {
      hdr = false;
    }
  }
  if (hdr) format = 'rgba16float';
  else context.configure({ device, format, alphaMode: 'premultiplied', colorSpace });
  const pipes = await gpu.pipes(format);
  gpu.lost.add(options.onLost);

  const uniformData = new Float32Array(UNIFORM_SIZE / 4);
  const simUniformData = new Float32Array(SIM_UNIFORM_SIZE / 4);
  const live = new Set<Burst>();
  let sim: SimGPU | null = null;
  // Uniforms shared by everything drawn on the stage clock (simulated pieces, streamers).
  const stageUniforms = device.createBuffer({ size: UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  let stageBind: GPUBindGroup | null = null;
  let stageView: GPUTextureView | null = null;
  let ropeBuffer: GPUBuffer | null = null;

  /** Upload the shape atlas with a hand-built mip chain (WebGPU has no generateMipmap). */
  function atlasView(): { view: GPUTextureView; cols: number } {
    const atlas = options.atlas();
    let entry = gpu.atlases.get(colorSpace);
    if (entry && entry.version === atlas.version) return entry;
    const size = atlas.cols * CELL;
    if (!entry || entry.cols !== atlas.cols) {
      entry?.texture.destroy();
      const texture = device.createTexture({
        size: [size, size],
        format: 'rgba8unorm',
        mipLevelCount: MIP_LEVELS,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      entry = { texture, view: texture.createView(), version: -1, cols: atlas.cols };
      gpu.atlases.set(colorSpace, entry);
    }
    let source: GPUCopyExternalImageSource = atlas.image;
    for (let level = 0; level < MIP_LEVELS; level++) {
      const edge = size >> level;
      if (level > 0) {
        const half = new OffscreenCanvas(edge, edge);
        const ctx = half.getContext('2d')!;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source as CanvasImageSource, 0, 0, edge, edge);
        source = half;
      }
      device.queue.copyExternalImageToTexture(
        { source },
        { texture: entry.texture, mipLevel: level, premultipliedAlpha: true, colorSpace },
        [edge, edge],
      );
    }
    entry.version = atlas.version;
    return entry;
  }

  const bind = (uniforms: GPUBuffer, view: GPUTextureView) =>
    device.createBindGroup({
      layout: gpu.layout,
      entries: [
        { binding: 0, resource: { buffer: uniforms } },
        { binding: 1, resource: gpu.sampler },
        { binding: 2, resource: view },
      ],
    });

  function writeUniforms(buffer: GPUBuffer, frame: Frame, time: number, cutoff: number, cols: number, floorY = 1e9) {
    uniformData[0] = frame.width;
    uniformData[1] = frame.height;
    uniformData[2] = time;
    uniformData[3] = cutoff;
    uniformData[4] = cols;
    uniformData[5] = 1;
    uniformData[6] = hdr ? Math.max(1, frame.headroom) : 1;
    uniformData[7] = floorY;
    uniformData[8] = frame.light[0]!;
    uniformData[9] = frame.light[1]!;
    uniformData[10] = frame.light[2]!;
    device.queue.writeBuffer(buffer, 0, uniformData);
  }

  function prepare(burst: Burst, view: GPUTextureView): BurstGPU {
    let g = burst.gpu as BurstGPU | undefined;
    if (!g) {
      const vertices = device.createBuffer({
        size: burst.data.byteLength,
        usage: GPUBufferUsage.VERTEX,
        mappedAtCreation: true,
      });
      new Float32Array(vertices.getMappedRange()).set(burst.data);
      vertices.unmap();
      const uniforms = device.createBuffer({
        size: UNIFORM_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      burst.gpu = g = { vertices, uniforms, bindGroup: null, atlasView: null };
      live.add(burst);
    }
    if (g.atlasView !== view) {
      g.atlasView = view;
      g.bindGroup = bind(g.uniforms, view);
    }
    return g;
  }

  function release(burst: Burst) {
    const g = burst.gpu as BurstGPU | undefined;
    if (!g) return;
    g.vertices.destroy();
    g.uniforms.destroy();
    burst.gpu = undefined;
    live.delete(burst);
  }

  function destroySim() {
    if (!sim) return;
    for (const buffer of [sim.params, ...sim.state, sim.counts, sim.cells, sim.uniforms]) {
      buffer.destroy();
    }
    sim = null;
  }

  function prepareSim(pool: SimPool): SimGPU {
    if (sim && sim.capacity !== pool.capacity) destroySim();
    if (!sim) {
      const buffer = (size: number, usage: number) => device.createBuffer({ size, usage });
      const shared3 = GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
      const params = buffer(pool.capacity * STRIDE * 4, shared3);
      const state: [GPUBuffer, GPUBuffer] = [
        buffer(pool.capacity * STATE_STRIDE * 4, shared3),
        buffer(pool.capacity * STATE_STRIDE * 4, shared3),
      ];
      const counts = buffer(MAX_CELLS * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      const cells = buffer(MAX_CELLS * CELL_CAPACITY * 4, GPUBufferUsage.STORAGE);
      const uniforms = buffer(SIM_UNIFORM_SIZE, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      const step = (from: 0 | 1) =>
        device.createBindGroup({
          layout: gpu.simLayout,
          entries: [uniforms, params, state[from], state[1 - from]!, counts, cells].map((b, binding) => ({
            binding,
            resource: { buffer: b },
          })),
        });
      sim = {
        capacity: pool.capacity,
        params,
        state,
        counts,
        cells,
        uniforms,
        step: [step(0), step(1)],
        current: 0,
      };
      pool.writes = [[0, pool.capacity]]; // a fresh GPU copy needs everything
    }
    // New pieces: upload their launch parameters and starting state.
    for (const [first, count] of pool.writes) {
      device.queue.writeBuffer(sim.params, first * STRIDE * 4, pool.params as Float32Array<ArrayBuffer>, first * STRIDE, count * STRIDE);
      for (const state of sim.state) {
        device.queue.writeBuffer(
          state,
          first * STATE_STRIDE * 4,
          pool.state as Float32Array<ArrayBuffer>,
          first * STATE_STRIDE,
          count * STATE_STRIDE,
        );
      }
    }
    pool.writes.length = 0;
    return sim;
  }

  function stepSim(pool: SimPool, g: SimGPU) {
    const env = pool.env;
    const grid = gridFor(pool);
    const u = simUniformData;
    u[0] = env.width;
    u[1] = env.height;
    u[3] = SIM_DT;
    u[4] = env.floor ? 1 : 0;
    u[5] = env.walls ? 1 : 0;
    u[6] = env.restitution;
    u[7] = env.friction;
    u[8] = grid.cell;
    u[9] = grid.cols;
    u[10] = grid.rows;
    u[11] = env.boxCount;
    u[12] = Math.min(env.puffCount, MAX_PUFFS);
    u.set(env.boxes, SIM_BOXES_AT);
    // Each puff is two vec4s: position + air velocity, then birth, radius, blast.
    u.set(env.puffs.subarray(0, MAX_PUFFS * PUFF_STRIDE), SIM_PUFFS_AT);
    const groups = Math.ceil(pool.capacity / 64);
    // One submission per substep: each needs its own time and a cleared grid.
    for (let i = pool.steps; i > 0; i--) {
      u[2] = pool.time - (i - 1) * SIM_DT;
      device.queue.writeBuffer(g.uniforms, 0, u);
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(g.counts);
      const pass = encoder.beginComputePass();
      pass.setBindGroup(0, g.step[g.current]);
      pass.setPipeline(gpu.bin);
      pass.dispatchWorkgroups(groups);
      pass.setPipeline(gpu.integrate);
      pass.dispatchWorkgroups(groups);
      pass.end();
      device.queue.submit([encoder.finish()]);
      g.current = g.current ? 0 : 1;
    }
    pool.steps = 0;
  }

  return {
    kind: 'webgpu',
    maxSize: device.limits.maxTextureDimension2D,
    simulates: true,
    hdr,
    render(frame: Frame) {
      if (!canvas.width || !canvas.height) return;
      let target: GPUTexture;
      try {
        target = context.getCurrentTexture();
      } catch {
        return; // device lost mid-frame; the lost handler takes over
      }
      const pool = frame.sim;
      const pieces = pool && frame.clock < pool.pieceEnd ? pool : null;
      const g = pieces ? prepareSim(pieces) : null;
      if (pieces && g && pieces.steps) stepSim(pieces, g);
      if (pool) pool.steps = 0;
      if (!pieces) destroySim();
      const ropes = pool?.meshVertices ?? 0;

      const atlas = frame.bursts.length || pool ? atlasView() : null;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: target.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
        ],
      });
      if (atlas) {
        if (pool) {
          if (stageView !== atlas.view) {
            stageView = atlas.view;
            stageBind = bind(stageUniforms, atlas.view);
          }
          writeUniforms(stageUniforms, frame, frame.clock, 0, atlas.cols, pool.env.floor ? frame.height : 1e9);
        }
        // Shadows lie on the page, so they go down before anything that casts them.
        for (const burst of frame.bursts) {
          if (!burst.count) continue;
          const b = prepare(burst, atlas.view);
          writeUniforms(b.uniforms, frame, frame.clock - burst.start, burst.cutoff, atlas.cols);
          if (!burst.shadows || !burst.quads) continue;
          pass.setPipeline(pipes.shadows);
          pass.setBindGroup(0, b.bindGroup);
          pass.setVertexBuffer(0, b.vertices);
          pass.draw(4, burst.quads);
        }
        if (g && pieces!.shadows) {
          pass.setPipeline(pipes.simShadows);
          pass.setBindGroup(0, stageBind);
          pass.setVertexBuffer(0, g.params);
          pass.setVertexBuffer(1, g.state[g.current]);
          pass.draw(4, g.capacity);
        }
        for (const burst of frame.bursts) {
          if (!burst.count) continue;
          const b = burst.gpu as BurstGPU;
          pass.setBindGroup(0, b.bindGroup);
          pass.setVertexBuffer(0, b.vertices);
          if (burst.quads) {
            pass.setPipeline(pipes.quads);
            pass.draw(4, burst.quads);
          }
          if (burst.count > burst.quads) {
            pass.setPipeline(pipes.ribbons);
            pass.draw((RIBBON_SEGMENTS + 1) * 2, burst.count - burst.quads, 0, burst.quads);
          }
        }
        if (g) {
          pass.setPipeline(pipes.simQuads);
          pass.setBindGroup(0, stageBind);
          pass.setVertexBuffer(0, g.params);
          pass.setVertexBuffer(1, g.state[g.current]);
          pass.draw(4, g.capacity);
        }
        if (pool && ropes) {
          const bytes = ropes * ROPE_VERTEX * 4;
          if (!ropeBuffer || ropeBuffer.size < bytes) {
            ropeBuffer?.destroy();
            ropeBuffer = device.createBuffer({
              size: pool.mesh.byteLength,
              usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
            });
          }
          device.queue.writeBuffer(ropeBuffer, 0, pool.mesh as Float32Array<ArrayBuffer>, 0, ropes * ROPE_VERTEX);
          pass.setPipeline(pipes.ropes);
          pass.setBindGroup(0, stageBind);
          pass.setVertexBuffer(0, ropeBuffer);
          pass.draw(ropes);
        }
      }
      pass.end();
      device.queue.submit([encoder.finish()]);
    },
    release,
    destroy() {
      for (const burst of [...live]) release(burst);
      destroySim();
      stageUniforms.destroy();
      ropeBuffer?.destroy();
      gpu.lost.delete(options.onLost);
      try {
        context.unconfigure();
      } catch {
        /* already gone */
      }
    },
  };
}
