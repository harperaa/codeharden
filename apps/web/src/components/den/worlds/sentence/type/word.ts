import { letters, type Token } from "../grammar/tokens";
import { shapeOf } from "./layout";
import { commonRun, createLetter, drawLetter, ease, glide, type Letter } from "./letters";
import { clamp, lerp } from "./metrics";

/**
 * One word on the page: letters that each hold their place, gain and lose weight, arrive by
 * gaining it and leave by losing it. A word moves as a whole; its letters move inside it only when
 * the word itself becomes another one (fourteen, fifteen).
 */
export interface Placed {
  key: string;
  token: Token;
  x: number;
  y: number;
  size: number;
  width: number;
  line: number;
  /** The weight it settles at. */
  rest: number;
  /** Part of the small text at the edge of the page. */
  isEdge: boolean;
}

/** What every word of a frame shares. */
export interface FrameContext {
  now: number;
  /** Reduced motion: states change by short fades, and nothing moves. */
  still: boolean;
  /** How hard the agents behind these ids worked at a moment, 0..1. */
  effort(ids: string[], at: number): number;
}

/** How a word arrives or changes. */
export interface Arrival {
  /** When what is new in it is said. */
  at: number;
  moveAt: number;
  duration: number;
  /** How hard it is said, 0..1, and the time between its letters. */
  crest: number;
  step: number;
}

/** What a word is doing, for the frame loop: nothing, changing weight, or moving. */
export type Busy = 0 | 1 | 2;

type Spot = [x: number, y: number, size: number];
interface Travel {
  from: Spot;
  to: Spot;
  at: number;
  duration: number;
  /** Drawn into another word instead of set down in a place. */
  isPull: boolean;
}

const PEAK = 735;
/** Milliseconds between one letter and the next as effort runs through a word. */
const LAG = 24;
/** How long the weight a word was said with takes to settle. */
const CREST_MS = 1100;

export class Word {
  readonly element = document.createElement("span");
  token!: Token;
  key = "";
  x = 0;
  y = 0;
  size = 0;
  live: string[] | null = null;
  /** Where in its phrase it starts, so that effort runs on through several words. */
  wave = 0;
  isAwake = true;
  isOver = false;
  private letters: Letter[] = [];
  private text = "";
  private rest = { from: 300, to: 300, at: 0, duration: 700 };
  private travel: Travel | null = null;
  private fallen: { at: number; drop: number; turn: number } | null = null;
  private crest = 0;
  private hot = 0;
  private isLeaving = false;
  private drawn = "";
  private fontSize = 0;

  constructor(layer: HTMLElement) {
    this.element.className = "sentence-word";
    layer.append(this.element);
  }

  /** Becomes what `placed` says. */
  become(placed: Placed, now: number, arrival: Arrival, still: boolean): void {
    const { token } = placed;
    const { centres } = shapeOf(token, placed.size);
    const isNew = !this.text;
    if (token.text !== this.text) this.spell(token.text, centres, now, arrival, isNew);
    this.standing().forEach((letter, i) => {
      const x = centres[i] ?? 0;
      if (Math.abs(letter.to - x) < 0.0004) return;
      letter.to = x;
      if (still || letter.opacity === 0) letter.x = letter.from = x;
      else {
        letter.from = letter.x;
        letter.movedAt = arrival.moveAt;
        letter.duration = arrival.duration;
      }
    });

    if (isNew) this.rest = { from: placed.rest, to: placed.rest, at: 0, duration: 700 };
    else if (placed.rest !== this.rest.to) {
      const at = Math.max(now, arrival.moveAt);
      this.rest = { from: this.restAt(now), to: placed.rest, at, duration: 700 };
    }
    this.standUp();
    this.goTo(placed, arrival, isNew || still);
    if (this.fontSize !== placed.size) {
      this.fontSize = placed.size;
      this.element.style.fontSize = `${placed.size}px`;
      this.drawn = "";
    }
    this.key = placed.key;
    this.token = token;
    this.live = token.live ?? (token.pulse ? [token.pulse] : null);
    this.setTone(token.tone);
    this.isAwake = true;
  }

  setTone(tone: Token["tone"]): void {
    if (tone) this.element.dataset.tone = tone;
    else delete this.element.dataset.tone;
  }
  setHot(on: boolean): void {
    if (this.hot === Number(on)) return;
    this.hot = Number(on);
    this.isAwake = true;
  }
  fall(at: number, drop: number, turn: number): void {
    this.fallen = { at, drop, turn };
    this.isAwake = true;
  }
  /** Everything it weighs drains away, whatever it was doing. */
  drain(now: number, duration: number): void {
    const letter = this.standing().find((one) => one.weight > 0);
    this.rest = { from: letter?.weight ?? this.restAt(now), to: 100, at: now, duration };
    this.live = null;
    this.isAwake = true;
  }
  /** Loses its weight and goes; `into` a place, when its weight is going somewhere. */
  leave(at: number, into: { x: number; y: number } | null = null): void {
    this.isLeaving = true;
    this.live = null;
    const standing = this.standing();
    const said = standing.filter((letter) => letter.bornAt !== null && letter.bornAt <= at);
    for (const letter of standing) if (!said.includes(letter)) letter.element.remove();
    this.letters = this.letters.filter((letter) => letter.goneAt !== null || said.includes(letter));
    said.forEach((letter, i) => {
      letter.goneAt = into ? at + 420 : at + i * 6;
    });
    if (into) {
      const to: Spot = [into.x, into.y, this.size * 0.12];
      this.travel = { from: [this.x, this.y, this.size], to, at, duration: 640, isPull: true };
    }
    this.isAwake = true;
  }

