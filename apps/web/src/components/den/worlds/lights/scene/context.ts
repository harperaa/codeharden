import type { DenEngine } from "../../../model/engine";
import type { Renderer } from "../gl/renderer";
import type { Layout } from "./layout";
import type { SoundPort } from "./sound-port";
import type { Timeline } from "./timeline";

/** What every part of the hall works with. */
export interface HallContext {
  readonly engine: DenEngine;
  readonly renderer: Renderer;
  readonly timeline: Timeline;
  readonly layout: Layout;
  readonly reduced: boolean;
  /** The app's typeface, for words that are drawn into the hall. */
  readonly font: string;
  /** Listens along while sound is on. */
  readonly sound: SoundPort | null;
  /** Something heavy landed: the place gives a little. */
  shake(metres: number): void;
  /** Changes the picture at once and fades the old one out over it: change without movement. */
  dissolve(change: () => void): void;
}
