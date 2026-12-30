import { errorMessage } from "../../services/errors";
import type { ReviewBase } from "../review-base";
import type { ActiveRun } from "./active-run";
import { withReviewerLessons } from "./brief-lessons";
import type { PrRead, VerificationPorts } from "./ports";
import { deltaReviewerBrief, outsideReviewerBrief, reviewerBrief } from "./prompts";
import { reviewerForClass, startEffort } from "./review-class";
import { reviewerFound, reviewerRetryDue, reviewerWaits } from "./reviewer-wait";

/**
 * A run's reviewer (`docs/codeharden-verification-design.md` §3.1): started on exactly the run's
 * head commit, never on a branch name that can move or name other code, and an outside
 * reviewer briefed only once its sandbox checkout is confirmed to be that commit.
 */

/** How long an outside reviewer may take to be ready in its sandbox before a person reviews. */
export const OUTSIDE_READY_MINUTES = 30;

/**
 * The run's base and head, fetched into the project's repository, as exact commits (#230). Never
 * throws and never blocks the review: anything that fails is logged, and null keeps the brief's
 * branch wording.
 */
async function reviewBaseFor(
  ports: VerificationPorts,
  a: ActiveRun,
  headBranch: string | null,
): Promise<ReviewBase | null> {
  if (!ports.reviewBase) return null;
  return ports
    .reviewBase(a.run.projectId, {
      baseBranch: a.baseBranch,
      headBranch,
      headSha: a.run.headSha,
    })
    .catch((error: unknown) => {
      ports.log(`verification: review base of #${a.run.prNumber}: ${errorMessage(error)}`);
      return null;
    });
}

/** Session statuses that never become ready again. */
const ENDED = new Set(["completed", "failed", "stopped"]);

/** Start the run's reviewer, or say why it waits or goes to a person. */
export async function startReviewer(
  ports: VerificationPorts,
  a: ActiveRun,
  read: PrRead,
): Promise<void> {
  const sessions = ports.sessions;
  let used = a.run.reviewerUsed;
  if (!used) {
    // Picked again while it waits: a provider that became available starts the review, and the
    // run keeps the one it used (recorded with the run's end).
    // The wait is said and ends: a retry, then a person (`reviewer-wait.ts`).
    const nowMs = ports.now().getTime();
    const choice = sessions.reviewer(
      a.run.projectId,
      { provider: a.owner?.provider ?? null, model: a.owner?.model ?? null },
      { retry: reviewerRetryDue(a, nowMs) },
    );
    if ("wait" in choice) return reviewerWaits(ports, a, choice.wait, nowMs);
    // With the person's model and effort for the run's class (phase 4b; never a sensitive one).
    used = reviewerForClass(choice, a.settings.reviewByClass, a.run.changeClass);
    a.run = { ...a.run, reviewerUsed: used };
    reviewerFound(a);
  }
  // A head in another repository (a fork) is outside whatever else is true, and the base
  // repository's branches don't hold it: its reviewer starts on the base branch in a sandbox and
  // is moved onto the head there (`refs/pull/<n>/head`) before its brief.
  // (GitHub's names ignore case; a head whose fork was deleted has no repository and is one too.)
  const fork =
    read.headRepo?.toLowerCase() !== ports.github.repo(a.run.projectId).fullName.toLowerCase();
  const outside = a.outside || fork;
  const sandbox = outside ? sessions.sandboxFor(a.run.projectId) : null;
  if (outside && !sandbox) {
    a.reviewPerson = {
      cause: "no_safe_place",
      detail:
        "An outside pull request is reviewed only in a sandbox, and no sandbox backend is set up: a person reviews it",
    };
    return;
  }
  const pr = a.pr as NonNullable<ActiveRun["pr"]>;
  const facts = { ...pr, number: a.run.prNumber, headSha: a.run.headSha, baseBranch: a.baseBranch };
  // The exact commits to diff, fetched fresh before the start (#230); an outside reviewer's are
  // resolved when its brief is sent.
  const base = outside ? null : await reviewBaseFor(ports, a, pr.headBranch);
  // The run ended while the fetch ran: nothing to start.
  if (a.ended) return;
  // A delta review (phase 4) only for a project's own pull request: an outside one is always whole.
  const plan = a.review?.plan;
  const brief = outside
    ? null
    : plan?.kind === "delta"
      ? deltaReviewerBrief(
          facts,
          {
            headSha: plan.from.headSha,
            verdict: plan.from.verdict,
            findings: a.review?.earlier ?? [],
          },
          base,
        )
      : reviewerBrief(facts, base);
  const id = await sessions.start({
    projectId: a.run.projectId,
    kind: "review",
    runId: a.run.id,
    prNumber: a.run.prNumber,
    headBranch: pr.headBranch,
    // The exact commit: git refuses a start point it can't find, so the reviewer reads the head
    // or doesn't start (the step fails and is tried again). A fork's starts on the base branch.
    baseRef: fork ? `origin/${a.baseBranch}` : a.run.headSha,
    provider: used.provider,
    model: used.model,
    effort: startEffort(used),
    title: `Verify #${a.run.prNumber}: ${pr.title}`.slice(0, 200),
    // A project's own pull request's reviewer gets the project's lessons in briefs (phase 5); an
    // outside one's gets none.
    brief: brief === null ? null : withReviewerLessons(brief, a.run.projectId),
    sandbox,
  });
  if (a.ended) {
    // The run ended (or its record was set aside) while the start was pending.
    await sessions
      .stop(id)
      .catch((error: unknown) =>
        ports.log(`verification: stop a late reviewer: ${errorMessage(error)}`),
      );
    return;
  }
  // Already so: a fork's head is never owned (`rules.ts`); kept in step all the same.
  a.outside = outside;
  a.reviewer = {
    sessionId: id,
    briefSent: !outside,
    idleSinceMs: null,
    nudged: false,
    ...(fork ? { fork: { fetched: false } } : {}),
    ...(outside ? { startedMs: ports.now().getTime() } : {}),
  };
}

