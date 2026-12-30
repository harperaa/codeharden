import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import type { DenWork, WorldHost } from "../../../model/engine";
import { type Camera, createCamera } from "../gl/camera";
import { Animator, ease } from "./animator";
import { dateText, FOREVER } from "./day";
import { Frames } from "./frames";
import type { Layout } from "./layout";
import { clamp, mix, type Point } from "./math";
import { type Palette, paletteFor } from "./palette";
import { pickPiece } from "./pick";
import { Picture } from "./picture";
import type { Piece } from "./pieces";
import { takeOutPlate } from "./plate-change";
import { reactToEngine } from "./reactions";
import { Scout } from "./scout";
import { SkyState } from "./sky-state";
import type { LetterPoint } from "./swarm";
import { type Closed, closedHours, TRAIL_FLOATS, writeTrails } from "./trails";
import { DayOpening, type Focus, followClock, lightTheSite, type Step, stepBack } from "./turning";

const MAX_RATIO = 1.75;
const MAX_STRETCHES = 9000;
/** The sky has moved enough to draw it again once its rim has moved this far, in pixels. */
const VISIBLE_STEP = 0.4;
/** Longer than this without a picture, and the page was asleep. */
const SLEPT_MS = 60_000;
const FADE_MS = 340;

export interface SkyHooks {
  /** After every new picture, with the minute it shows. */
  drawn(minute: number): void;
  /** The day is over and its plate is taken out: which day, and how much shipped on it. */
  plateDone(day: string, shipped: number): void;
}

/**
 * The living picture: the factory's day as one long exposure of the night sky. Everything in it is a
 * function of the engine's state, its clock and a few timed changes. When nothing changes, nothing
 * is drawn; the sky turns one degree in four minutes, which is a new picture every few seconds, or
 * one a second while the stars of work under way travel on.
 */
