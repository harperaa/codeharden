import type { DenEngine, DenWork } from "../../../model/engine";
import { type Animator, ease, type RunOptions } from "./animator";
import { arrival } from "./journey";
import { mix, type Point } from "./math";
import type { Scout } from "./scout";
import type { ArcLook, SkyState } from "./sky-state";

export interface ReactionParts {
  state: SkyState;
  animator: Animator;
  scout: Scout;
  /** The work changed: expose its arcs again. */
  refresh(): void;
  /** Something small moved by itself, such as a twinkle. */
  stir(): void;
}

/** A light that has run past the end of its arc: all of the arc is lit. */
const WHOLE_ARC = 1e6;
/** With reduced motion, how long what shipped stays green before it cools. */
const STILL_GREEN_MS = 6500;

/** Turns what really happens into changes of the sky. Returns how to stop listening. */
export function reactToEngine(engine: DenEngine, parts: ReactionParts): () => void {
  const { state, animator, scout, refresh, stir } = parts;
  const { view } = state;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  type Fading = "down" | "boost" | "cooled" | "pulse" | "flight";
  const change = (look: ArcLook, key: Fading, from: number, to: number, ms: number) => {
    return (options: RunOptions = {}) => {
      look[key] = from;
      animator.run(ms, (u) => (look[key] = mix(from, to, u)), options);
    };
  };
  const flare = (look: ArcLook, from: number, ms: number) =>
    change(look, "boost", from, 1, ms)({ ease: ease.out });

  /** The hut lights when something needs you: the factory has called, and someone is home. */
  const callHome = (ms: number, delay: number) => {
    const from = state.called;
    const to = state.waiting().length > 0 ? 1 : 0;
    if (from === to) return;
    const options = { ease: ease.out, delay, smooth: to === 1 };
    animator.run(ms, (u) => (state.called = mix(from, to, u)), options);
  };

  const comeDown = ({ work }: { work: DenWork }) => {
    refresh();
    change(state.lookOf(work), "down", 0, 1, 1500)({ delay: 120 });
    callHome(700, 650);
  };

  const goBackUp = ({ work }: { work: DenWork }) => {
    refresh();
    callHome(3000, 2500);
    const look = state.lookOf(work);
    if (look.down === 0) return;
    const done = () => flare(look, 2.2, 700);
    change(look, "down", look.down, 0, 1500)({ delay: 160, done });
  };

  const ship = ({ work }: { work: DenWork }) => {
    refresh();
    const look = state.lookOf(work);
    const yours = work.source === "you";
    look.cooled = 0;
    look.down = 0;
    if (animator.reduced) {
      look.boost = yours ? 2.6 : 1;
      look.pulse = yours ? WHOLE_ARC : -1;
      const timer = setTimeout(() => {
        timers.delete(timer);
        Object.assign(look, { cooled: 1, boost: 1, pulse: -1 });
        refresh();
      }, STILL_GREEN_MS);
      timers.add(timer);
      return;
    }
    const flash = (strength: number) =>
      animator.run(460, (u) => (view.flash = strength * (1 - u)), { ease: ease.out });
    if (yours) {
      // The light runs from your message along the whole arc, which stays lit, and then the star
      // is fixed.
      look.boost = 4;
      const from = Math.max(0, state.minute(work.createdAt));
      const shipped = state.minute(work.finishedAt ?? engine.now());
      const to = arrival(from, shipped, state.day.minutes);
      change(
        look,
        "pulse",
        from - 14,
        to + 8,
        2000,
      )({
        ease: ease.soft,
        done: () => {
          look.pulse = WHOLE_ARC;
          flash(0.35);
          flare(look, 6, 4200);
          animator.run(4300, () => {}, { done: () => (look.pulse = -1) });
        },
      });
    } else {
      flash(0.14);
      flare(look, 5, 1500);
    }
    const delay = yours ? 4200 : 1600;
    change(look, "cooled", 0, 1, 5200)({ ease: ease.in, delay, smooth: false });
  };

  const drop = ({ work }: { work: DenWork }) => {
    refresh();
    callHome(3000, 1500);
    const look = state.lookOf(work);
    change(look, "down", look.down, 0, 900)();
    change(look, "cooled", 0, 1, 1600)({ smooth: false });
  };

  /** New work arrives from where it was found: the scout's glint, or a window in the valley. */
  const arrive = ({ work }: { work: DenWork }) => {
    refresh();
    if (work.source === "you" || state.opening) return;
    const look = state.lookOf(work);
    look.flightFrom = originOf(work, state, scout);
    change(look, "flight", 0, 1, 1500)({ done: () => flare(look, 2.4, 700) });
  };

  // ---- stopping and starting -----------------------------------------------------------------

  const close = () => {
    state.heldAt = state.clock();
    state.closing = true;
    scout.look(false);
    const closed = () => {
      state.closing = false;
      view.print = 1;
      refresh();
      animator.run(1100, (u) => (view.shutter = animator.reduced ? 0 : 1 - u), { delay: 170 });
    };
    animator.run(190, (u) => (view.shutter = u), { ease: ease.soft, done: closed });
  };

  const reopen = () => {
    if (state.heldAt === null) return refresh(); // it was only finishing, and carries on
    state.closed.push([state.heldAt, state.clock()]);
    state.heldAt = null;
    state.closing = false;
    const opened = () => {
      view.print = 0;
      refresh();
      const options = { ease: ease.soft, delay: 60 };
      animator.run(950, (u) => (view.shutter = animator.reduced ? 0 : 1 - u), options);
      for (const piece of state.pieces) {
        if (piece.end === null) flare(state.lookOf(piece.work), 3, 1900);
      }
    };
    animator.run(170, (u) => (view.shutter = u), { ease: ease.soft, done: opened });
  };

  const changeFactory = ({ factory }: { factory: "software" | "dark" }) => {
    const from = state.site;
    const to = factory === "dark" ? 1 : 0;
    state.leaving = to === 1;
    if (to === 0) scout.look(false);
    animator.run(to === 1 ? 4800 : 3200, (u) => (state.site = mix(from, to, u)), {
      ease: ease.linear,
      done: () => (state.leaving = false),
    });
  };

  const stops = [
    engine.on("step", refresh),
    engine.on("draining", refresh),
    engine.on("needs", comeDown),
    engine.on("failed", comeDown),
    engine.on("settled", goBackUp),
    engine.on("shipped", ship),
    engine.on("dropped", drop),
    engine.on("filed", arrive),
    engine.on("stopped", close),
    engine.on("resumed", reopen),
    engine.on("factory", changeFactory),
    engine.on("scout", ({ phase }) => {
      scout.look(phase !== null);
      stir();
    }),
    engine.on("found", () => {
      scout.find();
      stir();
    }),
    engine.on("activity", ({ work, weight }) => {
      if (animator.reduced || state.opening) return;
      state.lookOf(work).twinkle = { at: performance.now(), weight };
      stir();
    }),
  ];
  return () => {
    for (const stop of stops) stop();
    for (const timer of timers) clearTimeout(timer);
  };
}

function originOf(work: DenWork, state: SkyState, scout: Scout): Point {
  const { layout } = state;
  if (work.source === "scout") {
    return scout.take() ?? [layout.poleX + layout.width * 0.3, layout.horizon - 60];
  }
  const lit = state.homes.filter((home) => state.lightOf(home) > 0.5);
  const home = lit[Math.floor(work.seed * lit.length)];
  if (home) return [home.x, home.y];
  return [layout.poleX + (work.seed - 0.5) * layout.width * 0.7, layout.horizon + 6];
}
