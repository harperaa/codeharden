import type { DenWork } from "../../../model/engine";
import type { Casting } from "./casting";
import type { HallContext } from "./context";
import type { GreatDoor } from "./great-door";
import type { PageSide } from "./hall";
import type { LightShow } from "./light-show";
import type { Pour } from "./pour";
import { RollingSound } from "./rolling-sound";
import type { ShippedTitle } from "./shipped-title";
import type { Signs } from "./signs";
import type { Piece, Stage } from "./stage";
import { stationOf } from "./stations";
import type { Run } from "./timeline";
import type { WaitingLamps } from "./waiting-lamps";

/** Seconds a shipped title stands in the door's light; longer for what you asked for yourself. */
const TITLE_SECONDS = { own: 6, other: 3.9 };

/** The parts of the hall a piece of work meets on its way. */
export interface LineParts {
  stage: Stage;
  show: LightShow;
  lamps: WaitingLamps;
  door: GreatDoor;
  signs: Signs;
  casting: Casting;
  pour: Pour;
  title: ShippedTitle;
}

/** Takes each piece of work through the hall: cast, rolled on, brought to you, sent out. */
export class Line {
  /** Pieces that will set off in a moment. */
  private readonly moves = new Map<string, Run>();
  /** Pieces that stand under their red light for a moment, before they come to you. */
  private readonly failing = new Set<string>();
  /** The messages whose words are in the hall right now. */
  private readonly lentWords = new Set<string>();

  constructor(
    private readonly hall: HallContext & { dissolve: (change: () => void) => void },
    private readonly page: PageSide,
    private readonly parts: LineParts,
  ) {}

  /** New work: cast from your words, or rolled in from outside. */
  filed(work: DenWork): void {
    const messageId = work.source === "you" ? work.fromMessage : null;
    if (!messageId || !this.page.lettersOf(messageId)) {
      this.parts.stage.rollIn(this.parts.stage.put(work));
      return;
    }
    if (this.hall.reduced) {
      this.hall.dissolve(() => this.glowTogether(this.parts.stage.put(work, "poured"), messageId));
      return;
    }
    const piece = this.parts.stage.putForWords(work);
    this.colourWords(messageId, "hot");
    this.parts.pour.ask(piece, {
      read: () => this.page.lettersOf(messageId),
      begin: () => this.parts.stage.makeWay(piece),
      left: () => this.colourWords(messageId, "away"),
      done: () => {
        this.colourWords(messageId, "back");
        // Its step may have moved on while its words were still in the air.
        if (piece.work.need) this.bringToYou(piece.work);
        else if (stationOf(piece.work) !== "queue") this.move(piece.work, 0.35);
      },
    });
  }

  private colourWords(messageId: string, state: "hot" | "away" | "back" | null): void {
    if (state === "hot" || state === "away") this.lentWords.add(messageId);
    else this.lentWords.delete(messageId);
    this.page.setPouring(messageId, state);
  }

  /** Without movement: the sentence and the block it became glow together for a while. */
  private glowTogether(piece: Piece, messageId: string): void {
    this.colourWords(messageId, "hot");
    this.parts.casting.stand(piece);
    this.hall.timeline.after(6, () => this.colourWords(messageId, null));
  }

  /** Sends a piece to where its work is now. A later call for the same piece replaces this one. */
  move(work: DenWork, delay = 0): void {
    const waiting = this.moves.get(work.id);
    this.hall.timeline.stop(waiting);
    const go = () => {
      this.moves.delete(work.id);
      const piece = this.parts.stage.get(work.id);
      if (!piece || piece.pouring || piece.zone === "leaving") return;
      const arrived = () => {
        this.parts.signs.arrived(piece.zone);
        this.parts.door.settle();
      };
      const run = () => this.parts.stage.send(piece, { arrived });
      // Answered, and it asks the next thing already: it stays where it is.
      if (piece.work.need) this.bringToYou(piece.work);
      else if (this.hall.reduced) this.hall.dissolve(run);
      else run();
      this.parts.door.settle();
      this.faceTheQuestion();
      this.callForward();
    };
    const patience = Math.max(delay, waiting ? 0.1 : 0);
    this.moves.set(work.id, this.hall.timeline.after(patience, go));
  }
  private stay(work: DenWork): void {
    this.hall.timeline.stop(this.moves.get(work.id));
    this.moves.delete(work.id);
  }