export class Sky {
  readonly state: SkyState;
  private readonly animator = new Animator(() => this.wake(true));
  private readonly scout = new Scout();
  private readonly frames: Frames;
  private readonly picture: Picture;
  private readonly trails = new Float32Array(TRAIL_FLOATS * MAX_STRETCHES);
  private readonly stops: (() => void)[] = [];
  private camera: Camera | null = null;
  private palette: Palette;
  private opening: DayOpening | null = null;
  private focus: Focus | null = null;
  /** The work changed since its arcs were written. `fresh`: the places are all new as well. */
  private stale = true;
  private fresh = true;
  /** With reduced motion each new picture fades in over the last one: when that began. */
  private fadingSince: number | null = null;
  private last = 0;
  private signature = "";
  private checked = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly host: WorldHost,
    private readonly hooks: SkyHooks,
  ) {
    this.camera = createCamera(canvas);
    if (!this.camera) throw new Error("This browser can't draw WebGL 2");
    this.frames = new Frames(canvas, this.frame, host.giveUp);
    this.state = new SkyState(host.engine);
    this.picture = new Picture(this.state, this.scout);
    this.palette = paletteFor(host.theme, host.root);
    this.animator.reduced = host.reduced;
    this.applyTheme();
    this.listen();
  }

  get layout(): Layout {
    return this.state.layout;
  }

  destroy(): void {
    for (const stop of this.stops) stop();
    this.frames.stop();
    this.animator.clear();
    this.camera?.destroy();
    this.camera = null;
  }

  // ---- what the rest of the world asks of it -------------------------------------------------

  resize(width: number, height: number): void {
    this.state.resize(width, height);
    this.camera?.resize(this.layout, this.ratio);
    this.fresh = true;
    this.fadingSince = null;
    this.refresh();
  }

  /** Lets the day expose itself, with `tell` for the running clock. */
  openDay(tell: (minute: number) => void, done: () => void): void {
    if (this.host.reduced) {
      done();
      return;
    }
    this.opening = new DayOpening(this.state, tell, done);
    this.wake(true);
  }

  hurry(): void {
    this.opening?.hurry();
  }

  /** Where what needs you hangs, right above the words that say so: those about `workId`. */
  hangAt(x: number, y: number, workId: string | null): void {
    this.state.asking = workId;
    const from = this.state.hang;
    if (!from || this.host.reduced) {
      this.state.hang = [x, y];
      this.wake(true);
      return;
    }
    if (Math.hypot(from[0] - x, from[1] - y) < 1) {
      this.wake(false);
      return;
    }
    this.animator.run(700, (u) => {
      this.state.hang = [mix(from[0], x, u), mix(from[1], y, u)];
    });
  }

  /** The letters of a sentence leave the page and become the star of the work it asked for. */
  gather(work: DenWork, points: LetterPoint[], arrived: () => void): void {
    if (this.host.reduced || points.length === 0) {
      arrived();
      return;
    }
    const { view } = this.state;
    const look = this.state.lookOf(work);
    const brighten = (u: number) => {
      look.boost = mix(6, 1, u);
    };
    const flash = (u: number) => {
      view.flash = 0.22 * (1 - u);
    };
    look.born = 0;
    this.picture.swarms.push({
      workId: work.id,
      points,
      flights: new Map(),
      at: performance.now(),
      arrived: () => {
        this.animator.run(2600, brighten, { ease: ease.out });
        this.animator.run(700, flash, { ease: ease.out });
        arrived();
      },
    });
    this.wake(true);
  }

  /** Somebody is here, talking: the hut's window is lit. */
  talk(here: boolean): void {
    const from = this.state.talking;
    const to = here ? 1 : 0;
    if (Math.abs(from - to) < 0.01) return;
    const light = (u: number) => {
      this.state.talking = mix(from, to, u);
    };
    this.animator.run(here ? 500 : 2600, light, { smooth: here });
  }

  /** Lets one arc stand out; the others keep `others` of their light. */
  isolate(id: string | null, others = 0.2): void {
    this.focus = id === null ? null : { id, others };
    this.wake(true);
  }

  pick(x: number, y: number, slack: number): Piece | null {
    return pickPiece(this.state, x, y, slack);
  }

  placeOf(piece: Piece): Point {
    return this.state.placeOf(piece);
  }

  /** The angle of its star, for what is written beside it. */
  angleOf(piece: Piece): number {
    return this.state.angle(this.state.headMinute(piece));
  }

  // ---- drawing -------------------------------------------------------------------------------

  private get ratio(): number {
    return Math.min(window.devicePixelRatio || 1, MAX_RATIO);
  }

  private wake(smoothly: boolean): void {
    if (this.camera) this.frames.wake(smoothly);
  }

  private frame = (now: number) => {
    const { camera } = this;
    if (!camera) return;
    if (this.fadingSince !== null) this.fadeOn(camera, now, this.fadingSince);
    else this.draw(camera, now);
  };

  private fadeOn(camera: Camera, now: number, since: number): void {
    const u = clamp((now - since) / FADE_MS);
    camera.develop(this.state.view, ease.soft(u));
    if (u >= 1) this.fadingSince = null;
    if (u < 1 || this.stale) this.wake(true);
  }

  private draw(camera: Camera, now: number): void {
    const { state } = this;
    const { view } = state;
    const { reduced } = this.host;
    const step: Step = {
      now,
      seconds: Math.min(0.4, (now - this.last) / 1000),
      slept: now - this.last > SLEPT_MS,
      reduced,
    };
    this.last = now;
    const changes = this.animator.step(now);
    lightTheSite(state);
    let smoothly = changes.smooth || state.leaving;
    let moving = changes.active;
    if (!state.frozen) {
      smoothly = this.turn(step) || smoothly;
      if (this.stale) this.expose(camera);
      smoothly = state.travel(step.seconds, state.opening || reduced || step.slept) || smoothly;
      smoothly = state.spread(step.seconds, state.opening || reduced) || smoothly;
      smoothly = stepBack(state, this.focus, step) || smoothly;
      moving = this.picture.compose(now, this.palette, reduced) || moving;
      smoothly ||= this.picture.swarms.length > 0;
    }
    camera.expose(view, this.picture.looks, this.picture.sky, this.picture.front);
    camera.develop(view, reduced ? 0 : 1);
    this.hooks.drawn(view.now);
    if (reduced) this.fadingSince = now;
    if (smoothly || moving || reduced) this.wake(smoothly || reduced);
  }

  /** Lets the sky turn. True while it visibly does: the opening, or hours that go by fast. */
  private turn(step: Step): boolean {
    if (this.opening) {
      if (!this.opening.step(step)) this.opening = null;
      return true;
    }
    const speed = followClock(this.state, step);
    return this.pixelsBehind() > VISIBLE_STEP && speed > 0.05;
  }

  /** Writes today's arcs and the trails of the other stars again. */
  private expose(camera: Camera): void {
    const { state } = this;
    state.gather();
    if (this.fresh) {
      state.travel(0, true);
      state.spread(0, true);
    }
    this.fresh = false;
    const stopped: Closed[] =
      state.heldAt === null || state.closing ? [] : [[state.heldAt, FOREVER]];
    const count = writeTrails(this.trails, {
      pieces: state.pieces,
      slots: new Map([...state.looks].map(([id, look]) => [id, look.slot])),
      stars: state.stars,
      closed: closedHours(state.pieces, [...state.closed, ...stopped]),
    });
    camera.setTrails(this.trails, count);
    this.stale = false;
    this.signature = this.currentSignature();
  }

  // ---- what changes --------------------------------------------------------------------------

  private listen(): void {
    const { host, canvas } = this;
    const { engine } = host;
    this.stops.push(
      reactToEngine(engine, {
        state: this.state,
        animator: this.animator,
        scout: this.scout,
        refresh: () => this.refresh(),
        stir: () => this.wake(false),
      }),
      engine.on("reset", () => this.reset()),
      engine.subscribe(() => this.lookAtClock()),
      host.onTheme(() => this.applyTheme()),
      host.onMotion(() => {
        this.animator.reduced = host.reduced;
        this.wake(true);
      }),
    );
    // The clock is looked at every second; a new picture follows only once the sky has turned.
    const ticking = setInterval(this.lookAtClock, 1000);
    const offHidden = onPageHidden(() => {
      host.root.classList.toggle("unseen", pageHidden());
      this.lookAtClock();
      // What was under way when nobody looked any more goes on.
      this.wake(true);
    });
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.stops.push(() => {
      clearInterval(ticking);
      offHidden();
      canvas.removeEventListener("webglcontextlost", this.onLost);
      canvas.removeEventListener("webglcontextrestored", this.onRestored);
    });
  }

  private refresh(): void {
    this.stale = true;
    this.wake(true);
  }

  private applyTheme(): void {
    const { host } = this;
    const { view } = this.state;
    this.palette = paletteFor(host.theme, host.root);
    view.colors = this.palette.table;
    view.amber = Float32Array.from(this.palette.needs);
    view.light = host.theme === "light" ? 1 : 0;
    this.wake(true);
  }

  /** How far the rim of the sky in the picture is from where it should be now. */
  private pixelsBehind(): number {
    const { state } = this;
    const minutes = Math.abs(state.clock() - state.view.now);
    return state.angle(minutes) * this.layout.width * 0.5;
  }

  /** Draws when the sky has visibly turned, work changed unannounced, or a new day began. */
  private lookAtClock = () => {
    if (pageHidden()) return;
    const { state, host } = this;
    if (state.frozen) return;
    if (host.engine.state.dayStart !== state.day.start) {
      this.changePlate();
      return;
    }
    const now = performance.now();
    if (now - this.checked > 500) {
      this.checked = now;
      if (this.currentSignature() !== this.signature) this.stale = true;
    }
    if (this.stale) this.wake(true);
    if (this.opening || Math.max(this.pixelsBehind(), state.behind()) < VISIBLE_STEP) return;
    if (host.reduced && now - this.last < 1400) return;
    this.wake(Math.abs(state.clock() - state.view.now) > 0.35);
  };

  private currentSignature(): string {
    return this.host.engine.state.works
      .map((work) => `${work.id}${work.state}${work.trail.length}${work.need?.id ?? ""}`)
      .join();
  }

  /** The state was replaced: it is shown as it is, and nothing of what happened is played. */
  private reset(): void {
    const { state, host, opening } = this;
    const nextDay = host.engine.state.dayStart !== state.day.start;
    const justNow = state.clock() < state.day.minutes + 10;
    if (nextDay && justNow) {
      this.changePlate();
      return;
    }
    const { now, open } = state.view;
    this.begin();
    if (opening) {
      // The opening goes on, with what is true now as its goal.
      state.opening = true;
      Object.assign(state.view, { now, open });
      return;
    }
    if (host.reduced) return;
    this.animator.run(420, (u) => {
      state.view.quiet = mix(0.5, 1, u);
    });
  }

  /** Shows what is true now, with nothing on its way. */
  private begin(): void {
    const { state, host } = this;
    this.animator.clear();
    this.scout.clear();
    this.scout.look(host.engine.state.projects.some((project) => project.scout !== null));
    this.picture.swarms = [];
    this.focus = null;
    this.fresh = true;
    state.opening = false;
    state.settle();
    this.refresh();
  }

  /** A new day. If nobody was looking at midnight, it is simply there. */
  private changePlate(): void {
    const { state } = this;
    const unseen = performance.now() - this.last > SLEPT_MS;
    if (this.host.reduced || this.opening || unseen) {
      this.opening = null;
      this.begin();
      return;
    }
    const shipped = state.pieces.filter((piece) => piece.work.state === "done").length;
    this.hooks.plateDone(dateText(state.day), shipped);
    takeOutPlate(state, this.animator, () => this.begin());
  }

  private onLost = (event: Event) => {
    event.preventDefault(); // asks the browser to give the context back
    this.camera = null;
  };

  private onRestored = () => {
    this.camera = createCamera(this.canvas);
    this.camera?.resize(this.layout, this.ratio);
    this.fadingSince = null;
    this.refresh();
  };
}
