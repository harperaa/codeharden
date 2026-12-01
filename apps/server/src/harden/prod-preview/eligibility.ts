import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_PREVIEW_SECRETS_ENV,
  HARDEN_PROD_PREVIEW_MARKER,
  HARDEN_PROD_PREVIEW_MARKER_FILE,
  PROD_PREVIEW_MAX,
  type Session,
} from "@codeden/contracts";
import { isHardenWorkspace } from "../../services/harden/checkout";

/**
 * Who may start a prod preview, and who may give it the stored credentials
 * (`docs/codeharden-prod-preview.md`, "The credentials option"). Answers are reasons a person
 * reads, or null for yes.
 */

export const REFUSALS = {
  remote: "Prod previews are started on the computer running the app.",
  windows: "Prod preview isn't available on Windows in this version.",
  insidePreview:
    "This app is itself a prod preview. Start prod previews from the app you normally use.",
  notAgent: "Prod preview is for a session's own worktree.",
  sandboxed:
    "This session's work is in its sandbox, not on this computer, so there is nothing here to build. Use a session that works on this computer.",
  noWorktree: "This session has no worktree of its own to build.",
  worktreeGone:
    "This session's worktree isn't there (it was cleaned up). Send it a message to make it again.",
  notWorkspace:
    "This session's worktree isn't a checkout of this app's own repository, so there is no app to build.",
  noMarker:
    "This branch was made before Prod preview, so its build couldn't be told to keep away from your stored credentials. Update the branch from the base branch first.",
  limit: `${PROD_PREVIEW_MAX} prod previews are running already, the most at once. Stop one first.`,
} as const;

/** This server runs as a prod preview itself (the app that started it told it so). */
export function isPreviewInstance(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[HARDEN_PREVIEW_SECRETS_ENV] !== undefined;
}

/** The worktree's copy of the contracts file carries the marker: its server honours the variable. */
export function hasMarker(worktree: string): boolean {
  try {
    return readFileSync(join(worktree, HARDEN_PROD_PREVIEW_MARKER_FILE), "utf8").includes(
      HARDEN_PROD_PREVIEW_MARKER,
    );
  } catch {
    return false;
  }
}

/** Why a session's prod preview can't be switched on now; null when it can. */
export function startRefusal(input: {
  remote: boolean;
  platform: NodeJS.Platform;
  previewInstance: boolean;
  session: Session | undefined;
  sandboxed: boolean;
  /** Prod previews building, starting or running elsewhere on the computer. */
  othersActive: number;
}): string | null {
  const { session } = input;
  if (input.remote) return REFUSALS.remote;
  if (input.platform === "win32") return REFUSALS.windows;
  if (input.previewInstance) return REFUSALS.insidePreview;
  if (session?.role !== "agent") return REFUSALS.notAgent;
  if (input.sandboxed) return REFUSALS.sandboxed;
  if (!session.worktreePath) return REFUSALS.noWorktree;
  if (!existsSync(session.worktreePath)) return REFUSALS.worktreeGone;
  if (
    !isHardenWorkspace(session.worktreePath) ||
    !existsSync(join(session.worktreePath, "apps", "cli", "package.json"))
  ) {
    return REFUSALS.notWorkspace;
  }
  if (!hasMarker(session.worktreePath)) return REFUSALS.noMarker;
  if (input.othersActive >= PROD_PREVIEW_MAX) return REFUSALS.limit;
  return null;
}

/** What `issueAuthorTrust` answers for the session's issue (the triage rule). */
export interface IssueTrust {
  trusted: boolean;
  author: string | null;
}

/**
 * Why the credentials tick is refused for this session; null when it may be offered. Refused for
 * work that isn't a person's own: started by the factory, a PM, the orchestrator or an
 * automation, a fork or handoff of such work, and a session on an issue whose author isn't
 * trusted (or whose trust couldn't be checked).
 */
export function credentialsRefusal(session: Session, issue: IssueTrust | null): string | null {
  const by = session.startedBy?.kind ?? "user";
  if (by !== "user" || session.automationRunId) {
    return "This session was started by the factory, a PM, the orchestrator or an automation, not by you: its preview can't use your stored credentials.";
  }
  const forkedBy = session.forkedFrom?.startedBy?.kind;
  if (forkedBy && forkedBy !== "user") {
    return "This session continues work an agent or automation started: its preview can't use your stored credentials.";
  }
  if (session.issue) {
    if (!issue) {
      return `Couldn't check who opened issue #${session.issue.number}: its preview can't use your stored credentials.`;
    }
    if (!issue.trusted) {
      const who = issue.author ? `@${issue.author}` : "someone";
      return `Issue #${session.issue.number} was opened by ${who}, who isn't a trusted author: its preview can't use your stored credentials.`;
    }
  }
  return null;
}

/** Why a credentials start must be refused now, given what the person ticked. */
export function credentialsStartRefusal(input: {
  refusal: string | null;
  protectedChanged: string[] | null;
  acknowledged: boolean;
}): string | null {
  if (input.refusal) return input.refusal;
  const changed = input.protectedChanged;
  if (changed === null && !input.acknowledged) {
    return "What this branch changes couldn't be told. Tick the acknowledgement to run it with your credentials anyway.";
  }
  if (changed && changed.length > 0 && !input.acknowledged) {
    return `This branch changes protected files that aren't on the default branch (${changed.length}). Tick the acknowledgement to run it with your credentials anyway.`;
  }
  return null;
}
