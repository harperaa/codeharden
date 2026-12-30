import { pageHidden } from "@/lib/page-hidden";
import type { DenEngine, WorldHost } from "../../../model/engine";
import { Pace } from "../../../model/pace";
import { hallGeometry } from "../gl/hall-structure";
import type { Lamp } from "../gl/lamp";
import { Renderer } from "../gl/renderer";
import type { Letter, LetterStyle } from "../talk/letters";
import { AtWork } from "./at-work";
import { Casting } from "./casting";
import { AMBER } from "./colours";
import type { HallContext } from "./context";
import { FrameLoop } from "./frame-loop";
import { GreatDoor } from "./great-door";
import { HandLamp } from "./hand-lamp";
import { type Layout, layoutFor } from "./layout";
import { LightShow } from "./light-show";
import { Line } from "./line";
import { mix, smooth, type Vec3 } from "./math";
import { Pour } from "./pour";
import { Power } from "./power";
import { Searchlight } from "./searchlight";
import { ShippedTitle } from "./shipped-title";
import { Signs } from "./signs";
import type { SoundPort } from "./sound-port";
import { Stage } from "./stage";
import { type Run, Timeline } from "./timeline";
import { Voice } from "./voice";
import { WaitingLamps } from "./waiting-lamps";

/** What the page tells the hall: where the words are, and what became of them. */
export interface PageSide {
  /** The letters of a message as they stand on the page now; null when it isn't there. */
  lettersOf(messageId: string): { letters: Letter[]; style: LetterStyle } | null;
  /** The words of that message heat up, are away, or are back as a record. */
  setPouring(messageId: string, state: "hot" | "away" | "back" | null): void;
  /** Where the last words said to you end, in CSS pixels. */
  mouth(): { x: number; y: number };
  /** The top of the words that show, in CSS pixels: above it the hall may be bright. */
  readingTop(): number;
  /** The work the conversation is asking about right now. */
  askedAbout(): string | null;
  /** Pieces moved: whatever points at them has to follow. */
  piecesMoved(): void;
}

/** The whole hall: what is in it, and what happens in it when the factory's engine says so. */
export class Hall implements HallContext {
  readonly timeline: Timeline;
  readonly renderer: Renderer;
  readonly engine: DenEngine;
  readonly stage: Stage;
  readonly signs: Signs;
  readonly hand: HandLamp;
  layout: Layout;
  sound: SoundPort | null = null;
  private readonly loop: FrameLoop;
  private readonly pace: Pace;
  private readonly show: LightShow;
  private readonly atWork: AtWork;
  private readonly power: Power;
  private readonly door: GreatDoor;
  private readonly lamps: WaitingLamps;
  private readonly searchlight: Searchlight;
  private readonly line: Line;
  private readonly title: ShippedTitle;
  private readonly voice: Voice;
  private readonly caret: Lamp | null;
  private readonly off: (() => void)[] = [];
  private readonly fade: HTMLCanvasElement;
  private shaking: Run | null = null;
  private shading: Run | null = null;
  private shadeTo = 0;
  private entered = false;

  constructor(
    private readonly host: WorldHost,
    private readonly page: PageSide,
    canvases: { hall: HTMLCanvasElement; fade: HTMLCanvasElement },
    readonly font: string,
  ) {
    this.engine = host.engine;
    this.fade = canvases.fade;
    this.renderer = new Renderer(canvases.hall);
    this.timeline = new Timeline(() => this.loop.wake());
    this.pace = new Pace(canvases.hall, host.giveUp);
    this.loop = new FrameLoop(
      this.timeline,
      this.renderer,
      this.pace,
      () => this.draw(),
      (quality) => {
        this.renderer.quality = quality;
        this.fit();
      },
      host.giveUp,
    );
    this.layout = layoutFor(host.root.clientWidth, host.root.clientHeight);
    this.renderer.add(hallGeometry());
    this.stage = new Stage(this);
    this.show = new LightShow(this, this.stage);
    this.atWork = new AtWork(this, this.stage, this.show);
    this.power = new Power(this);
    this.door = new GreatDoor(this, this.stage);
    this.lamps = new WaitingLamps(this, this.stage);
    this.searchlight = new Searchlight(this);
    this.signs = new Signs(this, { stage: this.stage, door: this.door, lamps: this.lamps });
    this.title = new ShippedTitle(this, this.stage, this.signs);
    const { stage, show, lamps, door, signs, title } = this;
    const casting = new Casting(this, stage);
    const pour = new Pour(this, stage, casting);
    this.line = new Line(this, page, { stage, show, lamps, door, signs, casting, pour, title });
    this.hand = new HandLamp(this);
    this.voice = new Voice(this, () => this.mouth());
    // Your caret is a light too: the only one that is always yours.
    this.caret = this.renderer.lamps.add({
      at: [-6, 0.9, -9],
      colour: AMBER,
      power: 1.5,
      size: 0.5,
      haze: 0.12,
      bounce: 0.3,
      shadows: false,
    });
    this.stage.onJourney = (piece, seconds, direction) => {
      this.show.rolling(piece, seconds, direction);
      this.line.hearRolling(piece, seconds);
    };
    this.stage.onArrived = (piece) => this.show.arrived(piece);
    this.stage.forge.onMoves = (at, seconds) => this.sound?.play("tools", { at, seconds });
  }

