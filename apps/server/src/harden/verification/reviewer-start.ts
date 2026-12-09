import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { PrRead, VerificationPorts } from "./ports";
import { outsideReviewerBrief, reviewerBrief } from "./prompts";

/**
 * A run's reviewer (`docs/codeharden-verification-design.md` §3.1): started on exactly the run's
 * head commit, never on a branch name that can move or name other code, and an outside
 * reviewer briefed only once its sandbox checkout is confirmed to be that commit.
 */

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
    const choice = sessions.reviewer(a.run.projectId, {
      provider: a.owner?.provider ?? null,
      model: a.owner?.model ?? null,
    });
    if ("wait" in choice) {
      a.reviewerWait = choice.wait;
      return;
    }
    used = { provider: choice.provider, model: choice.model, effort: null };
    a.run = { ...a.run, reviewerUsed: used };
    a.reviewerWait = null;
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
    title: `Verify #${a.run.prNumber}: ${pr.title}`.slice(0, 200),
    brief: outside
      ? null
      : reviewerBrief({
          ...pr,
          number: a.run.prNumber,
          headSha: a.run.headSha,
          baseBranch: a.baseBranch,
        }),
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
): Promise<void> {
  const sessions = ports.sessions;
  const place = sessions.place(r.sessionId);
  const stopFor = async (detail: string) => {
    await sessions.stop(r.sessionId);
    a.reviewPerson = { cause: "no_safe_place", detail };
  };
  if (place === "local") {
    return stopFor(
      "The outside pull request's reviewer wasn't in a sandbox, so it was stopped: a person reviews it",
    );
  }
  if (place !== "sandbox") return;
  const session = sessions.get(r.sessionId);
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
  const tip = session ? await sessions.branchTip(session).catch(() => null) : null;
  // Its checkout isn't ready (or can't be read) yet: the brief waits.
  if (tip === null) return;
  if (tip !== a.run.headSha) {
    return stopFor(
      `The reviewer's checkout is at ${tip.slice(0, 7)}, not the head ${a.run.headSha.slice(0, 7)}, so it was stopped: a person reviews it`,
    );
  }
  await sessions.message(
    r.sessionId,
    outsideReviewerBrief({
      number: a.run.prNumber,
      title: a.pr?.title ?? "",
      baseBranch: a.baseBranch,
    }),
  );
  r.briefSent = true;
}
