import {
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  type RawShaderMaterial,
  type Texture,
} from "three";
import type { Rgb, Vec3 } from "../scene/math";
import { always, onTop, program, type Uniforms } from "./program";
import { COMMON, LINEAR_DEPTH } from "./shaders/common";

const MAX = 900;
/** The longest a spark lives, with the half second a burst takes to leave. */
const LONGEST = 2.1;
/** How fast the air slows one, and how it falls. `landing` answers the same question for sound. */
const DRAG = 1.1;
const GRAVITY = 4.9;

/** Sparks are thrown once; from then on where each is follows from the time alone. */
const VERTEX = /* glsl */ `
precision highp float;
in vec3 position, aColour;
in vec4 aFrom, aThrow; // aFrom.w: when it left. aThrow.w: how long it lives
uniform mat4 viewMatrix, projectionMatrix;
uniform float uNow;
uniform vec2 uSize;
out vec3 vColour;
out float vMetres, vAcross;
vec3 flight(float t) {
  vec3 p = aFrom.xyz + aThrow.xyz * (1. - exp(-${DRAG.toFixed(2)} * t)) / ${DRAG.toFixed(2)};
  p.y -= ${GRAVITY.toFixed(2)} * t * t;
  // What would be under the floor has bounced, low.
  if (p.y < .05) { float below = .05 - p.y; p.y = .05 + below * .16 * exp(-below * .8); }
  return p;
}
void main() {
  float t = uNow - aFrom.w, life = aThrow.w;
  vec4 tail = projectionMatrix * viewMatrix * vec4(flight(max(0., t - .028)), 1.);
  vec4 head = projectionMatrix * viewMatrix * vec4(flight(t), 1.);
  vec2 d = (head.xy / head.w - tail.xy / tail.w) * uSize;
  float moved = length(d);
  d = moved > .01 ? d / moved : vec2(1., 0.);
  float width = clamp(46. / head.w, .8, 2.6), left = clamp(1. - t / life, 0., 1.);
  vec4 p = position.x < .5 ? tail : head;
  p.xy += (vec2(-d.y, d.x) * position.y * width + d * (position.x - .5) * width) / uSize * 2. * p.w;
  vAcross = position.y;
  vMetres = head.w;
  vColour = aColour * left * left * min(1., 60. / head.w);
  gl_Position = t < 0. || t > life ? vec4(2., 2., 2., 1.) : p;
}`;
const FRAGMENT = `${COMMON}${LINEAR_DEPTH}
in vec3 vColour;
in float vMetres, vAcross;
uniform vec2 uSize;
out vec4 outSpark;
void main() {
  float inFront = smoothstep(-.35, .25, metresAt(gl_FragCoord.xy / uSize) - vMetres);
  outSpark = vec4(vColour * (1. - vAcross * vAcross) * inFront, 0.);
}`;

export interface Burst {
  from: Vec3;
  count: number;
  direction: Vec3;
  speed: number;
  colour: Rgb;
}

/** Seconds until something thrown up from `height` at `rise` metres a second is on the floor. */
function landing(height: number, rise: number): number {
  let t = 0;
  while (t < LONGEST && height + (rise * (1 - Math.exp(-DRAG * t))) / DRAG > GRAVITY * t * t)
    t += 0.02;
  return t;
}

export class Sparks {
  readonly mesh: Mesh;
  /** When the last of them is gone. */
  private until = 0;
  private next = 0;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly material: RawShaderMaterial;
  private readonly from = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly throws = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly colours = new InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private readonly now = { value: 0 };

  constructor(shared: Uniforms) {
    const corners = [0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0];
    this.geometry.setAttribute("position", new Float32BufferAttribute(corners, 3));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.geometry.setAttribute("aFrom", this.from.setUsage(DynamicDrawUsage));
    this.geometry.setAttribute("aThrow", this.throws.setUsage(DynamicDrawUsage));
    this.geometry.setAttribute("aColour", this.colours.setUsage(DynamicDrawUsage));
    this.geometry.instanceCount = MAX;
    for (let i = 0; i < MAX; i++) this.from.setW(i, -99);
    this.material = program(VERTEX, FRAGMENT, { ...shared, uNow: this.now }, onTop());
    this.mesh = always(new Mesh(this.geometry, this.material));
    this.mesh.visible = false;
  }

  /** Throws a burst. Returns when, in seconds from now, each spark that lives that long lands. */
  throw({ from, count, direction, speed, colour }: Burst, now: number): number[] {
    const landings: number[] = [];
    for (let k = 0; k < count; k++) {
      const i = this.next++ % MAX;
      const angle = Math.random() * Math.PI * 2;
      const spread = 0.55 * Math.sqrt(Math.random());
      const fast = speed * (0.35 + Math.random() * 0.9);
      const wait = Math.random() * 0.5;
      const life = 0.5 + Math.random() * 1.1;
      const rise = (direction[1] + Math.sin(angle) * spread) * fast;
      this.from.setXYZW(i, ...from, now + wait);
      this.throws.setXYZW(
        i,
        (direction[0] + Math.cos(angle) * spread) * fast,
        rise,
        (direction[2] + (Math.random() - 0.5) * spread * 2) * fast,
        life,
      );
      const vary = () => 0.5 + Math.random();
      this.colours.setXYZ(i, colour[0] * vary(), colour[1] * vary(), colour[2] * vary());
      const lands = landing(from[1], rise);
      if (lands < life) landings.push(wait + lands);
    }
    for (const attribute of [this.from, this.throws, this.colours]) attribute.needsUpdate = true;
    this.until = now + LONGEST;
    this.mesh.visible = true;
    return landings;
  }

  /** What the sparks can disappear behind. */
  setDepth(depth: Texture | null): void {
    if (this.material.uniforms.uDepth) this.material.uniforms.uDepth.value = depth;
  }

  /** Whether any still fly. */
  advance(now: number): boolean {
    this.now.value = now;
    if (now > this.until) this.mesh.visible = false;
    return this.mesh.visible;
  }

  clear(): void {
    this.until = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
