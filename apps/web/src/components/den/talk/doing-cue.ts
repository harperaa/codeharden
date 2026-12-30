import type { DenDoing, DenEngine } from "../model/engine";
import { DoingLamps } from "./doing-lamps";
import "./doing-cue.css";

/** What is shown stays at least this long, so quick tool calls can be read. */
const LEAST_MS = 1100;
/** Between two turns, or two agents, it doesn't go and come back. */
const GRACE_MS = 600;
/** From here on it says for how long: before that nobody has begun to wonder. */
const COUNTS_FROM = 5;

/** "12 s", "3 min 05 s", "1 h 12 min". */
function lasted(seconds: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${two(seconds % 60)} s`;
  return `${Math.floor(minutes / 60)} h ${two(minutes % 60)} min`;
}

const make = (className: string, text = "") =>
  Object.assign(document.createElement("span"), { className, textContent: text });

const isSame = (a: DenDoing | null, b: DenDoing | null) =>
  a?.act === b?.act && a?.label === b?.label && a?.detail === b?.detail && a?.who === b?.who;

/**
 * Says that something is being done, what, and for how long, from the moment the person has spoken
 * until it is their turn again. It is the same in every world, right above where they write.
 */
export class DoingCue {
  readonly element = document.createElement("div");
  private readonly lamps: DoingLamps;
  private readonly words = make("den-doing-words");
  private readonly time = make("den-doing-time");
  /** For those who don't see it: that it began, and not every step. */
  private readonly spoken = make("sr-only");
  private shown: DenDoing | null = null;
  private shownAt = Number.NEGATIVE_INFINITY;
  private next: DenDoing[] = [];
  private turning: ReturnType<typeof setTimeout> | undefined;
  private leaving: ReturnType<typeof setTimeout> | undefined;
  private clock: ReturnType<typeof setInterval> | undefined;
  private readonly off: () => void;

  constructor(
    private readonly engine: DenEngine,
    private readonly on: {
      isStill: () => boolean;
      /** It takes room now, or gives it back. */
      resized?: () => void;
      /** Whether this world shows it now; without it, always. */
      isDue?: (doing: DenDoing) => boolean;
    },
  ) {
    this.lamps = new DoingLamps(on.isStill);
    const { element, lamps, words, time, spoken } = this;
    element.className = "den-doing";
    spoken.setAttribute("role", "status");
    for (const part of [words, time]) part.setAttribute("aria-hidden", "true");
    const line = make("den-doing-line");
    line.append(lamps.element, words, time);
    element.append(line, spoken);
    element.addEventListener("transitionend", (event) => {
      if (event.target === element) this.on.resized?.();
    });
    this.look();
    // Last: a world that fails to open must leave nothing behind that listens.
    this.off = engine.subscribe(() => this.look());
  }

  /** Whether it takes room now. */
  get isOn(): boolean {
    return this.shown !== null;
  }

  destroy(): void {
    this.off();
    clearTimeout(this.turning);
    clearTimeout(this.leaving);
    clearInterval(this.clock);
    this.lamps.stop();
    this.element.remove();
  }

  look(): void {
    const { doing } = this.engine.state;
    const due = doing && (this.on.isDue?.(doing) ?? true) ? doing : null;
    if (!due) {
      if (this.shown) this.leaving ??= setTimeout(() => this.hide(), GRACE_MS);
      return;
    }
    clearTimeout(this.leaving);
    this.leaving = undefined;
    // The same thing, still: only since when can have changed.
    if (isSame(due, this.next.at(-1) ?? this.shown)) {
      if (this.next.length === 0) this.shown = due;
      return;
    }
    // Of what came meanwhile the last thing somebody did, and what they do now.
    this.next = [...this.next.filter((d) => d.act !== "think").slice(-1), due];
    this.turn();
  }

  /** On to what is done now, once what is shown can have been read. */
  private turn(): void {
    clearTimeout(this.turning);
    const wait = this.shownAt + LEAST_MS - performance.now();
    if (this.shown && wait > 0) {
      this.turning = setTimeout(() => this.turn(), wait);
      return;
    }
    const doing = this.next.shift();
    if (doing) this.show(doing);
    if (this.next.length > 0) this.turning = setTimeout(() => this.turn(), LEAST_MS);
  }

  private show(doing: DenDoing): void {
    const { element, words, lamps, spoken } = this;
    const isNew = this.shown === null;
    if (this.shown?.who !== doing.who || isNew)
      spoken.textContent = doing.who === "chat" ? "Working on your answer" : "Agents are at work";
    this.shown = doing;
    this.shownAt = performance.now();
    element.dataset.who = doing.who;
    const line = make("den-doing-words-line");
    line.append(make("den-doing-label", doing.label));
    if (doing.detail) line.append(make("den-doing-detail", doing.detail));
    words.replaceChildren(line);
    lamps.show(doing.act);
    this.tick();
    this.clock ??= setInterval(() => this.tick(), 1000);
    if (!isNew) return;
    element.dataset.on = "";
    this.on.resized?.();
  }

  private hide(): void {
    this.leaving = undefined;
    clearTimeout(this.turning);
    clearInterval(this.clock);
    this.clock = undefined;
    this.next = [];
    this.shown = null;
    this.shownAt = Number.NEGATIVE_INFINITY;
    this.spoken.textContent = "";
    this.lamps.stop();
    delete this.element.dataset.on;
    this.on.resized?.();
  }

  private tick(): void {
    const since = this.shown?.since ?? null;
    const seconds = since === null ? 0 : Math.floor((this.engine.now() - since) / 1000);
    const text = seconds >= COUNTS_FROM ? lasted(seconds) : "";
    if (this.time.textContent !== text) this.time.textContent = text;
  }
}
