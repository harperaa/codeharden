import type { DenEventName, DenEvents, DenWork, MountWorld } from "../../model/engine";
import { DoingCue } from "../../talk/doing-cue";
import { scrollable } from "../../talk/keys";
import { Answers } from "./answers";
import { Composer } from "./composer";
import { Controls } from "./controls";
import { Conversation } from "./conversation";
import { make } from "./dom";
import { Hands } from "./hands";
import { Instrument } from "./instrument";
import { measureWords } from "./layout";
import { clamp } from "./math";
import * as moments from "./moments";
import { Renderer } from "./renderer";
import { Sound } from "./sound";
import { Space } from "./space";
import { Stage } from "./stage";
import "./strings.css";
import "./asked.css";
import "./line.css";
import { Tag } from "./tag";
import { WEAVING } from "./thread";

const MOST_PIXELS = 1.75;
/** The line you write on is this far down the view. */
const LINE_AT = { wide: 0.61, narrow: 0.66 };
/** The same while something long has to be read before it can be approved. */
const LOW_LINE = 0.84;
/** Kept free above the conversation, in pixels; more where the page's own links can stand. */
const EDGE = 14;
const LINKS = 46;
/** State that changed without an event is picked up this much later, at most once. */
const CATCH_UP_MS = 150;
const RECONCILE_MS = 2500;

/**
 * Strings: the factory is an instrument and every piece of work is one of its strings. They stand
 * in space around the conversation, run from beside you to main, and sound when their agent does
 * something. See `instrument.ts` for the strings and `moments.ts` for what happens to them.
 */
