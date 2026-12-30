import { clamp, mix, type Vec3 } from "./math";

/** Where you stand, how wide you see, and where on the page the far end of the hall is (0..1). */
export interface View {
  x: number;
  y: number;
  z: number;
  fov: number;
  acrossAt: number;
  downAt: number;
}

export interface Layout {
  narrow: boolean;
  view: View;
  /** Where what waits for you stands, nearest first, each under a lamp of its own. */
  front: Vec3[];
  /** Where work made of your own words is built. */
  poured: Vec3;
  /** The column of the conversation, in CSS pixels. */
  words: { left: number; width: number };
}

/**
 * One composition per shape of screen. Wide: the line runs away to a point on the right, and the
 * words stand in the dark on the left. Narrow: the hall above, the words below.
 */
export function layoutFor(width: number, height: number): Layout {
  if (width < 700 || width < height * 0.82) {
    const tall = clamp((height - 560) / 300);
    return {
      narrow: true,
      view: {
        x: 3.4,
        y: 6.4,
        z: 9,
        fov: mix(50, 56, tall),
        acrossAt: 0.5,
        downAt: mix(0.24, 0.27, tall),
      },
      front: [
        [4.2, 0, -19.5],
        [11.5, 0, -29],
        [-4.5, 0, -33],
      ],
      poured: [4, 0, -24],
      words: { left: 22, width: width - 44 },
    };
  }
  const wide = clamp((width / height - 1.3) / 0.5);
  return {
    narrow: false,
    view: { x: 0, y: 5.5, z: 0, fov: 40, acrossAt: mix(0.66, 0.62, wide), downAt: 0.46 },
    // A gap stays open between the first and the last, where the line can be seen at work.
    front: [
      [mix(3.8, 5.1, wide), 0, -22.5],
      [12.9, 0, -33],
      [-3.9, 0, -38],
    ],
    poured: [mix(3.4, 4, wide), 0, -27],
    words: {
      left: Math.round(clamp(width * 0.062, 40, 150)),
      width: Math.round(clamp(width * 0.4, 400, 700)),
    },
  };
}
