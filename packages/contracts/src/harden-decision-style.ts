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
  /**
   * The factory's app preview (upstream 0.12 on): after a factory merge, the merged default
   * branch is fetched and, once a person reviewed and started its launch commands, installed and
   * run on this computer. Off in CodeHarden until a person turns it on: while off, a merge
   * fetches nothing for it and the preview can't be started. Before upstream had the preview,
   * nothing reads this.
   */
  factoryAppPreview: z.boolean().default(false),
  /**
   * Whether the app preview also fast-forwards the person's own checkout of the default branch
   * to the merged commit (when it is clean and on that branch). Off in CodeHarden: only the
   * preview's own copy follows the merges.
   */
  factoryCheckoutFollows: z.boolean().default(false),
  /**
   * Antigravity CLI as a provider (upstream 0.13 on). Off in CodeHarden until a person turns it
   * on: while off, no session starts on it. Before upstream had it, nothing reads this.
   */
  antigravity: z.boolean().default(false),
  /**
   * Whether an agent CLI may use a repository's own agent config: Antigravity's
   * `.agents/settings.json`, `.agents/hooks.json` and `.agents/mcp_config.json`, which can change
   * its permissions, run hooks and start MCP servers. Off: CodeHarden asks first, by not starting
   * such a session in a workspace that has one, and says how to allow it.
   */
  antigravityWorkspaceConfig: z.boolean().default(false),
  /**
   * Whether a person set the workspace storage budget (`worktrees.budgetGiB`) in Settings (#224).
   * Set by the server when a settings change carries the budget. Until then the budget only warns:
   * an install that grew past the default is told, not stopped. Free disk space below the reserve
   * still stops new worktrees either way.
   */
  storageBudgetSet: z.boolean().default(false),
});
export type HardenSettings = z.infer<typeof HardenSettings>;
