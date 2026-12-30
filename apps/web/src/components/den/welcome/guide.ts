import type { DemoEngine } from "../demo/engine";
import type { Addressee, DenEngine, DenMessage, DenNeed } from "../model/engine";
import { sameWords } from "../model/phrases";
import type { Pointed } from "../pointing";

/** A real button beside a line: it does the thing for whoever would rather not. */
export interface GuideOption {
  label: string;
  primary?: boolean;
  press: () => void;
}

/** One line of the introduction, which stays until the person has done what it asks. */
export interface GuideLine {
  say: string;
  /** Said again, shorter, when the conversation went somewhere else in the meantime. */
  again: string;
  options?: GuideOption[];
  /** What the line is about: it lights up until it is done. */
  point?: Pointed;
  /** Done already by the time it would be said: then it isn't. */
  unless?: () => boolean;
  /** Typing "yes" or "ok" presses the first option, and "no" the second. */
  agree?: boolean;
  /** Calls `done` once it has happened; returns how to stop watching. */
  until: (done: () => void) => () => void;
}

/** How long a person gets to read a line that was just finished, by its length. */
const readingMs = (text: string) => 700 + text.length * 24;
/** Whoever has done what a line asks has read it: only a breath, to see what came of it. */
const DONE_MS = 1_100;
/** Before a line comes back that something else was said over. */
const REMIND_MS = 2_600;
const AGREES = /^(ok|okay|yes|yeah|yep|sure|go|next|please|show me|let's go|start)\b/i;
const DECLINES = /^(no|nope|not now|no thanks|later)\b/i;

/**
 * The orchestrator's voice in the introduction, on top of the scripted engine: it says one line at
 * a time, waits until the person has done it, and stays out of the way of everything else they
 * say. `engine` is what the world gets: the scripted one, with the lines' buttons on it.
 */
export class Guide {
  readonly engine: DenEngine;
  private line: (GuideLine & { message: DenMessage }) | null = null;
  /** The last line whose person has done it. */
  private met: DenMessage | null = null;
  private said = 0;

  constructor(
    readonly demo: DemoEngine,
    private readonly signal: AbortSignal,
    private readonly onPoint: (at: Pointed | null) => void,
  ) {
    const { on, subscribe, now, work, recall, loadEarlier, askStop, stop, resume } = demo;
    // Once something else is being talked about, what was lit goes out. It lights up again when its
    // line is said again.
    demo.on("message", ({ message }) => {
      if (message !== this.line?.message) this.point(null);
    });
    this.engine = {
      get state() {
        return demo.state;
      },
      ...{ on, subscribe, now, work, recall, loadEarlier, askStop, stop, resume },
      send: (text, to) => this.send(text, to),
      choose: (needId, optionId) => this.choose(needId, optionId),
    };
  }

  private async send(text: string, to: Addressee): Promise<void> {
    const isForLine = to !== "orchestrator" && to.need === this.line?.message.need?.id;
    const meant = isForLine && this.optionMeant(text.trim());
    if (meant) {
      meant.press();
      return;
    }
    // They spoke for themselves: the button has nothing left to offer.
    this.retract();
    await this.demo.send(text, isForLine ? "orchestrator" : to);
  }

  /** The button that typed words stand for: its own words, or a plain yes or no. */
  private optionMeant(text: string): GuideOption | undefined {
    const { options = [], agree } = this.line ?? {};
    const exact = options.find((o) => sameWords(o.label, text));
    if (exact || !agree || text.length >= 24) return exact;
    const [first, second] = options;
    return AGREES.test(text) ? first : DECLINES.test(text) ? second : undefined;
  }

  private async choose(needId: string, optionId: string): Promise<void> {
    if (this.line?.message.need?.id === needId) this.line.options?.[Number(optionId)]?.press();
    else await this.demo.choose(needId, optionId);
  }

  /** Lights up one thing, and keeps the story from competing with it. */
  point(at: Pointed | null): void {
    this.demo.hold(at !== null);
    this.onPoint(at);
  }

  /** Calls `then` once the line on screen has been said in full. */
  whenSaid(then: () => void): () => void {
    return this.demo.on("said", ({ message }) => {
      if (message === this.line?.message) then();
    });
  }

  /** Says a line and waits until the person has done it. */
  async ask(line: GuideLine): Promise<void> {
    await this.read();
    // Nothing is said over a question they are answering.
    while (this.otherQuestion()) {
      await this.pause(200);
      await this.read();
    }
    if (line.unless?.()) {
      this.point(null);
      return;
    }
    const { demo, signal } = this;
    const stop = new AbortController();
    const offs: (() => void)[] = [];
    let reminder: ReturnType<typeof setTimeout> | undefined;
    const remind = () => {
      clearTimeout(reminder);
      reminder = setTimeout(() => {
        // Someone still talks, or something else waits for an answer: this can wait.
        if (demo.state.speaking || this.otherQuestion()) remind();
        else this.speak(line, line.again);
      }, REMIND_MS);
    };
    try {
      await new Promise<void>((resolve, reject) => {
        const end = () => reject(signal.reason);
        signal.addEventListener("abort", end, { once: true, signal: stop.signal });
        offs.push(line.until(resolve));
        offs.push(
          demo.on("said", ({ message }) => {
            if (message !== this.line?.message) remind();
          }),
        );
        this.speak(line, line.say);
      });
      this.met = this.line?.message ?? null;
    } finally {
      clearTimeout(reminder);
      stop.abort();
      for (const off of offs) off();
      this.point(null);
      this.retract();
    }
  }

  private speak(line: GuideLine, text: string): void {
    this.retract();
    const need: DenNeed | undefined = line.options && {
      id: `guide-${++this.said}`,
      kind: "question",
      workId: null,
      question: text,
      detail: null,
      options: line.options.map(({ label, primary }, i) => ({ id: String(i), label, primary })),
      freeText: false,
    };
    this.line = { ...line, message: this.demo.say(text, need) };
    this.point(line.point ?? null);
  }

  /** The line's buttons go once it is done, or said again. */
  private retract(): void {
    const id = this.line?.message.need?.id;
    this.line = null;
    if (id) this.demo.close(id, "Done");
  }

  private otherQuestion(): boolean {
    return this.demo.state.messages.some(
      (m) => m.need !== null && m.answered === null && m !== this.line?.message,
    );
  }

  /** Waits until nobody talks, and the last words could be read. */
  async read(): Promise<void> {
    const { state } = this.demo;
    for (;;) {
      while (state.speaking) await this.pause(120);
      const last = state.messages.at(-1);
      if (!last) return;
      const ms = last === this.met ? DONE_MS : readingMs(last.text);
      await this.pause(last.from === "you" ? 300 : ms);
      if (!state.speaking && state.messages.at(-1) === last) return;
    }
  }

  /** Waits; ends at once, by throwing, when the introduction is over. */
  pause(ms: number): Promise<void> {
    const { signal } = this;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const end = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", end);
        resolve();
      }, ms);
      signal.addEventListener("abort", end, { once: true });
    });
  }
}
