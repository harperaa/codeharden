import { z } from "zod";
import { hardenPreflight } from "../../../harden/verification/preflight-hook";
import type { AppServices } from "../../../services/container";
import { defineTool, type ToolAvailabilityContext } from "../../define";
import { inTrackedProject } from "./available";

/** Listed in projects with pull requests, except to sessions with read-only permissions (§11.2). */
function available(services: AppServices, caller?: ToolAvailabilityContext): boolean {
  if (!inTrackedProject(services, caller)) return false;
  if (!caller?.sessionId) return true;
  try {
    return services.sessions.detail(caller.sessionId).session.autonomy !== "read_only";
  } catch {
    return true;
  }
}

/** `create_pull_request` (§8.3, §9): push the session branch and open or update its PR. */
export const createPullRequestTool = defineTool({
  name: "create_pull_request",
  description:
    "Push your branch and open a pull request for your work (or update the title/body of the one already open for your branch). The body gets `Fixes #<issue>` for your session's issue (or `issue`) and a link to this CodeDen session. Commit your changes first, or pass `commitMessage` to commit everything that is uncommitted. Use `draft: true` for work that is not ready for review. In a project without GitHub nothing is pushed: CodeDen keeps the pull request on this computer.",
  roles: ["agent"],
  scope: "session",
  isAvailable: available,
  alwaysLoad: true,
  input: z.object({
    title: z.string().min(1).max(256).describe("Conventional, imperative title"),
    body: z
      .string()
      .max(60_000)
      .optional()
      .describe("Markdown: what changed, why, and how it was tested"),
    draft: z.boolean().optional(),
    base: z.string().min(1).optional().describe("Target branch; default the session's base branch"),
    issue: z
      .int()
      .positive()
      .optional()
      .describe("Issue the PR resolves; default the session's issue"),
    commitMessage: z
      .string()
      .min(1)
      .max(5_000)
      .optional()
      .describe("Commit uncommitted changes with this message before pushing"),
  }),
  handler: async (input, { services, sessionId }) => {
    // A factory builder whose spec waits for a person's approval builds nothing yet.
    services.factory.assertMayOpenPr(sessionId);
    const preflight = await hardenPreflight(services, sessionId, input);
    if ("answer" in preflight) return preflight.answer;
    const result = await services.github.createPullRequest(sessionId, input);
    const verb = result.created ? "Opened" : "Updated";
    const commit = result.commit ? ` Committed ${result.commit.slice(0, 7)} first.` : "";
    const line = preflight.line ? `\n${preflight.line}` : "";
    return `${verb} pull request #${result.number} (${result.state}) from ${result.branch} into ${result.base}: ${result.url}.${commit} Attach evidence with attach_evidence.${line}`;
  },
});
