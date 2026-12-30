import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  type Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SRGBColorSpace,
} from "three";
import { canvasOf, type Kit } from "./kit";
import { glowCanvas } from "./station-lights";

/**
 * The light the big screen throws on the floor under it: two soft pools, each in the average
 * colour of its half of the page. It samples a tiny copy of the image and never reads pixels back
 * from the renderer; the pools are painted light added over the floor, not lamps every material
 * in the scene would have to work out.
 */
export class ScreenLight {
  private readonly sample = canvasOf(16, 8).getContext("2d", { willReadFrequently: true });
  private readonly pools;
  private nextSample = 0;
  private last = 0;
  private live = false;
  settling = false;

  /** `depth` is how far the pools reach from the wall; `at` gives each one's middle. */
  constructor(root: Group, kit: Kit, at: readonly number[], depth: number) {
    const map = kit.own(new CanvasTexture(glowCanvas(false)));
    map.colorSpace = SRGBColorSpace;
    const flat = kit.own(new PlaneGeometry(4.6, depth).rotateX(-Math.PI / 2));
    this.pools = at.map((x) => {
      const material = kit.own(
        new MeshBasicMaterial({
          map,
          color: 0x000000,
          transparent: true,
          blending: AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      const pool = new Mesh(flat, material);
      pool.position.set(x, 0.01, depth / 2);
      pool.renderOrder = 1;
      root.add(pool);
      return { material, goal: new Color(0), current: new Color(0) };
    });
  }

  read(image: HTMLImageElement | null, live: boolean) {
    const now = performance.now();
    if (image && live && this.live && now < this.nextSample) return;
    this.live = live;
    this.nextSample = now + 300;
    const ctx = this.sample;
    if (!image || !ctx) {
      for (const { goal } of this.pools) goal.set(0);
      return;
    }
    ctx.clearRect(0, 0, 16, 8);
    ctx.drawImage(image, 0, 0, 16, 8);
    // One average per half, in linear colour space, including the page's brightness.
    const pixel = new Color();
    const pixels = ctx.getImageData(0, 0, 16, 8).data;
    for (const [side, { goal }] of this.pools.entries()) {
      goal.set(0);
      for (let y = 0; y < 8; y++)
        for (let x = side * 8; x < (side + 1) * 8; x++) {
          const i = (y * 16 + x) * 4;
          pixel.setRGB(
            (pixels[i] ?? 0) / 255,
            (pixels[i + 1] ?? 0) / 255,
            (pixels[i + 2] ?? 0) / 255,
            SRGBColorSpace,
          );
          goal.add(pixel.multiplyScalar((pixels[i + 3] ?? 0) / (255 * 64)));
        }
    }
  }

  update(t: number, dark: boolean, reduced: boolean, stopped: boolean) {
    const amount = reduced ? 1 : 1 - Math.exp(-Math.min(0.1, Math.max(0, t - this.last)) * 3.8);
    this.last = t;
    this.settling = false;
    const strength = (dark ? 0.028 : 0.005) * (stopped ? 0.4 : 1);
    for (const { material, current, goal } of this.pools) {
      current.lerp(goal, amount);
      if (
        Math.abs(current.r - goal.r) + Math.abs(current.g - goal.g) + Math.abs(current.b - goal.b) >
        0.01
      )
        this.settling = true;
      else current.copy(goal);
      material.color.copy(current).multiplyScalar(strength);
    }
  }
}
