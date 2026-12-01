import {
  HARDEN_REF_NOTICE_TITLE,
  HARDEN_SECURITY_HOLD_TEXT,
  type HardenRefChange,
  type HardenSecurityHold,
  type InboxItem,
  type Project,
  type Session,
} from "@codeden/contracts";
import type { NewSecurityHold, SecurityHolds } from "../security-holds";

/** What the notices need of the inbox (`InboxService`). */
export interface NoticeInbox {
  put(item: InboxItem): InboxItem;
}

/** The part of a security notice's inbox id after its session (`inbox:<session>:<key>:<time>`). */
export const HARDEN_REF_NOTICE_KEY = "harden-ref-notice";
const NOTICE_KEY = HARDEN_REF_NOTICE_KEY;
const LISTED = 20;

const short = (sha: string | null) => (sha ? sha.slice(0, 12) : "none");

function describe(change: HardenRefChange): string {
  if (change.before === null) return `${change.ref} created at ${short(change.after)}`;
  if (change.after === null) return `${change.ref} deleted (was ${short(change.before)})`;
  return `${change.ref} moved from ${short(change.before)} to ${short(change.after)}`;
}

/** The finding in the person's words. */
export function refFindingText(
  repo: string,
  hold: Pick<HardenSecurityHold, "reason" | "check" | "changes" | "moreChanges" | "detail">,
): string {
  const when =
    hold.check === "late"
      ? "when the app read them again a few minutes after this session's push from its sandbox"
      : "around this session's push from its sandbox";
  if (hold.reason === "refs_unreadable") {
    return `The refs of ${repo} couldn't be read ${when}${hold.detail ? ` (${hold.detail})` : ""}, so the check couldn't be completed: whether anything else changed while the GitHub token was live at the provider's proxy isn't known.`;
  }
  const listed = hold.changes.slice(0, LISTED).map(describe).join("; ");
  const more = hold.changes.length - LISTED + hold.moreChanges;
  return `These refs of ${repo} changed ${when}, and the app's own pushes don't explain them: ${listed}${more > 0 ? `; and ${more} more` : ""}.`;
}

/**
 * Security notices (final review, I-A; the fixes' review, F1): the session is held on the server
 * first (`SecurityHolds`: its turn interrupted, everything that would let its agent act refused),
 * then the person is told: an inbox item (high priority, "needs you") and a warning in the
 * session's timeline, naming the refs and what was stopped. The inbox item only tells: resolving
 * or dismissing it lifts nothing; the hold is lifted on this computer, in Settings › Sandboxes.
 */
export class RefNotices {
  constructor(
    private readonly deps: {
      inbox: NoticeInbox;
      holds: SecurityHolds;
      /** A warning in the session's timeline. */
      note(sessionId: string, message: string): void;
      now: () => number;
      log?: (message: string) => void;
    },
  ) {}

  /** Hold the session and tell the person. Never throws. */
  async raise(
    sessionId: string,
    session: Session | undefined,
    project: Project | undefined,
    repo: string,
    finding: Pick<NewSecurityHold, "reason" | "check" | "changes" | "detail">,
  ): Promise<void> {
    const { deps } = this;
    const already = deps.holds.get(sessionId);
    const hold = await deps.holds.hold({
      sessionId,
      projectId: project?.id ?? session?.projectId ?? null,
      repo,
      ...finding,
    });
    const what = refFindingText(repo, { ...finding, moreChanges: 0 });
    deps.log?.(
      `sandboxes: security notice for session ${sessionId}: ${finding.reason === "refs_unreadable" ? `refs unreadable (${finding.check})` : finding.changes.map((c) => c.ref).join(", ")}`,
    );
    if (already) {
      // Held already: the new finding goes to the timeline, the hold and its notice stay.
      this.safe(() =>
        deps.note(sessionId, `${HARDEN_REF_NOTICE_TITLE} (another finding). ${what}`),
      );
      return;
    }
    const stopped =
      hold.stopped.length > 0
        ? `Stopped: ${hold.stopped.join("; ")}.`
        : "Nothing was running for it.";
    const body = [
      what,
      "If you or someone else (CI, a bot, a local session) pushed them in that time, it is a false alarm. Otherwise check them on GitHub now: an agent in the sandbox could have used the token for them.",
      `${HARDEN_SECURITY_HOLD_TEXT.held} ${stopped}`,
      HARDEN_SECURITY_HOLD_TEXT.howToLift,
      HARDEN_SECURITY_HOLD_TEXT.detection,
    ].join("\n\n");
    const at = new Date(deps.now()).toISOString();
    if (session) {
      const item: InboxItem = {
        id: `inbox:${sessionId}:${NOTICE_KEY}:${deps.now()}`,
        kind: "message",
        status: "open",
        priority: "high",
        notify: "needs_you",
        title: HARDEN_REF_NOTICE_TITLE,
        body,
        projectId: hold.projectId,
        sessionId,
        threadId: session.rootThreadId,
        itemId: null,
        requestId: null,
        issue: session.issue,
        pr: session.pr,
        automationRunId: session.automationRunId,
        createdAt: at,
        updatedAt: at,
        resolvedAt: null,
        resolution: null,
      };
      this.safe(() => deps.inbox.put(item));
    }
    this.safe(() =>
      deps.note(
        sessionId,
        `${HARDEN_REF_NOTICE_TITLE}. ${what} ${stopped} The session is held until a person lifts the hold on the computer running the app (Settings › Sandboxes › Security holds).`,
      ),
    );
  }

  private safe(fn: () => unknown): void {
    try {
      fn();
    } catch (error) {
      this.deps.log?.(`sandboxes: a security notice couldn't be written: ${String(error)}`);
    }
  }
}
