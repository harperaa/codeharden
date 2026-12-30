import {
  type BufferGeometry,
  Camera,
  type Material,
  Mesh,
  Scene,
  type Texture,
  Vector2,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from "three";
import { always, program, type Uniforms } from "./program";
import { FULLSCREEN_VERTEX } from "./shaders/common";
import {
  FILM_FRAGMENT,
  GROW_FRAGMENT,
  JOIN_FRAGMENT,
  SHRINK_FRAGMENT,
  SOFTEN_FRAGMENT,
} from "./shaders/film";
import { HAZE_FRAGMENT, LIGHT_FRAGMENT, OPENNESS_FRAGMENT } from "./shaders/light";

/** One picture made from others: a program over the whole screen. */
class Pass {
  private readonly scene = new Scene();
  private readonly mesh: Mesh;
  private readonly uniforms: Uniforms;

  constructor(
    triangle: BufferGeometry,
    fragment: string,
    shared: Uniforms,
    pictures: string[],
    defines: Record<string, number> = {},
  ) {
    const own: Uniforms = { uPixel: { value: new Vector2() } };
    for (const name of pictures) own[name] = { value: null };
    this.uniforms = { ...shared, ...own };
    const material = program(FULLSCREEN_VERTEX, fragment, this.uniforms, {
      depthTest: false,
      depthWrite: false,
      defines,
    });
    this.mesh = always(new Mesh(triangle, material));
    this.scene.add(this.mesh);
  }

  /** `pixelOf`: the picture whose pixel size the program steps by. */
  draw(
    gl: WebGLRenderer,
    camera: Camera,
    into: WebGLRenderTarget | null,
    pictures: Record<string, Texture | null | undefined>,
    pixelOf?: { width: number; height: number },
  ): void {
    for (const [name, picture] of Object.entries(pictures)) {
      const uniform = this.uniforms[name];
      if (uniform) uniform.value = picture ?? null;
    }
    if (pixelOf) this.uniforms.uPixel?.value.set(1 / pixelOf.width, 1 / pixelOf.height);
    gl.setRenderTarget(into);
    gl.render(this.scene, camera);
  }

  get program(): Material {
    return this.mesh.material as Material;
  }
}

/** Every step from what is solid to what is on the screen. */
export class Passes {
  readonly light: Pass;
  readonly reflection: Pass;
  readonly openness: Pass;
  readonly haze: Pass;
  readonly soften: Pass;
  readonly join: Pass;
  readonly shrink: Pass;
  readonly grow: Pass;
  readonly film: Pass;
  readonly camera = new Camera();

  constructor(triangle: BufferGeometry, shared: Uniforms) {
    const make = (fragment: string, pictures: string[], defines?: Record<string, number>) =>
      new Pass(triangle, fragment, shared, pictures, defines);
    const solids = ["uColour", "uShape", "uDepth", "uOpen", "uReflection"];
    this.light = make(LIGHT_FRAGMENT, solids);
    this.reflection = make(LIGHT_FRAGMENT, solids, { MIRROR: 1 });
    this.openness = make(OPENNESS_FRAGMENT, ["uDepth", "uShape"]);
    this.haze = make(HAZE_FRAGMENT, ["uDepth"]);
    this.soften = make(SOFTEN_FRAGMENT, ["uPicture", "uDepth"]);
    this.join = make(JOIN_FRAGMENT, ["uLit", "uHaze", "uDepth"]);
    this.shrink = make(SHRINK_FRAGMENT, ["uPicture"]);
    this.grow = make(GROW_FRAGMENT, ["uPicture", "uLarger"]);
    this.film = make(FILM_FRAGMENT, ["uPicture", "uBloom"]);
  }

  get programs(): Material[] {
    const { light, reflection, openness, haze, soften, join, shrink, grow, film } = this;
    const all = [light, reflection, openness, haze, soften, join, shrink, grow, film];
    return all.map((pass) => pass.program);
  }

  dispose(): void {
    for (const each of this.programs) each.dispose();
  }
}
