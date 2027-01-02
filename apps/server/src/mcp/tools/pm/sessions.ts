import {
  ConflictDecision,
  FACTORY_HOLD_REASON_MAX,
  localWorkUrl,
  messageFrom,
  type Project,
  ProviderId,
  ReasoningEffort,
  SessionStatus,
  StartedBy,
  StartSessionRequest,
  tracksWork,
  WorkKey,
} from "@codeden/contracts";
import { z } from "zod";
import { attachmentsFromCaller, MAX_PASSED_ARTIFACTS } from "../../../services/pass-artifacts";
import { defineTool, ToolError } from "../../define";
import { agentSessionOf, compactSession, compactWork, projectFor } from "../shared/helpers";
import { describeProviderParam, fallbackProvider } from "../shared/provider-choices";
import { assertMayStartOnIssues, issuesNamed } from "./issue-trust";

const artifactIds = z
  .array(z.string().min(1))
  .max(MAX_PASSED_ARTIFACTS)
  .optional()
  .describe(
    "Artifact ids of files from your own chat (the ids CodeDen listed on the owner's message). CodeDen copies each into the agent's artifacts and attaches the copies. Ids from another session are refused.",
  )
  .refine((ids) => !ids || new Set(ids).size === ids.length, {
    message: "artifactIds must be unique",
  });

const ENDED = new Set(["completed", "failed", "stopped"]);

const issueUrl = (project: Project, number: number) =>
  project.kind === "github"
    ? `https://github.com/${project.github.owner}/${project.github.repo}/issues/${number}`
    : localWorkUrl(project.id, number);

/** `list_sessions` (§8.4, always loaded): the project's agent sessions. */
export const listSessions = defineTool({
  name: "list_sessions",
  description:
    "List this project's agent sessions, newest first, with work key, purpose, status, progress and result. Filter by status, workKey or who started them. Ended sessions (completed, failed, stopped) are left out unless includeEnded is true or you filter by status.",
  roles: ["pm"],
  scope: "project",
  alwaysLoad: true,
  input: z.object({
    status: z.array(SessionStatus).optional(),
    workKey: z.string().min(1).optional(),
    startedBy: StartedBy.shape.kind.optional(),
    includeEnded: z.boolean().optional(),
    limit: z.int().min(1).max(100).optional(),
  }),
  handler: async (input, { services, projectId }) => {
    const list = services.sessionRepo
      .list({ projectId, role: "agent", workKey: input.workKey, status: input.status })
      .filter((s) => !input.startedBy || s.startedBy.kind === input.startedBy)
      .filter((s) => input.status || input.includeEnded || !ENDED.has(s.status))
      .slice(0, input.limit ?? 20);
    return { count: list.length, sessions: list.map(compactSession) };
  },
});

/** `start_session` (§8.2, §8.4): start an agent session, with the conflict check built in. */
export const startSession = defineTool({
  name: "start_session",
  description:
    "Start an agent session to do one piece of work. By default it gets its own worktree. Pass workspace 'repo_root' only when the owner's request is to update or inspect this project's checkout or the local preview (for example bring local main up to date after a merge). A worktree that cannot be made is never replaced by the project folder. Always pass a workKey (issue:<n>, pr:<n>, automation:<name> or request:<slug>) and a one-line purpose; add scope (paths or area) when known. Pass artifactIds of files from your own chat to copy them onto the agent's first message. For an issue whose author isn't trusted (not a trusted author, not CodeDen's GitHub account, no write access), it starts only in a turn the user's own message started; otherwise it is refused and you put the issue in the user's inbox with report_triage (decision 'ready'). If matching work is already running or queued, nothing starts and the result is 'conflict' with the existing work: choose the resolution yourself and call again with conflict = {resolution: 'wait'} (queue behind it), {resolution: 'skip'} (it is the same work), {resolution: 'join', sessionId} (send the prompt to the existing session) or {resolution: 'force', reason}.",
  roles: ["pm"],
  scope: "project",
  alwaysLoad: true,
  // The loaded providers and whether each is ready, as of this listing.
  describeInput: describeProviderParam(
    "provider",
    "Leave it out to use the project's default provider when it is ready, else the default provider for agents in Settings when it is ready (when that is auto, the first ready provider in a fixed order); when none of them is ready, the call is refused with this list.",
    "An id that isn't loaded is refused while the runner is connected. A provider you name isn't checked for readiness: on one that isn't ready the session is created and then fails to start or fails its first turn, so pick one that is ready.",
  ),
  input: z.object({
    prompt: z
      .string()
      .min(1)
      .max(50_000)
      .describe(
        "The brief for the agent: goal, context, acceptance criteria, and the decisions you already made (defaults, scope, whether to open a pull request), so the agent doesn't have to ask",
      ),
    purpose: z.string().trim().min(1).max(300),
    workKey: WorkKey.optional(),
    scope: z
      .object({ paths: z.array(z.string()).optional(), area: z.string().optional() })
      .optional(),
    title: z.string().trim().min(1).max(200).optional(),
    issueNumber: z.int().positive().optional(),
    provider: ProviderId.optional(),
    model: z.string().min(1).optional(),
    effort: ReasoningEffort.optional(),
    workspace: z
      .enum(["worktree", "repo_root"])
      .optional()
      .describe(
        "Leave out (or 'worktree') for a new worktree. 'repo_root' runs in the project checkout, only when the owner's request is to update or inspect that checkout or the local preview.",
      ),
    conflict: ConflictDecision.optional(),
    artifactIds,
    reportTo: z
      .enum(["orchestrator"])
      .optional()
      .describe(
        "'orchestrator' when the orchestrator passed this work on: its finish or failure also reaches the orchestrator, so it can tell the user",
      ),
  }),
  handler: async (input, { services, projectId, sessionId, caller }) => {
    const project = projectFor(services, projectId);
    await assertMayStartOnIssues(services, { caller, sessionId }, project, issuesNamed(input));
    // `auto` names none, as for the session service. Joining or skipping starts nothing, so it
    // needs no provider.
    const named = input.provider === "auto" ? undefined : input.provider;
    const startsNothing =
      input.conflict?.resolution === "join" || input.conflict?.resolution === "skip";
    const provider =
      named ?? (startsNothing ? undefined : await fallbackProvider(services, project));
    const issue =
      input.issueNumber && tracksWork(project)
        ? { number: input.issueNumber, url: issueUrl(project, input.issueNumber) }
        : undefined;
    const req = StartSessionRequest.parse({
      projectId,
      role: "agent",
      provider,
      model: input.model,
      effort: input.effort,
      purpose: input.purpose,
      workKey: input.workKey ?? (input.issueNumber ? `issue:${input.issueNumber}` : undefined),
      scope: input.scope,
      title: input.title,
      issue,
      startedBy: { kind: "pm", id: sessionId ?? undefined, reportTo: input.reportTo },
      parentSessionId: sessionId ?? undefined,
      // The brief is the session's first message: no sender line, but the transcript shows
      // it as the PM's. Artifact ids are the PM's own; start copies them into the agent.
      input: {
        text: input.prompt,
        from: "pm",
        attachments: attachmentsFromCaller(
          services.artifacts,
          sessionId,
          input.artifactIds,
          services.paths.home,
        ),
      },
      conflict: input.conflict,
      ...(input.workspace ? { workspace: { mode: input.workspace } } : {}),
    });
    const result = await services.sessions.start(req);
    switch (result.status) {
      case "started":
        return { status: "started", sessionId: result.sessionId };
      case "queued":
        return { status: "queued", sessionId: result.sessionId, behind: result.behind };
      case "skipped":
        return { status: "skipped", message: "Nothing was started." };
      case "joined":
        return {
          status: "joined",
          sessionId: result.sessionId,
          message: "Sent to the existing session.",
        };
      case "conflict":
        return {
          status: "conflict",
          message:
            "Matching work is already running or queued; nothing was started. Choose a resolution yourself and call start_session again with it: wait (queue behind it), skip (it is the same work), join with sessionId (it adds to that work) or force with a reason. Then say in one line what you chose.",
          existing: result.existing.map(compactWork),
        };
    }
  },
});

