import { hangsClear, restingEnd } from "./broken";
import type { Instrument } from "./instrument";
import type { Box, Point } from "./math";
import { bendTo, clearPlace, placeToAsk, stillClear } from "./route";
import type { Opening, Space } from "./space";
import type { Strand } from "./strand";

/** What the strings have to know about the words: `layout.ts` measures it. */
export interface WordsPlace {
  /** All of the conversation, and every line of text in it. */
  box: Box;
  lines: Box[];
  /** Where the answers begin, and the work they are for; null while nothing is asked. */
  answers: Point | null;
  askedFor: string | null;
  /** The height of the line you write on. */
  writingY: number;
  /** The opening the strings leave around it. */
  opening: Opening;
}

/** Seconds a string takes to walk round to its answers before it is drawn in. */
const WALK = 0.5;

/**
 * Keeps every string clear of the words, and holds out the one whose question is in front of you:
 * its point rests where the answers begin. Others that wait stay amber in their place.
 */
export class Reaching {
  constructor(
    private readonly space: Space,
    private readonly it: Instrument,
    private place: WordsPlace,
  ) {}

  /** The words took another shape: whatever no longer passes them goes round. `now`: at once. */
  changed(place: WordsPlace, now = false): void {
    this.place = place;
    const { width, centerY } = this.space;
    const height = place.writingY - centerY;
    this.it.voice.line = { near: [-width / 2 - 60, height, 0], far: [width / 2 + 60, height, 0] };
    this.it.voice.normal = [0, 1, 0];
    this.space.as(place.opening, () => {
      for (const strand of this.it.working.values()) {
        strand.home = clearPlace(this.space, strand.seat, place.box);
        if (!strand.bend.target && !strand.settling)
          strand.walk(strand.home.angle, strand.home.offset, now);
        this.keepClear(strand);
      }
    });
    for (const strand of this.it.working.values()) strand.layOut();
    this.it.moved = true;
  }

  private keepClear(strand: Strand): void {
    const { answers, lines } = this.place;
    if (strand.broken) {
      strand.layOut();
      if (!hangsClear(this.space, strand, lines) || strand.looseEnd?.y !== this.restY(strand))
        this.hang(strand);
    } else if (strand.reach && answers) {
      const moved = { ...strand.reach, ...answers };
      if (stillClear(this.space, moved, lines)) this.hold(strand, moved);
      else strand.reach = null;
    }
  }
  /** Where its loose end should hang if it is the one that is asked about. */
  private restY(strand: Strand): number | undefined {
    const { answers, askedFor } = this.place;
    const beside = askedFor === strand.work?.id && answers && !this.space.narrow;
    return beside ? answers.y : strand.looseEnd?.y;
  }

  private hold(strand: Strand, reach: NonNullable<Strand["reach"]>): void {
    strand.reach = reach;
    strand.bendAt = reach.along;
    strand.pointX.target = reach.x;
    strand.pointY.target = reach.y;
    strand.walk(reach.angle, reach.offset);
  }

  private hang(strand: Strand): void {
    const { box, lines, answers, askedFor } = this.place;
    const first = !strand.looseEnd;
    const y = askedFor === strand.work?.id ? (answers?.y ?? null) : null;
    strand.looseEnd = restingEnd(this.space, strand, box, lines, y);
    strand.pointX.target = strand.looseEnd.x;
    strand.pointY.target = strand.looseEnd.y;
    if (!first) return;
    strand.pointX.jump(strand.looseEnd.x);
    strand.pointY.jump(strand.looseEnd.y);
  }

  /** Brings one string to where it should be held now; called for every picture. */
  aim(strand: Strand): void {
    if (strand.broken) {
      if (!strand.looseEnd)
        this.space.as(this.place.opening, () => {
          strand.layOut();
          this.hang(strand);
        });
      return;
    }
    if (!strand.asking) return;
    const { answers, askedFor, lines, opening } = this.place;
    if (askedFor !== strand.work?.id || !answers) {
      if (strand.bend.target) {
        strand.bend.target = 0;
        strand.reach = null;
        strand.walkHome();
      }
    } else {
      if (!strand.reach) {
        const reach = this.space.as(opening, () =>
          placeToAsk(this.space, strand.seat, answers, lines),
        );
        const fresh = strand.bend.value < 0.02;
        this.hold(strand, reach);
        if (fresh) {
          strand.pointX.jump(reach.x);
          strand.pointY.jump(reach.y);
        }
        if (strand.askedAt === Number.NEGATIVE_INFINITY) {
          strand.walk(reach.angle, reach.offset, true);
          strand.bend.jump(1);
        }
        strand.layOut();
      }
      if (this.it.time - strand.askedAt > WALK) strand.bend.target = 1;
    }
    if (strand.bend.value > 0.001 || strand.bend.target)
      strand.bendBy = bendTo(this.space, strand.line, strand.bendAt, {
        x: strand.pointX.value,
        y: strand.pointY.value,
      });
  }
}
