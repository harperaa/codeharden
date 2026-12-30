import { seeded } from "../sky/math";

export const NOISE_SIZE = 512;

/**
 * The film's own texture, made once: red is grain (clumped, about a pixel and a half across), green
 * is raw noise that the shaders read slowly for unevenness.
 */
export function emulsion(): Uint8Array {
  const size = NOISE_SIZE;
  const random = seeded(7);
  const raw = new Float32Array(size * size);
  for (let i = 0; i < raw.length; i++) raw[i] = random() + random() + random() - 1.5;
  const at = (x: number, y: number) => raw[((y + size) % size) * size + ((x + size) % size)] ?? 0;
  const byte = (value: number) => Math.max(0, Math.min(255, 128 + value));
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const around = at(x + 1, y) + at(x - 1, y) + at(x, y + 1) + at(x, y - 1);
      const i = (y * size + x) * 4;
      pixels[i] = byte((at(x, y) * 0.62 + around * 0.22) * 95);
      pixels[i + 1] = byte(at(x, y) * 110);
      pixels[i + 3] = 255;
    }
  }
  return pixels;
}