  /** It needs you: it comes all the way back up the line, and a lamp comes on over it. */
  bringToYou(work: DenWork): void {
    const piece = this.parts.stage.get(work.id);
    if (!piece || piece.pouring || !work.need) return;
    if (piece.zone === "front") {
      const { journey } = piece;
      const left = journey ? journey.startsAt + journey.seconds - this.hall.timeline.now : 1;
      this.parts.lamps.on(piece, Math.max(0.3, left - 0.7));
      return;
    }
    this.stay(work);
    if (this.page.askedAbout() === work.id) this.faceTheQuestion();
    else this.change(() => this.toTheFront(piece));
  }

  /** Changes what stands at the front, and whatever has to do with that. */
  private change(how: () => void): void {
    if (this.hall.reduced) this.hall.dissolve(how);
    else how();
    this.parts.door.settle();
  }
  private toTheFront(piece: Piece, slot?: number): void {
    const { stage, lamps } = this.parts;
    lamps.off(piece.work.id);
    const seconds = stage.send(piece, slot === undefined ? {} : { to: { zone: "front", slot } });
    lamps.on(piece, Math.max(0, seconds - 0.7));
  }

  /** There is room at the front again for something else that waits for you. */
  callForward(): void {
    for (const piece of this.parts.stage.pieces.values())
      if (piece.work.need && this.canCome(piece) && piece.zone !== "front") {
        const free = this.parts.lamps.hanging.some((lamp) => lamp.workId === null);
        if (free) this.bringToYou(piece.work);
        return;
      }
  }
  private canCome({ work, zone, pouring }: Piece): boolean {
    return zone !== "leaving" && !pouring && !this.failing.has(work.id);
  }

  /**
   * What is being asked about stands right beside the question. Whatever stood there takes its
   * place, or goes back to its station when the front is full.
   */
  faceTheQuestion(): void {
    const { stage, lamps } = this.parts;
    const id = this.page.askedAbout();
    const piece = id ? stage.get(id) : undefined;
    if (piece?.work.need && this.canCome(piece) && stage.first !== piece)
      this.change(() => {
        const other = stage.first;
        const left = piece.zone === "front" ? piece.slot : undefined;
        if (other) lamps.off(other.work.id);
        this.toTheFront(piece, 0);
        if (!other) return;
        if (left !== undefined) this.toTheFront(other, left);
        else if (stage.hasRoomInFrontFor(other)) this.toTheFront(other);
        else stage.send(other, { to: { zone: stationOf(other.work) } });
      });
    lamps.attend(id);
  }

  failed(work: DenWork): void {
    const piece = this.parts.stage.get(work.id);
    if (!piece) return;
    this.stay(work);
    this.parts.show.failed(piece);
    this.failing.add(work.id);
    this.hall.timeline.after(this.hall.reduced ? 0 : 1.3, () => {
      this.failing.delete(work.id);
      this.bringToYou(piece.work);
    });
  }

  shipped(work: DenWork): void {
    const piece = this.parts.stage.get(work.id);
    if (!piece) return;
    this.stay(work);
    const own = work.source === "you";
    this.parts.door.ship(piece, own);
    this.parts.title.show(work, own ? TITLE_SECONDS.own : TITLE_SECONDS.other);
  }

  /** Wheels over the joints of the rails, at the speed it really goes. */
  hearRolling(piece: Piece, seconds: number): void {
    if (!this.hall.sound) return;
    const wheels = new RollingSound(this.hall, piece);
    const end = () => wheels.stop();
    this.hall.timeline.run(seconds, wheels.follow, { smooth: true, end });
  }

  /** The light over it goes out, and then it isn't there any more. */
  dropped(work: DenWork): void {
    const piece = this.parts.stage.get(work.id);
    if (!piece) return;
    this.stay(work);
    this.parts.lamps.off(work.id);
    piece.zone = "leaving";
    this.hall.timeline.after(0.55, () => {
      this.parts.stage.remove(work.id);
      this.parts.door.settle();
      this.callForward();
    });
  }

  reset(): void {
    this.moves.clear();
    this.failing.clear();
    this.parts.pour.reset();
    this.parts.casting.reset();
    // Words that were on their way are a record on the page again.
    for (const id of [...this.lentWords]) this.colourWords(id, null);
  }
}
