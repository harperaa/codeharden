/** The numbers one picture is made from: what the camera needs besides trails and lights. */
export interface View {
  /** The minute of the day the picture shows. */
  now: number;
  dayMinutes: number;
  /** 1 where the site is dark enough for the faintest stars, 0 over a place with people. */
  deep: number;
  /** The glow of a town along the horizon, 0..1. */
  town: number;
  /** Strength of the other stars' trails; they step back while one arc is looked at. */
  background: number;
  /** How fast the sky is turning, for the heads of the other stars: 0 at its real pace. */
  rush: number;
  /** 1 with few stars side by side, less when many need finer drawing. */
  fine: number;
  /** 0: photograph (dark theme), 1: glass negative (light theme). */
  light: number;
  /** The light in the hut's window. */
  window: number;
  /** 1 while the picture lies there as a print, because the factory is stopped. */
  print: number;
  /** 0 open, 1 closed. */
  shutter: number;
  /** How far the sky's own glow has built up, for the opening. */
  open: number;
  flash: number;
  quiet: number;
  colors: Float32Array;
  amber: Float32Array;
}

export const newView = (): View => ({
  now: 0,
  dayMinutes: 1440,
  deep: 1,
  town: 0,
  background: 1,
  rush: 0,
  fine: 1,
  light: 0,
  window: 0,
  print: 0,
  shutter: 0,
  open: 1,
  flash: 0,
  quiet: 1,
  colors: new Float32Array(30),
  amber: new Float32Array(3),
});
