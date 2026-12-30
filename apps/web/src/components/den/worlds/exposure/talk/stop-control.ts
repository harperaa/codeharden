import type { DenEngine } from "../../../model/engine";
import { KillSwitch, meaningOf } from "../../../talk/kill-switch";
import { make, type Page } from "../page";

export interface StopControlOptions {
  engine: DenEngine;
  page: Page;
  /** Shows the open question which way to stop; false when there is none. */
  showQuestion(): boolean;
  failed(text: string): void;
  /** Takes the keyboard to the message field. */
  leave(): void;
}

const NAMES = { ask: "Stop", now: "Stop now", start: "Start again" } as const;

/** The kill switch: one control that asks which way, and the way back once everything stands still. */
export function createStopControl(options: StopControlOptions): () => void {
  const { engine, page, showQuestion, failed, leave } = options;
  const carryOn = make("button", "", "Carry on");
  const stop = make("button");
  page.stop.append(carryOn, stop);
  const ask = () => {
    if (!showQuestion()) engine.askStop();
  };
  const [back, control] = [carryOn, stop].map(
    (button) => new KillSwitch(button, { engine, ask, failed, leave }),
  );

  const update = () => {
    const { state } = engine;
    const meaning = meaningOf(state);
    carryOn.hidden = meaning !== "now";
    back?.means(meaning === "now" ? "start" : null);
    if (stop.textContent !== NAMES[meaning]) stop.textContent = NAMES[meaning];
    stop.className = state.stopped ? "start" : "";
    if (meaning === "ask") stop.setAttribute("aria-label", "Stop the factory");
    else stop.removeAttribute("aria-label");
    control?.means(meaning);
    page.controls.classList.toggle("held", state.stopped);
  };
  update();
  return engine.subscribe(update);
}
