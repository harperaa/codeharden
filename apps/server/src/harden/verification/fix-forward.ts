import type { Project, VerificationEscape, VerificationEscapeDecision } from "@codeden/contracts";
import { conflict, errorMessage, notFound } from "../../services/errors";
import { latestEscapes } from "./measures";
import type { PageCtx } from "./page-actions";

/**
 * Fix-forward escape candidates (`docs/codeharden-verification-design.md` §3.3, "Escapes"): a
 * later merged pull request whose description names a merged, verified pull request as what it
 * fixes (`Fixes #n`, `Fixes: #n`, `Fix for #n`), without being titled `Revert`. Code can't tell a
 * fix-forward from a follow-up, so it is a `candidate` until a person confirms it (an escape) or
 * dismisses it (recorded with the reason), on this computer.
 */

/** How far back merges are looked at after a start; later ones are looked at as they merge. */
export const FIX_FORWARD_LOOKBACK_MS = 7 * 24 * 60 * 60_000;

/** The pull request numbers a description says it fixes (`Fixes #n`, `Fixes: #n`, `Fix for #n`). */
export function fixesNamed(body: string): number[] {
  const out = new Set<number>();
  for (const m of body.matchAll(/\bfix(?:es)?(?::|\s+for)?\s*#(\d{1,7})\b/gi)) {
    out.add(Number(m[1]));
  }
  return [...out];
}

/** A revert's title (`Revert "…"`): a revert is recorded as one, never as a candidate. */
export const isRevertTitle = (title: string) => /^revert\b/i.test(title.trim());

/**
 * Candidates from merged pull requests not looked at yet: each named pull request the record
 * knows, merged, with a passed run, gets one candidate per fixing pull request. `looked` holds the
 * merges already read (`projectId#number`), so GitHub is asked once per merge.
 */
export async function fixForwardCandidates(
  ctx: PageCtx,
  project: Project,
  looked: Set<string>,
): Promise<number> {
  const { ports, db } = ctx;
  const now = ports.now().getTime();
  const merges = ports.github
    .merges(project.id)
    .filter((m) => !looked.has(`${project.id}#${m.number}`))
    .filter((m) => now - Date.parse(m.mergedAt) < FIX_FORWARD_LOOKBACK_MS);
  let count = 0;
  for (const m of merges) {
    try {
      const merged = await ports.github.mergedPr(project.id, m.number);
      const targets = merged && !isRevertTitle(merged.title) ? fixesNamed(merged.body) : [];
      for (const target of targets) {
        if (target === m.number) continue;
        const runs = db.runs({ projectId: project.id, prNumber: target });
        // A pull request the record knows, verified; an issue number has no run and is ignored.
        if (!runs.some((r) => r.state === "passed")) continue;
        const fixed = await ports.github.mergedPr(project.id, target);
        if (!fixed || !ctx.live() || candidateRecorded(ctx, project.id, target, m.number)) continue;
        ctx.recorder.escapeOf({
          projectId: project.id,
          prNumber: target,
          mergeSha: fixed.mergeSha,
          source: "fix_forward",
          ref: m.number,
          state: "candidate",
          shouldHaveCaught: "unknown",
          cause: "other",
          note: `#${m.number} says it fixes #${target}: ${merged?.title ?? ""}`,
        });
        count += 1;
      }
      // Marked read only once every target was: a lookup that failed is tried again next pass, and
      // `candidateRecorded` keeps a target already recorded from being recorded twice.
      looked.add(`${project.id}#${m.number}`);
    } catch (error) {
      ports.log(`verification: fix-forward #${m.number}: ${errorMessage(error)}`);
    }
  }
  return count;
}

function candidateRecorded(ctx: PageCtx, projectId: string, prNumber: number, ref: number) {
  return latestEscapes(ctx.db.records({ projectId, kinds: ["escape.recorded"] })).some(
    (e) => e.source === "fix_forward" && e.prNumber === prNumber && e.ref === ref,
  );
}

/**
 * A person's decision on a candidate (this computer only; the route refuses another device):
 * confirmed, it counts as an escape against the pull request it names; dismissed, it is kept with
 * the reason and counts nowhere. A decided candidate is refused.
 */
export function decideEscape(
  ctx: PageCtx,
  escapeId: string,
  d: VerificationEscapeDecision,
): VerificationEscape {
  const e = latestEscapes(ctx.db.records({ kinds: ["escape.recorded", "escape.changed"] })).find(
    (x) => x.id === escapeId,
  );
  if (!e) throw notFound("No escape with that id", "verification_escape");
  if (e.state !== "candidate") {
    throw conflict(`This escape is already ${e.state}.`, "verification_escape_decided");
  }
  return ctx.recorder.escapeChanged(
    d.decision === "confirm"
      ? {
          ...e,
          state: "confirmed",
          shouldHaveCaught: d.shouldHaveCaught,
          note: `${e.note} — confirmed: ${d.reason}`,
        }
      : { ...e, state: "dismissed", dismissedReason: d.reason },
  );
}
