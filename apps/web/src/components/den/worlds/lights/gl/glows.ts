import {
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type Matrix4,
  Mesh,
  type PerspectiveCamera,
  type RawShaderMaterial,
  Scene,
  type Texture,
  Vector2,
  type WebGLRenderer,
} from "three";
import type { Rgb, Vec3 } from "../scene/math";
import { always, mirrored, onTop, program, type Uniforms, upright } from "./program";
import { COMMON, LINEAR_DEPTH } from "./shaders/common";

/** Something that shines by itself: a bulb, a lit window, the exit lamp. */
export interface Glow {
  at: Vec3;
  width: number;
  height: number;
  colour: Rgb;
  power: number;
  /** Faces across the hall instead of along it. */
  sideways: boolean;
  round: boolean;
}

const MAX = 32;

// aAt.w is half the width, below 0 when round. aLight.w is height to width by four, below 0 when
// it faces sideways.
const VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
in vec4 aAt, aLight;
uniform mat4 viewMatrix, projectionMatrix, uMirror;
out vec3 vLight;
out float vMetres;
out vec2 vPart;
flat out float vRound;
void main() {
  vec2 size = abs(aAt.w) * vec2(1., fract(abs(aLight.w)) * 4.);
  vec3 off = aLight.w < 0. ? vec3(0., position.y * size.y, position.x * size.x) : vec3(position.xy * size, 0.);
  vec4 p = viewMatrix * uMirror * vec4(aAt.xyz + off, 1.);
  vMetres = -p.z;
  vPart = position.xy;
  vRound = aAt.w;
  vLight = aLight.rgb;
  gl_Position = projectionMatrix * p;
}`;
const FRAGMENT = `${COMMON}${LINEAR_DEPTH}
in vec3 vLight;
in float vMetres;
in vec2 vPart;
flat in float vRound;
uniform vec2 uSize;
out vec4 outGlow;
void main() {
  vec2 edge = smoothstep(vec2(1.), vec2(.82), abs(vPart));
  float shape = vRound < 0. ? smoothstep(1., .55, length(vPart)) : edge.x * edge.y;
  float inFront = smoothstep(-.35, .25, metresAt(gl_FragCoord.xy / uSize) - vMetres + .3);
  outGlow = vec4(vLight * shape * inFront, 0.);
}`;

export class Glows {
  readonly glows: Glow[] = [];
  private readonly geometry = new InstancedBufferGeometry();
  private readonly at = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly light = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly scene = new Scene();
  private readonly mesh: Mesh;
  private readonly inHall: RawShaderMaterial;
  private readonly inReflection: RawShaderMaterial;

  constructor(shared: Uniforms) {
    const corners = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
    this.geometry.setAttribute("position", new Float32BufferAttribute(corners, 3));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.geometry.setAttribute("aAt", this.at.setUsage(DynamicDrawUsage));
    this.geometry.setAttribute("aLight", this.light.setUsage(DynamicDrawUsage));
    const material = (mirror: Matrix4) => {
      const own = {
        uDepth: { value: null },
        uSize: { value: new Vector2() },
        uMirror: { value: mirror },
      };
      return program(VERTEX, FRAGMENT, { ...shared, ...own }, onTop());
    };
    this.inHall = material(upright());
    this.inReflection = material(mirrored());
    this.mesh = always(new Mesh(this.geometry, this.inHall));
    this.scene.add(this.mesh);
  }

  get programs() {
    return [this.inHall, this.inReflection];
  }

  add(glow: Partial<Glow> & Pick<Glow, "at" | "width" | "colour">): Glow {
    const made = { height: glow.width, power: 0, sideways: false, round: false, ...glow };
    this.glows.push(made);
    return made;
  }

  remove(glow: Glow): void {
    const index = this.glows.indexOf(glow);
    if (index >= 0) this.glows.splice(index, 1);
  }

  /** Draws them over the picture that is bound now: the hall, or its reflection. */
  draw(
    gl: WebGLRenderer,
    camera: PerspectiveCamera,
    into: "hall" | "reflection",
    picture: { depth: Texture | null; width: number; height: number },
  ): void {
    let n = 0;
    for (const glow of this.glows) {
      if (glow.power <= 0.004 || n === MAX) continue;
      const [r, g, b] = glow.colour;
      const { power } = glow;
      const ratio = Math.min(0.999, glow.height / glow.width / 4);
      this.at.setXYZW(n, ...glow.at, (glow.round ? -glow.width : glow.width) / 2);
      this.light.setXYZW(n, r * power, g * power, b * power, glow.sideways ? -ratio : ratio);
      n++;
    }
    this.geometry.instanceCount = n;
    if (!n) return;
    this.at.needsUpdate = true;
    this.light.needsUpdate = true;
    const material = into === "hall" ? this.inHall : this.inReflection;
    const { uDepth, uSize } = material.uniforms;
    if (uDepth) uDepth.value = picture.depth;
    uSize?.value.set(picture.width, picture.height);
    this.mesh.material = material;
    gl.render(this.scene, camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.inHall.dispose();
    this.inReflection.dispose();
  }
}
