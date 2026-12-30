import type { GrainStream } from "../gl/grain-stream";
import type { Lamp } from "../gl/lamp";
import type { Letter, LetterStyle } from "../talk/letters";
import type { Casting } from "./casting";
import { AMBER } from "./colours";
import type { HallContext } from "./context";
import { HEAT, type PourPlan, planPour, shareAt } from "./grains";
import { clamp, mix, mix3, smooth, type Vec3 } from "./math";
import { RollingSound } from "./rolling-sound";
import type { HeldSound } from "./sound-port";
import type { Piece, Stage } from "./stage";
import type { Run } from "./timeline";

/** The most of a message that flies. What is beyond it goes dark with the rest of the page. */
export const MAX_LETTERS = 400;
/** Grains by how fine a picture the graphics card draws (`gl/quality.ts`). */
const GRAINS = [13_000, 13_000, 9000, 5500, 2500];
/** How far in front of you the page is, in the hall. */
const PAGE = 9;
/** The empty carriage: how long it rolls in from the dark behind you, and how long it waits. */
const CARRIAGE = { seconds: 1.7, waits: 0.3 };
/** Letters come apart this high above the floor. */
const APART_AT = 10.4;
/** After the last grain has settled the stream only has to sink into the block. */
const AFTERGLOW = 0.75;
/** Seconds in which it is finished when another request is waiting. */
const HURRIED = 0.9;

interface Written {
  letters: Letter[];
  style: LetterStyle;
}
/** What the hall does along the way. */
export interface PourSteps {
  /** Reads the letters off the page, right when they are about to leave it. */
  read: () => Written | null;
  /** The place has to be clear. */
  begin: () => void;
  /** The letters are off the page. */
  left: () => void;
  /** The block stands and has set. */
  done: () => void;
}
interface Pouring extends PourSteps {
  piece: Piece;
  plan: PourPlan;
  lamp: Lamp | null;
  run: Run | null;
  /** Its own clock, in seconds, and how fast that runs: faster once somebody else is waiting. */
  clock: number;
  pace: number;
  offThePage: boolean;
  closed: boolean;
  /** Where the empty carriage stops, and the wheels that take it there. */
  stopsAt: number;
  wheels: RollingSound;
  /** The grains on their way. */
  rush: HeldSound | null;
}

/**
 * Your sentence becomes work. It leaves the page letter by letter, bends over the hall, comes
 * apart into glowing grains above an empty carriage, and those same grains build the block from
 * the ground up. Nothing disappears and nothing appears.
 */
export class Pour {
  private readonly stream: GrainStream;
  private current: Pouring | null = null;
  private readonly waiting: { piece: Piece; steps: PourSteps }[] = [];

  constructor(
    private readonly hall: HallContext,
    private readonly stage: Stage,
    private readonly casting: Casting,
  ) {
    this.stream = hall.renderer.stream;
  }

  /** One after the other. While something waits, what is being built hurries to its end. */
  ask(piece: Piece, steps: PourSteps): void {
    piece.pouring = true;
    piece.hidden = true;
    this.stage.touch();
    this.waiting.push({ piece, steps });
    if (this.current || this.casting.busy) this.hurry();
    else this.next(false);
  }

  private hurry(): void {
    const { current } = this;
    if (current) current.pace = Math.max(1, (current.plan.ends - current.clock) / HURRIED);
    this.casting.hurry();
  }

  /** Starts the next one. `waited`: its words have been glowing on the page for a while. */
  private next(waited = true): void {
    const request = this.waiting.shift();
    if (!request) return;
    const { piece, steps } = request;
    if (this.current) this.end(this.current);
    piece.hidden = false;
    steps.begin();
    const written = steps.read();
    if (written?.letters.length) this.start(piece, steps, written, waited);
    else {
      piece.pouring = false;
      this.stage.touch();
      steps.done();
      this.next();
    }
    if (this.waiting.length) this.hurry();
  }

