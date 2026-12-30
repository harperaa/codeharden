import type { DenEmitter } from "../model/emitter";
import type { DenEngine, DenMessage, DenNeed } from "../model/engine";
import type { GuideLine } from "./script";

/** How long a line stays the last one, so it can be read before the next: by its length. */
const readingMs = (text: string) =>
  Math.min(6_000, Math.max(1_600, 500 + text.split(/\s+/).length * 210));

/**
 * The guide's part of the conversation, set between the messages of the live engine. Several
 * things can happen within a second, and each deserves to be read, so its lines come one after
 * the other; they never come before what they tell has happened.
 */
export class GuideTalk {
  /** The guide's messages, each with the message of the live engine it came after. */
  private own: { message: DenMessage; after: string | null; room: object | undefined }[] = [];
  private byLine = new Map<string, DenMessage>();
  private queue: GuideLine[] = [];
  /** Shown when the person answered, and not yet back as a line. */
  private echoes: DenMessage[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ids = 0;
  private version = 0;
  /** A message of the live engine that isn't shown (`leaveOut`). */
  private left: string | null = null;
  private merged: { theirs: DenMessage[]; version: number; all: DenMessage[] } | null = null;

  constructor(
    private readonly engine: Pick<DenEngine, "state" | "now" | "room">,
    private readonly emitter: DenEmitter,
    /** Everything has been said: the question can come. */
    private readonly onQuiet: () => void,
  ) {}

  /** Whether more is about to be said. */
  get underway(): boolean {
    return this.queue.length > 0 || this.timer !== undefined;
  }

  /** The whole conversation; the same array until something is added. */
  get messages(): DenMessage[] {
    const theirs = this.engine.state.messages;
    // What the guide said is said where it said it, and in no other room.
    const { room } = this.engine;
    const own = this.own.filter((o) => o.room === room);
    if (own.length === 0) return theirs;
    const { merged } = this;
    if (merged?.theirs === theirs && merged.version === this.version) return merged.all;
    const known = new Set(theirs.map((m) => m.id));
    const after = Map.groupBy(own, (o) => (o.after && known.has(o.after) ? o.after : null));
    const all = [null, ...theirs].flatMap((m) => [
      ...(m && m.id !== this.left ? [m] : []),
      ...(after.get(m?.id ?? null)?.map((o) => o.message) ?? []),
    ]);
    this.merged = { theirs, version: this.version, all };
    return all;
  }

  /** The message a line of the script is shown as. */
  shownFor(lineId: string): DenMessage | undefined {
    return this.byLine.get(lineId);
  }

  private add(message: Omit<DenMessage, "id" | "streaming" | "answered">, line?: string) {
    const { messages } = this.engine.state;
    const before = line ? messages.findLast((m) => m.at <= message.at) : messages.at(-1);
    const made: DenMessage = {
      ...message,
      id: `guide-${++this.ids}`,
      streaming: false,
      answered: null,
    };
    this.own.push({ message: made, after: before?.id ?? null, room: this.engine.room });
    this.version += 1;
    this.emitter.emit("message", { message: made });
    return made;
  }

  private show(line: GuideLine, at = this.engine.now()): void {
    // What the person said is there already, in the words they used.
    const echo = line.from === "you" ? this.echoes.shift() : undefined;
    const { from, text } = line;
    const guide = from === "den" ? { guide: true } : {};
    this.byLine.set(line.id, echo ?? this.add({ from, text, at, need: null, ...guide }));
  }

  /** Leaves out what the live engine opened with: the guide says how things stand. */
  leaveOut(message: DenMessage): void {
    this.left = message.id;
    this.version += 1;
  }

  /** What was said before this page opened, each where it belongs in time. */
  recall(lines: GuideLine[]): void {
    for (const { id, from, text, at } of lines) {
      const guide = from === "den" ? { guide: true } : {};
      this.byLine.set(id, this.add({ from, text, at, need: null, ...guide }, id));
    }
  }

  /** The script as it is now: what is new in it is said, in its order. */
  tell(lines: GuideLine[]): void {
    const queued = new Set(this.queue.map((l) => l.id));
    this.queue.push(...lines.filter((l) => !this.byLine.has(l.id) && !queued.has(l.id)));
    if (this.timer === undefined) this.next();
  }

  private next(): void {
    this.timer = undefined;
    for (let line = this.queue.shift(); line; line = this.queue.shift()) {
      this.show(line);
      if (line.from === "you") continue;
      this.timer = setTimeout(() => {
        this.next();
        this.emitter.changed();
      }, readingMs(line.text));
      return;
    }
    this.onQuiet();
  }

  /** The guide says something of its own, which isn't part of the script. */
  say(text: string): DenMessage {
    return this.add({ from: "den", text, at: this.engine.now(), need: null, guide: true });
  }

  /** Asks; once answered, the message stands for the line it was. */
  ask(lineId: string, text: string, need: DenNeed): DenMessage {
    const message = this.add({ from: "den", text, at: this.engine.now(), need, guide: true });
    this.byLine.set(lineId, message);
    return message;
  }

  /** What the person said, shown at once. */
  hear(text: string): DenMessage {
    const message = this.add({ from: "you", text, at: this.engine.now(), need: null });
    this.echoes.push(message);
    return message;
  }

  /** What was said didn't get through: it was never said. */
  takeBack(message: DenMessage): void {
    this.own = this.own.filter((o) => o.message !== message);
    this.echoes = this.echoes.filter((echo) => echo !== message);
    this.version += 1;
  }

  /** The answer was taken, or refused: no later line stands for it any more. */
  settled(echo: DenMessage): void {
    if (!this.queue.some((l) => l.from === "you"))
      this.echoes = this.echoes.filter((e) => e !== echo);
  }

  destroy(): void {
    clearTimeout(this.timer);
    this.queue = [];
  }
}
