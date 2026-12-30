import { type BufferGeometry, type Mesh, Vector4, type WebGLRenderer } from "three";
import type { Vec3 } from "../scene/math";
import { LAMP_SHAPE, type Lamp, type LampSpec } from "./lamp";
import type { Uniforms } from "./program";
import { MAX_LAMPS } from "./shaders/common";
import { type CasterKind, ShadowAtlas } from "./shadow-atlas";

/** How strongly lamps that share a budget dim each other: 0 not at all, 1 to one lamp's worth. */
const SHARING = 0.62;

/** Up to twenty lamps at once, each with real shadows. */
export class LampPool {
  readonly lamps: Lamp[] = [];
  readonly uniforms: Uniforms;
  private readonly freeTiles = Array.from({ length: MAX_LAMPS }, (_, i) => i);
  private readonly shadows: ShadowAtlas;
  private readonly places = vectors();
  private readonly colours = vectors();
  private readonly shapes = vectors();
  private readonly airs = vectors();
  private readonly count = { value: 0 };

  constructor(gl: WebGLRenderer, shared: Uniforms) {
    this.shadows = new ShadowAtlas(gl, shared);
    this.uniforms = {
      uLamps: this.count,
      uLampPlace: { value: this.places },
      uLampColour: { value: this.colours },
      uLampShape: { value: this.shapes },
      uLampAir: { value: this.airs },
      uShadows: { value: this.shadows.texture },
      uExtinction: { value: 0.0065 },
    };
  }

  /** Lights a lamp; null when all twenty are taken. */
  add(spec: LampSpec): Lamp | null {
    const tile = this.freeTiles.pop();
    if (tile === undefined) return null;
    const lamp: Lamp = {
      power: 0,
      size: 0.4,
      shape: LAMP_SHAPE.all,
      width: 0.5,
      bounce: 1,
      haze: 1,
      softness: 0.004,
      shadows: true,
      reach: 400,
      shareOf: 0,
      ...spec,
      at: [...spec.at],
      direction: spec.direction ? [...spec.direction] : [0, -1, 0],
      tile,
    };
    this.lamps.push(lamp);
    if (lamp.shadows) this.shadows.add(lamp);
    return lamp;
  }

  remove(lamp: Lamp | null | undefined): void {
    const index = lamp ? this.lamps.indexOf(lamp) : -1;
    if (!lamp || index < 0) return;
    this.lamps.splice(index, 1);
    this.freeTiles.push(lamp.tile);
    this.shadows.remove(lamp);
  }

  move(lamp: Lamp, at: Vec3): void {
    lamp.at = [...at];
    if (lamp.shadows) this.shadows.redraw(lamp);
  }

  get programs() {
    return this.shadows.programs;
  }

  /** Adds something that throws shadows. */
  cast(geometry: BufferGeometry, kind: CasterKind): Mesh {
    return this.shadows.cast(geometry, kind);
  }

  /** Something solid moved: every lit lamp looks again. */
  reshadow(): void {
    for (const lamp of this.lamps) if (lamp.shadows && lamp.power > 0) this.shadows.redraw(lamp);
  }

  /** Hands every lit lamp to the shaders, with shadows that fit. */
  prepare(): void {
    this.shadows.draw();
    let working = 0;
    for (const lamp of this.lamps) if (lamp.shareOf) working += lamp.power / lamp.shareOf;
    const share = working > 1 ? working ** -SHARING : 1;
    let n = 0;
    for (const lamp of this.lamps) {
      const power = lamp.power * 0.5 * (lamp.shareOf ? share : 1);
      if (power < 0.02) continue;
      const [r, g, b] = lamp.colour;
      const width = lamp.shape === LAMP_SHAPE.all ? 0 : Math.min(0.999, lamp.width);
      this.places[n]?.set(...lamp.at, lamp.shadows ? lamp.tile : -1);
      this.colours[n]?.set(r * power, g * power, b * power, lamp.size);
      this.shapes[n]?.set(...lamp.direction, lamp.shape + width);
      this.airs[n]?.set(lamp.bounce, lamp.haze, lamp.softness, lamp.reach);
      n++;
    }
    this.count.value = n;
  }

  /** How many burn in the picture now. */
  get lit(): number {
    return this.count.value;
  }

  dispose(): void {
    this.shadows.dispose();
    this.lamps.length = 0;
  }
}

function vectors(): Vector4[] {
  return Array.from({ length: MAX_LAMPS }, () => new Vector4());
}
