import {
  BufferGeometry,
  CanvasTexture,
  Float32BufferAttribute,
  LinearMipmapLinearFilter,
  Mesh,
  type RawShaderMaterial,
  Vector4,
} from "three";
import type { DenWork } from "../../../model/engine";
import { always, mirrored, onTop, program, upright } from "../gl/program";
import { COMMON } from "../gl/shaders/common";
import { askedAt } from "../talk/phrases";
import type { HallContext } from "./context";
import { smooth } from "./math";
import type { PageBox, Signs } from "./signs";
import type { Stage } from "./stage";
import type { Run } from "./timeline";
import { wrap } from "./wrap";

const VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix, uMirror;
uniform vec4 uBox;
uniform float uFar;
out vec2 vUv;
void main() {
  vUv = position.xy;
  gl_Position = projectionMatrix * viewMatrix * uMirror * vec4(uBox.xy + position.xy * uBox.zw, uFar, 1.);
}`;
/** Red is the letters, alpha the shade they stand in. In the dark they are light, in fog ink. */
const FRAGMENT = `${COMMON}
in vec2 vUv;
out vec4 outTitle;
uniform sampler2D uTitle;
uniform float uShown, uInk, uDay;
void main() {
  vec4 t = texture(uTitle, vUv) * uShown;
  if (uInk < .5) { outTitle = vec4(vec3(.74, 1., .86) * t.r * 1.1, t.a * .6) * (1. - uDay); return; }
  vec3 ink = mix(vec3(.85, .97, .91), vec3(.02, .3, .15), uDay);
  outTitle = vec4(ink, 1.) * t.r * mix(.92, 1., uDay);
}`;

/** The texture is drawn this much finer than the page. */
const SCALE = 2;
const MAX_LINES = 3;

interface Row {
  text: string;
  small: boolean;
}
interface Line extends Row {
  width: number;
}
const leading = (size: number, small: boolean) => size * (small ? 0.92 : 1.12);

/** While the door is open, the name of what is leaving stands on the wet floor in its light. */
export class ShippedTitle {
  private readonly canvas = document.createElement("canvas");
  private readonly context = this.canvas.getContext("2d");
  private readonly texture = new CanvasTexture(this.canvas);
  private readonly geometry = new BufferGeometry();
  private readonly shown = { value: 0 };
  private readonly box = { value: new Vector4() };
  private readonly far = { value: 0 };
  private readonly meshes: Mesh[] = [];
  private readonly materials: RawShaderMaterial[] = [];
  private run: Run | null = null;

  constructor(
    private readonly hall: HallContext,
    private readonly stage: Stage,
    private readonly signs: Signs,
  ) {
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.anisotropy = 4;
    const corners = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
    this.geometry.setAttribute("position", new Float32BufferAttribute(corners, 3));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const { inLight, inReflection, overPicture, shared } = hall.renderer;
    const make = (ink: boolean, mirror: boolean) => {
      const uniforms = {
        uTitle: { value: this.texture },
        uShown: this.shown,
        uBox: this.box,
        uFar: this.far,
        uInk: { value: ink ? 1 : 0 },
        uDay: shared.uDay,
        uMirror: { value: mirror ? mirrored() : upright() },
      };
      const material = program(VERTEX, FRAGMENT, uniforms, onTop({ cover: true }));
      const mesh = always(new Mesh(this.geometry, material));
      mesh.visible = false;
      this.materials.push(material);
      this.meshes.push(mesh);
      return mesh;
    };
    inLight.add(make(false, false));
    inReflection.add(make(false, true));
    overPicture.add(make(true, false));
  }

  show(work: DenWork, seconds: number): void {
    const { timeline, engine, reduced } = this.hall;
    this.hide();
    const rows: Row[] = [{ text: work.title, small: false }];
    const asked = work.source === "you" ? askedAt(work, engine.state) : null;
    if (asked) rows.push({ text: asked, small: true });
    this.signs.cover = this.draw(rows);
    this.signs.check();
    for (const mesh of this.meshes) mesh.visible = true;
    const fade = (_: number, s: number) => {
      this.shown.value = smooth(0, 0.7, s) * smooth(seconds, seconds - 0.8, s);
    };
    const end = () => {
      this.hide();
      this.signs.check();
    };
    this.run = timeline.run(seconds, fade, { delay: reduced ? 0 : 0.45, end });
  }

  hide(): void {
    this.hall.timeline.stop(this.run);
    this.run = null;
    this.shown.value = 0;
    this.signs.cover = null;
    for (const mesh of this.meshes) mesh.visible = false;
  }

  private type(size: number, small: boolean): void {
    if (!this.context) return;
    const pixels = (small ? size * 0.56 : size) * SCALE;
    this.context.font = `${small ? 450 : 560} ${pixels}px ${this.hall.font}`;
    this.context.letterSpacing = `${-size * SCALE * (small ? 0.004 : 0.022)}px`;
  }

  /** The rows broken into lines; a long title is set smaller, so it stays a title. */
  private set(rows: Row[], size: number, room: number): { lines: Line[]; size: number } {
    const measure = (text: string) => (this.context?.measureText(text).width ?? 0) / SCALE;
    const lines = rows.flatMap(({ text, small }) => {
      this.type(size, small);
      return wrap(text, room, measure, small ? 1 : MAX_LINES).map((line) => ({
        text: line,
        small,
        width: measure(line),
      }));
    });
    const titleLines = lines.filter((line) => !line.small).length;
    if (titleLines < MAX_LINES || size < 34) return { lines, size };
    return this.set(rows, size * 0.74, room);
  }

  private paint(lines: Line[], size: number): void {
    const { context } = this;
    if (!context) return;
    // First the shade, then the letters: the shader reads them from different channels.
    for (const shade of [true, false]) {
      context.shadowColor = shade ? "#000" : "transparent";
      context.shadowBlur = shade ? size * SCALE * 0.42 : 0;
      context.fillStyle = shade ? "#000" : "#fff";
      let y = 0;
      for (const { text, small } of lines) {
        this.type(size, small);
        y += leading(size, small) * SCALE;
        const baseline = y - size * SCALE * 0.16;
        context.fillText(text, (size / 2) * SCALE, baseline);
        if (shade) context.fillText(text, (size / 2) * SCALE, baseline);
      }
    }
  }

  /** Sets the lines, and finds them a place: below the door, or clear of what stands in front. */
  private draw(rows: Row[]): PageBox {
    const { renderer, layout } = this.hall;
    const { width, height, view } = renderer;
    const { narrow, words } = layout;
    const start = Math.max(width * 0.5, words.left + words.width + 36);
    const room = narrow ? width - 44 : width * 0.965 - start;
    const { lines, size } = this.set(rows, Math.max(26, Math.min(86, width * 0.042)), room);
    const tall = lines.reduce((sum, { small }) => sum + leading(size, small), 0) + size * 0.5;
    const margin = size / 2;
    this.canvas.width = Math.ceil((room + margin * 2) * SCALE);
    this.canvas.height = Math.ceil(tall * SCALE);
    this.paint(lines, size);
    this.texture.dispose();
    this.texture.needsUpdate = true;

    const crowded = [...this.stage.pieces.values()].some(
      (p) => p.zone === "front" || p.zone === "poured",
    );
    const left = narrow ? 22 : width * 0.965 - room;
    const above = height * 0.05 + tall;
    const foot = narrow ? (crowded ? above : height * 0.44) : height * (crowded ? 0.975 : 0.79);
    // As far away as the floor is at its foot, so the words stand on it.
    const below = foot / height - view.downAt;
    const metres = below > 0.05 ? (view.y - 0.25) / (below * renderer.metresTall(1)) : 26;
    const [x0, y0, z] = renderer.toHall(left - margin, foot, metres);
    const [x1, y1] = renderer.toHall(left + room + margin, foot - tall, metres);
    this.box.value.set(x0, y0, x1 - x0, y1 - y0);
    this.far.value = z;
    const widest = Math.max(...lines.map((line) => line.width));
    return { left, right: left + widest, top: foot - tall, bottom: foot };
  }

  dispose(): void {
    this.geometry.dispose();
    this.texture.dispose();
    for (const material of this.materials) material.dispose();
  }
}
