import type { DashboardItemState } from "@codeden/contracts";
import type { PrFacts } from "./facts";
import { CAPS } from "./scoring";

/**
 * When the Dashboard offers Merge (`docs/codeharden-dashboard.md`, "Actions and their guards").
 * Only for a pull request that is Ready or waiting on a person, whose changed files were read,
 * that touches no sensitive area and on which no hard cap with teeth applies: a cap that holds
 * confidence at 40 or below or risk at 60 or above (a failed or missing check, conflicts,
 * changes requested, an untrusted author, a protected path, an upstream sync, a hold, a draft, a
 * list of files cut short). A pull request whose session is on a security hold is never merged
 * from here either. Otherwise the row leads to the pull request and says why.
 */

/** A cap blocks a merge here when it holds confidence this low, or risk this high. */
export const MERGE_CONFIDENCE_CAP = 40;
export const MERGE_RISK_FLOOR = 60;

const STATES: ReadonlySet<DashboardItemState> = new Set(["ready", "waiting"]);

/** Why Merge isn't offered for this pull request; empty when it is. */
export function mergeBlockers(
  f: PrFacts,
  state: DashboardItemState,
  opts: { securityHold: boolean },
): string[] {
  const out: string[] = [];
  if (opts.securityHold) out.push("its session is on a security hold");
  for (const cap of CAPS) {
    const teeth =
      (cap.confidence !== undefined && cap.confidence <= MERGE_CONFIDENCE_CAP) ||
      (cap.risk !== undefined && cap.risk >= MERGE_RISK_FLOOR);
    if (teeth && cap.when(f)) out.push(cap.label.charAt(0).toLowerCase() + cap.label.slice(1));
  }
  if (!f.filesRead) out.push("its changed files aren't read yet");
  if (f.shown.sensitive.length > 0) out.push(`it touches ${f.shown.sensitive.join(", ")}`);
  if (f.shown.headSha === null) out.push("its head commit isn't known");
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

/** The row's note when Merge isn't offered. */
export function mergeNote(blockers: readonly string[]): string | null {
  if (blockers.length === 0) return null;
  return `Merge isn't offered here: ${blockers.join("; ")}.`.slice(0, 400);
}
