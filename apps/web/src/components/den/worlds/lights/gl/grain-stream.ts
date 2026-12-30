import {
  CanvasTexture,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearMipmapLinearFilter,
  Mesh,
  type RawShaderMaterial,
  RGBAFormat,
  type Texture,
  Vector2,
  Vector3,
  type WebGLRenderTarget,
} from "three";
import type { PourPlan } from "../scene/grains";
import { always, mirrored, onTop, program, type Uniforms, upright } from "./program";
import { GRAIN_FRAGMENT, GRAIN_VERTEX, LETTER_FRAGMENT, LETTER_VERTEX } from "./shaders/letters";

interface Picture {
  depth: { value: Texture | null };
  size: { value: Vector2 };
}
const picture = (): Picture => ({ depth: { value: null }, size: { value: new Vector2() } });

/** How wide a grain is where it settles, in metres, when there are `FULL` of them. */
const AT_HOME = 0.14;
const FULL = 13_000;

/**
 * Letters and the grains they are made of. A pour is handed over once; after that only `clock`
 * changes, and the graphics card moves everything.
 */
export class GrainStream {
  readonly canvas = document.createElement("canvas");
  /** Letters as light and as ink on the page, grains the same two ways, and in the wet floor. */
  readonly meshes: Record<"letters" | "ink" | "grains" | "grainInk" | "reflection", Mesh>;
  private readonly picture = new CanvasTexture(this.canvas);
  private readonly clock = { value: 0 };
  private readonly flights = { value: null as DataTexture | null };
  private readonly grain = { value: new Vector3() };
  /** The three pictures they are drawn into: how far away what stands there is, and its size. */
  private readonly hall = picture();
  private readonly floor = picture();
  private readonly page = picture();
  private readonly materials: RawShaderMaterial[];
  private letterGeometry = new InstancedBufferGeometry();
  private grainGeometry = new InstancedBufferGeometry();

  constructor(
    shared: Uniforms,
    private readonly day: { value: number },
  ) {
    this.picture.minFilter = LinearMipmapLinearFilter;
    this.picture.anisotropy = 4;
    const own = { ...shared, uClock: this.clock, uFlights: this.flights, uGrain: this.grain };
    const letters = (ink: number) =>
      program(
        LETTER_VERTEX,
        LETTER_FRAGMENT,
        { ...own, uLetters: { value: this.picture }, uInk: { value: ink } },
        onTop({ cover: ink > 0 }),
      );
    const grains = (into: Picture, mirror: boolean, ink = 0) =>
      program(
        GRAIN_VERTEX,
        GRAIN_FRAGMENT,
        {
          ...own,
          uDepth: into.depth,
          uSize: into.size,
          uMirror: { value: mirror ? mirrored() : upright() },
          uInk: { value: ink },
        },
        onTop({ cover: ink > 0 }),
      );
    const materials = {
      letters: letters(0),
      ink: letters(1),
      grains: grains(this.hall, false),
      grainInk: grains(this.page, false, 1),
      reflection: grains(this.floor, true),
    };
    this.materials = Object.values(materials);
    this.meshes = {
      letters: always(new Mesh(this.letterGeometry, materials.letters)),
      ink: always(new Mesh(this.letterGeometry, materials.ink)),
      grains: always(new Mesh(this.grainGeometry, materials.grains)),
      grainInk: always(new Mesh(this.grainGeometry, materials.grainInk)),
      reflection: always(new Mesh(this.grainGeometry, materials.reflection)),
    };
    this.show(false);
  }

  show(visible: boolean): void {
    const day = this.day.value > 0.5;
    for (const mesh of Object.values(this.meshes)) mesh.visible = visible;
    // Each theme has its own way to draw them; the other would only cost.
    this.meshes.grains.visible = visible && !day;
    this.meshes.grainInk.visible = visible && day;
  }

  /** Called with each picture: the hall, its reflection, and the page both end up on. */
  drawnInto(hall: WebGLRenderTarget, floor: WebGLRenderTarget, page: HTMLCanvasElement): void {
    this.hall.depth.value = this.page.depth.value = hall.depthTexture;
    this.floor.depth.value = floor.depthTexture;
    this.hall.size.value.set(hall.width, hall.height);
    this.floor.size.value.set(floor.width, floor.height);
    this.page.size.value.set(page.width, page.height);
  }

  /** Takes over a pour that has just been planned; its letters are on `canvas` already. */
  load(plan: PourPlan): void {
    this.release();
    this.picture.dispose();
    this.picture.needsUpdate = true;
    const flights = new DataTexture(plan.flights, 4, plan.letters, RGBAFormat, FloatType);
    flights.needsUpdate = true;
    this.flights.value = flights;
    const each = (values: Float32Array, size: number) => new InstancedBufferAttribute(values, size);

    const letters = new InstancedBufferGeometry();
    const quad = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];
    letters.setAttribute("position", new Float32BufferAttribute(quad, 3));
    letters.setIndex([0, 1, 2, 0, 2, 3]);
    letters.setAttribute("aPicture", each(plan.pictures, 4));
    letters.setAttribute(
      "aRow",
      each(
        Float32Array.from({ length: plan.letters }, (_, i) => i),
        1,
      ),
    );
    letters.instanceCount = plan.letters;

    const grains = new InstancedBufferGeometry();
    grains.setAttribute(
      "position",
      new Float32BufferAttribute(
        quad.map((n) => n * 2),
        3,
      ),
    );
    grains.setIndex([0, 1, 2, 0, 2, 3]);
    grains.setAttribute("aHome", each(plan.homes, 4));
    grains.setAttribute("aLetter", each(plan.places, 4));
    grains.setAttribute("aSeed", each(plan.seeds, 1));
    grains.instanceCount = plan.grains;

    this.letterGeometry = letters;
    this.grainGeometry = grains;
    this.meshes.letters.geometry = letters;
    this.meshes.ink.geometry = letters;
    this.meshes.grains.geometry = grains;
    this.meshes.grainInk.geometry = grains;
    this.meshes.reflection.geometry = grains;
    // Fewer grains are larger ones, so the block they make is as full.
    const larger = Math.cbrt(FULL / Math.max(1, plan.grains));
    this.grain.value.set(plan.grainInLetter, AT_HOME * larger, 1.4);
    this.setClock(0);
    this.show(true);
  }

  setClock(seconds: number): void {
    this.clock.value = seconds;
  }

  /** The pour is over: what it needed goes back to the graphics card. */
  release(): void {
    this.show(false);
    this.letterGeometry.dispose();
    this.grainGeometry.dispose();
    this.flights.value?.dispose();
    this.flights.value = null;
  }

  dispose(): void {
    this.release();
    this.picture.dispose();
    for (const material of this.materials) material.dispose();
  }
}
