import type { Look } from "./look";
import type { Vec3 } from "./math";
import * as shaders from "./shaders";
import { NODES, type Space } from "./space";

/** How many strings can swing at once, and how many can be drawn. */
export const MOVING = 48;
export const STRINGS = 260;
export const STRING_FLOATS = 28;
export const BEADS = 200;
export const BEAD_FLOATS = 8;
export const WIRE_PIECES = 9000;
export const WIRE_FLOATS = 8;

/** Everything one picture needs, filled by `compose.ts`. */
export interface Picture {
  look: Look;
  strings: Float32Array;
  stringCount: number;
  beads: Float32Array;
  beadCount: number;
  wires: Float32Array;
  wireCount: number;
  wireWidth: number;
  lights: Float32Array;
  lightColors: Float32Array;
  lightCount: number;
  clearings: Float32Array;
  clearingAmounts: Float32Array;
  tagTurn: [number, number];
  /** How much light there is in all, and what the opening adds to it. */
  lit: number;
  calm: number;
  veil: number;
  flare: number;
  edge: number;
  glint: number;
  lamp: Vec3;
  rim: Vec3;
  sun: Vec3;
  pool: [number, number];
}

/** How far a fully slack string hangs, in pixels, on a wide screen. */
export const SAG = 34;

interface Program {
  program: WebGLProgram;
  uniform: (name: string) => WebGLUniformLocation | null;
}
interface Instances {
  layout: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
}

