import { FACTORY_HOLD_LABEL } from "@codeden/contracts";
import { z } from "zod";
import type { AppServices } from "../../../services/container";
import { defineTool, type ToolAvailabilityContext, ToolError } from "../../define";
import { inTrackedProject } from "../github/available";
import { trackedProject } from "../shared/helpers";

/** `list_issues` (§8.3). */
export const listIssues = defineTool({
  name: "list_issues",
  description: "List this project's issues (open by default), optionally by label.",
  roles: ["pm"],
  scope: "project",
  isAvailable: inTrackedProject,
  input: z.object({
    state: z.enum(["open", "closed", "all"]).optional(),
    labels: z.array(z.string()).optional(),
    limit: z.int().min(1).max(100).optional(),
  }),
  handler: async (query, { services, projectId }) => {
    const issues = await services.orchestration.github.listIssues(
      trackedProject(services, projectId),
      query,
    );
    return { count: issues.length, issues };
  },
});

/** Agents read issues with `gh`, except where CodeDen keeps them (§9, Local projects). */
function readableHere(services: AppServices, caller?: ToolAvailabilityContext): boolean {
  if (!inTrackedProject(services, caller)) return false;
  if (!caller?.sessionId || !caller.projectId) return true;
  if (services.projects.get(caller.projectId).kind === "local") return true;
  return services.sessionRepo.find(caller.sessionId)?.session.role !== "agent";
}

/** `get_issue` (§8.3). */
export const getIssue = defineTool({
  name: "get_issue",
  description: "One issue of this project with its body and comments.",
  roles: ["pm", "agent"],
  scope: "project",
  isAvailable: readableHere,
  input: z.object({ number: z.int().positive() }),
  handler: async ({ number }, { services, projectId }) =>
    services.orchestration.github.getIssue(trackedProject(services, projectId), number),
});

/** `triage_issue` (§8.3, §10 issue triage): labels, comment, accept or decline. */
export const triageIssue = defineTool({
  name: "triage_issue",
  description:
    "Record a triage decision on an issue: ready, needs_info, unsafe, out_of_scope or duplicate, with labels to add or remove and an optional comment (close: true for out of scope or duplicates). Follow the project's policy. When you can't decide, choose needs_info (ask the author the specific questions in the comment) or unsafe (it needs a human decision); don't wait on the user.",
  roles: ["pm"],
  scope: "project",
  isAvailable: inTrackedProject,
  input: z.object({
    number: z.int().positive(),
    decision: z.enum(["ready", "needs_info", "unsafe", "out_of_scope", "duplicate"]),
    labels: z.array(z.string()).optional(),
    removeLabels: z.array(z.string()).optional(),
    comment: z.string().min(1).max(10_000).optional(),
    close: z.boolean().optional(),
  }),
  handler: async ({ number, ...triage }, { services, projectId }) => {
    // A hold is placed and lifted by the tools that know whose it is, never as a triage label.
    const named = [...(triage.labels ?? []), ...(triage.removeLabels ?? [])];
    if (named.some((label) => label.trim().toLowerCase() === FACTORY_HOLD_LABEL)) {
      throw new ToolError(
        `The \`${FACTORY_HOLD_LABEL}\` label isn't a triage label: hold an issue with factory_hold_issue and release your own hold with factory_release_issue. A hold a person placed is theirs to lift.`,
      );
    }
    return services.orchestration.github.triageIssue(
      trackedProject(services, projectId),
      number,
      triage,
    );
  },
});

/** `create_issue` (§8.3). */
export const createIssue = defineTool({
  name: "create_issue",
  description:
    "Create an issue in this project, on GitHub or, without a repository there, in CodeDen (for planned work: include a work key and acceptance criteria in the body).",
  roles: ["pm"],
  scope: "project",
  isAvailable: inTrackedProject,
  input: z.object({
    title: z.string().trim().min(1).max(256),
    body: z.string().max(60_000),
    labels: z.array(z.string()).optional(),
    requested: z
      .boolean()
      .default(false)
      .describe(
        "Set to true when this issue is what the user asked for in the message you are working on, so CodeDen can show it as their request. Leave it out for anything you noticed or decided yourself.",
      ),
  }),
  handler: async ({ requested, ...issue }, { services, projectId, caller, sessionId }) => {
    const { github, requests } = services.orchestration;
    // Read before GitHub is asked: the turn may end, or get another message, meanwhile.
    const askedFor = requested ? requests.behind({ caller, sessionId }) : null;
    const created = await github.createIssue(trackedProject(services, projectId), issue);
    if (askedFor) requests.record(projectId, created.number, askedFor);
    return created;
  },
});