  /** Draws the word as it is now, and says how much there is still to do. */
  frame({ now, still, effort }: FrameContext): Busy {
    let busy: Busy = this.move(now) ? 2 : 0;
    const raise = (one: Busy) => {
      if (one > busy) busy = one;
    };
    if (this.rest.from !== this.rest.to && now < this.rest.at + this.rest.duration) raise(1);
    const rest = this.restAt(now) + this.hot * 110;
    const over = new Set<Letter>();
    this.letters.forEach((letter, i) => {
      if (letter.duration) {
        const p = clamp((now - letter.movedAt) / letter.duration);
        letter.x = lerp(letter.from, letter.to, glide(p));
        if (p < 1) raise(2);
        else letter.duration = 0;
      }
      if (letter.bornAt === null) return;
      const age = now - letter.bornAt;
      let opacity = clamp(age / (still ? 220 : 130));
      let push = 0;
      if (age < 260) raise(2);
      if (!still) {
        if (age < CREST_MS) {
          push = this.crest * Math.exp(-Math.max(0, age) / 250);
          raise(1);
        }
        const strength = this.live ? effort(this.live, now - (this.wave + i) * LAG) : 0;
        if (strength > 0.004) {
          push = 1 - (1 - push) * (1 - strength);
          raise(1);
        }
      }
      let weight = rest + (PEAK - rest) * push;
      if (letter.goneAt !== null) {
        const p = clamp((now - letter.goneAt) / (still ? 200 : 300));
        weight = lerp(weight, 100, p);
        opacity *= 1 - p;
        if (p < 1) raise(2);
        else over.add(letter);
      }
      drawLetter(letter, weight, opacity);
    });
    if (over.size) {
      for (const letter of over) letter.element.remove();
      this.letters = this.letters.filter((letter) => !over.has(letter));
    }
    if (this.isLeaving && !this.letters.length) {
      this.element.remove();
      this.isOver = true;
    }
    this.isAwake = busy > 0;
    return busy;
  }

  private standing(): Letter[] {
    return this.letters.filter((letter) => letter.goneAt === null);
  }
  private restAt(now: number): number {
    const { from, to, at, duration } = this.rest;
    return lerp(from, to, ease(clamp((now - at) / duration)));
  }
  /** Keeps the letters the two words share, lets the others go and brings the new ones. */
  private spell(
    text: string,
    centres: number[],
    now: number,
    arrival: Arrival,
    isNew: boolean,
  ): void {
    const before = this.standing();
    const parts = letters(text);
    const pairs = commonRun(before, parts, (letter, part) => letter.text === part);
    const kept = new Map(pairs.map(([i, j]) => [j, before[i] as Letter]));
    const staying = new Set(kept.values());
    const going = this.letters.filter((letter) => letter.goneAt !== null);
    for (const letter of before) {
      if (staying.has(letter)) continue;
      letter.goneAt = now + (isNew ? 0 : 40);
      going.push(letter);
    }
    let fresh = 0;
    const next = parts.map((part, i) => {
      const known = kept.get(i);
      if (known) return known;
      return createLetter(this.element, part, centres[i] ?? 0, arrival.at + arrival.step * fresh++);
    });
    this.letters = [...next, ...going];
    this.text = text;
    this.crest = arrival.crest;
  }
  /** Back on its feet, from where it had fallen to. */
  private standUp(): void {
    if (!this.fallen) return;
    this.y += this.fallen.drop * this.size;
    this.fallen = null;
  }
  private goTo(placed: Placed, { moveAt, duration }: Arrival, atOnce: boolean): void {
    const to: Spot = [placed.x, placed.y, placed.size];
    const [x, y, size] = this.travel?.to ?? [this.x, this.y, this.size];
    if (atOnce) {
      [this.x, this.y, this.size] = to;
      this.travel = null;
      return;
    }
    const isThere =
      Math.abs(to[0] - x) < 0.3 && Math.abs(to[1] - y) < 0.3 && Math.abs(to[2] - size) < 0.05;
    if (!isThere)
      this.travel = { from: [this.x, this.y, this.size], to, at: moveAt, duration, isPull: false };
  }
  private move(now: number): boolean {
    let isMoving = false;
    const { travel, fallen } = this;
    if (travel) {
      const p = clamp((now - travel.at) / travel.duration);
      const e = travel.isPull ? p ** 2.4 : glide(p);
      this.x = lerp(travel.from[0], travel.to[0], e);
      this.y = lerp(travel.from[1], travel.to[1], e);
      this.size = lerp(travel.from[2], travel.to[2], e);
      if (p < 1) isMoving = true;
      else this.travel = null;
    }
    let drop = 0;
    let turn = 0;
    if (fallen) {
      const p = clamp((now - fallen.at) / 520);
      // It falls, lands and comes back up a little, as something with weight does.
      const down = p < 0.55 ? (p / 0.55) ** 2 : 1 - Math.sin(((p - 0.55) / 0.45) * Math.PI) * 0.16;
      drop = fallen.drop * down * this.size;
      turn = fallen.turn * down;
      if (p < 1) isMoving = true;
    }
    const scale = this.size / (this.fontSize || 1);
    let drawn = `translate(${this.x.toFixed(2)}px,${(this.y + drop).toFixed(2)}px)`;
    if (turn) drawn += ` rotate(${turn.toFixed(3)}deg)`;
    if (Math.abs(scale - 1) > 0.0005) drawn += ` scale(${scale.toFixed(4)})`;
    if (drawn !== this.drawn) {
      this.drawn = drawn;
      this.element.style.transform = drawn;
    }
    return isMoving;
  }
}
