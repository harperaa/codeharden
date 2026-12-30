import type { DenEngine } from "../../model/engine";
import { describeWork } from "../../model/work-words";
import type { Label } from "./label";
import { make, type Page } from "./page";
import { isOver } from "./sky/pieces";
import type { Sky } from "./sky/sky";

export interface WalkOptions {
  engine: DenEngine;
  page: Page;
  sky: Sky;
  label: Label;
  /** Goes to the open question about a piece of work, if it has one. */
  open(workId: string): boolean;
}

/**
 * The day's work for the keyboard and for screen readers: one real button each, in order of time.
 * Tab enters the sky once; the arrow keys go through the day, and each arc is named as it is reached.
 */
export class Walk {
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly stops: (() => void)[];
  private queued = 0;

  constructor(private readonly options: WalkOptions) {
    const { engine, page } = options;
    const update = () => {
      // Many changes in a row, such as a busy factory, become one update.
      this.queued ||= window.setTimeout(() => {
        this.queued = 0;
        this.update();
      }, 120);
    };
    page.walk.addEventListener("keydown", (event) => this.onKey(event));
    this.stops = [engine.subscribe(update)];
    this.update();
  }

  destroy(): void {
    for (const stop of this.stops) stop();
    clearTimeout(this.queued);
  }

  /** Keeps the focus ring on the star it stands for. */
  follow(): void {
    const id = [...this.buttons].find(([, button]) => button === document.activeElement)?.[0];
    const piece = id ? this.options.sky.state.piece(id) : undefined;
    if (!id || !piece) return;
    const [x, y] = this.options.sky.placeOf(piece);
    const button = this.buttons.get(id);
    if (button) button.style.transform = `translate(${x - 20}px, ${y - 20}px)`;
  }

  private update(): void {
    const { page, engine } = this.options;
    const works = [...engine.state.works].sort((a, b) => a.createdAt - b.createdAt);
    const present = new Set(works.map((work) => work.id));
    for (const [id, button] of this.buttons) {
      if (present.has(id)) continue;
      button.remove();
      this.buttons.delete(id);
    }
    works.forEach((work, i) => {
      const button = this.buttons.get(work.id) ?? this.newButton(work.id);
      const says = describeWork(work);
      if (button.getAttribute("aria-label") !== says) button.setAttribute("aria-label", says);
      const there = page.walk.children[i];
      if (there !== button) page.walk.insertBefore(button, there ?? null);
    });
    if (page.walk.querySelector('[tabindex="0"]')) return;
    const entry = works.findLast((work) => !isOver(work)) ?? works.at(-1);
    const button = entry && this.buttons.get(entry.id);
    if (button) button.tabIndex = 0;
  }

  private newButton(id: string): HTMLButtonElement {
    const { label, open } = this.options;
    const button = make("button");
    button.type = "button";
    button.tabIndex = -1;
    button.addEventListener("focus", () => {
      if (button.matches(":focus-visible")) label.show(id, "keyboard");
      this.follow();
    });
    button.addEventListener("blur", () => label.leave("keyboard"));
    button.addEventListener("click", () => open(id));
    this.buttons.set(id, button);
    return button;
  }

  private onKey(event: KeyboardEvent): void {
    const all = [...this.options.page.walk.children] as HTMLElement[];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const steps: Record<string, number> = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: all.length - 1,
    };
    const step = steps[event.key];
    const next = step === undefined ? undefined : all[step];
    if (!next) return;
    event.preventDefault();
    for (const button of all) button.tabIndex = button === next ? 0 : -1;
    next.focus();
  }
}
