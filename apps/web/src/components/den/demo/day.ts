import type { PipelineStep } from "@codeden/contracts";
import { readReply } from "../live/plain";
import { createEmitter } from "../model/emitter";
import {
  type DenDoing,
  type DenMessage,
  type DenNeed,
  type DenState,
  PLACE,
  type WorkState,
} from "../model/engine";
import { openingPiece, type Piece, rawItem } from "./pieces";
import { CLOCK, HELLO, OPENING, PROJECTS, type ScriptLine } from "./story";

/** Characters of the orchestrator's words that arrive per second. */
const TYPING_SPEED = 62;
const CHAT = { who: "chat", detail: null, since: null } as const;
const THINKING: DenDoing = { ...CHAT, act: "think", label: "Thinking" };
const WRITING: DenDoing = { ...CHAT, act: "write", label: "Writing" };

/**
 * The example's day so far: its clock, work, conversation and what is due. `happenings.ts` and
 * `kill-switch.ts` change it; `engine.ts` lets the time pass and speaks to the worlds.
 */
export class Day {
  readonly state = {} as DenState;
  readonly emitter = createEmitter();
  readonly dayStart = new Date().setHours(0, 0, 0, 0);
  factory: DenState["factory"];
  pieces: Piece[] = [];
  /** Seconds of the show, of real time, and of time the factory was not stopped. */
  show = 0;
  real = 0;
  worked = 0;
  /** Seconds that passed while the script stood still. */
  extra = 0;
  /** Who speaks for the person: the script, until a real one has done something. */
  inCharge: "script" | "you" = "script";
  /** The person stopped the factory: the script stands still until they start it again. */
  frozen = false;
  /** Work that finds its own way: when it moves on, in seconds of work time. */
  pilots: { at: number; id: string; to: PipelineStep }[] = [];
  /** Needs waiting for their turn in the conversation: it asks one thing at a time. */
  unasked: { need: DenNeed; text: string }[] = [];
  /** The spoken lines of the script that work came from, by their tag. */
  tags = new Map<string, string>();
  private nextLine = 0;
  private queue: { at: number; run: () => void }[] = [];
  /** Messages still being written, with their whole text. */
  private writing: {
    message: DenMessage;
    text: string;
    arrived: number;
    isMarkdown?: boolean;
  }[] = [];
  /** Replies on their way: the orchestrator is thinking. */
  private thinking = 0;
  private ids = 0;
  private random = 0;

  /** `hello`: the first words of the day, or null to open on an empty conversation. */
  constructor(
    factory: DenState["factory"],
    private readonly hello: string | null = HELLO,
  ) {
    this.factory = factory;
  }

  /** Starts the day over, as it was when the story opens. */
  open(): void {
    const { factory, dayStart } = this;
    const software = factory === "software";
    this.show = this.real = this.worked = this.extra = 0;
    this.nextLine = this.ids = this.thinking = 0;
    this.pilots = [];
    this.queue = [];
    this.writing = [];
    this.unasked = [];
    this.tags = new Map();
    this.inCharge = "script";
    this.frozen = false;
    this.random = 20261224;
    this.pieces = OPENING.map((w) =>
      openingPiece(w, { dayStart, software, nextAct: this.chance() * 3 }),
    );
    Object.assign(this.state, {
      now: this.now(),
      dayStart,
      factory,
      projects: PROJECTS.map((p) => ({
        id: p.id,
        name: p.name,
        mode: software ? "software_factory" : p.mode,
        loopState: "building",
        killSwitch: false,
        stoppedInDen: false,
        drained: false,
        mergedToday: 0,
        stillRunning: [],
        pausedReason: null,
        scout: null,
        spendToday: { tokens: 0, usd: p.spentUsd },
        dailyBudget: { usd: p.budgetUsd },
      })),
      messages: this.hello === null ? [] : [this.message("den", this.hello)],
      stopped: false,
      draining: false,
      partner: "the orchestrator",
      speaking: false,
      doing: null,
      earlier: false,
      offline: false,
    } satisfies Partial<DenState>);
    this.count();
  }

  // ---- time ----------------------------------------------------------------------------------

  now = (): number => this.dayStart + this.minute() * 60_000;

  private minute(): number {
    const next = Math.max(
      1,
      CLOCK.findIndex(([t]) => t > this.show),
    );
    const [from, minute] = CLOCK[next - 1] as [number, number];
    const [to, nextMinute] = CLOCK[next] as [number, number];
    const part = (this.show - from) / (to - from);
    return minute + part * (nextMinute - minute) + this.extra / 60;
  }

  /** A number from 0 to 1, the same ones every time the day is opened. */
  chance(): number {
    this.random = (Math.imul(this.random, 1664525) + 1013904223) >>> 0;
    return this.random / 4294967296;
  }

  /** The lines of the script whose time has come since the last call. */
  dueLines(script: ScriptLine[]): ScriptLine[] {
    const from = this.nextLine;
    while ((script[this.nextLine]?.t ?? Number.POSITIVE_INFINITY) <= this.show) this.nextLine++;
    return script.slice(from, this.nextLine);
  }

  soon(seconds: number, run: () => void): void {
    this.queue.push({ at: this.real + seconds, run });
  }

  runDue(): void {
    const due = this.queue.filter((q) => q.at <= this.real);
    this.queue = this.queue.filter((q) => q.at > this.real);
    for (const { run } of due) run();
  }

