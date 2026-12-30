import { PhaseTrack } from "../../../talk/phase-track";
import type { Renderer } from "../gl/renderer";
import { PIECE } from "../scene/plan";
import type { Piece } from "../scene/stage";
import type { Cleanup } from "./dom";
import { make } from "./dom";
import { labelLine } from "./phrases";

/** The smallest a piece far down the hall can be to point at, in CSS pixels. */
const LEAST = 44;

interface Target {
  button: HTMLButtonElement;
  left: number;
  top: number;
  key: string;
}

/**
 * Every piece in the hall can be pointed at, tapped or tabbed to, and then says what it is: its
 * title, the phase it is in and, in a few words, what is happening to it. Pressing one that waits
 * for the person asks its question.
 */
export class WorkTargets {
  readonly group = make("div", "targets");
  readonly label = make("div", "label");
  private readonly title = make("b");
  private readonly track = new PhaseTrack();
  private readonly line = make("span");
  private readonly targets = new Map<string, Target>();
  private pointed: string | null = null;

  constructor(
    private readonly hall: {
      renderer: Renderer;
      pieces: () => Iterable<Piece>;
      get: (id: string) => Piece | undefined;
    },
    private readonly on: {
      point: (piece: Piece | null) => void;
      /** Whether pressing it brings up something that isn't asked yet. */
      canAsk: (piece: Piece) => boolean;
      ask: (piece: Piece) => void;
    },
    cleanup: Cleanup,
  ) {
    this.group.setAttribute("role", "group");
    this.group.setAttribute("aria-label", "Work in the hall");
    this.label.setAttribute("aria-hidden", "true");
    this.label.append(this.title, this.track.element, this.line);
    cleanup.listen(window, "keydown", (event) => {
      if (event.key === "Escape") this.point(null);
    });
  }

  /** Follows the pieces: called after they moved or changed. */
  sync(): void {
    const seen = new Set<string>();
    // Nearest first, which is also the order for the keyboard.
    const pieces = [...this.hall.pieces()].filter((p) => p.zone !== "leaving" && !p.hidden);
    for (const piece of pieces.sort((a, b) => b.z - a.z)) {
      const { id } = piece.work;
      seen.add(id);
      const target = this.targets.get(id) ?? this.create(id);
      const name = `${piece.work.title}, ${labelLine(piece.work)}`;
      if (target.button.ariaLabel !== name) target.button.ariaLabel = name;
      target.button.dataset.asks = String(this.on.canAsk(piece));
      this.place(target, piece);
    }
    for (const [id, target] of this.targets) {
      if (seen.has(id)) continue;
      target.button.remove();
      this.targets.delete(id);
      if (this.pointed === id) this.point(null);
    }
    if (this.pointed) this.describe();
  }

  private create(id: string): Target {
    const button = make("button", "target");
    button.type = "button";
    const show = () => this.point(id);
    const hide = () => this.point(null);
    button.addEventListener("pointerenter", (event) => event.pointerType === "mouse" && show());
    button.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && hide());
    button.addEventListener("focus", show);
    button.addEventListener("blur", hide);
    button.addEventListener("click", () => {
      show();
      const piece = this.hall.get(id);
      if (piece && this.on.canAsk(piece)) this.on.ask(piece);
    });
    this.group.append(button);
    const target = { button, left: 0, top: 0, key: "" };
    this.targets.set(id, target);
    return target;
  }

  private place(target: Target, piece: Piece): void {
    const { renderer } = this.hall;
    const middle = PIECE.base + PIECE.height / 2 + piece.y;
    const { x, y, metres } = renderer.toPage([piece.x, middle, piece.z]);
    const pixels = renderer.height / renderer.metresTall(metres);
    const width = Math.round(Math.max(LEAST, PIECE.width * pixels));
    const height = Math.round(Math.max(LEAST, (PIECE.height + 1.2) * pixels));
    target.left = Math.round(x - width / 2);
    target.top = Math.round(y - height / 2);
    const key = [target.left, target.top, width, height].join(" ");
    if (key === target.key) return;
    target.key = key;
    const { style } = target.button;
    style.transform = `translate(${target.left}px, ${target.top}px)`;
    style.width = `${width}px`;
    style.height = `${height}px`;
    style.zIndex = String(Math.max(1, Math.round(400 - metres)));
  }

  private point(id: string | null): void {
    if (this.pointed === id) return;
    this.pointed = id;
    this.label.dataset.shown = String(id !== null);
    if (id) this.describe();
    this.on.point(id ? (this.hall.get(id) ?? null) : null);
  }

  private describe(): void {
    const target = this.pointed ? this.targets.get(this.pointed) : null;
    const piece = this.pointed ? this.hall.get(this.pointed) : null;
    if (!target || !piece) return;
    this.title.textContent = piece.work.title;
    this.track.show(piece.work);
    this.line.textContent = labelLine(piece.work);
    const { renderer } = this.hall;
    const { offsetWidth, offsetHeight } = this.label;
    const left = Math.max(16, Math.min(renderer.width - offsetWidth - 16, target.left));
    const top = Math.max(16, target.top - offsetHeight - 18);
    this.label.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
}
