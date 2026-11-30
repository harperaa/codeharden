import { z } from "zod";

/**
 * How the orchestrator and the project managers report to the user (Settings › General ›
 * Decision style). CodeHarden adds a block to both roles' system prompts:
 * - `resolve` (the default): they settle small things themselves and bring the user only large
 *   issues with security or performance impact, or steps only the user can take, each with one
 *   recommendation; they verify work before reporting it done.
 * - `report_all`: no block; the roles report as upstream CodeDen's prompts say.
 */
export const HardenDecisionStyle = z.enum(["resolve", "report_all"]);
export type HardenDecisionStyle = z.infer<typeof HardenDecisionStyle>;

/** The default decision style: resolve small things, bring only large issues. */
export const HARDEN_DECISION_STYLE_DEFAULT: HardenDecisionStyle = "resolve";

/**
 * CodeHarden's own settings, kept under `settings.harden` in `<home>/settings.json`. Every field
 * has a default, so a settings file written before this existed gets the defaults.
 */
export const HardenSettings = z.object({
  /**
   * See `HardenDecisionStyle`. Read when a PM's or the orchestrator's session is opened; a
   * resumed ACP session (Cursor, Gemini CLI) keeps the instructions it was first given.
   */
  decisionStyle: HardenDecisionStyle.default(HARDEN_DECISION_STYLE_DEFAULT),
});
export type HardenSettings = z.infer<typeof HardenSettings>;
