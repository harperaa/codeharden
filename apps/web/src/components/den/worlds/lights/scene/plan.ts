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

/** How far the forge's tools are drawn up into the beam when they rest. */
export const TOOLS_UP = 14.4;
/** The lamp over what waits for you: its pivot, and how far the bulb hangs below it. */
export const LAMP = { pivot: 21.4, drop: 11.4 };
/** A piece of work: a block about as wide as a lorry is long, on a carrier. */
export const PIECE = { width: 6.5, height: 5.72, depth: 2.2, rawDepth: 3.1, base: 1.25 };
