import type { DenEngine, DenWork } from "../../model/engine";
import { describeWork } from "../../model/work-words";
import { PhaseTrack } from "../../talk/phase-track";
import { make } from "./dom";
import type { Instrument } from "./instrument";
import { clamp } from "./math";
import type { Space } from "./space";
import type { Stage } from "./stage";
import type { Strand } from "./strand";
import { detailOf } from "./wording";

/** How near a pointer has to come, and how near a fingertip, in pixels. */
const NEAR = { work: 13, resting: 7, finger: 30 };
/** How far a string can be pushed before it slips off. */
const SLIPS = { work: 17, resting: 9 };
const FORGET = 26;

export interface HandsOptions {
  root: HTMLElement;
  engine: DenEngine;
  space: Space;
  it: Instrument;
  stage: Stage;
  /** Esc on a string: back to the line you write on. */
  leave: () => void;
  /** Whether it waits for the person with a question that isn't asked yet, and asking that. */
  canAsk: (work: DenWork) => boolean;
  ask: (work: DenWork) => void;
}

/**
 * Your hand on the strings: passing over one catches it, draws it aside and lets it ring, and it
 * says what it is. The keyboard goes from string to string, a finger taps one.
 */
export class Hands {
  readonly label = make("div", "label");
  readonly beads = make("div", "beads", { role: "group", "aria-label": "Work on the strings" });
  private readonly title = make("p", "title");
  private readonly track = new PhaseTrack();
  private readonly detail = make("p", "detail");
  private readonly marks = new Map<string, HTMLButtonElement>();
  private caught: { strand: Strand; side: number } | null = null;
  private told: { work: DenWork; x: number; y: number } | null = null;
  /** The work that has the keyboard. */
  private focused: string | null = null;
  private lastX = 0;
  private lastY = 0;
  private forgetting = 0;
  /** When each string was touched last, so that a trembling hand doesn't play it twice. */
  private readonly touchedAt = new WeakMap<Strand, number>();

  constructor(private readonly given: HandsOptions) {
    this.label.hidden = true;
    this.label.append(this.title, this.track.element, this.detail);
    const { root } = given;
    root.addEventListener("pointermove", this.onMove, { passive: true });
    root.addEventListener("pointerleave", this.onLeave);
    root.addEventListener("pointerdown", this.onDown);
    this.beads.addEventListener("keydown", this.onKey);
  }
  destroy(): void {
    const { root } = this.given;
    root.removeEventListener("pointermove", this.onMove);
    root.removeEventListener("pointerleave", this.onLeave);
    root.removeEventListener("pointerdown", this.onDown);
    clearTimeout(this.forgetting);
  }

  // ---- what it says ------------------------------------------------------------------------

  private tell(strand: Strand, x: number, y: number, forSeconds = 0): void {
    const { work } = strand;
    if (!work) {
      this.forget();
      return;
    }
    clearTimeout(this.forgetting);
    this.told = { work, x, y };
    this.given.root.style.cursor = this.given.canAsk(work) ? "pointer" : "";
    this.title.textContent = work.title;
    this.track.show(work);
    this.detail.textContent = detailOf(work);
    this.label.hidden = false;
    const { left, top } = this.beside(x, y);
    const { offsetWidth: w, offsetHeight: h } = this.label;
    this.label.style.transform = `translate(${left}px, ${top}px)`;
    this.given.stage.clearings.label = { left, right: left + w, top, bottom: top + h };
    this.given.stage.request();
    if (forSeconds) this.forgetting = window.setTimeout(this.forget, forSeconds * 1000);
  }
  /** Next to the pointer, inside the view and clear of the conversation. */
  private beside(x: number, y: number): { left: number; top: number } {
    const { space, stage } = this.given;
    const { offsetWidth: w, offsetHeight: h } = this.label;
    const { words } = stage.clearings;
    const places = [y + 14, y - h - 14].flatMap((top) =>
      [x + 20, x - w - 18].map((left) => ({
        left: clamp(left, 16, Math.max(16, space.width - w - 16)),
        top: clamp(top, 12, Math.max(12, space.height - h - 12)),
      })),
    );
    const covers = ({ left, top }: { left: number; top: number }) => {
      const overWords =
        left < words.right && left + w > words.left && top < words.bottom && top + h > words.top;
      const overPointer = x > left && x < left + w && y > top && y < top + h;
      return overWords || overPointer;
    };
    return places.find((place) => !covers(place)) ?? (places[0] as { left: number; top: number });
  }
  forget = (): void => {
    if (!this.told) return;
    this.told = null;
    this.given.root.style.cursor = "";
    this.label.hidden = true;
    this.given.stage.clearings.label = null;
    this.given.stage.request();
  };

