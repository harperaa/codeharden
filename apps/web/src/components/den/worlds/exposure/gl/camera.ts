import type { Layout } from "../sky/layout";
import { LIGHT_FLOATS, type LightList } from "../sky/lights";
import { TRAIL_FLOATS } from "../sky/trails";
import type { View } from "../sky/view";
import { DEVELOP_FRAGMENT, LAND_FRAGMENT } from "./develop-shader";
import { emulsion, NOISE_SIZE } from "./emulsion";
import { FULL_VIEW_VERTEX } from "./ground-glsl";
import { LIGHT_FRAGMENT, LIGHT_VERTEX } from "./light-shader";
import { createProgram, setNumbers } from "./program";
import { TRAIL_FRAGMENT, TRAIL_VERTEX } from "./trail-shader";

/** Which texture unit holds what. */
const Unit = { noise: 0, ridge: 1, looks: 2, exposures: 3 } as const;
/** Corners per arc ribbon: 64 pieces. */
const RIBBON = 130;

export interface Camera {
  resize(layout: Layout, ratio: number): void;
  setTrails(data: Float32Array, count: number): void;
  /** Collects the light of one picture. `looks` is the table of `LOOK_FLOATS` numbers per slot. */
  expose(view: View, looks: Float32Array, sky: LightList, front: LightList): void;
  /** Develops the last exposure to the screen; below 1, `blend` still shows the one before it. */
  develop(view: View, blend?: number): void;
  destroy(): void;
}

/**
 * The WebGL side. Light is added up in a floating-point picture, exactly as an emulsion collects it,
 * and developed once. Null when this browser has no WebGL 2.
 */
