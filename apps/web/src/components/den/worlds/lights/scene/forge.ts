import { toolGeometry } from "../gl/hall-stations";
import type { Solid } from "../gl/renderer";
import type { HallContext } from "./context";
import { ease, mix, type Vec3 } from "./math";
import { HALL, TOOLS_UP } from "./plan";
import type { Piece } from "./stage";
import type { Run } from "./timeline";

/** Seconds they take, up or down, and how long they let a piece roll in first. */
const SECONDS = 1.6;
const LET_IN = 1.4;

interface Tool {
  solid: Solid;
  track: number;
  /** How far it is drawn up, and where it goes. */
  y: number;
  to: number;
  run: Run | null;
}

/** The forge's tools: down over the work on their track, up in the beam while that is clear. */
export class Forge {
  readonly tools: Tool[];
  onMoves: (at: Vec3, seconds: number) => void = () => {};

  constructor(
    private readonly hall: HallContext,
    private readonly moved: () => void,
  ) {
    const geometry = toolGeometry();
    this.tools = HALL.tracks.map((track) => ({
      solid: hall.renderer.add(geometry),
      track,
      y: TOOLS_UP,
      to: TOOLS_UP,
      run: null,
    }));
  }

  follow(pieces: Iterable<Piece>, atOnce = false): void {
    const busy = new Set<number | null>();
    for (const p of pieces)
      if (p.zone === "build" && p.slot < HALL.tracks.length) busy.add(p.track);
    for (const tool of this.tools) {
      const to = busy.has(tool.track) ? 0 : TOOLS_UP;
      if (tool.to === to && !atOnce) continue;
      tool.to = to;
      this.hall.timeline.stop(tool.run);
      tool.run = null;
      if (atOnce || this.hall.reduced) this.place(tool, to);
      else this.send(tool);
    }
  }

  private send(tool: Tool): void {
    const { to } = tool;
    let from: number | null = null;
    const step = (k: number) => {
      if (from === null) {
        from = tool.y;
        this.onMoves([tool.track, 14, HALL.build], SECONDS);
      }
      this.place(tool, mix(from, to, ease(k)));
    };
    tool.run = this.hall.timeline.run(SECONDS, step, {
      delay: to === 0 ? LET_IN : 0,
      smooth: true,
      end: () => {
        tool.run = null;
      },
    });
  }

  private place(tool: Tool, y: number): void {
    tool.y = y;
    tool.solid.mesh.position.set(tool.track, y, HALL.build);
    tool.solid.moved();
    this.moved();
  }
}
