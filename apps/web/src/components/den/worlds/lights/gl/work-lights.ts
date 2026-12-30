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
import { always, mirrored, onTop, program, type Uniforms, upright } from "./program";
import { COMMON, LINEAR_DEPTH } from "./shaders/common";

/** Seconds a breath takes to run along one carriage. */
const RUNS = 1.7;
/** The last carriage, at the far end of the hall, begins this much later than the first. */
export const BREATH = { seconds: 3.1, spread: 3.1 - RUNS };

/**
 * Three sheets for each carriage, `aPart` says which: 0 the tube along its front edge, 1 its light on
 * the floor before it, 2 the same going up the face of the block.
 */
const HALO = "const float HALO = 9.;";
const VERTEX = /* glsl */ `
precision highp float;
${HALO}
in vec3 position;
in float aPart;
in vec4 aPlace; // where it stands, and its turn
in vec2 aShow;  // how bright; when the breath gets to it
uniform mat4 viewMatrix, projectionMatrix, uMirror;
uniform vec3 uEye;
uniform vec2 uSize;
uniform float uBreath;
out vec2 vAt;
out float vMetres;
flat out float vPart, vShow, vRun;
void main() {
  // Never thinner than a pixel or so, or the far end of the hall would lose it.
  float tube = max(.07, length(aPlace.xyz - uEye) * .00075);
  vec3 p;
  if (aPart < .5) p = vec3(position.x * 3.35, .74 + position.y * HALO * tube, 1.75);
  else if (aPart < 1.5) p = vec3(position.x * 5.4, .04, 1.2 + (position.y * .5 + .5) * 6.);
  else p = vec3(position.x * 3.2, 1.1 + (position.y * .5 + .5) * 5., 1.56);
  float s = sin(aPlace.w), c = cos(aPlace.w);
  p = vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x) + aPlace.xyz;
  vec4 seen = viewMatrix * uMirror * vec4(p, 1.);
  vMetres = -seen.z;
  vAt = position.xy;
  vPart = aPart;
  vShow = aShow.x;
  vRun = (uBreath - aShow.y) / ${RUNS.toFixed(2)};
  gl_Position = projectionMatrix * seen;
}`;
const FRAGMENT = `${COMMON}${LINEAR_DEPTH}
${HALO}
in vec2 vAt;
in float vMetres;
flat in float vPart, vShow, vRun;
uniform vec2 uSize;
uniform float uDay;
out vec4 outWork;
void main() {
  float behind = metresAt(gl_FragCoord.xy / uSize) - vMetres;
  // The breath: one brighter place that runs along the tube, and what it lights with it.
  float run = clamp(vRun, 0., 1.), swell = sin(run * PI), off = vAt.x - mix(-1.35, 1.35, run);
  float bright, white = 0., passes = exp(-off * off * (vPart < .5 ? 11. : 3.2)) * swell;
  if (vPart < .5) {
    vec2 q = vec2(abs(vAt.x) * 1.1, abs(vAt.y) * HALO);
    float tube = smoothstep(1.7, .5, q.y) * smoothstep(1., .985, q.x);
    float halo = exp(-q.y * .62) * smoothstep(1.1, .9, q.x);
    bright = tube * (1.5 + 7. * passes + .5 * swell) + halo * (.3 + 1.5 * passes);
    white = tube * (.12 + .7 * passes);
  } else if (vPart < 1.5) {
    float away = vAt.y * .5 + .5, across = smoothstep(1., .3, abs(vAt.x));
    bright = across * smoothstep(0., .1, away) * exp(-away * 3.2) * (.34 + .6 * passes);
  } else {
    float up = vAt.y * .5 + .5, across = smoothstep(1., .82, abs(vAt.x));
    // Only where the block is: not through the gaps that are cut into it.
    bright = across * exp(-up * 3.6) * (.26 + .6 * passes) * smoothstep(1.6, .9, behind);
  }
  float inFront = smoothstep(-.35, .1, behind);
  // Light is pigment by day, and there this blue would be violet.
  vec3 blue = mix(vec3(.035, .27, 1.), vec3(.07, .42, 1.), uDay);
  outWork = vec4(mix(blue, vec3(.5, .8, 1.), white) * bright * vShow * inFront, 0.);
}`;

/** The blue light along the carriage of everything an agent works on now (`scene/at-work.ts`). */
export class WorkLights {
  /** Seconds since the breath began that is under way; it shows nothing outside `BREATH`. */
  readonly breath = { value: 0 };
  private readonly geometry = new InstancedBufferGeometry();
  private readonly place: InstancedBufferAttribute;
  private readonly show: InstancedBufferAttribute;
  private readonly scene = new Scene();
  private readonly mesh: Mesh;
  private readonly inHall: RawShaderMaterial;
  private readonly inReflection: RawShaderMaterial;
  private count = 0;

  constructor(
    shared: Uniforms,
    private readonly most: number,
  ) {
    const corners = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
    const { geometry } = this;
    const parts = [0, 1, 2];
    geometry.setAttribute(
      "position",
      new Float32BufferAttribute(
        parts.flatMap(() => corners),
        3,
      ),
    );
    geometry.setAttribute(
      "aPart",
      new Float32BufferAttribute(
        parts.flatMap((part) => [part, part, part, part]),
        1,
      ),
    );
    geometry.setIndex(parts.flatMap((part) => [0, 1, 2, 0, 2, 3].map((i) => part * 4 + i)));
    this.place = new InstancedBufferAttribute(new Float32Array(most * 4), 4);
    this.show = new InstancedBufferAttribute(new Float32Array(most * 2), 2);
    geometry.setAttribute("aPlace", this.place.setUsage(DynamicDrawUsage));
    geometry.setAttribute("aShow", this.show.setUsage(DynamicDrawUsage));
    geometry.instanceCount = 0;
    const material = (mirror: Matrix4) => {
      const own = {
        uDepth: { value: null },
        uSize: { value: new Vector2() },
        uMirror: { value: mirror },
        uBreath: this.breath,
      };
      return program(VERTEX, FRAGMENT, { ...shared, ...own }, onTop());
    };
    this.inHall = material(upright());
    this.inReflection = material(mirrored());
    this.mesh = always(new Mesh(geometry, this.inHall));
    this.scene.add(this.mesh);
  }

  get programs() {
    return [this.inHall, this.inReflection];
  }

  /** Starts over with none of them; `add` and `done` follow. */
  clear(): void {
    this.count = 0;
  }
  add(x: number, y: number, z: number, turn: number, level: number, later: number): void {
    if (this.count === this.most) return;
    this.place.setXYZW(this.count, x, y, z, turn);
    this.show.setXY(this.count, level, later);
    this.count++;
  }
  done(): void {
    this.geometry.instanceCount = this.count;
    this.place.needsUpdate = true;
    this.show.needsUpdate = true;
  }

  /** Draws them over the picture that is bound now: the hall, or its reflection. */
  draw(
    gl: WebGLRenderer,
    camera: PerspectiveCamera,
    into: "hall" | "reflection",
    picture: { depth: Texture | null; width: number; height: number },
  ): void {
    if (!this.count) return;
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
