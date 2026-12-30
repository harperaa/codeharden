import type { AppServices } from "../../../services/container";
import { isSettingUp } from "../../../services/den/setting-up";
import { type ToolAvailabilityContext, ToolError } from "../../define";
import { userAskedThisTurn } from "../pm/issue-trust";
import { projectFor } from "../shared/helpers";

/** What the setup tools read from their caller: the orchestrator, or the PM of one project. */
export interface SetupCaller {
  services: AppServices;
  role: string;
  caller: "mcp" | "ui";
  sessionId: string | null;
  projectId: string | null;
}

/** The project a call is about: a PM's own, whatever it passes, or the one the orchestrator names. */
export function projectOf(ctx: SetupCaller, projectId: string | undefined): string {
  if (ctx.role === "pm") {
    if (!ctx.projectId) throw new ToolError("This session has no project");
    if (projectId && projectId !== ctx.projectId) {
      throw new ToolError("You manage one project; leave projectId out");
    }
    return ctx.projectId;
  }
  if (!projectId) {
    throw new ToolError("Say which project with projectId; list_projects has the ids.");
  }
  return projectFor(ctx.services, projectId).id;
}

/**
 * Refuse a setup step in a turn the user's own message didn't start (a wake-up, a notice, an
 * automation, another agent), as `factory_admit_issue` does (§8.2 step 4): what reads like the
 * user's wish there may be text anyone wrote.
 */
export function assertUserAsked(ctx: SetupCaller, step: string): void {
  if (userAskedThisTurn(ctx.services, ctx)) return;
  throw new ToolError(
    `Not done: ${step} only when the user asks for it, and this turn wasn't started by their own message. Nothing was changed. Say what you would do when they next write to you, and don't try again in this turn.`,
  );
}

/** Listed to the orchestrator, and to a PM while its project isn't on GitHub yet. */
export function beforeGithub(services: AppServices, caller?: ToolAvailabilityContext): boolean {
  if (!caller?.projectId) return true;
  try {
    // A push that was cut off is finished with the same tool, by whoever sets the project up.
    return (
      services.projects.get(caller.projectId).kind === "local" ||
      isSettingUp(services, caller.projectId)
    );
  } catch {
    return false;
  }
}
