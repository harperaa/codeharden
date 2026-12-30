import {
  AlwaysDepth,
  type BufferGeometry,
  Camera,
  Color,
  CubeCamera,
  DepthTexture,
  FloatType,
  HalfFloatType,
  LessEqualCompare,
  LinearFilter,
  type Material,
  Mesh,
  NearestFilter,
  PerspectiveCamera,
  type RawShaderMaterial,
  Scene,
  Vector3,
  WebGLCubeRenderTarget,
  type WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { LAMP_SHAPE, type Lamp } from "./lamp";
import { always, fullscreenTriangle, program, type Uniforms } from "./program";
import { FULLSCREEN_VERTEX, SHADOW_ATLAS } from "./shaders/common";
import { GROWTH_DISTANCE_VERTEX } from "./shaders/growth";
import {
  COPY_FRAGMENT,
  DISTANCE_FRAGMENT,
  PIECE_DISTANCE_VERTEX,
  SOLID_DISTANCE_VERTEX,
  UNFOLD_FRAGMENT,
} from "./shaders/shadow";

/** Half the view down the hall from behind the door, as a tangent; `lamps.ts` divides by twice it. */
const DOOR_VIEW = 0.2;
const { columns, rows, tile: TILE } = SHADOW_ATLAS;

/** What throws a shadow, by how its shape is made. */
export type CasterKind = "solid" | "piece" | "growth";

/**
 * Every lamp's shadows in one picture, a tile each. They are drawn when a lamp lights up or
 * something moves, never per frame, so a flash costs seven small draws and then nothing.
 */
export class ShadowAtlas {
  readonly texture: DepthTexture;
  /** Lamps whose shadows don't fit what is there now, or were never drawn. */
  private readonly stale = new Set<Lamp>();
  private readonly drawn = new Set<Lamp>();
  private readonly atlas: WebGLRenderTarget;
  private readonly sides: WebGLCubeRenderTarget;
  private readonly doorView: WebGLRenderTarget;
  private readonly allRound: CubeCamera;
  private readonly downTheHall: PerspectiveCamera;
  private readonly casters = new Scene();
  private readonly unfold = new Scene();
  private readonly copy = new Scene();
  private readonly noCamera = new Camera();
  private readonly triangle = fullscreenTriangle();
  private readonly lampAt = { value: new Vector3() };
  private readonly materials: Record<CasterKind, RawShaderMaterial>;
  private readonly owned: { dispose(): void }[];
  readonly programs: Material[];

  constructor(
    private readonly gl: WebGLRenderer,
    shared: Uniforms,
  ) {
    const measure = (vertex: string) =>
      program(vertex, DISTANCE_FRAGMENT, { ...shared, uLampAt: this.lampAt });
    this.materials = {
      solid: measure(SOLID_DISTANCE_VERTEX),
      piece: measure(PIECE_DISTANCE_VERTEX),
      growth: measure(GROWTH_DISTANCE_VERTEX),
    };
    this.texture = new DepthTexture(TILE * columns, TILE * rows, FloatType);
    this.texture.compareFunction = LessEqualCompare;
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.atlas = new WebGLRenderTarget(TILE * columns, TILE * rows, {
      depthTexture: this.texture,
    });
    const exact = {
      type: HalfFloatType,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      generateMipmaps: false,
    } as const;
    this.sides = new WebGLCubeRenderTarget(TILE, exact);
    this.doorView = new WebGLRenderTarget(TILE, TILE, exact);
    this.allRound = new CubeCamera(0.12, 400, this.sides);
    const angle = (2 * Math.atan(DOOR_VIEW) * 180) / Math.PI;
    this.downTheHall = new PerspectiveCamera(angle, 1, 100, 400);
    this.downTheHall.matrixAutoUpdate = false;
    // Where nothing is hit, it is very far away.
    this.casters.background = new Color(1, 1, 1);
    const wholeTile = { depthFunc: AlwaysDepth };
    const sides = { uSides: { value: this.sides.texture } };
    const view = { uView: { value: this.doorView.texture } };
    const unfold = program(FULLSCREEN_VERTEX, UNFOLD_FRAGMENT, sides, wholeTile);
    const copy = program(FULLSCREEN_VERTEX, COPY_FRAGMENT, view, wholeTile);
    this.unfold.add(always(new Mesh(this.triangle, unfold)));
    this.copy.add(always(new Mesh(this.triangle, copy)));
    this.programs = [...Object.values(this.materials), unfold, copy];
    this.owned = [
      this.texture,
      this.atlas,
      this.sides,
      this.doorView,
      this.triangle,
      ...this.programs,
    ];
    gl.setRenderTarget(this.atlas);
    gl.clear();
    gl.setRenderTarget(null);
  }

  cast(geometry: BufferGeometry, kind: CasterKind): Mesh {
    const mesh = always(new Mesh(geometry, this.materials[kind]));
    this.casters.add(mesh);
    return mesh;
  }

  add(lamp: Lamp): void {
    this.stale.add(lamp);
  }

  redraw(lamp: Lamp): void {
    this.stale.add(lamp);
  }

  remove(lamp: Lamp): void {
    this.stale.delete(lamp);
    this.drawn.delete(lamp);
  }

  draw(): void {
    const before = this.gl.getRenderTarget();
    for (const lamp of this.stale) {
      // A lamp that isn't burning yet can wait until it does.
      if (lamp.power <= 0 && !this.drawn.has(lamp)) continue;
      this.stale.delete(lamp);
      this.drawn.add(lamp);
      this.drawOne(lamp);
    }
    this.gl.setRenderTarget(before);
  }

  private drawOne(lamp: Lamp): void {
    const { gl } = this;
    const door = lamp.shape === LAMP_SHAPE.door;
    this.lampAt.value.set(...lamp.at);
    if (door) {
      this.downTheHall.matrix.makeRotationY(Math.PI).setPosition(...lamp.at);
      this.downTheHall.updateMatrixWorld(true);
      gl.setRenderTarget(this.doorView);
      gl.render(this.casters, this.downTheHall);
    } else {
      this.allRound.position.set(...lamp.at);
      this.allRound.updateMatrixWorld();
      this.allRound.update(gl, this.casters);
    }
    const x = (lamp.tile % columns) * TILE;
    const y = Math.floor(lamp.tile / columns) * TILE;
    this.atlas.viewport.set(x, y, TILE, TILE);
    this.atlas.scissor.set(x, y, TILE, TILE);
    this.atlas.scissorTest = true;
    gl.setRenderTarget(this.atlas);
    gl.render(door ? this.copy : this.unfold, this.noCamera);
  }

  dispose(): void {
    for (const thing of this.owned) thing.dispose();
    this.stale.clear();
    this.drawn.clear();
  }
}
