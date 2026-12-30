import type { DenEvents } from "../../../model/engine";
import { LAMP_SHAPE, type Lamp, type LampSpec } from "../gl/lamp";
import { ARC, BLUE, RED, WHITE } from "./colours";
import type { HallContext } from "./context";
import { clamp, flicker, mix, mix3, type Rgb, smooth, towards, type Vec3 } from "./math";
import { HALL } from "./plan";
import type { Piece, Stage } from "./stage";
import { isStation } from "./stations";

/** How bright a flash is: by its share of its time, and by the seconds since it began. */
type Level = (k: number, seconds: number) => number;
type Flash = LampSpec & { power: number };

const swell: Level = (k) => smooth(0, 0.3, k) * smooth(1, 0.55, k);

/** Turns what really happens to work into light. Everything here ends by itself. */
export class LightShow {
  private count = 0;
  /** Lamps burning now, so they can all go out at once. */
  private readonly burning = new Set<Lamp>();
  /** The last call on a piece that is still rolling: shown where it comes to a stand. */
  private readonly held = new Map<Piece, DenEvents["activity"]>();
  /** When something was last seen of the work on a piece, on the hall's clock. */
  private readonly seen = new WeakMap<Piece, number>();

  constructor(
    private readonly hall: HallContext,
    private readonly stage: Stage,
  ) {}

  /** A lamp that lives as long as its flash. */
  private flash(
    spec: Flash,
    seconds: number,
    level: Level,
    options: { move?: (lamp: Lamp, k: number) => void; smooth?: boolean; end?: () => void } = {},
  ): void {
    const { lamps } = this.hall.renderer;
    let lamp: Lamp | null = null;
    const step = (k: number, since: number) => {
      lamp ??= lamps.add({ ...spec, power: 0 });
      if (!lamp) return;
      this.burning.add(lamp);
      lamp.power = spec.power * level(k, since);
      options.move?.(lamp, k);
    };
    const end = () => {
      lamps.remove(lamp);
      if (lamp) this.burning.delete(lamp);
      options.end?.();
    };
    this.hall.timeline.run(seconds, step, { smooth: options.smooth, end });
  }

  reset(): void {
    for (const lamp of this.burning) this.hall.renderer.lamps.remove(lamp);
    this.burning.clear();
    this.held.clear();
  }

  arrived(piece: Piece): void {
    const event = this.held.get(piece);
    this.held.delete(piece);
    if (event && piece.work.state === "working") this.work(event);
  }

  /** One real tool call of an agent: one light of its own kind, then dark. */
  work(event: DenEvents["activity"]): void {
    const { work, kind, weight } = event;
    const piece = this.stage.get(work.id);
    if (!piece || piece.hidden || ["front", "poured", "leaving"].includes(piece.zone)) return;
    if (piece.journey) {
      this.held.set(piece, event);
      return;
    }
    this.seen.set(piece, this.hall.timeline.now);
    this.stage.shave(piece, weight);
    const seed = ++this.count * 0.618;
    const random = (n: number) => flicker(n * 7.3, seed);
    const side: 1 | -1 = random(1) > 0.5 ? 1 : -1;
    // The same arc looks as bright wherever along the line it burns.
    const near = clamp(piece.z / HALL.build, 0.3, 1.25) ** 1.35;
    const behind = random(2) > 0.36;
    const at: Vec3 = [
      piece.x + side * mix(1.4, 3.7, random(3)),
      mix(2.6, 6.4, random(4)),
      piece.z + (behind ? -2.5 : 2.5),
    ];
    const call = { piece, at, side, behind, near, weight, seed, random };
    if (kind === "edit") this.weld(call);
    else if (kind === "run") this.grind(call);
    else if (kind === "read") this.scan(call);
    else if (kind === "search") this.search(call);
    else this.think(call);
  }

  lastOn(piece: Piece): number {
    return this.seen.get(piece) ?? Number.NEGATIVE_INFINITY;
  }

