import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import type { Addressee, DenEngine, DenMessage, DenNeed, DenState } from "../model/engine";
import { asksToResume, asksToStop, stopChoice } from "../model/phrases";
import { ASKED_AGAIN, isAnswer, questionToRepeat, SETTLED } from "../model/typed";
import { Day } from "./day";
import { answer, file, move, needs, perform, ship } from "./happenings";
import { askWhichStop, carryOn, halt, stopEverything } from "./kill-switch";
import type { Piece } from "./pieces";
import {
  DEMO_SCENES,
  type DemoSceneId,
  HANDS,
  PROJECTS,
  SCRIPT,
  type ScriptLine,
  type StoryNeed,
} from "./story";
import { optionMeant, projectFrom, replyTo, titleFrom, typeFrom } from "./talk";

/**
 * The scripted engine: one invented day in three example factories, behind the same interface as
 * the live one. The introduction plays it (always labelled as an example), and the worlds are
 * built and checked against it. It never touches the server.
 */
export interface DemoEngine extends DenEngine {
  readonly scene: DemoSceneId;
  readonly playing: boolean;
  /** Opens the day at a scene: the state is replaced (`reset`), nothing before it is replayed. */
  go(scene: DemoSceneId): void;
  /** How far the factories go by themselves: with a scout, or only on what people ask for. */
  setFactory(factory: DenState["factory"]): void;
  /** A person is in charge from here on: the script stops speaking for them. */
  takeOver(): void;
  /** Makes a piece of work need an answer, for trying several at once. */
  raise(workId: string, need: StoryNeed, text: string): void;
  /** The orchestrator says a line of the caller's, such as one of the introduction's. */
  say(text: string, need?: DenNeed): DenMessage;
  /** The same in Markdown, written and read the way a real reply is. */
  sayMarkdown(markdown: string): void;
  /** Settles what a line of `say` asked. */
  close(needId: string, how: string): void;
  /**
   * The story waits, while somebody is being shown something: agents keep their hands busy, but
   * nothing new arrives, ships or asks for attention.
   */
  hold(on: boolean): void;
  play(): void;
  pause(): void;
  destroy(): void;
}

export interface DemoOptions {
  scene?: DemoSceneId;
  factory?: DenState["factory"];
  /** Starts running right away (default), or waits for `play`. */
  autostart?: boolean;
  /** The first words of the day instead of the story's own; null: none. */
  hello?: string | null;
  /** The story itself asks nothing of the person, for a caller that does the asking. */
  calm?: boolean;
}

/** Script lines that speak for the person: dropped once a real person has taken over. */
const FOR_THE_PERSON: ReadonlySet<ScriptLine["type"]> = new Set([
  "say",
  "reply",
  "answer",
  "askStop",
  "stop",
  "resume",
]);
/** Script lines that ask the person something. */
const ASKING: ReadonlySet<ScriptLine["type"]> = new Set(["need", "failed"]);
const TICK_MS = 50;
/** The most time taken in one step, in seconds: a page that stalled doesn't skip a scene. */
const MAX_STEP = 0.25;