export const mount: MountWorld = (host) => {
  const { root, engine } = host;
  const space = new Space();
  space.still = host.reduced;
  const canvas = make("canvas", "strings", { "aria-hidden": "true" });
  root.append(canvas);

  const sound = new Sound(engine, space);
  const it = new Instrument(engine, space, sound);
  /** Work whose sentence is being pulled into a string right now. */
  const weaving = new Set<string>();

  // ---- the words -----------------------------------------------------------------------------

  let ready = false;
  /** Where the line is, from the top; lower while something long has to be read above it. */
  let lineY = 0;
  let freeHeight = 0;
  let isLow = false;
  const wordsMoved = () => {
    if (ready) stage.fit(measureWords(words, space));
  };
  const roomAbove = () => lineY - LINKS - (column.offsetHeight - conversation.log.offsetHeight);
  const lookedBack = () => {
    if (ready) answers.refresh();
  };
  const conversation: Conversation = new Conversation(
    engine,
    space,
    host.openLink,
    wordsMoved,
    lookedBack,
    () => (ready ? roomAbove() : Number.POSITIVE_INFINITY),
  );
  /** Amber on the line you write on: what you type there is what is waited for. */
  const lineWaits = () => {
    const need = ready ? answers.need : null;
    const waits = need && (!need.workId || composer.isAnswering);
    it.voice.toneTarget.asking = waits ? 0.5 : 0;
    if (ready) stage.request();
  };
  const composer = new Composer({
    engine,
    question: () => (ready ? answers.need : null),
    isUnread: () => ready && answers.isUnread,
    reading: () => (ready ? scrollable(answers.reading, conversation.log) : null),
    leafs: (isBack) => isBack && conversation.lookBack(),
    onChange: wordsMoved,
    onAnswering: lineWaits,
    onType: (x) => {
      it.voice.pluck((x + 60) / (space.width + 120), 0.9, 0.012);
      stage.request();
    },
  });
  const fail = (message: string) => composer.say(message);
  const answers = new Answers({
    engine,
    conversation,
    onFailed: fail,
    room: () => lineY - EDGE - (column.offsetHeight - answers.element.offsetHeight),
    roomAbove,
    onTall: (isTall) => {
      if (isTall === isLow) return;
      isLow = isTall;
      placeLine();
      conversation.arrange(false);
      wordsMoved();
    },
    onChange: () => {
      composer.look();
      lineWaits();
      wordsMoved();
    },
  });
  const controls = new Controls({
    host,
    engine,
    onAskStop: () => answers.expectFocus(),
    onFailed: fail,
    leave: () => composer.focus(),
  });
  const doing = new DoingCue(engine, { isStill: () => host.reduced, resized: () => wordsMoved() });
  const column = make("div", "talk");
  column.append(
    conversation.log,
    answers.element,
    doing.element,
    composer.notice,
    composer.element,
    controls.element,
  );
  const words = { root, column, conversation, answers, doing, composer, controls };
  root.append(column);

  // ---- the strings ---------------------------------------------------------------------------

  const renderer = Renderer.create(canvas, space);
  if (!renderer) queueMicrotask(() => host.giveUp(new Error("The strings can't be drawn here")));
  resizeSpace();
  conversation.fill();
  answers.refresh();
  const stage: Stage = new Stage({
    space,
    it,
    renderer,
    root,
    canvas,
    theme: () => host.theme,
    place: measureWords(words, space),
    onPicture: () => hands.follow(),
    onBroken: (reason) => host.giveUp(reason),
  });
  const hands = new Hands({
    ...{ root, engine, space, it, stage },
    leave: () => composer.focus(),
    canAsk: ({ need }) => need !== null && need.id !== answers.need?.id,
    ask: ({ need }) => {
      if (need) engine.recall(need.id);
      composer.focus();
    },
  });
  const tag = new Tag({ space, it, stage, place: () => measureWords(words, space) });
  it.sayBeside = tag.say;
  root.append(tag.element, hands.beads, hands.label);

  function resizeSpace(): void {
    // A phone's keyboard covers the page without making it smaller.
    const shown = window.visualViewport;
    const { width, height } = root.getBoundingClientRect();
    const free = shown && shown.height < height - 80 ? shown.height : height;
    space.resize(width, height, clamp(window.devicePixelRatio || 1, 1, MOST_PIXELS));
    freeHeight = free;
    placeLine();
    renderer?.resize();
  }
  function placeLine(): void {
    lineY = Math.round(freeHeight * (isLow ? LOW_LINE : LINE_AT[space.narrow ? "narrow" : "wide"]));
    column.style.setProperty("--line", `${lineY}px`);
  }
  const resize = () => {
    resizeSpace();
    composer.fit();
    conversation.arrange(false);
    answers.fit();
    stage.fit(measureWords(words, space), true);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(root);
  window.visualViewport?.addEventListener("resize", resize);

  // ---- what happens --------------------------------------------------------------------------

  /** New work: out of the sentence it came from when that is on screen, else a new string. */
  const file = (work: DenWork) => {
    const said = work.fromMessage && conversation.isInView(work.fromMessage);
    const element = said ? conversation.elementOf(work.fromMessage as string) : null;
    const woven =
      element &&
      !space.still &&
      stage.weave(element, (y) => {
        weaving.delete(work.id);
        setTimeout(() => element.classList.remove("woven"), 900);
        if (work.state === "dropped" || work.state === "done") return;
        const strand = moments.takeShape(it, work, y);
        sound.release(strand, 0.8);
        if (work.need) moments.ask(it, work);
        hands.refresh();
      });
    if (!woven) return moments.file(it, work);
    weaving.add(work.id);
    element.classList.add("woven");
    sound.weave(work, WEAVING);
  };

  const listening: (() => void)[] = [];
  const on = <K extends DenEventName>(name: K, run: (event: DenEvents[K]) => void) => {
    listening.push(
      engine.on(name, (event) => {
        run(event);
        stage.request();
      }),
    );
  };
  on("reset", () => {
    weaving.clear();
    tag.clear();
    stage.cut();
    it.reset();
    sound.reset();
    conversation.fill();
    answers.refresh();
    controls.refresh();
    hands.forget();
    hands.refresh();
    stage.fit(measureWords(words, space), true);
  });
  on("message", ({ message }) => {
    conversation.add(message);
    answers.refresh();
  });
  on("delta", ({ message, delta }) => {
    conversation.grow(message);
    moments.speak(it, delta.length);
  });
  on("said", ({ message }) => conversation.grow(message));
  on("answered", () => answers.refresh());
  on("earlier", ({ messages }) => conversation.putBefore(messages));
  on("filed", ({ work }) => file(work));
  on("step", ({ work }) => {
    // Work that had been given up and is taken up again has no string any more.
    if (it.working.has(work.id) || weaving.has(work.id)) moments.advance(it, work);
    else moments.file(it, work);
  });
  on("activity", ({ work, weight }) => moments.act(it, work, weight));
  on("needs", ({ work }) => moments.ask(it, work));
  on("settled", ({ work }) => moments.settle(it, work));
  on("failed", ({ work }) => moments.snap(it, work));
  on("shipped", ({ work }) => moments.ship(it, work));
  on("dropped", ({ work }) => {
    const strand = it.working.get(work.id);
    if (strand) moments.leave(it, strand, work.id, 2);
  });
  on("scout", ({ project, phase }) => it.scouts.look(project, phase));
  on("found", ({ project, count }) => it.scouts.found(project, count));
  on("factory", ({ factory }) => {
    const someone = factory === "software" ? 1 : 0;
    it.someone.tune(someone ? 0.34 : 0.2);
    if (space.still) it.someone.jump(someone);
    it.someone.target = someone;
    sound.changeRoom();
  });
  on("draining", () => it.sync());
  on("stopped", () => moments.stop(it));
  on("resumed", () => moments.resume(it));

  let catchingUp = 0;
  let reconciling = 0;
  const catchUp = () => {
    catchingUp = 0;
    it.sync();
    it.speaking.target = engine.state.speaking ? 1 : 0;
    controls.refresh();
    answers.refresh();
    hands.refresh();
    stage.request();
  };
  listening.push(
    engine.subscribe(() => {
      catchingUp ||= window.setTimeout(catchUp, CATCH_UP_MS);
      // Never put off again: where many agents work, something changes all the time.
      reconciling ||= window.setTimeout(() => {
        reconciling = 0;
        it.reconcile(weaving);
        stage.request();
      }, RECONCILE_MS);
    }),
    host.onAwake(() => {
      controls.refresh();
      if (host.awake) conversation.wake();
    }),
    host.onTheme(() => stage.recolour()),
    host.onMotion(() => {
      space.still = host.reduced;
      it.reset();
      stage.fit(measureWords(words, space), true);
    }),
  );
  host.addSetting(sound.setting);

  // The world opens on what is true now; only the instrument itself arrives.
  it.reset();
  ready = true;
  composer.look();
  stage.fit(measureWords(words, space), true);
  hands.refresh();
  root.classList.add("opening");
  const opened = setTimeout(() => root.classList.remove("opening"), 2200);
  stage.openUp();
  // The font may only now have its real width.
  void document.fonts?.ready.then(() => ready && resize());

  return {
    focus: () => composer.focus(),
    destroy() {
      ready = false;
      for (const stop of listening) stop();
      composer.destroy();
      doing.destroy();
      window.visualViewport?.removeEventListener("resize", resize);
      observer.disconnect();
      clearTimeout(opened);
      clearTimeout(catchingUp);
      clearTimeout(reconciling);
      hands.destroy();
      tag.destroy();
      conversation.destroy();
      stage.destroy();
      sound.destroy();
      renderer?.destroy();
      root.classList.remove("opening");
      root.replaceChildren();
    },
  };
};