  /**
   * An agent is at work on it and has said nothing for a while: a small arc behind the block. It
   * takes nothing off and is not to be heard, because no call of the agent stands behind it.
   */
  quietly(piece: Piece | null): void {
    if (!piece || piece.journey || piece.hidden || !isStation(piece.zone)) return;
    this.seen.set(piece, this.hall.timeline.now);
    const seed = ++this.count * 0.618;
    const near = clamp(piece.z / HALL.build, 0.3, 1.25) ** 1.35;
    const at: Vec3 = [piece.x + mix(-2.6, 2.6, flicker(seed, 3)), 2.4, piece.z + 2.3];
    const level: Level = (k, s) =>
      smooth(0, 0.1, k) * smooth(1, 0.5, k) * (flicker(s * 11, seed) > 0.35 ? 1 : 0.1);
    const spec = { at, colour: ARC, size: 0.3, softness: 0.005, bounce: 0.6, haze: 0.5 };
    this.flash({ ...spec, power: 150 * near, reach: 9, shareOf: 620 * near }, 1.3, level);
    const colour: Rgb = [2.4, 6.4, 13];
    const burst = { from: at, count: 7, direction: [0, 0.5, 0.4] as Vec3, speed: 4, colour };
    this.hall.renderer.sparks.throw(burst, this.hall.timeline.now);
  }

  /** Writing: an arc, stuttering. */
  private weld({ at, near, weight, seed, behind }: ToolCall): void {
    const { reduced, sound } = this.hall;
    const seconds = reduced ? 0.9 : mix(0.8, 1.5, weight);
    const stutter: Level = (k, s) => {
      const burning = flicker(s * 9, seed) > 0.24 ? 1 : 0.06;
      const arc = 0.55 + 0.6 * flicker(s * 31, seed);
      return smooth(0, 0.05, k) * smooth(1, 0.8, k) * burning * arc;
    };
    const level = reduced ? swell : stutter;
    const power = mix(260, 560, weight) * near;
    const spec = { at, colour: ARC, size: 0.3, softness: 0.005, bounce: 0.8, haze: 0.95 };
    this.flash({ ...spec, power, reach: 11, shareOf: 620 * near }, seconds, level);
    sound?.play("arc", { at, weight, seconds, level: (s) => level(s / seconds, s) });
    if (!reduced) this.throwSparks(at, 14, [0, 0.35, behind ? -0.2 : 0.5], 5, [3, 8, 16]);
  }

  /** Running tests, a build, a command: the heaviest thing here, with a shower of sparks. */
  private grind({ at, near, weight, seed, side, behind }: ToolCall): void {
    const { reduced, sound, timeline } = this.hall;
    const seconds = reduced ? 1.1 : 1.9;
    const bite: Level = (k, s) => {
      const pressed = 0.35 + 0.65 * Math.exp(-s * 2.4);
      return (
        smooth(0, 0.02, k) * smooth(1, 0.72, k) * pressed * (0.72 + 0.4 * flicker(s * 24, seed))
      );
    };
    const level = reduced ? swell : bite;
    const spec = { at, colour: ARC, size: 0.45, softness: 0.006, bounce: 0.8, haze: 0.85 };
    const power = 1100 * weight * near;
    this.flash({ ...spec, power, reach: 13, shareOf: 900 * near }, seconds, level);
    sound?.play("grind", { at, weight, seconds, level: (s) => level(s / seconds, s) });
    if (reduced) return;
    const direction: Vec3 = [side * 0.75, 0.75, behind ? 0.2 : 0.55];
    for (const delay of [0, 0.25, 0.6])
      timeline.after(delay, () =>
        this.throwSparks(at, delay ? 40 : 90, direction, 13, [5, 13, 26]),
      );
  }

  /** Reading: a thin sheet of light drawn across it. */
  private scan({ piece, near, side, weight }: ToolCall): void {
    const { reduced, sound } = this.hall;
    const from: Vec3 = [piece.x - side * 1.5, 12.4, piece.z + 5.5];
    const seconds = 1.7;
    const sheet = { shape: LAMP_SHAPE.sheet, width: 0.02, softness: 0.003 };
    const spec = { at: from, colour: BLUE, haze: 2.1, bounce: 0.1, reach: 26, ...sheet };
    this.flash({ ...spec, power: 420 * near, shareOf: 1000 * near }, seconds, swell, {
      move: (lamp, k) => {
        const angle = reduced ? 0.02 : mix(-0.42, 0.55, smooth(0, 1, k)) * side;
        lamp.direction = [Math.cos(angle), -Math.sin(angle) * 0.9, 0];
      },
    });
    sound?.play("scan", { at: from, weight, seconds, level: (s) => swell(s / seconds, s) });
  }

