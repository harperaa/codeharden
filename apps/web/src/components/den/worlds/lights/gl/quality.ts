/** What a graphics card draws. The picture stays the same picture; only its fineness changes. */
export interface Quality {
  /** Pixels of the hall itself. The words are the browser's own, always at full sharpness. */
  pixels: number;
  hazeSteps: number;
  shadowTaps: number;
}

export const QUALITIES: readonly [Quality, ...Quality[]] = [
  { pixels: 2.1e6, hazeSteps: 9, shadowTaps: 4 },
  { pixels: 1.15e6, hazeSteps: 7, shadowTaps: 3 },
  { pixels: 6.2e5, hazeSteps: 6, shadowTaps: 2 },
  { pixels: 3.6e5, hazeSteps: 4, shadowTaps: 1 },
];
export const LOWEST_QUALITY = QUALITIES.length - 1;
/** From here on movement is drawn thirty times a second instead of sixty. */
export const HALF_RATE_FROM = 2;

/** Cards built into a processor start lower down, so the first seconds are smooth there too. */
const BUILT_IN = /swiftshader|basic render|intel|radeon\(tm\) (vega \d+ )?graphics|mali|adreno/i;

export function firstQuality(gl: WebGLRenderingContext | WebGL2RenderingContext): number {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  return BUILT_IN.test(name) ? HALF_RATE_FROM : 0;
}
