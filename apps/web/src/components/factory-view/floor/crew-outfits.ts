import type { AgentRole } from "../scene/agents";
import type { Part } from "./crew-geometry";

/** What each role wears and carries (#476), so a figure's job shows without reading its label. */

export type AccentColour = "accent" | "steel" | "ink";

type Outfit = Partial<Record<AgentRole, { part: Part; colour: AccentColour }[]>>;

/** Worn on the body. */
export const WORN: Outfit = {
  builder: [{ part: "neckerchief", colour: "accent" }],
  reviewer: [{ part: "glasses", colour: "accent" }],
  rebaser: [{ part: "collar", colour: "accent" }],
  integrator: [{ part: "collar", colour: "accent" }],
  pm: [
    { part: "headset", colour: "accent" },
    { part: "mic", colour: "ink" },
  ],
};

/** Held in the right hand, while it carries nothing else. */
export const HELD: Outfit = {
  rebaser: [{ part: "wrench", colour: "steel" }],
  integrator: [{ part: "wrench", colour: "steel" }],
  scout: [{ part: "spyglass", colour: "accent" }],
  area: [{ part: "magnifier", colour: "accent" }],
};