  /** Searching: a narrow beam that looks in two places, then stays on the piece. */
  private search({ piece, near, side, random, weight }: ToolCall): void {
    const { reduced, sound } = this.hall;
    const from: Vec3 = [piece.x + side * 8.5, 14.5, piece.z + 8];
    const looks: [Vec3, Vec3, Vec3] = [
      [piece.x + random(5) * 8 - 4, 3, piece.z - 2],
      [piece.x + random(6) * 4 - 2, 5, piece.z],
      [piece.x, 4, piece.z],
    ];
    const seconds = 1.7;
    const beam = { shape: LAMP_SHAPE.cone, width: 0.988, softness: 0.003 };
    const spec = { at: from, colour: BLUE, haze: 1.25, bounce: 0.06, reach: 60, ...beam };
    this.flash({ ...spec, power: 1250 * near, shareOf: 3200 * near }, seconds, swell, {
      move: (lamp, k) => {
        const along = reduced ? 2 : clamp(k * 2.3, 0, 2);
        const [first, second, last] = looks;
        const target =
          along < 1
            ? mix3(first, second, smooth(0.25, 0.8, along))
            : mix3(second, last, smooth(0.25, 0.8, along - 1));
        lamp.direction = towards(lamp.at, target);
      },
    });
    sound?.play("search", { at: from, weight, seconds });
  }

  /** Thinking: a low glow that comes and goes. */
  private think({ piece, side }: ToolCall): void {
    const at: Vec3 = [piece.x + side * 2, 7.4, piece.z + 2.6];
    const spec = { at, colour: BLUE, size: 2.2, softness: 0.01, reach: 12 };
    this.flash({ ...spec, power: 120 }, 2, (k) => Math.sin(k * Math.PI) ** 2);
  }

  private throwSparks(from: Vec3, count: number, direction: Vec3, speed: number, colour: Rgb) {
    const { renderer, timeline, sound } = this.hall;
    const landings = renderer.sparks.throw({ from, count, direction, speed, colour }, timeline.now);
    sound?.play("sparks", { at: [from[0], 0, from[2]], weight: count / 90, moments: landings });
  }

  /** A moving carrier shows a low, neutral light in the direction it goes. */
  rolling(piece: Piece, seconds: number, direction: 1 | -1): void {
    const ahead = (): Vec3 => [piece.x, 1, piece.z + direction * 3.2];
    const spec = { at: ahead(), colour: WHITE, size: 0.8, bounce: 0.7, haze: 0, shadows: false };
    const level: Level = (k) => smooth(0, 0.12, k) * smooth(1, 0.86, k);
    this.flash({ ...spec, power: 9 }, seconds, level, {
      smooth: true,
      move: (lamp) => {
        lamp.at = ahead();
      },
    });
  }

  /** A red lamp turns twice where it stopped. Clear, then quiet. */
  failed(piece: Piece): void {
    const { reduced, sound } = this.hall;
    const seconds = reduced ? 1 : 2.1;
    const at: Vec3 = [piece.x, 9.2, piece.z + 1.2];
    const level: Level = (k) => smooth(0, 0.08, k) * smooth(1, 0.8, k);
    const cone = { shape: LAMP_SHAPE.cone, width: 0.8, direction: [0, -0.2, 1] as Vec3 };
    this.flash({ at, colour: RED, power: 760, haze: 0.5, bounce: 0.25, ...cone }, seconds, level, {
      smooth: true,
      move: (lamp, k) => {
        const angle = reduced ? 0 : k * Math.PI * 4;
        lamp.direction = [Math.sin(angle) * 0.95, -0.3, Math.cos(angle) * 0.95];
      },
    });
    sound?.play("beacon", { at, seconds });
  }
}

interface ToolCall {
  piece: Piece;
  at: Vec3;
  side: 1 | -1;
  behind: boolean;
  near: number;
  weight: number;
  seed: number;
  random: (n: number) => number;
}
