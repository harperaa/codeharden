import type { VerificationFixRound, VerificationUpdate } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { verifiedAt as passedOnHead } from "./merge-order";
import type { PrMergeability, VerificationPorts } from "./ports";
import { updateMessage, updatePersonText } from "./prompts";
import type { PrRun, VerificationRecordDb } from "./record-db";
import type { Recorder } from "./recorder";

/**
 * Keeping verified pull requests mergeable after a merge (phase 4b,
 * `docs/codeharden-verification-design.md` §3.1, "After a merge"). Each merge into the default
 * branch makes the service read the mergeability of the project's open pull requests whose
 * latest run passed on their current head. One that now conflicts gets an update ("bring up to
 * date": merge the base in, never rebase or force-push) that uses no fix round; one that only
 * fell behind gets nothing. Two updates for the same merge that leave it conflicting go to a
 * person with cause `conflict`. The new head an update pushes is never verified by the earlier
 * run: it gets its own full run, like any push.
 */

/** Session updates per merge before a person is asked. */
export const UPDATE_ATTEMPTS = 2;
/** How long GitHub's `unknown` (still computing) is read again before the watch gives up. */
export const UNKNOWN_GIVE_UP_MS = 30 * 60_000;
/** An update younger than this is never judged, even when its session reads as idle. */
export const UPDATE_SETTLE_MS = 2 * 60_000;

/** One verified pull request watched after a merge, until it is mergeable, escalated or gone. */
export interface MergeWatch {
  projectId: string;
  number: number;
  merge: Pick<VerificationUpdate, "mergedPr" | "mergeSha" | "base">;
  /** The head the passed run verified: a pull request that moved since gets no update. */
  verifiedHead: string;
  /** When the watch started, last saw a new head or asked for an update (`unknown` is timed from it). */
  since: number;
  /** The head the last look saw. */
  seen?: string;
}

export interface KeepCtx {
  ports: VerificationPorts;
  db: VerificationRecordDb;
  recorder: Recorder;
  modeActive: (projectId: string) => boolean;
}

export const watchKey = (projectId: string, number: number) => `${projectId}#${number}`;

/**
 * Verified on exactly this head (`merge-order.ts`'s `verifiedAt`: the latest run passed, on this
 * head), by a run an update may follow. A head the run didn't verify (pushed since, or an
 * update's merge commit) is never taken as verified.
 */
export function verifiedAt(
  db: VerificationRecordDb,
  projectId: string,
  number: number,
  headSha: string,
): boolean {
  if (!passedOnHead(db, projectId, number, headSha)) return false;
  const last = db.runs({ projectId, prNumber: number }).at(-1);
  return !!last && updatable(last);
}

/**
 * A run an update may follow, as a fix round would (`run-end.ts`): the mode's own work on a
 * pull request of this repository by a trusted author. Never an outside pull request's run (a
 * fork, an untrusted author), a request's (it never gets a fix round) or the factory's (the
 * factory keeps its own pull requests).
 */
function updatable(run: Pick<PrRun, "origin" | "outside" | "trigger" | "requestedBy">): boolean {
  return (
    run.origin === "verification" &&
    !run.outside &&
    run.requestedBy.kind !== "pm" &&
    run.trigger !== "factory"
  );
}

/**
 * GitHub's own reading now: the head is in this repository and it merges into the default
 * branch the merge went into (never from it). Anything else gets no update.
 */
function sameRepoIntoBase(m: PrMergeability, repo: { fullName: string }, base: string): boolean {
  return (
    !!m.headRepo &&
    m.headRepo.toLowerCase() === repo.fullName.toLowerCase() &&
    m.baseBranch === base &&
    m.headBranch !== base
  );
}

/** The pull request's updates answering this merge, each as last recorded, oldest first. */
export function updatesFor(
  db: VerificationRecordDb,
  projectId: string,
  number: number,
  mergeSha: string,
): VerificationFixRound[] {
  const byId = new Map<string, VerificationFixRound>();
  for (const r of db.records({ projectId, kinds: ["fix.started", "fix.finished"] })) {
    if (r.kind !== "fix.started" && r.kind !== "fix.finished") continue;
    const f = r.payload;
    if (f.prNumber === number && f.kind === "update" && f.update?.mergeSha === mergeSha) {
      byId.set(f.id, f);
    }
  }
  return [...byId.values()];
}

/**
 * A merge into the default branch (`pr.merged`): every open pull request verified on its
 * current head (as last synced) is watched. Returns the watches to add; a merge into another
 * branch, or one GitHub doesn't report merged, adds none.
 */
