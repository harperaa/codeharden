import type { DenWork } from "../../model/engine";
import { PhaseTrack } from "../../talk/phase-track";
import type { Page } from "./page";
import { make } from "./page";
import { clamp } from "./sky/math";
import type { Piece } from "./sky/pieces";
import type { Sky } from "./sky/sky";
import { aboutWork } from "./words";

/** `pointed`: somebody looks at an arc. `born`: their words just became it. `shipped`: it is live. */
export type LabelSize = "pointed" | "born" | "shipped" | "day";
/** Who asked for the label; only they can take it away again. */
export type LabelReason = "pointer" | "keyboard" | "number" | "tap" | "moment";

/** How much of their light the other arcs keep while one is named. */
const OTHERS: Record<LabelSize, number> = { pointed: 0.2, born: 0.4, shipped: 0.26, day: 1 };

/** Names one piece of work, straight and beside its star, and lets it stand out while it does. */
export class Label {
  private readonly element: HTMLElement;
  private piece: string | null = null;
  private reason: LabelReason | null = null;
  private size: LabelSize = "pointed";
  private readonly track = new PhaseTrack();
  private text = "";
  private width = 0;
  private height = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    page: Page,
    private readonly sky: Sky,
    private readonly log: HTMLElement,
  ) {
    this.element = page.label;
  }

  destroy(): void {
    clearTimeout(this.timer);
  }

  get current(): string | null {
    return this.piece;
  }

  show(id: string, reason: LabelReason, size: LabelSize = "pointed"): void {
    clearTimeout(this.timer);
    this.reason = reason;
    if (id === this.piece && size === this.size) return;
    this.piece = id;
    this.size = size;
    this.text = "";
    this.sky.isolate(id, OTHERS[size]);
    this.update();
  }

  /** Shows it for a moment by itself, unless somebody is looking at another piece of work. */
  tell(id: string, size: LabelSize, ms: number): void {
    if (this.piece !== null && this.reason !== "moment") return;
    this.show(id, "moment", size);
    this.timer = setTimeout(() => this.leave("moment"), ms);
  }

  /** The day that is over, on the plate that is being taken out. */
  tellDay(day: string, about: string, ms: number): void {
    this.hide();
    this.size = "day";
    this.write(day, about);
    const { layout } = this.sky;
    const low = layout.hub > 0 ? layout.poleY + layout.hub : layout.poleY + layout.lastLane;
    const y = (low + layout.horizon) / 2 - this.height / 2;
    this.element.style.textAlign = "center";
    this.moveTo(layout.poleX - this.width / 2, layout.hub > 0 ? y : layout.horizon + 14);
    this.timer = setTimeout(() => this.hide(), ms);
  }

  leave(reason: LabelReason): void {
    if (this.reason === reason) this.hide();
  }

  hide(): void {
    clearTimeout(this.timer);
    this.piece = null;
    this.reason = null;
    this.element.classList.remove("on");
    this.sky.isolate(null);
  }

  /** Follows its star and what its agent does. Called after every new picture. */
  update(): void {
    if (this.piece === null) return;
    const piece = this.sky.state.piece(this.piece);
    if (!piece) return;
    this.write(
      piece.work.title,
      aboutWork(piece.work, this.sky.state.engine.state, this.sky.state.day),
      this.size === "pointed" ? piece.work : null,
    );
    const { layout } = this.sky;
    if (layout.hub > 0) this.besideStar(piece);
    else this.underHorizon();
  }

  /** `work`: also shows the phase it is in. */
  private write(title: string, about: string, work: DenWork | null = null): void {
    if (work) this.track.show(work);
    const text = `${this.size}\n${title}\n${about}`;
    if (text === this.text) return;
    this.text = text;
    // A long title is set smaller, so the biggest moment never fills the sky.
    const long = title.length > 60 ? "long" : "";
    this.element.className = `label ${this.size} ${long} on`;
    this.element.replaceChildren(
      make("b", "", title),
      ...(work ? [this.track.element] : []),
      make("span", "about", about),
    );
    this.width = this.element.offsetWidth;
    this.height = this.element.offsetHeight;
  }

  /** Where the conversation is in the ground, the label stands on its first free line. */
  private underHorizon(): void {
    const { layout } = this.sky;
    const root = this.element.parentElement?.getBoundingClientRect();
    const words = this.log.querySelector(".turn.here .exchange")?.getBoundingClientRect();
    const free = words && root ? words.top - root.top : layout.height;
    const fits = layout.shape === "phone" && free > layout.horizon + this.height + 20;
    this.element.style.textAlign = "center";
    const middle = layout.shape === "phone" ? layout.width / 2 : layout.poleX;
    const x = clamp(middle - this.width / 2, 12, layout.width - this.width - 12);
    this.moveTo(x, fits ? layout.horizon + 12 : 10);
  }

  /**
   * Ahead of a star at now, where today has not been yet; on the outer side of one that shipped
   * earlier. Always inside the view, off its own star and clear of the conversation.
   */
  private besideStar(piece: Piece): void {
    const { layout } = this.sky;
    const [x, y] = this.sky.placeOf(piece);
    const angle = this.sky.angleOf(piece);
    const outX = -Math.sin(angle);
    const outY = Math.cos(angle);
    const past = piece.end !== null && this.size === "pointed";
    const towardsX = past ? outX : -Math.cos(angle);
    const towardsY = past ? outY : -Math.sin(angle);
    const halfWidth = this.width / 2;
    const halfHeight = this.height / 2;
    const inX = (at: number) => clamp(at, halfWidth + 18, layout.width - halfWidth - 18);
    const inY = (at: number) => clamp(at, halfHeight + 12, layout.horizon - halfHeight - 10);
    const away = Math.abs(towardsX) * halfWidth + Math.abs(towardsY) * halfHeight + 24;
    let middleX = inX(x + towardsX * away);
    let middleY = inY(y + towardsY * away);
    const overStar =
      Math.abs(x - middleX) < halfWidth + 20 && Math.abs(y - middleY) < halfHeight + 12;
    // Pushed back over its star by the edge: beside it then, on the side its own arc is not.
    if (overStar) middleX = inX(x + (Math.cos(angle) > 0 ? -1 : 1) * (halfWidth + 26));
    for (let i = 0; i < 60 && this.touchesHub(middleX, middleY); i++) {
      middleX = inX(middleX + outX * 6);
      middleY = inY(middleY + outY * 6);
      if (middleY <= halfHeight + 12) middleX = inX(middleX + towardsX * 5);
    }
    const isRight = middleX - halfWidth > x || (middleX + halfWidth >= x && towardsX > 0);
    this.element.style.textAlign = isRight ? "left" : "right";
    this.moveTo(middleX - halfWidth, middleY - halfHeight);
  }

  private touchesHub(middleX: number, middleY: number): boolean {
    const { poleX, poleY, hub } = this.sky.layout;
    const nearX = clamp(poleX, middleX - this.width / 2, middleX + this.width / 2);
    const nearY = clamp(poleY, middleY - this.height / 2, middleY + this.height / 2);
    return Math.hypot(nearX - poleX, nearY - poleY) <= hub + 2;
  }

  private moveTo(x: number, y: number): void {
    this.element.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
}
