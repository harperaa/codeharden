import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping } from "three";

const SIZE = 256;

/** Smooth noise on a grid that tiles. */
function layer(random: () => number, columns: number, rows: number) {
  const values = Float32Array.from({ length: columns * rows }, random);
  const at = (x: number, y: number) => values[(y % rows) * columns + (x % columns)] ?? 0;
  const ease = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const u = (x / SIZE) * columns;
    const v = (y / SIZE) * rows;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const a = ease(u - i);
    const b = ease(v - j);
    const top = at(i, j) * (1 - a) + at(i + 1, j) * a;
    const bottom = at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a;
    return top * (1 - b) + bottom * b;
  };
}

/** The hall's dirt in one tiling picture: red soft clouds, green grain, blue brushed streaks. */
export function noiseTexture(maxAnisotropy: number): DataTexture {
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const layers = (parts: [columns: number, rows: number, weight: number][]) => {
    const made = parts.map(([c, r, weight]) => ({ noise: layer(random, c, r), weight }));
    return (x: number, y: number) => made.reduce((sum, l) => sum + l.noise(x, y) * l.weight, 0);
  };
  const clouds = layers([
    [4, 4, 0.5],
    [8, 8, 0.26],
    [16, 16, 0.14],
    [32, 32, 0.1],
  ]);
  const grain = layers([
    [32, 32, 0.45],
    [64, 64, 0.35],
    [128, 128, 0.2],
  ]);
  const streaks = layers([
    [4, 64, 0.5],
    [8, 128, 0.5],
  ]);
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0, i = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++, i += 4) {
      pixels[i] = (clouds(x, y) - 0.5) * 420 + 128;
      pixels[i + 1] = (grain(x, y) - 0.5) * 360 + 128;
      pixels[i + 2] = streaks(x, y) * 255;
      pixels[i + 3] = 255;
    }
  const texture = new DataTexture(new Uint8Array(pixels.buffer), SIZE, SIZE);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.needsUpdate = true;
  return texture;
}