/** `message_session` (§8.2): follow up with one of the project's agents. */
export const messageSession = defineTool({
  name: "message_session",
  description:
    "Send a message to one of this project's agent sessions (follow-up, correction, answer). Queued while it is busy unless whenBusy is 'steer' (inject into the running turn). Pass artifactIds of files from your own chat to copy them onto that message.",
  roles: ["pm"],
  scope: "project",
  alwaysLoad: true,
  input: z.object({
    sessionId: z.string().min(1),
    text: z.string().min(1).max(50_000),
    whenBusy: z.enum(["queue", "steer"]).optional(),
    artifactIds,
  }),
  handler: async (
    { sessionId, text, whenBusy, artifactIds: ids },
    { services, projectId, sessionId: callerId },
  ) => {
    const session = agentSessionOf(services, sessionId, projectId);
    const res = await services.sessions.send(
      session.id,
      {
        input: messageFrom(
          "pm",
          text,
          attachmentsFromCaller(services.artifacts, callerId, ids, services.paths.home),
        ),
        whenBusy: whenBusy ?? "queue",
      },
      "pm",
    );
    return `Message ${res.status}.`;
  },
});

/**
 * `stop_session` (§8.4, always loaded): stop one of the project's agents. A factory builder or
 * reviewer stopped with a reason stops its item as the PM's call, not as a failure (§10.1).
 */
export const stopSession = defineTool({
  name: "stop_session",
  description:
    "Stop one of this project's agent sessions (it can be resumed later). Use it for duplicates, runaway work or work that is no longer wanted; say why in reason. For a factory builder or reviewer, the reason (held, superseded, waiting on another PR) stops its item as your call: it never counts towards the factory's pause after failures in a row, and factory_retry_item runs it again later. Without a reason it counts as a failed item. To keep an issue from being started at all, use factory_hold_issue.",
  roles: ["pm"],
  scope: "project",
  alwaysLoad: true,
  input: z.object({
    sessionId: z.string().min(1),
    reason: z.string().max(FACTORY_HOLD_REASON_MAX).optional(),
  }),
  handler: async ({ sessionId, reason }, { services, projectId }) => {
    const session = agentSessionOf(services, sessionId, projectId);
    if (ENDED.has(session.status))
      throw new ToolError(`Session ${session.id} already ${session.status}`);
    // Recorded before the stop, so the loop never sees the stopped session without it.
    const why = reason?.trim();
    const item = why
      ? services.factory.recordStop(projectId, session.id, { reason: why, by: "pm" })
      : null;
    let stopped: Awaited<ReturnType<typeof services.sessions.stop>>;
    try {
      stopped = await services.sessions.stop(session.id);
    } catch (error) {
      if (item) services.factory.recordStop(projectId, session.id, null);
      throw error;
    }
    return {
      status: stopped.status,
      sessionId: session.id,
      ...(item ? { factoryItemId: item.id } : {}),
    };
  },
});