export async function watchesAfterMerge(
  ctx: KeepCtx,
  projectId: string,
  mergedNumber: number,
): Promise<MergeWatch[]> {
  const gh = ctx.ports.github;
  if (!ctx.modeActive(projectId) || !gh.isGithubProject(projectId)) return [];
  const merged = await gh.mergedPr(projectId, mergedNumber);
  const base = gh.repo(projectId).defaultBranch;
  if (!merged || merged.baseBranch !== base) return [];
  const since = ctx.ports.now().getTime();
  const out: MergeWatch[] = [];
  for (const pr of gh.openPrs(projectId)) {
    if (pr.number === mergedNumber || !pr.headSha) continue;
    if (!verifiedAt(ctx.db, projectId, pr.number, pr.headSha)) continue;
    out.push({
      projectId,
      number: pr.number,
      merge: { mergedPr: mergedNumber, mergeSha: merged.mergeSha, base },
      verifiedHead: pr.headSha,
      since,
    });
  }
  return out;
}

/**
 * After a restart: the watches of updates still open (asked of a session, not finished), so a
 * session's update is still judged. A person's update is theirs; nothing watches it.
 */
export function openUpdateWatches(ctx: KeepCtx, projectId: string): MergeWatch[] {
  const latest = new Map<string, VerificationFixRound>();
  for (const r of ctx.db.records({ projectId, kinds: ["fix.started", "fix.finished"] })) {
    if (r.kind !== "fix.started" && r.kind !== "fix.finished") continue;
    if (r.payload.kind === "update") latest.set(r.payload.id, r.payload);
  }
  const since = ctx.ports.now().getTime();
  const out = new Map<string, MergeWatch>();
  for (const f of latest.values()) {
    if (f.outcome !== null || !f.update || f.fixer.kind === "person") continue;
    const { mergedPr, mergeSha, base, fromHead } = f.update;
    out.set(watchKey(projectId, f.prNumber), {
      projectId,
      number: f.prNumber,
      merge: { mergedPr, mergeSha, base },
      verifiedHead: fromHead,
      since,
    });
  }
  return [...out.values()];
}

/** What one look at a watched pull request decided: keep watching it, or drop it. */
export type WatchStep = "keep" | "drop";

/** One look at a watched pull request: read GitHub now, then wait, update, ask a person or stop. */
export async function stepWatch(ctx: KeepCtx, w: MergeWatch): Promise<WatchStep> {
  const { ports } = ctx;
  if (!ctx.modeActive(w.projectId)) return "drop";
  const now = ports.now().getTime();
  let m: PrMergeability;
  try {
    m = await ports.github.mergeability(w.projectId, w.number);
  } catch (error) {
    ports.log(`verification: #${w.number}: read mergeability: ${errorMessage(error)}`);
    return now - w.since > UNKNOWN_GIVE_UP_MS ? "drop" : "keep";
  }
  if (m.state !== "open") return "drop";
  // Read on every look: a fork's head, or a pull request retargeted away from the default
  // branch, is never updated (an update pushes to the head branch).
  if (!sameRepoIntoBase(m, ports.github.repo(w.projectId), w.merge.base)) return "drop";
  const latest = ctx.db.runs({ projectId: w.projectId, prNumber: w.number }).at(-1);
  if (!latest || !updatable(latest)) return "drop";
  // A new head: GitHub computes its mergeability afresh, so `unknown` is timed from now.
  if (w.seen !== undefined && w.seen !== m.headSha) w.since = now;
  w.seen = m.headSha;
  const updates = updatesFor(ctx.db, w.projectId, w.number, w.merge.mergeSha);
  // A person was asked for this merge: theirs now.
  if (updates.some((u) => u.fixer.kind === "person")) return "drop";
  // Before any update, only a head still verified gets one: a pull request pushed since isn't
  // verified any more (its new head gets a run of its own), nor one whose later run on the same
  // head didn't pass (an alert run).
  if (
    updates.length === 0 &&
    (m.headSha !== w.verifiedHead || !verifiedAt(ctx.db, w.projectId, w.number, m.headSha))
  ) {
    return "drop";
  }
  if (m.mergeable === "unknown") {
    if (now - w.since <= UNKNOWN_GIVE_UP_MS) return "keep";
    ports.log(`verification: #${w.number}: GitHub never said whether it merges cleanly`);
    return "drop";
  }
  // Mergeable: only behind (never updated just to be current), or an update resolved it. An open
  // update is closed by the next run's end, like a fix round.
  if (m.mergeable === "mergeable") return "drop";

  const open = updates.find((u) => u.outcome === null);
  if (open?.update) {
    const moved = m.headSha !== open.update.fromHead;
    const sid = open.fixer.sessionId;
    if (!moved) {
      const working = !!sid && ports.sessions.usable(sid) && !ports.sessions.idle(sid);
      if (working || now - Date.parse(open.startedAt) < UPDATE_SETTLE_MS) return "keep";
    }
    // Pushed and still conflicting, or done without a push: this attempt failed.
    const done = ctx.recorder.fixFinished(w.projectId, open, {
      outcome: moved ? "pushed" : "no_change",
      newHead: moved ? m.headSha : null,
      turnedGreen: [],
      costUsd: sid ? ports.sessions.cost([sid]) : null,
    });
    updates.splice(updates.indexOf(open), 1, done);
  }
  // A dispatch that was refused (`not_sent`) was released and isn't an attempt.
  const tried = updates.filter((u) => u.outcome !== "not_sent");
  const attempt = tried.length + 1;
  const update: VerificationUpdate = { ...w.merge, fromHead: m.headSha, attempt };
  if (tried.length >= UPDATE_ATTEMPTS) {
    return toPerson(ctx, w, update, `${tried.length} updates didn't resolve it`);
  }
  w.since = now;
  return dispatch(ctx, w, m, update, tried);
}

