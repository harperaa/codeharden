import {
  DASHBOARD_ACK_PATHS_MAX,
  type DashboardItemState,
  type DashboardMergeAck,
} from "@codeden/contracts";
import type { PrFacts } from "./facts";

/**
 * When the Dashboard offers Merge (`docs/codeharden-dashboard.md`, "Actions and their guards"),
 * in two tiers. The menu and the action route both read these, from the same item.
 *
 * 1. **Never offered, never merged from here** (`mergeBlockers`): a failed check, no real passing
 *    check or checks still running, conflicts, mergeability GitHub hasn't decided, changes
 *    requested, an upstream sync, a security hold on its session (or holds that can't be read for
 *    a session that may run in a sandbox), a draft, a linked issue on hold, changed files or
 *    labels not read yet, more files than were read, more paths in one list than the dialog
 *    shows, or a review it still needs. Each fails closed: what can't be known blocks.
 * 2. **Offered with an acknowledgement** (`mergeAcknowledgements`): reasons a person can judge
 *    for themselves, with everything they vouch for listed in full: protected paths, the files in
 *    each sensitive area, an untrusted author, a very large change, source changed without tests.
 *    The route refuses a merge that didn't acknowledge exactly the set it computes now, and the
 *    reasons' words are in the fingerprint. The scores stay capped as before: only the button
 *    changes.
 */

/** Lines changed (added + removed) above which a change counts as very large. */
export const LARGE_CHANGE_LINES = 2000;
/** Files changed above which a change counts as very large. */
export const LARGE_CHANGE_FILES = 50;

const STATES: ReadonlySet<DashboardItemState> = new Set(["ready", "waiting"]);

/**
 * A security hold on the pull request's session, as the sandboxes' own rule answers it:
 * `unreadable` when the holds (or the ref checks' record) can't be read and its session runs, or
 * may run, in a cloud sandbox.
 */
export type HoldState = "held" | "unreadable" | null;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why Merge is never offered here for this pull request; empty when it may be. */
export function mergeBlockers(
  f: PrFacts,
  state: DashboardItemState,
  opts: { hold: HoldState },
): string[] {
  const s = f.shown;
  const out: string[] = [];
  if (f.sync) out.push("an upstream sync: the owner decides");
  if (opts.hold === "held") out.push("its session is on a security hold");
  if (opts.hold === "unreadable") out.push("the security holds can't be read");
  if (s.draft) out.push("it is a draft");
  if (s.checks.failed > 0) out.push("a check failed");
  else if (s.checks.pending > 0) out.push("checks are still running");
  else if (s.checks.passed === 0) out.push("no check passed");
  if (s.mergeable === "conflicting") out.push("it conflicts with its base");
  if (s.mergeable === "unknown") out.push("GitHub hasn't said yet whether it merges cleanly");
  if (s.reviewDecision === "changes_requested") out.push("changes were requested");
  if (f.held) out.push("a linked issue is on hold");
  if (!f.filesRead) out.push("its changed files aren't read yet");
  else if (!f.labelsRead) out.push("its labels couldn't be read yet");
  if (f.truncated) {
    out.push("more files changed than the Dashboard reads: review it on the pull request");
  }
  if (f.protectedCount > DASHBOARD_ACK_PATHS_MAX) {
    out.push(
      `it changes ${f.protectedCount} protected paths, more than can be listed here: review them on the pull request`,
    );
  }
  for (const area of f.areaPaths) {
    if (area.count > DASHBOARD_ACK_PATHS_MAX) {
      out.push(
        `it changes ${area.count} files in ${area.label}, more than can be listed here: review them on the pull request`,
      );
    }
  }
  if (s.headSha === null) out.push("its head commit isn't known");
  if (out.length === 0 && !STATES.has(state)) {
    out.push(
      state === "review_required"
        ? "it needs a review"
        : state === "in_progress"
          ? "the factory is still working on it"
          : "it isn't ready to merge",
    );
  }
  return out;
}

/** "a, b, c and 10 more": the checkbox's short form; the dialog lists them all. */
const short = (items: readonly string[], max = 3) =>
  items.length > max
    ? `${items.slice(0, max).join(", ")} and ${items.length - max} more`
    : items.join(", ");

/**
 * What a merge asks the person to acknowledge, with the specifics and everything they vouch for
 * listed in full, in a fixed order. Computed from the head's facts only, so the same head and
 * fingerprint give the same set.
 */
export function mergeAcknowledgements(f: PrFacts): DashboardMergeAck[] {
  const s = f.shown;
  const out: DashboardMergeAck[] = [];
  if (f.protectedCount > 0) {
    out.push({
      id: "protected_paths",
      reason: `Changes ${plural(f.protectedCount, "protected path")}.`,
      confirm: `I reviewed the changes to ${short(s.protectedPaths)}`,
      lists: [{ label: "Protected paths", paths: s.protectedPaths }],
    });
  }
  if (f.areaPaths.length > 0) {
    const files = f.areaPaths.reduce((sum, a) => sum + a.count, 0);
    const labels = f.areaPaths.map((a) => a.label).join(", ");
    out.push({
      id: "sensitive_areas",
      reason: `Touches ${labels}: ${plural(files, "file")}.`,
      confirm: `I reviewed what it changes in ${labels}`,
      lists: f.areaPaths.map((a) => ({ label: a.label, paths: a.paths })),
    });
  }
  if (!f.trustedAuthor) {
    const who = s.author ?? "an unknown author";
    out.push({
      id: "untrusted_author",
      reason: `The author, ${who}, is not on the project's trusted list.`,
      confirm: `I trust ${who} for this change`,
    });
  }
  const lines = (s.additions ?? 0) + (s.deletions ?? 0);
  const files = s.changedFiles ?? 0;
  if (f.filesRead && (lines > LARGE_CHANGE_LINES || files > LARGE_CHANGE_FILES)) {
    out.push({
      id: "large_change",
      reason: `A very large change: +${s.additions ?? 0} −${s.deletions ?? 0} in ${plural(files, "file")}.`,
      confirm: "I reviewed this large change",
    });
  }
  if (f.filesRead && !f.docsOnly && f.source > 0 && f.tests === 0) {
    out.push({
      id: "no_tests",
      reason: `${plural(f.source, "source file")} changed and no test changed.`,
      confirm: "I accept this change without new or changed tests",
    });
  }
  // Within the contract's lengths, however long the paths are.
  return out.map((a) => ({
    ...a,
    reason: a.reason.slice(0, 400),
    confirm: a.confirm.slice(0, 300),
  }));
}

/** The row's note when Merge isn't offered. */
export function mergeNote(blockers: readonly string[]): string | null {
  if (blockers.length === 0) return null;
  return `Merge isn't offered here: ${blockers.join("; ")}.`.slice(0, 400);
}