/**
 * An outside reviewer gets its first message only once its place reads as a sandbox and its
 * checkout's tip is the run's head; a reviewer found on this computer, or on another commit, is
 * stopped and a person reviews.
 */
export async function briefOutsideReviewer(
  ports: VerificationPorts,
  a: ActiveRun,
  r: NonNullable<ActiveRun["reviewer"]>,
  nowMs: number,
): Promise<void> {
  const sessions = ports.sessions;
  const place = sessions.place(r.sessionId);
  const stopFor = async (detail: string) => {
    await sessions.stop(r.sessionId).catch(() => undefined);
    a.reviewPerson = { cause: "no_safe_place", detail };
  };
  if (place === "local") {
    return stopFor(
      "The outside pull request's reviewer wasn't in a sandbox, so it was stopped: a person reviews it",
    );
  }
  const session = sessions.get(r.sessionId);
  // Its start failed (its workspace couldn't be made, it was stopped): it will never be ready.
  if (!session || session.archivedAt || ENDED.has(session.status)) {
    return stopFor("The outside pull request's reviewer couldn't start: a person reviews it");
  }
  // Still getting ready (its sandbox, its clone) past the deadline: a person reviews.
  if (nowMs - (r.startedMs ?? nowMs) >= OUTSIDE_READY_MINUTES * 60_000) {
    return stopFor(
      `The outside pull request's reviewer wasn't ready in its sandbox within ${OUTSIDE_READY_MINUTES} minutes, so it was stopped: a person reviews it`,
    );
  }
  if (place !== "sandbox") return;
  if (r.fork && !r.fork.fetched) {
    // Its clone isn't ready yet: the fetch and the brief wait.
    if (!session || !(session.worktreePath ?? session.cwd) || !session.branch) return;
    const got = await sessions
      .fetchPrHead(session, a.run.prNumber, a.run.headSha)
      .catch((error: unknown) => ({
        commit: null,
        checkedOut: false,
        detail: errorMessage(error),
      }));
    // The run ended, or this reviewer was replaced (a retarget), while the fetch ran.
    if (a.ended || a.reviewer !== r) return;
    if (!got.checkedOut || got.commit !== a.run.headSha) {
      const at = got.commit
        ? `is at ${got.commit.slice(0, 7)}`
        : `couldn't be fetched (${got.detail ?? "no detail"})`;
      return stopFor(
        `The fork's pull request head ${at}, not the run's head ${a.run.headSha.slice(0, 7)}, so the reviewer was stopped: a person reviews it`,
      );
    }
    r.fork.fetched = true;
  }
  const tip = await sessions.branchTip(session).catch(() => null);
  // The run ended (superseded, a new record) while the tip was read: no brief for it.
  if (a.ended || a.reviewer !== r) return;
  // Its checkout isn't ready (or can't be read) yet: the brief waits, up to the deadline.
  if (tip === null) return;
  if (tip !== a.run.headSha) {
    return stopFor(
      `The reviewer's checkout is at ${tip.slice(0, 7)}, not the head ${a.run.headSha.slice(0, 7)}, so it was stopped: a person reviews it`,
    );
  }
  // A fork's head branch isn't one of the base repository's: its head is fetched by its id.
  const base = await reviewBaseFor(ports, a, r.fork ? null : (a.pr?.headBranch ?? null));
  if (a.ended || a.reviewer !== r) return;
  await sessions.message(
    r.sessionId,
    outsideReviewerBrief(
      {
        number: a.run.prNumber,
        title: a.pr?.title ?? "",
        baseBranch: a.baseBranch,
      },
      base,
    ),
  );
  r.briefSent = true;
}
