import {
  VERIFICATION_MERGE_ORDER_MAX,
  VERIFICATION_MERGE_ORDER_PATH_MAX,
  VERIFICATION_TEXT_MAX,
  type VerificationClashGroup,
  type VerificationMergeOrderEntry,
} from "@codeden/contracts";
import { clashGroups, clashLabel, sharedClashGroup } from "../../services/factory/fast-merge";
import type { VerificationRecordDb } from "./record-db";

/**
 * The merge order across verified pull requests (phase 4b, `docs/codeharden-verification-design.md`
 * §3.1 "Merge order"): advice for the person merging, by code, never a merge. Two pull requests
 * that change the same file or share a clash group (dependency files, migrations: where two
 * changes Git merges cleanly can still break each other) are listed one after the other, the
 * older (lower number) first, with "merge #a first; #b will then need bringing up to date".
 * Pull requests that share nothing come first. One whose files aren't known yet comes last.
 */

/** An open pull request verified on its current head, with that head's changed files. */
export interface VerifiedPr {
  prNumber: number;
  headSha: string;
  /** The files the pull request changes at `headSha` (renamed files' old paths too); null: not read yet. */
  files: readonly string[] | null;
}

/** Most shared files named per pair. */
const FILES_NAMED = 5;
/** Most earlier pull requests named per entry. */
const AFTER_NAMED = 20;

/**
 * Verified on exactly this head: the pull request's latest run passed, and on this head. A head
 * the run didn't verify (pushed since, or an update's merge commit) is never taken as verified.
 */
export function verifiedAt(
  db: VerificationRecordDb,
  projectId: string,
  number: number,
  headSha: string,
): boolean {
  const last = db.runs({ projectId, prNumber: number }).at(-1);
  return last?.state === "passed" && last.headSha === headSha;
}

interface Shared {
  files: string[];
  clashGroup: VerificationClashGroup | null;
}

function sharedBetween(a: Set<string>, b: Set<string>): Shared | null {
  const files = [...a].filter((f) => b.has(f)).sort();
  const clashGroup = sharedClashGroup(clashGroups([...a]), clashGroups([...b]));
  return files.length > 0 || clashGroup ? { files, clashGroup } : null;
}

function because(shared: Shared): string {
  if (shared.files.length > 0) {
    const [first] = shared.files;
    const more = shared.files.length > 1 ? ` (+${shared.files.length - 1} more)` : "";
    return `both change ${first}${more}`;
  }
  return `both change ${clashLabel(shared.clashGroup ?? "dependencies")}`;
}

/** The order, as the page shows it. Pure over its input. */
export function mergeOrder(prs: readonly VerifiedPr[]): VerificationMergeOrderEntry[] {
  const byNumber = (a: VerifiedPr, b: VerifiedPr) => a.prNumber - b.prNumber;
  const known = prs.filter((p) => p.files !== null).sort(byNumber);
  const unknown = prs.filter((p) => p.files === null).sort(byNumber);
  const files = new Map(known.map((p) => [p.prNumber, new Set(p.files)]));
  const fileSet = (p: VerifiedPr) => files.get(p.prNumber) ?? new Set<string>();

  // Groups of pull requests linked by what they share (directly or through another).
  const root = new Map(known.map((p) => [p.prNumber, p.prNumber]));
  const find = (n: number): number => {
    let r = n;
    while (root.get(r) !== r) r = root.get(r) as number;
    return r;
  };
  const shares = new Map<string, Shared>();
  for (const [i, a] of known.entries()) {
    for (const b of known.slice(i + 1)) {
      const shared = sharedBetween(fileSet(a), fileSet(b));
      if (!shared) continue;
      shares.set(`${a.prNumber}:${b.prNumber}`, shared);
      root.set(find(b.prNumber), find(a.prNumber));
    }
  }
  const groups = new Map<number, VerifiedPr[]>();
  for (const p of known) {
    const r = find(p.prNumber);
    groups.set(r, [...(groups.get(r) ?? []), p]);
  }
  // Alone first, then each group (the older first inside it), groups by their oldest member.
  const alone = [...groups.values()].filter((g) => g.length === 1).flat();
  const linked = [...groups.values()]
    .filter((g) => g.length > 1)
    .sort((a, b) => (a[0]?.prNumber ?? 0) - (b[0]?.prNumber ?? 0));

  const out: VerificationMergeOrderEntry[] = alone.map((p) => ({
    prNumber: p.prNumber,
    headSha: p.headSha,
    after: [],
    advice: null,
    filesUnknown: false,
  }));
  for (const group of linked) {
    for (const [i, p] of group.entries()) {
      const after = group.slice(0, i).flatMap((earlier) => {
        const shared = shares.get(`${earlier.prNumber}:${p.prNumber}`);
        return shared
          ? [
              {
                prNumber: earlier.prNumber,
                // A path past the contract's limit is still shared, just not named.
                files: shared.files
                  .filter((f) => f.length <= VERIFICATION_MERGE_ORDER_PATH_MAX)
                  .slice(0, FILES_NAMED),
                clashGroup: shared.clashGroup,
              },
            ]
          : [];
      });
      const named = after.slice(0, AFTER_NAMED);
      const first = named[0];
      const reason = first ? because(shares.get(`${first.prNumber}:${p.prNumber}`) as Shared) : "";
      const advice = first
        ? `merge ${named.map((a) => `#${a.prNumber}`).join(", ")} first; #${p.prNumber} will then need bringing up to date (${reason})`
        : null;
      out.push({
        prNumber: p.prNumber,
        headSha: p.headSha,
        after: named,
        // A long path can't push it past the contract's limit.
        advice:
          advice && advice.length > VERIFICATION_TEXT_MAX
            ? `${advice.slice(0, VERIFICATION_TEXT_MAX - 2)}…)`
            : advice,
        filesUnknown: false,
      });
    }
  }
  for (const p of unknown) {
    out.push({
      prNumber: p.prNumber,
      headSha: p.headSha,
      after: [],
      advice: null,
      filesUnknown: true,
    });
  }
  return out.slice(0, VERIFICATION_MERGE_ORDER_MAX);
}
