import type { HallContext } from "./context";
import type { HeldSound } from "./sound-port";
import type { Piece } from "./stage";

/** The speed, in metres per second, at which wheels are as loud as they get. */
const FULL_SPEED = 28;

/** The wheels under one piece: told with every picture, it works out the real speed by itself. */
export class RollingSound {
  private readonly held: HeldSound | null;
  private last: number;
  private at: number;

  constructor(
    private readonly hall: HallContext,
    private readonly piece: Piece,
  ) {
    this.held = hall.sound?.hold("roll", [piece.x, 0, piece.z]) ?? null;
    this.last = piece.z;
    this.at = hall.timeline.now;
  }

  follow = (): void => {
    const { piece } = this;
    const { now } = this.hall.timeline;
    if (!this.held || now <= this.at) return;
    const speed = Math.abs(piece.z - this.last) / (now - this.at);
    this.last = piece.z;
    this.at = now;
    this.held.update(Math.min(1, speed / FULL_SPEED), [piece.x, 0, piece.z]);
  };

  stop(): void {
    this.held?.stop();
  }
}
