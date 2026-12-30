/**
 * The hall's floor plan in metres. You stand at z = 0 and look down -z; the line runs away from
 * you, station by station, to the great door at the far end. Depth is progress.
 */
export const HALL = {
  centre: 4,
  /** From the centre line to the columns, and to the outer walls behind them. */
  columns: 22,
  walls: 27,
  door: -192,
  doorWidth: 30,
  doorHeight: 27,
  /** The three tracks, left to right. */
  tracks: [-6, 4, 14] as const,
  plan: -60,
  build: -92,
  review: -126,
  merge: -160,
};

/** Cables that hang from the roof with a fitting at their end, `y` metres up. */
export const CABLES = [
  { x: 21, y: 14, z: -40 },
  { x: -10.5, y: 18, z: -47 },
  { x: 19, y: 11, z: -74 },
  { x: -12, y: 15, z: -76 },
  { x: 22, y: 13, z: -106 },
  { x: -14, y: 12, z: -112 },
  // From here on nothing hangs in them.
  { x: -13, y: 13, z: -24 },
  { x: -9, y: 20, z: -28 },
  { x: 23.5, y: 17, z: -56 },
  { x: 9, y: 21, z: -46 },
] as const;
/** From the end of a cable to the middle of the bulb in its fitting. */
export const BULB_BELOW = 0.6;

/** How far the forge's tools are drawn up into the beam when they rest. */
export const TOOLS_UP = 14.4;
/** The lamp over what waits for you: its pivot, and how far the bulb hangs below it. */
export const LAMP = { pivot: 21.4, drop: 11.4 };
/** A piece of work: a block about as wide as a lorry is long, on a carrier. */
export const PIECE = { width: 6.5, height: 5.72, depth: 2.2, rawDepth: 3.1, base: 1.25 };
/** More than this at once can't be told apart; the rest are only in the list of the work. */
export const MAX_PIECES = 64;