  // ---- the pointer ---------------------------------------------------------------------------

  /** Strings that stand for some work: everything in flight, and what shipped today. */
  private *speaking(): Generator<Strand> {
    const { it } = this.given;
    yield* it.working.values();
    for (const strand of it.resting) if (strand.work) yield strand;
  }
  private isControl(event: PointerEvent): boolean {
    const at = event.target;
    return at instanceof Element && at.closest(".talk, button, a, [role='dialog']") !== null;
  }
  private place(event: PointerEvent): { x: number; y: number } {
    const { left, top } = this.given.root.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  }

  private onMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return;
    const { space, stage } = this.given;
    const { x, y } = this.place(event);
    if (!space.still) {
      stage.headX.target = ((x - space.centerX) / space.width) * 44;
      stage.headY.target = ((y - space.centerY) / space.height) * 30;
      stage.request();
    }
    if (this.isControl(event)) {
      this.slip();
      if (!this.focused) this.forget();
    } else this.sweep(x, y);
    this.lastX = x;
    this.lastY = y;
  };
  private onLeave = (): void => {
    const { stage } = this.given;
    this.slip();
    if (!this.focused) this.forget();
    stage.headX.target = 0;
    stage.headY.target = 0;
    stage.request();
  };

  /** The hand went from where it was to (x, y): what did it touch on its way? */
  private sweep(x: number, y: number): void {
    const { space, it } = this.given;
    this.push(x, y);
    let nearest: { strand: Strand; distance: number } | null = null;
    const speed = Math.hypot(x - this.lastX, y - this.lastY);
    for (const strand of this.speaking()) {
      if (strand.arriving || strand.settling) continue;
      if (strand.broken || strand.bend.value > 0.5) {
        const distance = Math.hypot(strand.beadX - x, strand.beadY - y);
        if (distance < 30) nearest = { strand, distance: 0 };
        continue;
      }
      const here = space.nearest(strand.line, x, y);
      const reach = strand.kind === "work" ? NEAR.work : NEAR.resting;
      if (here.distance < reach && here.distance < (nearest?.distance ?? Number.POSITIVE_INFINITY))
        nearest = { strand, distance: here.distance };
      const before = space.nearest(strand.line, this.lastX, this.lastY);
      const passed = Math.sign(before.side) !== Math.sign(here.side);
      const recently = (this.touchedAt.get(strand) ?? 0) > it.time;
      if (this.caught || recently || !passed || speed > 260) continue;
      if (here.distance > speed + 4) continue;
      this.touchedAt.set(strand, it.time + 0.12);
      this.touch(strand, here, speed);
    }
    if (nearest) this.tell(nearest.strand, x, y);
    else if (this.told && !this.focused && Math.hypot(this.told.x - x, this.told.y - y) > FORGET)
      this.forget();
  }

  /** A slow hand catches the string and draws it along; a quick one strikes it. */
  private touch(strand: Strand, at: ReturnType<Space["nearest"]>, speed: number): void {
    const { it, stage } = this.given;
    const push = at.side * this.facing(strand, at.normal);
    if (Math.abs(at.side) > 14 || it.space.still) {
      strand.strike(at.along, Math.sign(push) * Math.min(10, 3 + speed * 0.06), 0.02);
      strand.glow = Math.max(strand.glow, 0.35);
      it.sound.touch(strand, 0.3);
    } else {
      this.caught = { strand, side: at.side };
      strand.hold(at.along, push);
    }
    stage.request();
  }
  /** Whether a string's own normal points the same way as the one on screen. */
  private facing(strand: Strand, normal: { x: number; y: number }): number {
    return Math.sign(strand.normal[0] * normal.x + strand.normal[1] * normal.y) || 1;
  }
  private push(x: number, y: number): void {
    const { caught } = this;
    if (!caught) return;
    const { space, stage } = this.given;
    const { strand } = caught;
    const at = space.nearest(strand.line, x, y);
    const limit = strand.kind === "work" ? SLIPS.work : SLIPS.resting;
    caught.side = at.side;
    if (Math.abs(at.side) > limit || at.distance > limit * 1.6) {
      this.slip();
      return;
    }
    const scale = Math.max(0.5, space.focal / (space.focal + strand.depth));
    strand.hold(at.along, (at.side * this.facing(strand, at.normal)) / scale);
    stage.request();
  }
  private slip(): void {
    const { caught } = this;
    if (!caught) return;
    this.caught = null;
    const { strand, side } = caught;
    const drawn = Math.abs(side);
    strand.letGo();
    strand.glow = Math.max(strand.glow, Math.min(0.7, 0.2 + drawn / 22));
    this.given.it.sound.touch(strand, 0.35 + drawn / 24);
    this.given.stage.request();
  }

  /** A tap: the nearest string rings and says what it is. */
  private onDown = (event: PointerEvent): void => {
    if (this.isControl(event)) return;
    const { space, it, stage } = this.given;
    const { x, y } = this.place(event);
    let best: { strand: Strand; distance: number; along: number } | null = null;
    for (const strand of this.speaking()) {
      const held = strand.broken || strand.bend.value > 0.5;
      const at = held
        ? { distance: Math.hypot(strand.beadX - x, strand.beadY - y), along: 0.5 }
        : space.nearest(strand.line, x, y);
      const reach =
        (event.pointerType === "mouse" ? 14 : NEAR.finger) * (strand.kind === "work" ? 1 : 0.5);
      if (at.distance < reach && at.distance < (best?.distance ?? reach)) best = { strand, ...at };
    }
    if (!best) {
      this.forget();
      return;
    }
    const { strand, along } = best;
    this.tell(strand, x, y, 5);
    if (strand.work) this.press(strand.work);
    if (strand.broken || strand.bend.value > 0.02) return;
    strand.strike(along, 9);
    strand.glow = Math.max(strand.glow, 0.45);
    it.sound.touch(strand, 0.4);
    stage.request();
  };

  /** One that waits for the person says what for. */
  private press(work: DenWork): void {
    if (this.given.canAsk(work)) this.given.ask(work);
  }

  // ---- the keyboard, and everyone who can't see the strings ------------------------------------

  /** One stop in the tab order; the arrows go from string to string. */
  refresh(): void {
    const { it, leave } = this.given;
    for (const [id, mark] of this.marks) {
      if (it.working.has(id)) continue;
      this.marks.delete(id);
      if (document.activeElement === mark) leave();
      mark.remove();
    }
    for (const [id, strand] of it.working) {
      const mark = this.marks.get(id) ?? this.addMark(id);
      const text = strand.work ? describeWork(strand.work) : "";
      if (mark.getAttribute("aria-label") !== text) mark.setAttribute("aria-label", text);
    }
    const marks = [...this.marks.values()];
    if (!marks.some((mark) => mark.tabIndex === 0) && marks[0]) marks[0].tabIndex = 0;
    this.beads.hidden = marks.length === 0;
    if (!this.told) return;
    this.track.show(this.told.work);
    this.detail.textContent = detailOf(this.told.work);
  }
  private addMark(id: string): HTMLButtonElement {
    const mark = make("button", "bead", { type: "button", tabindex: "-1" });
    mark.onfocus = () => {
      this.focused = id;
      const strand = this.given.it.working.get(id);
      if (strand) this.tell(strand, strand.beadX, strand.beadY);
    };
    mark.onclick = () => {
      const { work } = this.given.it.working.get(id) ?? {};
      if (work) this.press(work);
    };
    mark.onblur = () => {
      this.focused = null;
      this.forget();
    };
    this.marks.set(id, mark);
    this.beads.append(mark);
    return mark;
  }
  /** The marks stand where the beads are drawn. */
  follow = (): void => {
    for (const [id, mark] of this.marks) {
      const strand = this.given.it.working.get(id);
      if (!strand) continue;
      const place = `translate(${Math.round(strand.beadX)}px, ${Math.round(strand.beadY)}px)`;
      if (mark.style.transform !== place) mark.style.transform = place;
    }
  };
  private onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      this.given.leave();
      return;
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const marks = [...this.marks.values()];
    const at = marks.indexOf(document.activeElement as HTMLButtonElement);
    if (!step || at < 0) return;
    event.preventDefault();
    const next = marks[(at + step + marks.length) % marks.length];
    for (const mark of marks) mark.tabIndex = -1;
    if (!next) return;
    next.tabIndex = 0;
    next.focus();
  };
}
