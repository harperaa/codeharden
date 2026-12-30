import type { DenEngine, WorldHost } from "../../model/engine";
import { KillSwitch, meaningOf } from "../../talk/kill-switch";
import { make } from "./dom";

export interface ControlsOptions {
  host: WorldHost;
  engine: DenEngine;
  /** The person wants to stop: the answers to "how" are about to appear. */
  onAskStop: () => void;
  onFailed: (message: string) => void;
  /** Takes the keyboard to the line you write on. */
  leave: () => void;
}

const NAMES = { ask: "Stop the factory", now: "Stop now", start: "Start again" } as const;

/**
 * The kill switch and the cog, under the line you write on. They show while a person reaches for
 * them; the way to start a stopped factory again never leaves.
 */
export class Controls {
  /** The shell shows the controls when a pointer comes over anything marked `data-control`. */
  readonly element = make("div", "controls", { "data-control": "" });
  private readonly stop = make("button", "stop");
  private readonly carryOn = make("button", "carry-on");
  private readonly offline = make("span", "offline", { role: "status" });
  private readonly control: KillSwitch;
  private readonly back: KillSwitch;

  constructor(private readonly given: ControlsOptions) {
    const { engine, onAskStop, onFailed: failed, leave, host } = given;
    this.carryOn.textContent = "Carry on";
    const ask = () => {
      engine.askStop();
      onAskStop();
    };
    this.control = new KillSwitch(this.stop, { engine, ask, failed, leave });
    this.back = new KillSwitch(this.carryOn, { engine, ask, failed, leave });
    const cog = make("div", "cog");
    cog.append(host.controls);
    this.element.append(this.stop, this.carryOn, this.offline, cog);
    this.refresh();
  }

  refresh(): void {
    const { state } = this.given.engine;
    const meaning = meaningOf(state);
    this.stop.textContent = NAMES[meaning];
    this.control.means(meaning);
    this.carryOn.hidden = meaning !== "now";
    this.back.means(meaning === "now" ? "start" : null);
    this.offline.textContent = state.offline ? "Not connected right now" : "";
    this.element.classList.toggle("stopped", state.stopped);
    this.element.classList.toggle("awake", this.given.host.awake);
  }
}
