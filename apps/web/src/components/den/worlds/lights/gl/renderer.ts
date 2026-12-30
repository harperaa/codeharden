import {
  type BufferGeometry,
  type Material,
  Matrix4,
  Mesh,
  type Object3D,
  PerspectiveCamera,
  type RawShaderMaterial,
  Scene,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  type WebGLRenderTarget,
} from "three";
import type { View } from "../scene/layout";
import type { Vec3 } from "../scene/math";
import { HALL, MAX_PIECES } from "../scene/plan";
import { DrawCost } from "./draw-cost";
import { Glows } from "./glows";
import { GrainStream } from "./grain-stream";
import { LampPool } from "./lamp-pool";
import { noiseTexture } from "./noise";
import { Passes } from "./passes";
import { always, fullscreenTriangle, mirrored, program, type Uniforms, upright } from "./program";
import { firstQuality, QUALITIES, type Quality } from "./quality";
import { GROWTH_FRAGMENT, GROWTH_VERTEX } from "./shaders/growth";
import {
  PIECE_FRAGMENT,
  PIECE_VERTEX,
  SIGN_FRAGMENT,
  SIGN_VERTEX,
  SOLID_FRAGMENT,
  SOLID_VERTEX,
} from "./shaders/surface";
import { Sparks } from "./sparks";
import { Targets } from "./targets";
import { WorkLights } from "./work-lights";

type SolidKind = "solid" | "piece" | "growth" | "sign";
/** The same material for the hall and for its reflection. */
type Pair = [hall: RawShaderMaterial, reflection: RawShaderMaterial];

/** Something solid in the hall. Call `moved` after changing where it is or what it looks like. */
/** How long the hall waits for its programs before it opens anyway. */
const PATIENCE_MS = 5000;

export interface Solid {
  mesh: Mesh;
  moved(): void;
  /** Whether it is there at all, its shadow included. */
  show(visible: boolean): void;
}

const NEAR = 0.3;
const FAR = 420;

/**
 * Draws the hall. What is solid is drawn once, when it moves; every change of light only lights
 * that picture again. So a flash costs a few passes over the screen, and stillness costs nothing.
 */
