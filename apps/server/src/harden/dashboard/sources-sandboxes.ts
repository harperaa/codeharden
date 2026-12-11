import {
  DASHBOARD_NO_PROJECT,
  HARDEN_SECURITY_HOLD_TEXT,
  type HardenSecurityHold,
  type InboxItem,
} from "@codeden/contracts";
import { HARDEN_REF_NOTICE_KEY } from "../sandboxes/injection/ref-notices";
import type { DashboardKeptSandbox } from "./deps";
import { blank, type DashboardSource, type Draft } from "./draft";
import { SANDBOX_RECORDS_KEY } from "./items";

/**
 * The cloud sandboxes' source (`docs/codeharden-dashboard.md`, "Item model and sources"), from
 * their own records: security holds, sandboxes that must stop, sandboxes kept by the archive
 * rule, backends whose month is capped or can't be counted, public preview links still open,
 * and a row when a record can't be read. A project that is archived or unknown puts its row on
 * the line for work without a project. Lifting a hold, repairing a record and raising a cap stay
 * in Settings › Sandboxes on the computer running the app; the rows lead there.
 */

export const holdKey = (sessionId: string) => `sandbox-hold:${sessionId}`;

/** A security notice (`RefNotices`) about a session that is held now. */
export function isHoldNotice(item: InboxItem, held: ReadonlySet<string>): boolean {
  const sid = item.sessionId;
  return (
    sid !== null && held.has(sid) && item.id.startsWith(`inbox:${sid}:${HARDEN_REF_NOTICE_KEY}:`)
  );
}

/** What a hold found and stopped, in the app's own words (ref names stay out of the title). */
function holdDetail(hold: HardenSecurityHold): string {
  const count = hold.changes.length + hold.moreChanges;
  const found =
    hold.reason === "refs_changed"
      ? `${count} ref${count === 1 ? "" : "s"} of ${hold.repo} changed in a way the app's own pushes don't explain: ${hold.changes
          .slice(0, 5)
          .map((c) => c.ref)
          .join(", ")}${count > 5 ? ", ..." : ""}.`
      : `The refs of ${hold.repo} couldn't be read after a push, so the check couldn't be completed${hold.detail ? ` (${hold.detail})` : ""}.`;
  const stopped = hold.stopped.length ? ` Stopped: ${hold.stopped.join("; ")}.` : "";
  return `${found}${stopped} ${HARDEN_SECURITY_HOLD_TEXT.howToLift}`;
}

const KEPT_WHY: Record<DashboardKeptSandbox["why"], string> = {
  archived: "its session is archived",
  handed_off: "its session continues elsewhere",
  gone: "its session no longer exists",
};

export const sandboxItems: DashboardSource = {
  id: "sandboxes",
  collect: ({ sandboxes, projects, deps }) => {
    if (!sandboxes) return [];
    const at = deps.now().toISOString();
    const owner = (id: string | null) => (id && projects.has(id) ? id : DASHBOARD_NO_PROJECT);
    const out: Draft[] = [];
    const add = (draft: Draft) => out.push(draft);

    for (const hold of sandboxes.holds) {
      add({
        ...blank(
          holdKey(hold.sessionId),
          "security_hold",
          owner(hold.projectId),
          `A sandbox session of ${hold.repo} is held by a security notice`,
          hold.raisedAt,
        ),
        priority: "high",
        sessionId: hold.sessionId,
        detail: holdDetail(hold),
      });
    }
    if (sandboxes.holdsUnreadable) {
      add({
        ...blank(
          `${SANDBOX_RECORDS_KEY}security-holds`,
          "security_hold",
          DASHBOARD_NO_PROJECT,
          "A sandbox security record can't be read: every sandbox session is held",
          at,
        ),
        priority: "high",
        detail:
          "The security holds, or the record of the ref checks owed after sandbox pushes, couldn't be read, so every session in a cloud sandbox is held until it is repaired in Settings › Sandboxes › Security holds on the computer running the app.",
      });
    }

    for (const m of sandboxes.mustStop) {
      const failed = m.lastError !== null;
      add({
        ...blank(
          `sandbox-stop:${m.backend}:${m.name}`,
          "sandbox_must_stop",
          owner(m.projectId),
          failed
            ? `Sandbox ${m.name} must stop, and its stop failed`
            : `Sandbox ${m.name} must stop; its stop isn't confirmed yet`,
          m.since,
        ),
        priority: failed ? "high" : "normal",
        sessionId: m.sessionId,
        sandbox: { backend: m.backend, name: m.name },
        detail: `Why it must stop: ${m.reason}. Stops tried: ${m.attempts}${failed ? `; the last failed: ${m.lastError}` : ""}. The app tries again every minute and nothing reaches the sandbox meanwhile; if it keeps failing, stop it with the provider.`,
      });
    }
    if (sandboxes.mustStopUnreadable) {
      add({
        ...blank(
          `${SANDBOX_RECORDS_KEY}must-stop`,
          "sandbox_must_stop",
          DASHBOARD_NO_PROJECT,
          "The record of sandboxes that must stop can't be read",
          at,
        ),
        priority: "high",
        detail:
          "Every sandbox of this install is treated as one that must stop until the record is repaired in Settings › Sandboxes on the computer running the app.",
      });
    }

    for (const k of sandboxes.kept) {
      add({
        ...blank(
          `sandbox-kept:${k.backend}:${k.name}`,
          "sandbox_kept",
          owner(k.projectId),
          `Sandbox ${k.name} is kept: ${KEPT_WHY[k.why]}`,
          k.since,
        ),
        sessionId: k.sessionId,
        sandbox: { backend: k.backend, name: k.name },
        detail: `${k.sessionTitle ? `Session: ${k.sessionTitle}. ` : ""}The archive rule keeps its clone because it may hold work that isn't pushed; it is stopped, and its disk may still cost storage. Delete checks the clone first and keeps it when it holds such work.`,
      });
    }

    for (const { label, spend } of sandboxes.spending) {
      add({
        ...blank(
          `sandbox-spend:${spend.backend}`,
          "sandbox_spending",
          DASHBOARD_NO_PROJECT,
          spend.state === "reached"
            ? `${label} reached its monthly spending cap`
            : `${label}'s spending this month can't be counted`,
          at,
        ),
        priority: "high",
        detail:
          spend.reason ??
          `No new sandbox or turn starts on ${label} until it is resolved in Settings › Sandboxes.`,
      });
    }

    for (const link of sandboxes.links) {
      add({
        ...blank(
          `public-link:${link.sessionId}`,
          "public_link",
          owner(link.projectId),
          "A public link to a sandbox preview is open",
          link.createdAt,
        ),
        sessionId: link.sessionId,
        detail: `Anyone with the link can reach the session's preview until it closes by itself at ${link.expiresAt}, or until it is revoked.`,
      });
    }
    return out;
  },
};