  /** Gets everything ready to draw. The page goes on meanwhile. */
  prepare(): Promise<void> {
    return this.renderer.prepare();
  }

  /** You come in. */
  open(): void {
    this.listen();
    this.fit();
    this.setTheme();
    this.reset();
    this.power.enter();
    this.entered = true;
  }

  get reduced(): boolean {
    return this.host.reduced;
  }

  // ---- what happens ----------------------------------------------------------------------

  private listen(): void {
    const { engine } = this;
    const on: DenEngine["on"] = (name, listen) => {
      const off = engine.on(name, (event) => {
        // Nobody sees it: what is true then is shown on return, without playing the past.
        if (!pageHidden()) listen(event);
      });
      this.off.push(off);
      return off;
    };
    on("reset", () => this.dissolve(() => this.reset()));
    on("activity", (event) => this.show.work(event));
    on("filed", ({ work }) => this.line.filed(work));
    on("step", ({ work }) => this.line.move(work));
    on("needs", ({ work }) => this.line.bringToYou(work));
    on("failed", ({ work }) => this.line.failed(work));
    on("settled", ({ work }) => {
      this.lamps.off(work.id);
      this.line.move(work, 0.35);
    });
    on("dropped", ({ work }) => this.line.dropped(work));
    on("shipped", ({ work }) => this.line.shipped(work));
    on("message", () => this.line.faceTheQuestion());
    on("answered", () => this.line.faceTheQuestion());
    on("delta", () => this.voice.speak());
    on("scout", () => this.searchlight.follow());
    on("found", () => this.searchlight.found());
    on("factory", ({ factory }) =>
      factory === "software" ? this.power.arrive() : this.power.leave(),
    );
    on("draining", () => this.power.drain());
    on("stopped", () => {
      this.title.hide();
      this.sound?.hush();
      this.power.cut();
      this.searchlight.follow();
      this.door.settle();
    });
    on("resumed", () => {
      this.power.restore();
      this.door.settle();
    });
    this.off.push(
      engine.subscribe(() => {
        if (pageHidden()) return;
        this.stage.reconcile(engine.state.works);
        this.atWork.follow();
        this.searchlight.follow();
      }),
    );
  }

  // ---- the hall as a whole ------------------------------------------------------------------

  /** Shows what is true now, without how it came about. */
  reset(): void {
    this.timeline.clear();
    this.shaking = null;
    this.shading = null;
    this.renderer.view.y = this.layout.view.y;
    this.renderer.sparks.clear();
    this.sound?.hush();
    this.voice.reset();
    this.hand.reset();
    this.title.hide();
    this.line.reset();
    this.show.reset();
    this.power.reset();
    const asked = this.page.askedAbout();
    this.stage.reset(this.engine.state.works, asked);
    this.atWork.reset();
    this.lamps.reset(asked);
    this.searchlight.reset();
    this.door.reset();
    this.signs.reset();
    this.shade(true);
    this.loop.wake();
  }

  setTheme(): void {
    const isDay = this.host.theme === "light";
    this.renderer.shared.uDay.value = isDay ? 1 : 0;
    this.power.setTheme(isDay);
    this.loop.wake();
  }

