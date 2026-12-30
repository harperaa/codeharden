import type { DenEngine, DenState } from "../model/engine";
import { troubleText } from "../model/trouble";
import { guardPresses, type PressGuard } from "./guard-presses";

/** For this long after a control has come to start the factory, it takes no press. */
const TURNED_MS = 1000;

/** What a press does: ask which way to stop, stop at once, or start again. */
export type SwitchMeaning = "ask" | "now" | "start";

export const meaningOf = ({ stopped, draining }: DenState): SwitchMeaning =>
  stopped ? "start" : draining ? "now" : "ask";

export interface KillSwitchOptions {
  engine: DenEngine;
  /** Asks which way to stop, and shows that question. */
  ask: () => void;
  failed: (text: string) => void;
  /** Takes the keyboard to where a key does no harm. */
  leave: () => void;
}

/**
 * A control that stops the factory or starts it again, in every world. The same button can come to
 * mean the opposite right under a finger, so it does what it said when it was pressed, and starting
 * again waits until a second press of the same hand is over. Stopping never waits.
 */
export class KillSwitch {
  private meaning: SwitchMeaning | null | undefined;
  private readonly presses: PressGuard;

  constructor(
    private readonly button: HTMLButtonElement,
    private readonly given: KillSwitchOptions,
  ) {
    button.type = "button";
    this.presses = guardPresses(button, {
      isAnswer: () => this.meaning === "start",
      settle: TURNED_MS,
    });
    button.addEventListener("click", () => void this.press());
  }

  /** What it says from now on; null while it isn't there. */
  means(meaning: SwitchMeaning | null): void {
    if (meaning === this.meaning) return;
    const isFirst = this.meaning === undefined;
    this.meaning = meaning;
    // For the guide, which lights it up while it stops the factory (`pointing.css`).
    if (meaning) this.button.dataset.means = meaning;
    else delete this.button.dataset.means;
    if (meaning !== "start" || isFirst) {
      this.presses.open();
      return;
    }
    this.presses.arrive();
    const { button, given } = this;
    if (document.activeElement !== button) return;
    const isByKey = button.matches(":focus-visible");
    button.blur();
    if (isByKey) given.leave();
  }

  private async press(): Promise<void> {
    const { engine, ask, failed } = this.given;
    const isStart = this.meaning === "start";
    try {
      if (isStart) await engine.resume();
      else if (this.meaning === "now") await engine.stop("now");
      else ask();
    } catch (reason) {
      const what = isStart ? "The factory didn't start." : "The factory didn't stop.";
      failed(troubleText(`${what} Please try once more.`, reason));
    }
  }
}