  // ---- the conversation ----------------------------------------------------------------------

  nextId(): number {
    return ++this.ids;
  }

  private message(from: DenMessage["from"], text: string, need: DenNeed | null = null): DenMessage {
    const id = `m${this.nextId()}`;
    return { id, from, text, streaming: false, at: this.now(), need, answered: null };
  }

  private add(message: DenMessage): void {
    this.state.messages = [...this.state.messages, message];
    this.emitter.emit("message", { message });
  }

  /** The person says something. */
  hear(text: string): DenMessage {
    const message = this.message("you", text);
    this.add(message);
    return message;
  }

  /** The orchestrator starts to write something. */
  say(text: string, need: DenNeed | null = null): DenMessage {
    const message = { ...this.message("den", "", need), streaming: true };
    this.writing.push({ message, text, arrived: 0 });
    this.add(message);
    return message;
  }

  /** The same, written in Markdown as the real one writes, and read the same way. */
  sayMarkdown(markdown: string): void {
    const message = { ...this.message("den", ""), streaming: true };
    this.writing.push({ message, text: markdown, arrived: 0, isMarkdown: true });
    this.add(message);
  }

  replySoon(seconds: number, reply: () => string): void {
    this.thinking++;
    this.soon(seconds, () => {
      this.thinking--;
      this.say(reply());
    });
  }

  /** The same two objects every time, so a change of what is done is a change of the object. */
  get doing(): DenDoing | null {
    if (this.writing.length > 0) return WRITING;
    return this.thinking > 0 ? THINKING : null;
  }

  get speaking(): boolean {
    return this.writing.length > 0 || this.thinking > 0;
  }

  /** The orchestrator's words arrive as they are written, a message at a time. */
  write(seconds: number): void {
    const line = this.writing[0];
    if (!line) return;
    const { message, text } = line;
    line.arrived = Math.min(text.length, line.arrived + seconds * TYPING_SPEED);
    const whole = line.arrived >= text.length;
    if (line.isMarkdown) {
      const written = text.slice(0, line.arrived);
      const before = message.text;
      Object.assign(message, readReply(written, !whole), { markdown: written });
      this.emitter.emit("delta", { message, delta: message.text.slice(before.length) });
    }
    const upTo = line.isMarkdown
      ? 0
      : whole
        ? text.length
        : text.lastIndexOf(" ", Math.floor(line.arrived));
    if (upTo > message.text.length) {
      const delta = text.slice(message.text.length, upTo);
      message.text = text.slice(0, upTo);
      this.emitter.emit("delta", { message, delta });
    }
    if (!whole) return;
    this.writing.shift();
    message.streaming = false;
    this.emitter.emit("said", { message });
  }

  /** Settles a question that belongs to no piece of work: it is no longer asked. */
  close(needId: string, how: string): void {
    const message = this.state.messages.find((m) => m.need?.id === needId && m.answered === null);
    if (!message) return;
    message.answered = how;
    this.emitter.emit("answered", { message });
  }

  /** Everything that was being written is there at once. */
  finishWriting(): void {
    for (const { message, text, isMarkdown } of this.writing)
      Object.assign(message, isMarkdown ? { ...readReply(text), markdown: text } : { text }, {
        streaming: false,
      });
    this.writing = [];
  }

  /** The latest message whose question is still open. */
  asking(about: "stop" | "work"): DenMessage | undefined {
    return this.state.messages.findLast(
      (m) => m.need && m.answered === null && (m.need.kind === "stop") === (about === "stop"),
    );
  }

  // ---- the work ------------------------------------------------------------------------------

  piece(id: string): Piece | undefined {
    return this.pieces.find((p) => p.work.id === id);
  }

  busy(): Piece[] {
    return this.pieces.filter((p) => p.work.state === "working" || p.work.state === "checking");
  }

  /** Puts a piece of work in a step and a state, and writes its day down. */
  mark(piece: Piece, step: PipelineStep, state: WorkState): void {
    const { work } = piece;
    const now = this.now();
    const over = state === "done" || state === "dropped";
    const last = work.trail.at(-1);
    if (last && last.to === null) last.to = now;
    const worked = state === "working" || state === "checking";
    if (!over) work.trail.push({ step, state, worked, from: now, to: null });
    work.step = step;
    work.state = state;
    work.place = PLACE[step];
    work.finishedAt = over ? now : null;
    if (state !== "working") work.doing = null;
    piece.nextAct = this.worked + 0.6 + this.chance() * 2;
    work.raw = rawItem(work);
    this.count();
  }

  private count(): void {
    const works = this.pieces.map((p) => p.work);
    const by = (state: WorkState) => works.filter((w) => w.state === state).length;
    this.state.works = works;
    this.state.today = {
      merged: by("done"),
      working: by("working"),
      queued: by("waiting"),
      checking: by("checking"),
      needsYou: works.filter((w) => w.need).length,
      inFlight: works.length - by("done") - by("dropped") - by("waiting"),
      spendUsd: this.state.projects.reduce((sum, p) => sum + p.spendToday.usd, 0),
      budgetUsd: this.state.projects.reduce((sum, p) => sum + (p.dailyBudget.usd ?? 0), 0),
    };
  }

  spend(projectId: string, usd: number): void {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (project) project.spendToday = { tokens: 0, usd: project.spendToday.usd + usd };
    this.state.today.spendUsd += usd;
  }
}