/** Ask the owning session, an earlier update's fixer, or a new fixer to bring it up to date. */
async function dispatch(
  ctx: KeepCtx,
  w: MergeWatch,
  m: PrMergeability,
  update: VerificationUpdate,
  earlier: readonly VerificationFixRound[],
): Promise<WatchStep> {
  const { ports, recorder } = ctx;
  const sessions = ports.sessions;
  const run = ctx.db.runs({ projectId: w.projectId, prNumber: w.number }).at(-1);
  if (!run) return "drop";
  const message = updateMessage(
    { number: w.number, headBranch: m.headBranch },
    w.merge,
    update.attempt,
  );
  const owner = sessions.linked(w.projectId, w.number, m.headBranch);
  const send = async (fixer: VerificationFixRound["fixer"], sessionId: string) => {
    // Recorded before the message goes, so a restart in between can't send it twice unseen; a
    // refused message releases it (`not_sent`) and the next look tries again.
    const reserved = recorder.updateStarted(run, update, fixer);
    try {
      await sessions.message(sessionId, message);
    } catch (error) {
      recorder.fixFinished(w.projectId, reserved, {
        outcome: "not_sent",
        newHead: null,
        turnedGreen: [],
        costUsd: null,
      });
      ports.log(`verification: #${w.number}: update not sent: ${errorMessage(error)}`);
    }
    return "keep" as const;
  };
  if (owner && sessions.usable(owner.id)) {
    return send(
      { kind: "owning_session", sessionId: owner.id, provider: owner.provider },
      owner.id,
    );
  }
  if (owner && !owner.archivedAt && owner.worktreePath && owner.branch === m.headBranch) {
    // Git checks a branch out in one worktree only: no fixer can work on it.
    return toPerson(
      ctx,
      w,
      update,
      `the session that opened it can't take work now and still holds ${m.headBranch}'s checkout`,
    );
  }
  const fixer = earlier
    .map((u) => u.fixer)
    .findLast((f) => f.kind === "fixer_session" && !!f.sessionId && sessions.usable(f.sessionId));
  if (fixer?.sessionId) return send(fixer, fixer.sessionId);
  // A new fixer on the head branch. Its work key names the merge and the attempt, so a second
  // start for the same attempt is refused, never doubled; a start that fails records nothing.
  const id = await sessions.start({
    projectId: w.projectId,
    kind: "fix",
    runId: `${run.id}:update:${w.merge.mergeSha.slice(0, 12)}:${update.attempt}`,
    prNumber: w.number,
    headBranch: m.headBranch,
    baseRef: `origin/${m.headBranch}`,
    provider: owner?.provider ?? "auto",
    model: null,
    title: `Update #${w.number}`,
    brief: message,
    sandbox: null,
  });
  recorder.updateStarted(run, update, { kind: "fixer_session", sessionId: id });
  return "keep";
}

/** A person brings it up to date: recorded once per merge, an inbox item and one PM message. */
async function toPerson(
  ctx: KeepCtx,
  w: MergeWatch,
  update: VerificationUpdate,
  why: string,
): Promise<WatchStep> {
  const { ports } = ctx;
  const run = ctx.db.runs({ projectId: w.projectId, prNumber: w.number }).at(-1);
  if (!run) return "drop";
  ctx.recorder.updateStarted(run, update, { kind: "person" });
  const text = updatePersonText({ number: w.number }, w.merge, why);
  ports.inbox({
    id: `inbox:harden-verify-update:${w.projectId}:${w.number}`,
    projectId: w.projectId,
    prNumber: w.number,
    title: `#${w.number} conflicts with ${w.merge.base} and needs you`,
    body: text,
  });
  await ports
    .tellPm(w.projectId, text)
    .catch((error: unknown) => ports.log(`verification: tell the PM: ${errorMessage(error)}`));
  return "drop";
}