export class Renderer {
  /** Set by the stage: the picture has to be drawn again after the context came back. */
  onRestored: () => void = () => {};
  private strings!: Program;
  private wires!: Program;
  private beads!: Program;
  private ground!: Program;
  private stringInstances!: Instances;
  private wireInstances!: Instances;
  private beadInstances!: Instances;
  private noInstances!: WebGLVertexArrayObject;
  private shapes!: WebGLTexture;

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly canvas: HTMLCanvasElement,
    private readonly space: Space,
  ) {
    this.build();
    canvas.addEventListener("webglcontextlost", this.lost);
    canvas.addEventListener("webglcontextrestored", this.restored);
  }

  /** Null where the browser has no WebGL 2 (or no context left): the words work without it. */
  static create(canvas: HTMLCanvasElement, space: Space): Renderer | null {
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
    });
    if (!gl) return null;
    return new Renderer(gl, canvas, space);
  }

  private lost = (event: Event) => event.preventDefault();
  private restored = () => {
    this.build();
    this.onRestored();
  };

  destroy(): void {
    this.canvas.removeEventListener("webglcontextlost", this.lost);
    this.canvas.removeEventListener("webglcontextrestored", this.restored);
    // Browsers keep only a few contexts: give this one back now, not when it is collected.
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private compile(vertex: string, fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram();
    const parts = [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const;
    const logs = parts.map(([type, source]) => {
      const shader = gl.createShader(type) as WebGLShader;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(logs.map((shader) => gl.getShaderInfoLog(shader)).join("\n"));
    for (const shader of logs) gl.deleteShader(shader);
    const known = new Map<string, WebGLUniformLocation | null>();
    const uniform = (name: string) => {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(program, name));
      return known.get(name) ?? null;
    };
    return { program, uniform };
  }

  private instances(floats: number, count: number): Instances {
    const { gl } = this;
    const layout = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(layout);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, floats * count * 4, gl.DYNAMIC_DRAW);
    for (let i = 0; i < floats / 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, floats * 4, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    return { layout, buffer };
  }

  private build(): void {
    const { gl } = this;
    this.strings = this.compile(shaders.STRING_VERTEX, shaders.STRING_FRAGMENT);
    this.wires = this.compile(shaders.WIRE_VERTEX, shaders.WIRE_FRAGMENT);
    this.beads = this.compile(shaders.BEAD_VERTEX, shaders.BEAD_FRAGMENT);
    this.ground = this.compile(shaders.GROUND_VERTEX, shaders.GROUND_FRAGMENT);
    this.stringInstances = this.instances(STRING_FLOATS, STRINGS);
    this.wireInstances = this.instances(WIRE_FLOATS, WIRE_PIECES);
    this.beadInstances = this.instances(BEAD_FLOATS, BEADS);
    this.noInstances = gl.createVertexArray();
    this.shapes = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shapes);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, NODES, MOVING * shaders.EXPOSURES);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
  }

  resize(): void {
    const { canvas, space } = this;
    canvas.width = Math.max(1, Math.round(space.width * space.pixelRatio));
    canvas.height = Math.max(1, Math.round(space.height * space.pixelRatio));
  }

  /** The shapes one moving string went through during the exposure. */
  setShapes(row: number, shapes: Float32Array): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.shapes);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      row * shaders.EXPOSURES,
      NODES,
      shaders.EXPOSURES,
      gl.RED,
      gl.FLOAT,
      shapes,
    );
  }

  draw(picture: Picture): void {
    const { gl } = this;
    if (gl.isContextLost()) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    this.drawGround(picture);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    // On dark ground strings add light (alpha 0); on paper they lay ink over it.
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.drawStrings(picture);
    if (picture.beadCount) this.drawBeads(picture);
    if (picture.wireCount) this.drawWires(picture);
    gl.bindVertexArray(null);
  }

  /** The width of a pixel's soft edge, in CSS pixels. */
  private get softEdge(): number {
    return 0.62 / this.space.pixelRatio + 0.12;
  }

  private start(program: WebGLProgram): void {
    // biome-ignore lint/correctness/useHookAtTopLevel: a call of WebGL, not a React hook
    this.gl.useProgram(program);
  }
  private upload(instances: Instances, data: Float32Array, floats: number): void {
    const { gl } = this;
    gl.bindVertexArray(instances.layout);
    gl.bindBuffer(gl.ARRAY_BUFFER, instances.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, floats);
  }

  private drawGround({ look, pool, lit }: Picture): void {
    const { gl, space } = this;
    const { program, uniform } = this.ground;
    this.start(program);
    gl.bindVertexArray(this.noInstances);
    gl.uniform3fv(uniform("uGround"), look.ground);
    gl.uniform3fv(uniform("uPool"), look.pool);
    gl.uniform4f(uniform("uPoolAt"), pool[0], pool[1], space.width * 0.62, lit);
    gl.uniform2f(uniform("uView"), space.width, space.height);
    gl.uniform1f(uniform("uPixelRatio"), space.pixelRatio);
    gl.uniform1f(uniform("uGrain"), look.grain);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawStrings(picture: Picture): void {
    const { gl, space } = this;
    const { look, lit, calm, flare } = picture;
    const { program, uniform } = this.strings;
    this.start(program);
    this.upload(
      this.stringInstances,
      picture.strings,
      Math.min(STRINGS, picture.stringCount) * STRING_FLOATS,
    );
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shapes);
    gl.uniform1i(uniform("uShapes"), 0);
    const float = (name: string, value: number) => gl.uniform1f(uniform(name), value);
    const color = (name: string, value: readonly number[]) => gl.uniform3fv(uniform(name), value);
    gl.uniform2f(uniform("uView"), space.width, space.height);
    gl.uniform4f(uniform("uCamera"), space.centerX, space.centerY, space.focal, space.pixelRatio);
    gl.uniform2f(uniform("uHead"), space.headX, space.headY);
    float("uSag", SAG);
    float("uEdge", this.softEdge);
    float("uInk", look.ink);
    float("uFocus", look.focus);
    float("uPixelRatio", space.pixelRatio);
    float("uFar", space.farDepth);
    float("uGlint", picture.glint);
    float("uHalo", look.halo);
    color("uSteel", look.steel);
    // A stopped factory loses its gleam and lies matte.
    const matte = 1 + (look.ink > 0.5 ? -0.3 : 1.1) * (1 - calm) + flare;
    float("uAmbient", look.ambient * matte * picture.veil);
    gl.uniform4f(uniform("uLamp"), ...picture.lamp, look.lamp * lit);
    color("uLampColor", look.lampColor);
    float("uLampNarrow", look.lampNarrow);
    gl.uniform4f(uniform("uRim"), ...picture.rim, look.rim * picture.edge * (1 + 1.4 * flare));
    color("uRimColor", look.rimColor);
    float("uRimNarrow", look.rimNarrow);
    gl.uniform1i(uniform("uLightCount"), picture.lightCount);
    gl.uniform4fv(uniform("uLights"), picture.lights);
    gl.uniform3fv(uniform("uLightColors"), picture.lightColors);
    gl.uniform4fv(uniform("uClearings"), picture.clearings);
    gl.uniform3fv(uniform("uClearingAmounts"), picture.clearingAmounts);
    gl.uniform2fv(uniform("uTagTurn"), picture.tagTurn);
    const shadow = look.shadow * lit;
    gl.uniform4f(uniform("uSun"), ...picture.sun, shadow);
    color("uShadowColor", look.shadowColor);
    if (shadow > 0.004) {
      float("uShadowPass", 1);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, NODES * 2, picture.stringCount);
    }
    float("uShadowPass", 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, NODES * 2, picture.stringCount);
  }

  private drawBeads({ look, beads, beadCount, lamp }: Picture): void {
    const { gl, space } = this;
    const { program, uniform } = this.beads;
    this.start(program);
    this.upload(this.beadInstances, beads, beadCount * BEAD_FLOATS);
    gl.uniform2f(uniform("uView"), space.width, space.height);
    gl.uniform2f(uniform("uLamp"), lamp[0] / space.focal, lamp[1] / space.focal);
    gl.uniform1f(uniform("uInk"), look.ink);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, beadCount);
  }

  private drawWires({ look, wires, wireCount, wireWidth }: Picture): void {
    const { gl, space } = this;
    const { program, uniform } = this.wires;
    this.start(program);
    this.upload(this.wireInstances, wires, wireCount * WIRE_FLOATS);
    gl.blendEquation(look.ink ? gl.MIN : gl.MAX);
    gl.uniform2f(uniform("uView"), space.width, space.height);
    gl.uniform1f(uniform("uHalf"), wireWidth / 2);
    gl.uniform1f(uniform("uEdge"), this.softEdge);
    gl.uniform1f(uniform("uInk"), look.ink);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, wireCount);
  }
}
