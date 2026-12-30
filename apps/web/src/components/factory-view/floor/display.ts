import {
  BoxGeometry,
  Group,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  type Ray,
  Vector3,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { WorkshopLayout } from "../scene/layout";
import { canvasOf, type Kit } from "./kit";
import type { FloorPalette } from "./palette";
import { ScreenLight } from "./screen-light";
import { type BoxSpec, boxes } from "./specs";
import { paintTicker } from "./textures";

const WIDTH = 6.4;
const HEIGHT = 4;
/** The ticker under the screen, and the gap between them. */
const TICKER = { h: 0.74, bottom: 1.92, gap: 0.12 };
const BOTTOM = TICKER.bottom + TICKER.h + TICKER.gap;
const BEZEL = 0.12;
export const PREVIEW_KEY = "app-preview";

/**
 * The wall of figures over the workshop: the big screen with the running app, and under it a
 * ticker with today's numbers (merges, agents working, items that need you). Both keep one small
 * texture for the lifetime of the stage.
 */
export class WorkshopDisplay {
  readonly group = new Group();
  readonly light: ScreenLight;
  private readonly panel = new Group();
  private readonly canvas = canvasOf(896, 560);
  private readonly texture;
  private readonly ticker = canvasOf(1280, 148);
  private readonly tickerTexture;
  private told = "";

  constructor(kit: Kit) {
    this.light = new ScreenLight(this.group, kit, [-WIDTH * 0.24, WIDTH * 0.24], 4);
    this.texture = kit.canvasTexture(this.canvas);
    this.texture.minFilter = LinearFilter;
    this.texture.generateMipmaps = false;
    this.tickerTexture = kit.canvasTexture(this.ticker);
    const body = kit.gloss([0.13, 0.14, 0.165], { roughness: 0.45, metalness: 0.3 });
    const trim = kit.gloss([0.42, 0.44, 0.48], { roughness: 0.35, metalness: 0.7 });
    const unit = kit.own(new BoxGeometry());
    const frame: BoxSpec[] = [];
    // The screen stands in the back wall's plane, on two masts that rise from behind it.
    const top = BOTTOM + HEIGHT + BEZEL;
    for (const x of [-WIDTH * 0.32, WIDTH * 0.32]) {
      frame.push({ x, y: (1.3 + top) / 2, z: -0.3, w: 0.16, h: top - 1.3 - 0.4, d: 0.16 });
      for (const y of [TICKER.bottom + 0.2, BOTTOM + 0.6, BOTTOM + HEIGHT - 0.6])
        frame.push({ x, y, z: -0.2, w: 0.26, h: 0.12, d: 0.14 });
    }
    const w = WIDTH + 2 * BEZEL;
    const masts = boxes(kit, unit, trim, frame);
    const cases = kit.own(
      new RoundedBoxGeometry(w, HEIGHT + 2 * BEZEL, 0.16, 2, 0.05).translate(
        0,
        BOTTOM + HEIGHT / 2,
        -0.09,
      ),
    );
    const tickerCase = kit.own(
      new RoundedBoxGeometry(w, TICKER.h, 0.14, 2, 0.05).translate(
        0,
        TICKER.bottom + TICKER.h / 2,
        -0.08,
      ),
    );
    if (masts) this.group.add(masts);
    for (const g of [cases, tickerCase]) {
      const mesh = new Mesh(g, body);
      mesh.castShadow = true;
      this.group.add(mesh);
    }
    // A lit page is by far the brightest thing in the room: hold it back a little.
    const glass = kit.own(new MeshBasicMaterial({ map: this.texture, toneMapped: false }));
    glass.color.setScalar(0.72);
    this.panel.position.set(0, BOTTOM + HEIGHT / 2, 0);
    this.panel.add(new Mesh(kit.own(new PlaneGeometry(WIDTH, HEIGHT)), glass));
    const numbers = new Mesh(
      kit.own(new PlaneGeometry(WIDTH, WIDTH * (this.ticker.height / this.ticker.width))),
      kit.own(new MeshBasicMaterial({ map: this.tickerTexture, toneMapped: false })),
    );
    numbers.position.set(0, TICKER.bottom + TICKER.h / 2, 0);
    this.group.add(this.panel, numbers);
    this.paint(null);
  }

  /** Over the right half of the hall, clear of the Lookout. */
  place(layout: WorkshopLayout, lookoutEnd: number) {
    const { x1, z0 } = layout.bounds;
    const w = WIDTH + 2 * BEZEL;
    const scale = Math.min(1, (x1 - lookoutEnd - 0.8) / w);
    const x = Math.max(lookoutEnd + 0.8 + (w * scale) / 2, x1 - 6.4);
    this.group.scale.setScalar(scale);
    this.group.position.set(x, 1.3 * (1 - scale), z0 + 0.1);
  }

  bounds() {
    const { x, y, z } = this.group.position,
      k = this.group.scale.x;
    return {
      x0: x - k * (WIDTH / 2 + BEZEL),
      x1: x + k * (WIDTH / 2 + BEZEL),
      z0: z - 0.4,
      z1: z,
      y0: 1.5,
      y1: y + k * (BOTTOM + HEIGHT + BEZEL),
    };
  }

  /** The numbers on the ticker; painted again only when one changes. */
  tell(numbers: { merged: number; working: number; waiting: number }, p: FloorPalette) {
    const told = JSON.stringify([numbers, p.lamp, p.signInk]);
    if (told === this.told) return;
    this.told = told;
    paintTicker(this.ticker, numbers, p);
    this.tickerTexture.needsUpdate = true;
  }

  hit(ray: Ray) {
    if (!this.group.visible) return false;
    const local = ray.clone().applyMatrix4(new Matrix4().copy(this.panel.matrixWorld).invert());
    if (local.direction.z >= 0 || local.origin.z < 0) return false;
    const hit = local.at(-local.origin.z / local.direction.z, new Vector3());
    return Math.abs(hit.x) <= WIDTH / 2 && Math.abs(hit.y) <= HEIGHT / 2;
  }

  paint(image: HTMLImageElement | null, mode?: string, title?: string) {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const { width: w, height: h } = this.canvas;
    ctx.fillStyle = "#101216";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#22252c";
    ctx.fillRect(0, 0, w, 62);
    ctx.fillStyle = mode === "LIVE" ? "#56e2b6" : "#ffb04f";
    ctx.fillRect(0, 0, 9, 62);
    ctx.font = "bold 30px system-ui";
    ctx.fillText(mode ?? "PREVIEW", 26, 42, 154);
    if (image) {
      ctx.fillStyle = "#eceef2";
      ctx.font = "500 28px system-ui";
      ctx.fillText(title ?? "App preview", 190, 41);
      const scale = Math.min(w / image.naturalWidth, (h - 62) / image.naturalHeight);
      const width = image.naturalWidth * scale,
        height = image.naturalHeight * scale;
      ctx.drawImage(image, (w - width) / 2, (h + 62 - height) / 2, width, height);
    } else {
      ctx.strokeStyle = "#1d2027";
      for (let i = 0; i < w; i += 42) {
        ctx.strokeRect(i, 62, 42, h);
        ctx.strokeRect(0, i + 62, w, 42);
      }
      ctx.textAlign = "center";
      ctx.strokeStyle = "#8b919d";
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.roundRect(w / 2 - 65, 157, 130, 90, 10);
      ctx.stroke();
      ctx.fillStyle = "#8b919d";
      ctx.fillRect(w / 2 - 34, 263, 68, 8);
      ctx.fillStyle = "#eceef2";
      ctx.font = "600 48px system-ui";
      ctx.fillText("App preview", w / 2, 353);
      ctx.fillStyle = "#a3a9b4";
      ctx.font = "32px system-ui";
      ctx.fillText("Waiting for browser activity", w / 2, 412);
      ctx.textAlign = "start";
      ctx.lineWidth = 1;
    }
    this.light.read(image, mode === "LIVE");
    this.texture.needsUpdate = true;
  }
}
