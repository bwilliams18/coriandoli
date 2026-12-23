import { RIBBON_SEGMENTS, STATE_STRIDE, STRIDE } from '../particles';
import { GLSL } from '../shaders/core';
import { ROPE_VERTEX } from '../sim/rope';
import type { Burst, Frame, Renderer, RendererInit } from './renderer';

interface Program {
  program: WebGLProgram;
  u0: WebGLUniformLocation | null;
  u1: WebGLUniformLocation | null;
  u2: WebGLUniformLocation | null;
}

interface BurstGL {
  buffer: WebGLBuffer;
  quads: WebGLVertexArrayObject;
  ribbons: WebGLVertexArrayObject | null;
}

/**
 * The WebGL2 renderer, for browsers without WebGPU. It runs the same shader
 * source (translated to GLSL), so it draws the same picture; only the
 * stateful simulation differs, running on the CPU instead of in a compute pass.
 */
export function createWebGL2Renderer(init: RendererInit): Renderer | null {
  const { canvas, colorSpace } = init;
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  }) as WebGL2RenderingContext | null;
  if (!gl) return null;
  if (colorSpace === 'display-p3') {
    try {
      gl.drawingBufferColorSpace = 'display-p3';
      gl.unpackColorSpace = 'display-p3';
    } catch {
      /* stays sRGB */
    }
  }

  function compile(vertex: string, fragment: string): Program | null {
    const program = gl!.createProgram()!;
    for (const [type, source] of [
      [gl!.VERTEX_SHADER, vertex],
      [gl!.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl!.createShader(type)!;
      gl!.shaderSource(shader, source);
      gl!.compileShader(shader);
      gl!.attachShader(program, shader);
      if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS) && !gl!.isContextLost()) {
        console.warn('[coriandoli] WebGL2 shader failed to compile.', gl!.getShaderInfoLog(shader));
        return null;
      }
    }
    gl!.linkProgram(program);
    if (!gl!.getProgramParameter(program, gl!.LINK_STATUS) && !gl!.isContextLost()) {
      console.warn('[coriandoli] WebGL2 program failed to link.', gl!.getProgramInfoLog(program));
      return null;
    }
    return { program, u0: gl!.getUniformLocation(program, 'u0'), u1: gl!.getUniformLocation(program, 'u1'), u2: gl!.getUniformLocation(program, 'u2') };
  }

  const quads = compile(GLSL.quadVertex, GLSL.quadFragment);
  const ribbons = compile(GLSL.ribbonVertex, GLSL.ribbonFragment);
  const simQuads = compile(GLSL.simVertex, GLSL.quadFragment);
  const shadows = compile(GLSL.shadowVertex, GLSL.shadowFragment);
  const simShadows = compile(GLSL.simShadowVertex, GLSL.shadowFragment);
  const ropes = compile(GLSL.ropeVertex, GLSL.ribbonFragment);
  if (!quads || !ribbons || !simQuads || !shadows || !simShadows || !ropes) return null;

  const onLost = (event: Event) => {
    event.preventDefault();
    init.onLost();
  };
  canvas.addEventListener('webglcontextlost', onLost);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  const texture = gl.createTexture();
  let atlasVersion = -1;
  let cols = 1;
  const live = new Set<Burst>();
  let sim: { capacity: number; params: WebGLBuffer; state: WebGLBuffer; vao: WebGLVertexArrayObject } | null = null;
  let rope: { buffer: WebGLBuffer; vao: WebGLVertexArrayObject } | null = null;

  function useAtlas() {
    const atlas = init.atlas();
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, texture);
    if (atlas.version === atlasVersion) return;
    gl!.pixelStorei(gl!.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, atlas.image);
    gl!.generateMipmap(gl!.TEXTURE_2D);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR_MIPMAP_LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    atlasVersion = atlas.version;
    cols = atlas.cols;
  }

  /** Point `count` vec4 instance attributes, starting at `first`, at the bound buffer. */
  function attributes(count: number, first: number, stride: number, offset: number) {
    for (let i = 0; i < count; i++) {
      gl!.enableVertexAttribArray(first + i);
      gl!.vertexAttribPointer(first + i, 4, gl!.FLOAT, false, stride, offset + i * 16);
      gl!.vertexAttribDivisor(first + i, 1);
    }
  }

  function vao(buffer: WebGLBuffer, firstInstance: number): WebGLVertexArrayObject {
    const array = gl!.createVertexArray()!;
    gl!.bindVertexArray(array);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer);
    // WebGL2 has no base instance, so streamers get their own offset view of the buffer.
    attributes(STRIDE / 4, 0, STRIDE * 4, firstInstance * STRIDE * 4);
    return array;
  }

  function prepare(burst: Burst): BurstGL {
    let g = burst.gpu as BurstGL | undefined;
    if (!g) {
      const buffer = gl!.createBuffer()!;
      gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer);
      gl!.bufferData(gl!.ARRAY_BUFFER, burst.data, gl!.STATIC_DRAW);
      burst.gpu = g = {
        buffer,
        quads: vao(buffer, 0),
        ribbons: burst.count > burst.quads ? vao(buffer, burst.quads) : null,
      };
      live.add(burst);
    }
    return g;
  }

  function release(burst: Burst) {
    const g = burst.gpu as BurstGL | undefined;
    if (!g) return;
    gl!.deleteBuffer(g.buffer);
    gl!.deleteVertexArray(g.quads);
    gl!.deleteVertexArray(g.ribbons);
    burst.gpu = undefined;
    live.delete(burst);
  }

  function use(p: Program, frame: Frame, time: number, cutoff: number, floorY = 1e9) {
    gl!.useProgram(p.program);
    gl!.uniform4f(p.u0, frame.width, frame.height, time, cutoff);
    gl!.uniform4f(p.u1, cols, 1, 1, floorY);
    gl!.uniform4f(p.u2, frame.light[0]!, frame.light[1]!, frame.light[2]!, 0);
  }

  function destroySim() {
    if (!sim) return;
    gl!.deleteBuffer(sim.params);
    gl!.deleteBuffer(sim.state);
    gl!.deleteVertexArray(sim.vao);
    sim = null;
  }

  function destroyRope() {
    if (!rope) return;
    gl!.deleteBuffer(rope.buffer);
    gl!.deleteVertexArray(rope.vao);
    rope = null;
  }

  return {
    kind: 'webgl2',
    maxSize: Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, 8192),
    simulates: false,
    hdr: false,
    render(frame: Frame) {
      if (gl.isContextLost()) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pool = frame.sim;
      const pieces = pool && frame.clock < pool.pieceEnd ? pool : null;
      if (!pieces) destroySim();
      if (!pool?.meshVertices) destroyRope();
      if (!frame.bursts.length && !pool) return;
      useAtlas();
      const floorY = pool?.env.floor ? frame.height : 1e9;

      if (pieces) {
        if (sim && sim.capacity !== pieces.capacity) destroySim();
        if (!sim) {
          const params = gl.createBuffer()!;
          const state = gl.createBuffer()!;
          const array = gl.createVertexArray()!;
          gl.bindVertexArray(array);
          gl.bindBuffer(gl.ARRAY_BUFFER, params);
          gl.bufferData(gl.ARRAY_BUFFER, pieces.params, gl.DYNAMIC_DRAW);
          attributes(STRIDE / 4, 0, STRIDE * 4, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, state);
          attributes(STATE_STRIDE / 4, STRIDE / 4, STATE_STRIDE * 4, 0);
          sim = { capacity: pieces.capacity, params, state, vao: array };
        } else {
          gl.bindBuffer(gl.ARRAY_BUFFER, sim.params);
          for (const [first, count] of pieces.writes) {
            gl.bufferSubData(gl.ARRAY_BUFFER, first * STRIDE * 4, pieces.params, first * STRIDE, count * STRIDE);
          }
        }
        pieces.writes.length = 0;
        // State is integrated on the CPU on this tier, so it is re-uploaded every frame.
        gl.bindBuffer(gl.ARRAY_BUFFER, sim.state);
        gl.bufferData(gl.ARRAY_BUFFER, pieces.state, gl.DYNAMIC_DRAW);
      }

      // Shadows lie on the page, so they go down before anything that casts them.
      for (const burst of frame.bursts) {
        if (!burst.count || !burst.shadows || !burst.quads) continue;
        use(shadows, frame, frame.clock - burst.start, burst.cutoff);
        gl.bindVertexArray(prepare(burst).quads);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, burst.quads);
      }
      if (pieces && sim && pieces.shadows) {
        use(simShadows, frame, frame.clock, 0, floorY);
        gl.bindVertexArray(sim.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, pieces.capacity);
      }

      for (const burst of frame.bursts) {
        if (!burst.count) continue;
        const g = prepare(burst);
        const time = frame.clock - burst.start;
        if (burst.quads) {
          use(quads, frame, time, burst.cutoff);
          gl.bindVertexArray(g.quads);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, burst.quads);
        }
        if (g.ribbons) {
          use(ribbons, frame, time, burst.cutoff);
          gl.bindVertexArray(g.ribbons);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (RIBBON_SEGMENTS + 1) * 2, burst.count - burst.quads);
        }
      }

      if (pieces && sim) {
        use(simQuads, frame, frame.clock, 0, floorY);
        gl.bindVertexArray(sim.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, pieces.capacity);
      }

      if (pool?.meshVertices) {
        if (!rope) {
          const buffer = gl.createBuffer()!;
          const array = gl.createVertexArray()!;
          gl.bindVertexArray(array);
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          for (let i = 0; i < ROPE_VERTEX / 4; i++) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i, 4, gl.FLOAT, false, ROPE_VERTEX * 4, i * 16);
          }
          rope = { buffer, vao: array };
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, rope.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, pool.mesh, gl.DYNAMIC_DRAW, 0, pool.meshVertices * ROPE_VERTEX);
        use(ropes, frame, frame.clock, 0);
        gl.bindVertexArray(rope.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, pool.meshVertices);
      }
      gl.bindVertexArray(null);
    },
    release,
    destroy() {
      canvas.removeEventListener('webglcontextlost', onLost);
      for (const burst of [...live]) release(burst);
      destroySim();
      destroyRope();
      gl.deleteTexture(texture);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