export class Renderer {
  readonly lamps: LampPool;
  readonly glows: Glows;
  readonly workLights: WorkLights;
  readonly sparks: Sparks;
  readonly stream: GrainStream;
  /** Drawn as light over the hall, over its reflection, and over the finished picture. */
  readonly inLight = new Scene();
  readonly inReflection = new Scene();
  readonly overPicture = new Scene();
  readonly camera = new PerspectiveCamera();
  readonly view: View = { x: 0, y: 5.5, z: 0, fov: 40, acrossAt: 0.62, downAt: 0.46 };
  /** What every program can read. The hall's parts change these directly. */
  readonly shared = {
    uEye: { value: new Vector3() },
    uProject: { value: new Matrix4() },
    uUnproject: { value: new Matrix4() },
    uDepthScale: { value: new Vector2() },
    uSize: { value: new Vector2() },
    uBanks: { value: [1, 1, 1, 1, 1, 1] },
    uAmbient: { value: new Vector3() },
    uAir: { value: new Vector3() },
    uOutside: { value: new Vector3() },
    uDoor: { value: new Vector4(HALL.centre, HALL.door, 0, HALL.doorHeight) },
    uDay: { value: 0 },
    uFog: { value: 0.02 },
    uGrain: { value: 0 },
    uReading: { value: new Vector4(0, 0, 0.1, 0.1) },
    uWords: { value: null as unknown },
    uBlockAt: { value: new Vector4() },
    uGrowth: { value: new Vector4() },
    uBlockSeed: { value: 0 },
    uShadowTaps: { value: 4 },
    uHazeSteps: { value: 9 },
  };
  quality: number;
  cost: DrawCost;
  frames = 0;
  width = 1;
  height = 1;
  private pixelRatio = 1;
  private readonly gl: WebGLRenderer;
  private readonly uniforms: Uniforms;
  private readonly materials: Record<SolidKind, Pair>;
  private readonly passes: Passes;
  private readonly triangle = fullscreenTriangle();
  private readonly scene = new Scene();
  private readonly solids: { mesh: Mesh; kind: SolidKind }[] = [];
  private readonly geometries = new Set<BufferGeometry>();
  private readonly owned: { dispose(): void }[] = [];
  private targets: Targets | null = null;
  private solidsMoved = true;
  private hazeOnScreen = true;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = new WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      powerPreference: "high-performance",
    });
    this.gl.autoClear = false;
    // Asking a program for its faults waits for it, so only development does.
    this.gl.debug.checkShaderErrors = import.meta.env.DEV;
    this.gl.setPixelRatio(1);
    this.quality = firstQuality(this.gl.getContext());
    this.cost = new DrawCost(this.gl.getContext() as WebGL2RenderingContext);
    this.lamps = new LampPool(this.gl, this.shared);
    const noise = noiseTexture(this.gl.capabilities.getMaxAnisotropy());
    this.owned.push(noise, this.triangle);
    this.uniforms = { uNoise: { value: noise }, ...this.shared, ...this.lamps.uniforms };
    const pair = (vertex: string, fragment: string): Pair => [
      program(vertex, fragment, { ...this.uniforms, uMirror: { value: upright() } }),
      program(vertex, fragment, { ...this.uniforms, uMirror: { value: mirrored() } }),
    ];
    this.materials = {
      solid: pair(SOLID_VERTEX, SOLID_FRAGMENT),
      piece: pair(PIECE_VERTEX, PIECE_FRAGMENT),
      growth: pair(GROWTH_VERTEX, GROWTH_FRAGMENT),
      sign: pair(SIGN_VERTEX, SIGN_FRAGMENT),
    };
    for (const both of Object.values(this.materials)) this.owned.push(...both);
    this.passes = new Passes(this.triangle, this.uniforms);
    this.glows = new Glows(this.uniforms);
    this.workLights = new WorkLights(this.uniforms, MAX_PIECES);
    this.sparks = new Sparks({ ...this.uniforms, uDepth: { value: null } });
    this.stream = new GrainStream(this.uniforms, this.shared.uDay);
    const { letters, ink, grains, grainInk, reflection } = this.stream.meshes;
    this.inLight.add(this.sparks.mesh, letters, grains);
    this.inReflection.add(reflection);
    // Where the hall is kept dark for reading, letters are drawn on the finished picture.
    this.overPicture.add(grainInk, ink);
    this.camera.matrixWorldAutoUpdate = false;
  }

  /**
   * Has every program ready before the first picture. Made one by one when first needed, they
   * would hold up the page for a second, and again at the first pour.
   */
  async prepare(): Promise<void> {
    const everything = new Scene();
    const add = (made: Material) => everything.add(new Mesh(this.triangle, made));
    for (const both of Object.values(this.materials)) both.forEach(add);
    for (const part of [this.passes, this.lamps, this.glows, this.workLights])
      part.programs.forEach(add);
    for (const scene of [this.inLight, this.inReflection, this.overPicture])
      scene.traverse((child) => {
        if (child instanceof Mesh) add(child.material as Material);
      });
    const ready = this.gl.compileAsync(everything, this.camera);
    // Not every browser says when it is done: then they are finished as they are needed.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise((late) => {
      timer = setTimeout(late, PATIENCE_MS);
    });
    await Promise.race([ready, patience]);
    clearTimeout(timer);
  }

  /** Puts something solid in the hall. */
  add(geometry: BufferGeometry, kind: SolidKind = "solid"): Solid {
    const mesh = always(new Mesh(geometry, this.materials[kind][0]));
    this.scene.add(mesh);
    this.solids.push({ mesh, kind });
    this.geometries.add(geometry);
    // Signs are paint: they throw no shadow.
    const shadow = kind === "sign" ? null : this.lamps.cast(geometry, kind);
    const moved = () => {
      place(mesh);
      if (shadow) {
        shadow.matrix.copy(mesh.matrix);
        shadow.matrixWorld.copy(mesh.matrixWorld);
      }
      this.solidsMoved = true;
    };
    const show = (visible: boolean) => {
      mesh.visible = visible;
      if (shadow) shadow.visible = visible;
      this.solidsMoved = true;
    };
    moved();
    return { mesh, moved, show };
  }

  /** Something solid looks different: the picture of what is solid has to be drawn again. */
  changed(): void {
    this.solidsMoved = true;
  }

  resize(width: number, height: number, pixelRatio: number): void {
    const { hazeSteps, shadowTaps } = this.qualityOf(this.quality);
    this.width = width;
    this.height = height;
    this.shared.uHazeSteps.value = hazeSteps;
    this.shared.uShadowTaps.value = shadowTaps;
    this.pixelRatio = pixelRatio;
    const scale = Math.sqrt(this.pixelsAt(this.quality) / (width * height));
    const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
    this.targets?.dispose();
    this.targets = new Targets(even(width), even(height));
    this.gl.setSize(Math.round(width * pixelRatio), Math.round(height * pixelRatio), false);
    this.shared.uSize.value.set(this.targets.width, this.targets.height);
    this.solidsMoved = true;
    this.project();
  }

  /** The card is back after it lost everything it had, also what it was still to measure. */
  restored(): void {
    this.cost = new DrawCost(this.gl.getContext() as WebGL2RenderingContext);
  }

  private qualityOf(quality: number): Quality {
    return QUALITIES[quality] ?? QUALITIES[0];
  }

  /** The hall is drawn a little finer than the screen when it can be; the words always are. */
  pixelsAt(quality: number): number {
    const most = this.width * this.height * Math.max(this.pixelRatio, 1.25) ** 2;
    return Math.min(most, this.qualityOf(quality).pixels);
  }

  /** The camera looks straight down the hall; the vanishing point is moved instead, so uprights stay upright. */
  project(): void {
    const { x, y, z, fov, acrossAt, downAt } = this.view;
    const { camera, shared } = this;
    const zoom = 1 / Math.tan((fov * Math.PI) / 360);
    const span = FAR - NEAR;
    camera.matrixWorld.makeTranslation(x, y, z);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    // biome-ignore format: a matrix reads as rows
    camera.projectionMatrix.set(
      (zoom * this.height) / this.width, 0, 1 - 2 * acrossAt, 0,
      0, zoom, 2 * downAt - 1, 0,
      0, 0, -(FAR + NEAR) / span, (-2 * FAR * NEAR) / span,
      0, 0, -1, 0,
    );
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    shared.uEye.value.set(x, y, z);
    shared.uProject.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    shared.uUnproject.value.copy(shared.uProject.value).invert();
    shared.uDepthScale.value.set((FAR * NEAR) / span, FAR / span);
  }

  /** Where a point of the hall is on the page, in CSS pixels, and how far away in metres. */
  toPage(at: Vec3): { x: number; y: number; metres: number } {
    const p = new Vector4(...at, 1).applyMatrix4(this.shared.uProject.value);
    return {
      x: ((p.x / p.w + 1) / 2) * this.width,
      y: ((1 - p.y / p.w) / 2) * this.height,
      metres: p.w,
    };
  }

  /** The point that far ahead behind a place on the page. */
  toHall(x: number, y: number, metres: number): Vec3 {
    const { view } = this;
    const tall = this.metresTall(metres);
    return [
      view.x + (x / this.width - view.acrossAt) * tall * (this.width / this.height),
      view.y - (y / this.height - view.downAt) * tall,
      view.z - metres,
    ];
  }

  /** How many metres the page is tall, that far ahead. */
  metresTall(metres: number): number {
    return Math.tan((this.view.fov * Math.PI) / 360) * 2 * metres;
  }

  draw(): void {
    const { gl, passes, targets, camera } = this;
    if (!targets) return;
    this.frames++;
    this.cost.begin();
    this.lamps.prepare();
    if (this.solidsMoved) this.drawSolids(targets);

    this.stream.drawnInto(targets.solid, targets.solidBelow, gl.domElement);
    const from = (solid: WebGLRenderTarget) => ({
      uColour: solid.textures[0],
      uShape: solid.textures[1],
      uDepth: solid.depthTexture,
      uOpen: targets.open.texture,
    });
    passes.reflection.draw(gl, passes.camera, targets.reflection, from(targets.solidBelow));
    for (const lights of [this.glows, this.workLights])
      lights.draw(gl, camera, "reflection", sizeOf(targets.solidBelow));
    this.drawOver(this.inReflection);
    passes.light.draw(gl, passes.camera, targets.lit, {
      ...from(targets.solid),
      uReflection: targets.reflection.texture,
    });
    this.drawHaze(targets);

    const depth = targets.solid.depthTexture;
    const { joined } = targets;
    const parts = { uLit: targets.lit.texture, uHaze: targets.haze.texture, uDepth: depth };
    passes.join.draw(gl, passes.camera, joined, parts, targets.haze);
    for (const lights of [this.glows, this.workLights])
      lights.draw(gl, camera, "hall", sizeOf(targets.solid));
    this.sparks.setDepth(depth);
    this.drawOver(this.inLight);

    const uBloom = this.bloom(targets);
    passes.film.draw(gl, passes.camera, null, { uPicture: joined.texture, uBloom });
    this.drawOver(this.overPicture);
    this.cost.end();
  }

  private drawSolids(targets: Targets): void {
    const { gl, passes } = this;
    this.solidsMoved = false;
    this.project();
    for (const [index, target] of [targets.solid, targets.solidBelow].entries()) {
      for (const { mesh, kind } of this.solids)
        mesh.material = this.materials[kind][index === 0 ? 0 : 1];
      gl.setRenderTarget(target);
      gl.clear();
      gl.render(this.scene, this.camera);
    }
    const uDepth = targets.solid.depthTexture;
    const uShape = targets.solid.textures[1];
    passes.openness.draw(gl, passes.camera, targets.openRough, { uDepth, uShape });
    this.soften(targets.openRough, targets.open, targets);
  }

  private drawHaze(targets: Targets): void {
    const { gl, passes } = this;
    if (this.lamps.lit) {
      const uDepth = targets.solid.depthTexture;
      passes.haze.draw(gl, passes.camera, targets.hazeRough, { uDepth });
      this.soften(targets.hazeRough, targets.haze, targets);
      this.hazeOnScreen = true;
    } else if (this.hazeOnScreen) {
      gl.setRenderTarget(targets.haze);
      gl.clear();
      this.hazeOnScreen = false;
    }
  }

  private soften(rough: WebGLRenderTarget, smooth: WebGLRenderTarget, targets: Targets): void {
    const pictures = { uPicture: rough.texture, uDepth: targets.solid.depthTexture };
    this.passes.soften.draw(this.gl, this.passes.camera, smooth, pictures, rough);
  }

  private bloom(targets: Targets) {
    const { gl, passes } = this;
    let last = targets.joined;
    for (const smaller of targets.shrinking) {
      passes.shrink.draw(gl, passes.camera, smaller, { uPicture: last.texture }, last);
      last = smaller;
    }
    for (let k = targets.shrinking.length - 2; k >= 0; k--) {
      const into = targets.growing[k];
      if (!into) continue;
      const pictures = { uPicture: last.texture, uLarger: targets.shrinking[k]?.texture };
      passes.grow.draw(gl, passes.camera, into, pictures, last);
      last = into;
    }
    return last.texture;
  }

  /** Draws a scene over the picture that is bound now, if anything in it shows. */
  private drawOver(scene: Scene): void {
    if (scene.children.some((child: Object3D) => child.visible)) this.gl.render(scene, this.camera);
  }

  dispose(): void {
    this.targets?.dispose();
    this.passes.dispose();
    this.glows.dispose();
    this.workLights.dispose();
    this.sparks.dispose();
    this.stream.dispose();
    this.lamps.dispose();
    for (const geometry of this.geometries) geometry.dispose();
    for (const thing of this.owned) thing.dispose();
    this.gl.dispose();
    // Browsers keep only a handful of drawing contexts: give this one back now, not some day.
    this.gl.forceContextLoss();
  }
}

function place(mesh: Mesh): void {
  mesh.updateMatrix();
  mesh.matrixWorld.copy(mesh.matrix);
}

function sizeOf(target: WebGLRenderTarget) {
  return { depth: target.depthTexture, width: target.width, height: target.height };
}