  /** From now on this is what can hear the hall. */
  setSound(sound: SoundPort | null): void {
    if (sound === this.sound) return;
    this.sound?.hush();
    this.sound = sound;
    this.power.tellRoom(2);
  }

  setReached(reached: boolean): void {
    if (this.entered) this.signs.setReached(reached);
  }

  /** The screen has another size: everything stands where it belongs in the new picture. */
  resize(): void {
    if (!this.fit()) return;
    this.stage.settle();
    this.lamps.place();
    this.shade(true);
  }

  /** Draws for the size of the screen and the quality the card can keep up with. */
  private fit(): boolean {
    const { clientWidth, clientHeight } = this.host.root;
    if (!clientWidth || !clientHeight) return false;
    this.layout = layoutFor(clientWidth, clientHeight);
    const { renderer, layout } = this;
    Object.assign(renderer.view, layout.view);
    renderer.resize(clientWidth, clientHeight, Math.min(1.75, devicePixelRatio || 1));
    const { left, width } = layout.words;
    const { value: reading } = renderer.shared.uReading;
    reading.set(
      layout.narrow ? 2 : (left + width * 0.93) / clientWidth,
      reading.y,
      0.27,
      layout.narrow ? 0.15 : 0.36,
    );
    if (this.caret)
      this.caret.at = renderer.toHall(left + 30, clientHeight - 120, layout.narrow ? 12 : 10);
    if (this.entered) this.loop.wake();
    return true;
  }

  /** The dark you read in reaches just above the first words that show. */
  shade(now = false): void {
    const { value: reading } = this.renderer.shared.uReading;
    const room = this.layout.narrow ? 6 : 26;
    const to = 1 - (this.page.readingTop() + room) / Math.max(1, this.renderer.height);
    if (!now && Math.abs(to - this.shadeTo) < 0.004) return;
    this.shadeTo = to;
    this.timeline.stop(this.shading);
    if (now || this.reduced) {
      reading.y = to;
      this.loop.wake();
      return;
    }
    const from = reading.y;
    this.shading = this.timeline.run(0.7, (k) => {
      reading.y = mix(from, to, smooth(0, 1, k));
    });
  }

  private mouth(): Vec3 {
    const { x, y } = this.page.mouth();
    const { renderer, layout } = this;
    const right = renderer.width * (layout.narrow ? 0.6 : 0.45);
    return renderer.toHall(Math.min(x, right) + 30, y, 15);
  }

  shake(metres: number): void {
    if (this.reduced) return;
    const { view } = this.renderer;
    this.timeline.stop(this.shaking);
    const settle = (_: number, seconds: number) => {
      view.y = this.layout.view.y + metres * Math.exp(-seconds * 13) * Math.cos(seconds * 62);
      this.renderer.changed();
    };
    const end = () => {
      view.y = this.layout.view.y;
      this.shaking = null;
    };
    this.shaking = this.timeline.run(0.34, settle, { smooth: true, end });
  }

  dissolve(change: () => void): void {
    const { fade, renderer } = this;
    if (this.entered) {
      this.draw();
      fade.width = renderer.canvas.width;
      fade.height = renderer.canvas.height;
      fade.getContext("2d")?.drawImage(renderer.canvas, 0, 0);
      fade.dataset.state = "on";
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          fade.dataset.state = "leaving";
        }),
      );
    }
    change();
    this.loop.wake();
  }

  private draw(): void {
    const { renderer, stage, timeline } = this;
    const flying = renderer.sparks.advance(timeline.now);
    // Sparks need pictures to fly in even when nothing else moves.
    if (flying && timeline.idleFor > 0) timeline.run(0.25, () => {});
    if (stage.flush()) {
      this.atWork.place();
      this.page.piecesMoved();
    }
    if (stage.solidsMoved) {
      stage.solidsMoved = false;
      this.signs.check();
      renderer.lamps.reshadow();
    }
    renderer.shared.uGrain.value = (Math.floor(timeline.now * 12) % 64) / 64;
    renderer.draw();
  }

  pause(): void {
    this.loop.pause();
    this.sound?.hush();
  }

  dispose(): void {
    this.loop.stop();
    this.pace.destroy();
    this.timeline.clear();
    for (const off of this.off) off();
    this.signs.dispose();
    this.title.dispose();
    this.renderer.dispose();
  }
}