export function createCamera(canvas: HTMLCanvasElement): Camera | null {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  if (!gl.getExtension("EXT_color_buffer_float")) gl.getExtension("EXT_color_buffer_half_float");

  const trail = createProgram(gl, TRAIL_VERTEX, TRAIL_FRAGMENT);
  const light = createProgram(gl, LIGHT_VERTEX, LIGHT_FRAGMENT);
  const land = createProgram(gl, FULL_VIEW_VERTEX, LAND_FRAGMENT);
  const develop = createProgram(gl, FULL_VIEW_VERTEX, DEVELOP_FRAGMENT);
  const trails = createInstances(gl, TRAIL_FLOATS);
  const lights = createInstances(gl, LIGHT_FLOATS);
  const nothing = gl.createVertexArray();

  const noise = createTexture(gl, Unit.noise, gl.LINEAR, gl.REPEAT);
  const size = NOISE_SIZE;
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, emulsion());
  const ridge = createTexture(gl, Unit.ridge, gl.NEAREST, gl.CLAMP_TO_EDGE);
  const looksTexture = createTexture(gl, Unit.looks, gl.NEAREST, gl.CLAMP_TO_EDGE);
  const exposures = [0, 1].map((i) => ({
    texture: createTexture(gl, Unit.exposures + i, gl.NEAREST, gl.CLAMP_TO_EDGE),
    frame: gl.createFramebuffer(),
  }));

  let layout: Layout | null = null;
  let ratio = 1;
  let current = 0;
  let trailCount = 0;
  let slots = 0;

  const use = (program: typeof trail) => {
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram is no React hook
    gl.useProgram(program.handle);
    if (!layout) return;
    gl.uniform2f(program.uniforms.uSize ?? null, layout.width, layout.height);
    gl.uniform2f(program.uniforms.uPole ?? null, layout.poleX, layout.poleY);
    setNumbers(gl, program, { uRatio: ratio, uHutSize: layout.hut, uLine: layout.line });
  };

  const drawLights = (list: LightList) => {
    if (list.count === 0) return;
    lights.fill(list.data, list.count);
    use(light);
    gl.bindVertexArray(lights.array);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.count);
  };

  const uploadLooks = (looks: Float32Array) => {
    const wide = looks.length / 8;
    gl.activeTexture(gl.TEXTURE0 + Unit.looks);
    if (wide === slots) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, wide, 2, gl.RGBA, gl.FLOAT, looks);
      return;
    }
    slots = wide;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, wide, 2, 0, gl.RGBA, gl.FLOAT, looks);
  };

  return {
    resize(next, nextRatio) {
      layout = next;
      ratio = nextRatio;
      canvas.width = Math.max(1, Math.round(layout.width * ratio));
      canvas.height = Math.max(1, Math.round(layout.height * ratio));
      const across = layout.ridge.near.length;
      const heights = new Float32Array(across * 2);
      for (let i = 0; i < across; i++) {
        heights[i * 2] = layout.ridge.near[i] ?? 0;
        heights[i * 2 + 1] = layout.ridge.far[i] ?? 0;
      }
      gl.activeTexture(gl.TEXTURE0 + Unit.ridge);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, across, 1, 0, gl.RG, gl.FLOAT, heights);
      exposures.forEach(({ texture, frame }, i) => {
        const { width, height } = canvas;
        gl.activeTexture(gl.TEXTURE0 + Unit.exposures + i);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
        const target = gl.COLOR_ATTACHMENT0;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, target, gl.TEXTURE_2D, texture, 0);
      });
    },

    setTrails(data, count) {
      trails.fill(data, count);
      trailCount = count;
    },

    expose(view, looks, sky, front) {
      if (!layout) return;
      current = 1 - current;
      gl.bindFramebuffer(gl.FRAMEBUFFER, exposures[current]?.frame ?? null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      uploadLooks(looks);

      use(trail);
      gl.uniform1i(trail.uniforms.uLooks ?? null, Unit.looks);
      gl.uniform1i(trail.uniforms.uNoise ?? null, Unit.noise);
      gl.uniform3fv(trail.uniforms.uColors ?? null, view.colors);
      setNumbers(gl, trail, {
        uNow: view.now,
        uDay: view.dayMinutes,
        uHub: layout.hub,
        uDeep: view.deep,
        uBackground: view.background,
        uRush: view.rush,
        uFine: view.fine,
        uQuietFrom: layout.shape === "sideways" ? layout.skyRight : layout.width * 2,
      });
      gl.bindVertexArray(trails.array);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, RIBBON, trailCount);
      drawLights(sky);

      // The ground covers the sky, and what comes down to you passes in front of the ground.
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      use(land);
      gl.uniform1i(land.uniforms.uRidge ?? null, Unit.ridge);
      gl.bindVertexArray(nothing);
      gl.enable(gl.SCISSOR_TEST);
      const covered = (layout.height - layout.horizon + 80) * ratio;
      gl.scissor(0, 0, canvas.width, Math.round(covered));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.SCISSOR_TEST);
      gl.blendFunc(gl.ONE, gl.ONE);
      drawLights(front);
      gl.disable(gl.BLEND);
    },

    develop(view, blend = 1) {
      if (!layout) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      use(develop);
      gl.uniform1i(develop.uniforms.uExposure ?? null, Unit.exposures + current);
      gl.uniform1i(develop.uniforms.uPrevious ?? null, Unit.exposures + 1 - current);
      gl.uniform1i(develop.uniforms.uNoise ?? null, Unit.noise);
      gl.uniform1i(develop.uniforms.uRidge ?? null, Unit.ridge);
      gl.uniform3fv(develop.uniforms.uAmber ?? null, view.amber);
      setNumbers(gl, develop, {
        uBlend: blend,
        uFar: layout.far,
        uHorizon: layout.horizon,
        uLight: view.light,
        uTown: view.town,
        uWindow: view.window,
        uPrint: view.print,
        uShutter: view.shutter,
        uOpen: view.open,
        uFlash: view.flash,
        uQuiet: view.quiet,
      });
      gl.bindVertexArray(nothing);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },

    destroy() {
      for (const program of [trail, light, land, develop]) gl.deleteProgram(program.handle);
      for (const texture of [noise, ridge, looksTexture]) gl.deleteTexture(texture);
      for (const { texture, frame } of exposures) {
        gl.deleteTexture(texture);
        gl.deleteFramebuffer(frame);
      }
      trails.destroy();
      lights.destroy();
      gl.deleteVertexArray(nothing);
      // A page may only hold a few contexts, and worlds are switched live: give this one back now.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

function createTexture(gl: WebGL2RenderingContext, unit: number, filter: GLenum, wrap: GLenum) {
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return texture;
}

/** A buffer of things drawn many times in one call, each with three vec4 attributes. */
function createInstances(gl: WebGL2RenderingContext, floats: number) {
  const array = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (let i = 0; i < 3; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, floats * 4, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  return {
    array,
    fill(data: Float32Array, count: number) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * floats), gl.DYNAMIC_DRAW);
    },
    destroy() {
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(array);
    },
  };
}
