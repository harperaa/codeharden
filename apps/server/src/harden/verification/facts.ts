import {
  MergeCheckName,
  type Project,
  type Session,
  type VerificationReviewSubmission,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { isTrustedCommenter } from "../../services/factory/comment-trust";
import { trustedLogins } from "../../services/factory/trust";
import { isSyncPr } from "../dashboard/facts";
import type { ActiveRun } from "./active-run";
import type { HeadChecks } from "./ci";
import { type ManagerMerges, mergeRecorded } from "./merge-gate";
import type { PrRead, VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";
import { areaOf, type Recorder } from "./recorder";
import { ownership } from "./rules";
import { notPassedOn } from "./run-end";

/**
 * What the service reads through its ports to decide (`docs/codeharden-verification-design.md`
 * §3.1, §3.3): whether a pull request is a sync, whether a session owns it, whether a lesson may
 * be kept, and whether a merged revert names verified work.
 */

/** The Dashboard's own sync test, over verification's read of the pull request. */
export function isSync(read: PrRead, head: HeadChecks): boolean {
  const checks = head.runs.map((r) => ({
    name: r.name,
    status: r.status,
    conclusion: r.conclusion,
    url: null,
  }));
  return isSyncPr(
    { headBranch: read.headBranch, title: read.title, checks: { checks } },
    read.labels,
    read.quarantine,
  );
}

export interface OwnershipRead {
  owned: boolean;
  why: string;
  session: Session | null;
}

/** The ownership test for the session the GitHub sync linked to the pull request. */
export async function ownershipOf(
  ports: VerificationPorts,
  project: Project,
  read: PrRead,
): Promise<OwnershipRead> {
  const sessions = ports.sessions;
  const session = sessions.linked(project.id, read.number, read.headBranch);
  if (!session) {
    return { owned: false, why: "no session of this project opened it", session: null };
  }
  const tip = await sessions.branchTip(session).catch(() => null);
  const local = sessions.place(session.id) !== "sandbox";
  const holds =
    tip && read.headSha && tip !== read.headSha && local
      ? await sessions.isAncestor(session, read.headSha, tip).catch(() => false)
      : false;
  const result = ownership({
    headRepo: read.headRepo,
    repo: ports.github.repo(project.id).fullName,
    author: read.author,
    viewer: await ports.github.viewerLogin(),
    limits: project.factoryLimits,
    headSha: read.headSha,
    tip,
    tipHolds: holds,
  });
  return { owned: result.owned, why: result.owned ? "" : result.why, session };
}

/**
 * The reviewer's lessons, kept only from the project's own work with no untrusted commenter, as
 * the factory keeps its own. Returns a note for the reviewer when they weren't kept.
 */
export async function keepLessons(
  ports: VerificationPorts,
  recorder: Recorder,
  a: ActiveRun,
  lessons: VerificationReviewSubmission["lessons"],
  paths: string[],
  /** False once a new record was started after the verdict came: its lessons aren't written. */
  sameRecord: () => boolean = () => true,
): Promise<string> {
  if (lessons.length === 0) return "";
  if (a.outside) return " Lessons from an outside pull request aren't kept.";
  try {
    const viewer = await ports.github.viewerLogin();
    const trusted = trustedLogins(a.project.factoryLimits, viewer);
    const commenters = await ports.github.commenters(a.run.projectId, a.run.prNumber);
    if (commenters.some((c) => !isTrustedCommenter(c, trusted))) {
      return " Lessons weren't kept: someone the project doesn't trust commented.";
    }
  } catch {
    return " Lessons weren't kept: GitHub couldn't say who commented.";
  }
  if (!sameRecord()) return " Lessons weren't kept: a new record was started meanwhile.";
  recorder.lessons(a.run, lessons, areaOf(paths), a.run.reviewerUsed?.provider ?? null);
  return "";
}

/**
 * A merged `Revert "…"` pull request into the default branch that names a verified, merged one
 * records an escape (a revert on a release branch doesn't: the default branch kept the change).
 */
export async function revertEscape(
  ports: VerificationPorts,
  db: VerificationRecordDb,
  recorder: Recorder,
  projectId: string,
  number: number,
): Promise<void> {
  try {
    if (db.status().state !== "ok") return;
    const merged = await ports.github.mergedPr(projectId, number);
    if (!merged || !/^Revert "/.test(merged.title)) return;
    if (merged.baseBranch !== ports.github.repo(projectId).defaultBranch) return;
    const named = [...merged.body.matchAll(/(?:^|[^\w])#(\d+)\b/g)].map((m) => Number(m[1]));
    for (const target of new Set(named)) {
      if (!db.runs({ projectId, prNumber: target }).some((r) => r.state === "passed")) continue;
      const original = await ports.github.mergedPr(projectId, target);
      if (!original) continue;
      recorder.escape(
        projectId,
        target,
        original.mergeSha,
        number,
        `Reverted by #${number}: ${merged.title}`,
      );
    }
  } catch (error) {
    ports.log(`verification: revert of #${number}: ${errorMessage(error)}`);
  }
}

/**
 * A pull request merged after its run had already ended (a person was needed, it failed): when
 * no run passed on the head that merged, that merge is `merged_unverified`, recorded once per
 * merged head. An active run records its own (`RunEnd.closed`).
 */
export async function mergedAfterEnd(
  ports: VerificationPorts,
  db: VerificationRecordDb,
  recorder: Recorder,
  projectId: string,
  number: number,
  /** A manager's merge of this head under way (`merge-gate.ts`): its reason is the one kept. */
  managed: ManagerMerges["of"] = () => undefined,
): Promise<void> {
  try {
    if (db.status().state !== "ok") return;
    const runs = db.runs({ projectId, prNumber: number });
    if (runs.length === 0 || runs.some((r) => r.state === "running")) return;
    const merged = await ports.github.mergedPr(projectId, number);
    if (!merged) return;
    if (runs.some((r) => r.headSha === merged.headSha && r.state === "passed")) return;
    if (mergeRecorded(db, projectId, number, merged.headSha)) return;
    const onHead = runs.filter((r) => r.headSha === merged.headSha).at(-1);
    const by = managed(projectId, number, merged.headSha);
    recorder.override(
      { projectId, prNumber: number, headSha: merged.headSha },
      "merged_unverified",
      onHead ? notPassedOn(db, onHead.id) : [...MergeCheckName.options],
      by?.reason ??
        (onHead
          ? "Merged after verification ended without passing"
          : "Merged on a head never verified"),
      by?.through,
    );
  } catch (error) {
    ports.log(`verification: merge of #${number}: ${errorMessage(error)}`);
  }
}
