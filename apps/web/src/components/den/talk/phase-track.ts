import type { DenWork } from "../model/engine";
import { PHASES, phaseOf } from "../model/phase";
import "./phase-track.css";

/** What the phase it is in is lit in: blue while an agent works, amber when it waits for you. */
const TONE: Partial<Record<DenWork["state"], string>> = {
  working: "working",
  needs: "needs",
  failed: "failed",
};

/**
 * The four phases on the way to main with the one it is in lit, for whoever points at a piece of
 * work. Only a picture: what it says is in the words beside it as well (`whatNow`).
 */
export class PhaseTrack {
  readonly element = document.createElement("span");
  private drawn = "";

  constructor() {
    this.element.className = "den-phases";
    this.element.setAttribute("aria-hidden", "true");
    this.element.append(
      ...PHASES.map((name) =>
        Object.assign(document.createElement("span"), {
          className: "den-phase",
          textContent: name,
        }),
      ),
    );
  }

  show(work: DenWork): void {
    const { element } = this;
    const at = phaseOf(work);
    // What is over has no phase any more, and its words say how it ended.
    element.hidden = work.state === "done" || work.state === "dropped";
    const tone = TONE[work.state] ?? "";
    const next = `${at} ${tone}`;
    if (next === this.drawn) return;
    this.drawn = next;
    element.dataset.tone = tone;
    [...element.children].forEach((phase, i) => {
      if (phase instanceof HTMLElement)
        phase.dataset.is = i < at ? "past" : i === at ? "now" : "next";
    });
  }
}