export function createDemoEngine({
  scene: opening = "quiet",
  factory = "dark",
  autostart = true,
  hello,
  calm = false,
}: DemoOptions = {}): DemoEngine {
  const day = new Day(factory, hello);
  const { state, emitter } = day;
  let scene: DemoSceneId = opening;
  let timer: ReturnType<typeof setInterval> | undefined;
  let wantsToPlay = autostart;
  let held = false;

  /** What each turn ends with: whether someone speaks, and telling whoever renders. */
  function settle(): void {
    const speaks = state.speaking !== day.speaking || state.doing !== day.doing;
    state.speaking = day.speaking;
    state.doing = day.doing;
    if (emitter.takeDirty() || speaks) emitter.changed();
  }

  // ---- time ----------------------------------------------------------------------------------

  function advance(seconds: number): void {
    day.real += seconds;
    if (day.frozen || state.draining || held) day.extra += seconds;
    else {
      day.show += seconds;
      for (const line of day.dueLines(SCRIPT)) {
        if (calm && ASKING.has(line.type)) continue;
        if (day.inCharge === "script" || !FOR_THE_PERSON.has(line.type)) perform(day, line);
      }
    }
    state.now = day.now();
    scene = DEMO_SCENES.findLast((s) => s.at <= day.show)?.id ?? scene;
    if (!state.stopped) workOn(seconds);
    day.runDue();
    day.write(seconds);
    repeatQuestion();
  }

  /** After a reply to something else, the open question is the last thing on screen again. */
  function repeatQuestion(): void {
    if (day.speaking || day.asking("stop")) return;
    const open = questionToRepeat(state.messages);
    // Only the story's own questions: a caller of `say` repeats its lines itself.
    if (!open?.need?.workId) return;
    open.answered = ASKED_AGAIN;
    emitter.emit("answered", { message: open });
    day.say(open.text, open.need);
  }

  /** The agents' own time: work that finds its way, and what every agent's hands do. */
  function workOn(seconds: number): void {
    day.worked += seconds;
    // Finishing before a stop is what the person asked for, so that never waits.
    if (held && !state.draining) for (const p of day.pilots) p.at += seconds;
    const due = day.pilots.filter((p) => p.at <= day.worked).sort((a, b) => a.at - b.at);
    day.pilots = day.pilots.filter((p) => p.at > day.worked);
    for (const { id, to } of due) {
      const piece = day.piece(id);
      if (!piece || piece.work.need) continue;
      if (state.draining && piece.work.state === "waiting") continue;
      if (to !== "done") {
        move(day, piece, to);
        continue;
      }
      ship(day, piece);
      const { source, title, number } = piece.work;
      if (source === "you") day.replySoon(1, () => `${title} just shipped (#${number}).`);
    }
    if (state.draining && day.busy().length === 0) stopEverything(day, 0.4);
    for (const piece of day.pieces) {
      const { work } = piece;
      const hands = HANDS[work.step];
      if (work.state !== "working" || day.worked < piece.nextAct || !hands) continue;
      const act = hands[Math.floor(day.chance() * hands.length)];
      if (!act) continue;
      const [kind, label, weight] = act;
      piece.nextAct = day.worked + 1.3 + day.chance() * 3.4;
      work.doing = label;
      day.spend(work.projectId, weight * 0.05);
      emitter.emit("activity", { work, kind, label, weight });
    }
  }

  function start(): void {
    if (timer !== undefined || pageHidden()) return;
    let last = performance.now();
    timer = setInterval(() => {
      const now = performance.now();
      advance(Math.min(MAX_STEP, (now - last) / 1000));
      last = now;
      settle();
    }, TICK_MS);
  }

  function rest(): void {
    clearInterval(timer);
    timer = undefined;
  }

  const offHidden = onPageHidden(() => {
    if (pageHidden()) rest();
    else if (wantsToPlay) start();
  });

  function go(to: DemoSceneId): void {
    const at = DEMO_SCENES.find((s) => s.id === to)?.at ?? 0;
    // Catching up is silent: a view opens on what is true now, it never replays the day.
    emitter.silently(() => {
      day.open();
      while (day.show < at) advance(Math.min(MAX_STEP, at - day.show));
      day.finishWriting();
    });
    scene = to;
    state.speaking = day.speaking;
    state.doing = day.doing;
    emitter.emit("reset", {});
    settle();
  }

  // ---- what the person says ------------------------------------------------------------------

  /**
   * The same order as the live engine: stopping, the answers of the question they are for, starting
   * again, own words, and then the orchestrator.
   */
  function respond(text: string, to: Addressee): void {
    const needId = to === "orchestrator" ? null : to.need;
    const stop = day.asking("stop");
    const isForStop = stop?.need?.id === needId;
    const how = stop && (isForStop || asksToStop(text)) ? stopChoice(text, isForStop) : null;
    if (how) {
      halt(day, how, { byHand: true, said: text });
      return;
    }
    const piece = day.pieces.find((p) => p.work.need && p.work.need.id === needId);
    if (needId !== null && !isForStop && !piece && !asksToStop(text)) throw new Error(SETTLED);
    // Talking about something else answers an open stop question with a no.
    if (stop) {
      stop.answered = "Carry on";
      emitter.emit("answered", { message: stop });
    }
    if (asksToStop(text)) {
      day.hear(text);
      if (state.stopped)
        day.replySoon(0.5, () => "It's already stopped. Say go when you want it to carry on.");
      else day.soon(0.5, () => askWhichStop(day));
      return;
    }
    if (piece && settles(piece, text, { ownWords: false })) return;
    if ((state.stopped || state.draining) && asksToResume(text)) {
      day.hear(text);
      day.soon(0.3, () => carryOn(day, true));
      return;
    }
    if (piece && settles(piece, text, { ownWords: true })) return;
    const message = day.hear(text);
    const reply = replyTo(text, state);
    if (reply) day.replySoon(0.6, () => reply);
    else takeOn(text, message.id);
  }

  /** Whether the text was the answer to what this piece of work waits for. */
  function settles(piece: Piece, text: string, { ownWords }: { ownWords: boolean }): boolean {
    const { need } = piece.work;
    if (!need) return false;
    const isOwn = ownWords && isAnswer(need, text);
    const choice = optionMeant(need, text) ?? (isOwn ? text : null);
    if (choice === null) return false;
    answer(day, piece, choice, { byHand: true, said: text });
    return true;
  }

  /** A new piece of work, made out of the sentence itself. */
  function takeOn(text: string, messageId: string): void {
    const project = projectFrom(text, state.projects);
    const taken = [
      ...SCRIPT.flatMap((line) => (line.type === "file" ? [line] : [])),
      ...day.pieces.map(({ work }) => ({ id: work.id, number: work.number ?? 0 })),
    ].filter((w) => w.id.startsWith(`${project.id}-`));
    const number = Math.max(...taken.map((w) => w.number)) + 1;
    const held = state.stopped || state.draining;
    day.replySoon(0.6, () =>
      held
        ? `I've filed that with ${project.name} as #${number}. The factory is stopped, so it waits until you say go.`
        : `On it. I've given that to ${project.name} as #${number}, and I'll tell you when it ships.`,
    );
    const line = {
      id: `${project.id}-${number}`,
      number,
      workType: typeFrom(text),
      title: titleFrom(text),
      source: "you" as const,
    };
    day.soon(2.2, () => file(day, line, messageId, true));
  }

  const engine: DemoEngine = {
    state,
    get scene() {
      return scene;
    },
    get playing() {
      return timer !== undefined;
    },
    on: emitter.on,
    subscribe: emitter.subscribe,
    now: day.now,
    work: (id) => day.piece(id)?.work,
    async send(raw, to) {
      const text = raw.trim();
      if (!text) return;
      day.inCharge = "you";
      try {
        respond(text, to);
      } finally {
        settle();
      }
    },
    async choose(needId, optionId) {
      const piece = day.pieces.find((p) => p.work.need?.id === needId);
      if (piece) answer(day, piece, optionId, { byHand: true });
      else if (day.asking("stop")?.need?.id === needId)
        halt(day, optionId === "now" ? "now" : "drain", { byHand: true });
      settle();
    },
    loadEarlier() {},
    // The story asks one thing at a time, and it is on screen.
    recall() {},
    askStop() {
      day.inCharge = "you";
      askWhichStop(day);
      settle();
    },
    async stop(how) {
      halt(day, how, { byHand: true });
      settle();
    },
    async resume() {
      carryOn(day, true);
      settle();
    },
    go,
    setFactory(next) {
      if (next === day.factory) return;
      const software = next === "software";
      day.factory = next;
      state.factory = next;
      state.projects = state.projects.map((p, i) => ({
        ...p,
        mode: software ? "software_factory" : (PROJECTS[i]?.mode ?? p.mode),
        scout: software ? null : p.scout,
      }));
      emitter.emit("factory", { factory: next });
      settle();
    },
    takeOver() {
      day.inCharge = "you";
    },
    raise(workId, need, text) {
      const piece = day.piece(workId);
      if (piece) needs(day, piece, need, text, "needs");
      settle();
    },
    say(text, need) {
      const message = day.say(text, need ?? null);
      settle();
      return message;
    },
    sayMarkdown(markdown) {
      day.sayMarkdown(markdown);
      settle();
    },
    close(needId, how) {
      day.close(needId, how);
      settle();
    },
    hold(on) {
      held = on;
    },
    play() {
      wantsToPlay = true;
      start();
    },
    pause() {
      wantsToPlay = false;
      rest();
    },
    destroy() {
      wantsToPlay = false;
      rest();
      offHidden();
      emitter.clear();
    },
  };

  go(opening);
  if (autostart) start();
  return engine;
}
