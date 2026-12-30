import type { DenWork, MountWorld, WorldHost } from "../../model/engine";
import { plural } from "../../model/words";
import { DoingCue } from "../../talk/doing-cue";
import { AtWork } from "./at-work";
import "./exposure.css";
import "./talk/talk.css";
import "./talk/ask.css";
import "./talk/line.css";
import "./layouts.css";
import { Label } from "./label";
import { buildPage, make } from "./page";
import { clockText } from "./sky/day";
import { fromPole } from "./sky/layout";
import { Sky } from "./sky/sky";
import { Composer } from "./talk/composer";
import { Conversation } from "./talk/conversation";
import { createStopControl } from "./talk/stop-control";
import { Walk } from "./walk";

/** How long the name of new work and of work that shipped stays beside its star. */
const BORN_MS = 4200;
const SHIPPED_MS = 7400;

/**
 * Exposure: the factory's day as one long photograph of the night sky. Every piece of work draws its
 * own arc: its angle is the time of day, its brightness and colour are what happened to it, and where
 * it shipped it ends in a fixed star. The conversation is the still point everything turns around.
 */
export const mount: MountWorld = (host) => {
  const { root, engine } = host;
  const doing = new DoingCue(engine, { isStill: () => host.reduced });
  const page = buildPage(root, host.controls, doing.element);
  const stops: (() => void)[] = [() => doing.destroy()];

  const sky = new Sky(page.canvas, host, {
    drawn: (minute) => {
      showClock(minute);
      label.update();
      walk.follow();
      atWork.follow();
    },
    plateDone: (day, shipped) =>
      label.tellDay(day, `${plural(shipped, "change")} shipped`.replace(/^./, upper), 6400),
  });
  const label = new Label(page, sky, page.log);
  const atWork = new AtWork(page.atWork, sky);
  let asking: Conversation | null = null;
  const composer: Composer = new Composer({
    engine,
    page,
    question: () => asking?.question ?? null,
    isUnread: () => asking?.isUnread ?? false,
    reading: () => asking?.reading ?? null,
    leafs: (isBack) => asking?.leaf(isBack),
    resized: () => asking?.place(),
    writing: () => {
      sky.hurry();
      asking?.keepLight();
    },
  });

  let measured = "";
  const measure = (force = false) => {
    const { width, height } = root.getBoundingClientRect();
    // A keyboard on a phone covers part of the page: the sky makes room for it.
    const visible = Math.min(height, window.visualViewport?.height ?? height);
    const size = `${width} ${visible}`;
    if (!width || !visible || (size === measured && !force)) return false;
    measured = size;
    sky.resize(width, visible);
    applyLayout(root, sky);
    return true;
  };
  measure();

  const numberButton = (number: number) => {
    const work = findByNumber(engine.state.works, number);
    if (!work) return null;
    const button = make("button", "number", `#${number}`);
    button.type = "button";
    button.setAttribute("aria-label", `Show #${number}, ${work.title}`);
    const show = () => label.show(work.id, "number");
    const leave = () => label.leave("number");
    button.addEventListener("pointerenter", show);
    button.addEventListener("pointerleave", leave);
    button.addEventListener("focus", show);
    button.addEventListener("blur", leave);
    button.addEventListener("click", show);
    return button;
  };
  const conversation = new Conversation({ host, page, sky, composer, numberButton });
  asking = conversation;
  composer.look();
  /** The conversation asks one thing at a time; whoever reaches for another wants that one now. */
  const openQuestion = (workId: string) => {
    const show = () => conversation.showQuestion((need) => need.workId === workId);
    if (show()) return true;
    const need = engine.work(workId)?.need;
    if (!need) return false;
    engine.recall(need.id);
    return show();
  };
  const walk = new Walk({ engine, page, sky, label, open: openQuestion });

  const showClock = (minute: number) => {
    const { layout, state } = sky;
    // Between the conversation and the first arcs, in the direction of now.
    const atRim = layout.hub > 0;
    const [x, y] = fromPole(layout, atRim ? layout.hub + 17 : 0, atRim ? state.angle(minute) : 0);
    page.clock.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
    const text = clockText(state.day, minute);
    if (page.clock.textContent !== text) page.clock.textContent = text;
  };

  // ---- moments ---------------------------------------------------------------------------------

  stops.push(
    engine.on("filed", ({ work }) => {
      if (work.fromMessage === null) return;
      const limit = sky.layout.hub > 0 ? 1300 : 640;
      const letters = conversation.release(work.fromMessage, limit);
      sky.gather(work, letters, () => label.tell(work.id, "born", BORN_MS));
    }),
    engine.on("shipped", ({ work }) => {
      if (work.source === "you") label.tell(work.id, "shipped", SHIPPED_MS);
    }),
    engine.on("reset", () => label.hide()),
    createStopControl({
      engine,
      page,
      showQuestion: () => {
        // Nobody who wants to stop waits for the day to open.
        sky.hurry();
        return conversation.showQuestion((need) => need.kind === "stop");
      },
      failed: (text) => composer.say(text),
      leave: () => composer.focus(),
    }),
    listenToPointer(host, { sky, label, openQuestion, composer }),
  );

  // ---- the shell -------------------------------------------------------------------------------

  const showAwake = () => root.classList.toggle("awake", host.awake);
  showAwake();
  if (host.onAwake) stops.push(host.onAwake(showAwake));
  const onSize = () => {
    if (measure()) conversation.place();
  };
  const observer = new ResizeObserver(onSize);
  observer.observe(root);
  window.visualViewport?.addEventListener("resize", onSize);
  stops.push(() => {
    observer.disconnect();
    window.visualViewport?.removeEventListener("resize", onSize);
  });

  root.classList.add("opening");
  sky.openDay(
    (minute) => {
      page.opening.textContent = clockText(sky.state.day, minute);
    },
    () => {
      root.classList.remove("opening");
      conversation.place();
    },
  );

  return {
    focus: () => composer.focus(),
    destroy() {
      for (const stop of stops) stop();
      conversation.destroy();
      composer.destroy();
      walk.destroy();
      label.destroy();
      sky.destroy();
      root.classList.remove("opening", "awake", "pointing");
      root.replaceChildren();
    },
  };
};

