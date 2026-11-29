import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ProjectExecutionBackend } from "./execution";

/**
 * "Continue on …" (CodeHarden, phase C10, `docs/codeharden-cloud-sandboxes.md` §8.3 option B, the
 * owner's decision of §14 question 5): a running agent session continues in a new session on
 * another place (this computer, Docker, a cloud backend). The work is committed (a `wip:` commit,
 * after asking, when there are uncommitted changes), the branch is pushed through the push rule,
 * a new session starts on the target from that branch with a brief written from the old one, and
 * the old one becomes read-only, its sandbox released by the archive rule. Not a true move: the
 * provider's own conversation doesn't follow; the brief says so to the new agent.
 *
 * Only a person starts one, from the picker (an HTTP route behind the sign-in): no agent tool,
 * MCP call or runner frame can. Every check the target's start makes runs before anything is
 * committed or pushed; a refusal changes nothing in the old session.
 */

/** One place the session could continue on, and why not when it can't. */
export const HardenHandoffTarget = z.object({
  backend: ProjectExecutionBackend,
  label: z.string().max(200),
  available: z.boolean(),
  reason: z.string().max(1000).nullable(),
});
export type HardenHandoffTarget = z.infer<typeof HardenHandoffTarget>;

/** Where a handed-over session continues, or where one came from. */
export const HardenHandoffLink = z.object({
  sessionId: Id,
  title: z.string().max(300).nullable(),
  /** The place it runs on (the new session) or ran on (the old one). */
  backend: ProjectExecutionBackend,
  label: z.string().max(200),
  at: Timestamp,
});
export type HardenHandoffLink = z.infer<typeof HardenHandoffLink>;

/**
 * `GET /api/harden/sandboxes/sessions/:id/handoff`: where the session may continue, what stops it
 * now, and its handoff links. `blocked` is a reason that applies to every target (a PM chat, a
 * project not on GitHub, a handoff in flight or done); `turnRunning`: the dialog offers to wait.
 */
export const HardenHandoffOptions = z.object({
  sessionId: Id,
  blocked: z.string().max(1000).nullable(),
  turnRunning: z.boolean(),
  /** In flight now: the target's start hasn't finished. */
  inFlight: z.boolean(),
  branch: z.string().max(300).nullable(),
  targets: z.array(HardenHandoffTarget).max(20),
  /** The session continues as this one: it is read-only. */
  continuedAs: HardenHandoffLink.nullable(),
  /** The session continues this one. */
  continuedFrom: HardenHandoffLink.nullable(),
});
export type HardenHandoffOptions = z.infer<typeof HardenHandoffOptions>;

/**
 * `POST …/handoff`. `uncommitted: "commit"` lets the server commit what isn't committed as a
 * `wip:` commit; without it, a session with uncommitted changes is refused (409
 * `uncommitted_changes`, `files` in the message) and nothing changes.
 */
export const StartHardenHandoff = z.object({
  to: ProjectExecutionBackend,
  uncommitted: z.enum(["commit", "refuse"]).default("refuse"),
});
export type StartHardenHandoff = z.infer<typeof StartHardenHandoff>;
export type StartHardenHandoffInit = z.input<typeof StartHardenHandoff>;

/** What a handoff did. `started`: the new session runs; `starting`: its start is still going. */
export const HardenHandoffResult = z.object({
  status: z.enum(["started", "starting"]),
  from: Id,
  to: HardenHandoffLink,
  branch: z.string().max(300),
  /** The commit the branch was pushed at. */
  commit: z.string().max(64).nullable(),
  /** The uncommitted changes went into a `wip:` commit first. */
  wipCommitted: z.boolean(),
});
export type HardenHandoffResult = z.infer<typeof HardenHandoffResult>;

/** `<home>/harden-handoffs.json` (mode 0600): which session continues which. Ids and names only. */
export const HardenHandoffsFile = z.object({
  version: z.literal(1),
  handoffs: z
    .array(
      z.object({
        from: Id,
        to: Id,
        fromBackend: ProjectExecutionBackend,
        toBackend: ProjectExecutionBackend,
        at: Timestamp,
        /** The new session's start finished (the old one is read-only only then). */
        done: z.boolean(),
      }),
    )
    .max(10_000),
});
export type HardenHandoffsFile = z.infer<typeof HardenHandoffsFile>;
export type HardenHandoffRecord = HardenHandoffsFile["handoffs"][number];

/** The `wip:` commit's message for what wasn't committed. */
export function hardenWipMessage(label: string): string {
  return `wip: uncommitted work, handed over to ${label}`;
}

/** What the dialog and the brief say about a handoff, word for word on both sides. */
export const HARDEN_HANDOFF_TEXT = {
  notAMove:
    "This isn't a move: the agent's own conversation doesn't come along. The new session gets a brief of this one (what was asked, what is done, what is open) and the pushed branch.",
  lost: "Lost: this chat's live context, open terminals, the browser tab and the dev preview. Kept: every commit, the branch, this transcript (read-only).",
  readOnly: "This session continues elsewhere and is read-only.",
  locked: "The orchestrator and PM chats can't be handed over.",
  notGithub:
    "Only a project on GitHub can continue elsewhere; this one can only stay on this computer.",
  running: "A turn is running: wait for it to finish or interrupt it first.",
  inFlight: "This session is already being handed over.",
  done: "This session was already handed over.",
  noBranch: "Only a session that works on its own git branch can continue elsewhere.",
} as const;