  private start(
    piece: Piece,
    steps: PourSteps,
    { letters, style }: Written,
    glowsAlready: boolean,
  ): void {
    const { timeline, renderer, font } = this.hall;
    const { x, z } = piece;
    const middle = letters.reduce((sum, letter) => sum + letter.x, 0) / letters.length;
    const top = Math.min(...letters.map((letter) => letter.y));
    const from = renderer.toHall(middle, top, PAGE);
    const space = {
      toHall: (px: number, py: number) => renderer.toHall(px, py, PAGE),
      metresPerPixel: renderer.metresTall(PAGE) / renderer.height,
      crest: [mix(from[0], x, 0.62), 15.5, mix(-PAGE, z, 0.7) + renderer.view.z * 0.3] as Vec3,
      above: [x, APART_AT, z] as Vec3,
    };
    const grains = GRAINS[renderer.quality] ?? 9000;
    const plan = planPour(letters, style, font, this.stream.canvas, space, grains);
    this.stream.load(plan);
    this.casting.begin(piece);
    const lamp = renderer.lamps.add({
      at: from,
      colour: AMBER,
      size: 1.5,
      haze: 0.14,
      bounce: 0.9,
      softness: 0.01,
    });
    const pouring: Pouring = {
      ...steps,
      piece,
      plan,
      lamp,
      run: null,
      clock: glowsAlready ? HEAT * 0.8 : 0,
      pace: 1,
      offThePage: false,
      closed: false,
      stopsAt: z,
      wheels: new RollingSound(this.hall, piece),
      rush: this.hall.sound?.hold("pour", [x, 5, z]) ?? null,
    };
    this.current = pouring;
    const path = [from, space.crest, space.above] as const;
    this.roll(pouring);
    let last = timeline.now;
    const step = () => {
      pouring.clock += (timeline.now - last) * pouring.pace;
      last = timeline.now;
      this.step(pouring, path);
    };
    pouring.run = timeline.run(Number.POSITIVE_INFINITY, step, { smooth: true });
  }

  /** The empty carriage rolls in out of the dark behind you, stops, and waits. */
  private roll({ piece, plan, clock, stopsAt }: Pouring): void {
    const stops = plan.starts - CARRIAGE.waits;
    const k = clamp((clock - stops + CARRIAGE.seconds) / CARRIAGE.seconds);
    const z = mix(this.stage.behind, stopsAt, 1 - (1 - k) ** 2.6);
    if (piece.z === z) return;
    piece.z = z;
    this.stage.touch();
  }

  private step(pouring: Pouring, path: readonly [Vec3, Vec3, Vec3]): void {
    const { plan, lamp, clock } = pouring;
    const share = shareAt(clock - plan.starts, plan.ends - plan.starts);
    this.stream.setClock(clock);
    this.roll(pouring);
    pouring.wheels.follow();
    this.hearGrains(pouring);
    if (!pouring.closed) this.casting.grow(share);
    if (lamp) this.carry(lamp, clock, share, plan, path);
    if (!pouring.offThePage && clock > HEAT * 0.35) {
      pouring.offThePage = true;
      pouring.left();
    }
    if (!pouring.closed && share === 1) {
      pouring.closed = true;
      pouring.rush?.stop();
      pouring.wheels.stop();
      this.casting.close(this.waiting.length > 0, () => {
        pouring.piece.pouring = false;
        pouring.done();
        this.next();
      });
    }
    if (clock > plan.ends + AFTERGLOW) this.end(pouring);
  }

  /** They are heard from the moment the first letter comes apart until the last grain is home. */
  private hearGrains({ rush, clock, plan, closed }: Pouring): void {
    const from = plan.starts - 0.7;
    if (clock > from && !closed) rush?.update(clamp((clock - from) / (plan.ends - from)));
  }

  /** The light of what is still in the air: along with the letters, then down as they come apart. */
  private carry(
    lamp: Lamp,
    seconds: number,
    share: number,
    plan: PourPlan,
    [page, crest, above]: readonly [Vec3, Vec3, Vec3],
  ): void {
    const middle = plan.starts + (plan.ends - plan.starts) * 0.35;
    const k = smooth(HEAT, middle, seconds);
    const over = mix3(mix3(page, crest, k), mix3(crest, above, k), k);
    const sinking = smooth(plan.starts - 0.2, plan.ends, seconds);
    this.hall.renderer.lamps.move(lamp, [over[0], over[1] - 2.5 * sinking, over[2]]);
    lamp.power = mix(2, 120, smooth(HEAT * 0.6, plan.starts, seconds)) * (1 - share);
  }

  private end(pouring: Pouring): void {
    this.hall.timeline.stop(pouring.run);
    pouring.rush?.stop();
    pouring.wheels.stop();
    this.hall.renderer.lamps.remove(pouring.lamp);
    this.stream.release();
    if (this.current === pouring) this.current = null;
  }

  reset(): void {
    this.waiting.length = 0;
    if (this.current) this.end(this.current);
  }
}