const upper = (letter: string) => letter.toUpperCase();

/** Hands the layout to the stylesheet: the page around the sky follows it. */
function applyLayout(root: HTMLElement, sky: Sky): void {
  const { layout } = sky;
  root.dataset.layout = layout.shape;
  // The on-screen keyboard is up: only the conversation and the field keep their room.
  root.dataset.short = String(layout.shape === "phone" && layout.height < 520);
  const sizes = {
    height: layout.height,
    hub: layout.hub,
    "pole-x": layout.poleX,
    "pole-y": layout.poleY,
    horizon: layout.horizon,
  };
  for (const [name, value] of Object.entries(sizes)) {
    root.style.setProperty(`--plate-${name}`, `${value.toFixed(1)}px`);
  }
  const scale = layout.shape === "wide" ? Math.min(1.3, Math.max(0.9, layout.hub / 228)) : 1;
  root.style.setProperty("--plate-scale", scale.toFixed(3));
}

/** Two projects can both have a #12: work in flight is more likely what a sentence means. */
function findByNumber(works: DenWork[], number: number): DenWork | undefined {
  const named = works.filter((work) => work.number === number);
  return named.find((work) => work.finishedAt === null) ?? named.at(-1);
}

interface PointerParts {
  sky: Sky;
  label: Label;
  composer: Composer;
  openQuestion(workId: string): boolean;
}

/** Pointing at an arc names it; pressing a star that came down goes to its question. */
function listenToPointer(host: WorldHost, parts: PointerParts): () => void {
  const { root } = host;
  const { sky, label, openQuestion, composer } = parts;
  let leaving: ReturnType<typeof setTimeout> | undefined;

  const pieceAt = (event: PointerEvent, slack: number) => {
    const canvas = event.target instanceof HTMLCanvasElement;
    if (!canvas) return null;
    const corner = root.getBoundingClientRect();
    return sky.pick(event.clientX - corner.left, event.clientY - corner.top, slack);
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    clearTimeout(leaving);
    const piece = pieceAt(event, 13);
    root.classList.toggle("pointing", piece !== null);
    if (piece) label.show(piece.id, "pointer");
    else leaving = setTimeout(() => label.leave("pointer"), 90);
  };
  const onLeave = () => {
    root.classList.remove("pointing");
    label.leave("pointer");
  };
  const onDown = (event: PointerEvent) => {
    const touch = event.pointerType === "touch";
    const piece = pieceAt(event, touch ? 24 : 13);
    if (!(event.target instanceof HTMLCanvasElement)) return;
    if (piece?.work.need && openQuestion(piece.id)) {
      event.preventDefault();
      return;
    }
    if (!touch) {
      // Pressing the sky keeps the keyboard where it is: in the message field.
      event.preventDefault();
      composer.focus();
      return;
    }
    if (piece && piece.id !== label.current) label.show(piece.id, "tap");
    else label.hide();
  };
  root.addEventListener("pointermove", onMove);
  root.addEventListener("pointerleave", onLeave);
  root.addEventListener("pointerdown", onDown);
  return () => {
    clearTimeout(leaving);
    root.removeEventListener("pointermove", onMove);
    root.removeEventListener("pointerleave", onLeave);
    root.removeEventListener("pointerdown", onDown);
  };
}
