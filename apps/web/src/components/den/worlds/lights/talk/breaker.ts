import type { DenEngine } from "../../../model/engine";
import { KillSwitch, meaningOf } from "../../../talk/kill-switch";
import { make } from "./dom";

const NAMES = {
  ask: "Stop the factory",
  now: "Stop now",
  start: "Start the factory again",
} as const;

/**
 * The kill switch, as a breaker: up is on. Its first press asks which way to stop, in the
 * conversation; when the factory finishes its work it stops at once; when it stands, it starts.
 */
export class Breaker {
  readonly button = make("button", "breaker");
  private readonly name = make("span");
  private readonly control: KillSwitch;

  constructor(
    private readonly engine: DenEngine,
    on: { used: () => void; failed: (text: string) => void },
  ) {
    const lever = make("i");
    lever.setAttribute("aria-hidden", "true");
    // The shell shows the controls while the pointer is over one, and counts this among them.
    this.button.dataset.control = "";
    this.button.append(lever, this.name);
    this.control = new KillSwitch(this.button, {
      engine,
      ask: () => engine.askStop(),
      failed: on.failed,
      leave: on.used,
    });
    this.button.addEventListener("click", on.used);
    this.sync();
  }

  sync(): void {
    const { state } = this.engine;
    const meaning = meaningOf(state);
    this.button.classList.toggle("off", state.stopped);
    this.name.textContent = NAMES[meaning];
    this.control.means(meaning);
  }
}
