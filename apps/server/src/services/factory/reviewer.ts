import type { FactoryItem, FactoryLoop, Project, Session } from "@codeden/contracts";
import { withAgentDefaults } from "./agent-choice";
import { withAskedHead } from "./approval";
import { type ProviderCause, unavailableText } from "./availability";
import { letGoReviewer } from "./cleanup";
import type { FactoryContext } from "./context";
import { failReview } from "./failures";
import type { FactoryPr } from "./github-port";
import { stoppedSinceNudge } from "./idle";
import { awaitingStart, awaitingStartNote } from "./late-start";
import { briefLessons } from "./lessons";
import { failItem } from "./outcomes";
import { REVIEWER_NUDGE, reReviewPrompt } from "./prompts";
import { recheckPrompt } from "./prompts-integration";
import {
  failedForGood,
  failureWords,
  MAX_PROVIDER_RESTARTS,
  providerFailure,
  providerRestarts,
  providerWide,
  skipProvider,
  skippedProviders,
  skipReviewsOn,
} from "./provider-failure";
import { reviewWaitsOn, withoutProviderWait } from "./provider-wait";
import { baseBranchOf } from "./rebase";
import {
  recheckCause,
  recheckOf,
  recheckSent,
  recheckSentFor,
  recheckWhy,
  withoutRecheckRequest,
} from "./recheck";
import { environmentStrikes, replaceBlockedReviewer } from "./review-environment";
import { pickReviewer, type ReviewerChoice, type ReviewerWait } from "./reviewer-choice";
import { isBusy } from "./sessions";
import { claimSlot, reviewTier } from "./slots";
import { mayAutoMerge } from "./trust";

/**
 * The independent reviewer (§10.1, Review): a session of its own (`reviewer-choice.ts` says on
 * which agent), asked to look again after a revise round, and asked to re-check only a conflict
 * resolution an agent made after it approved. A reviewer session that can't take messages any
 * more is replaced by a fresh one, which gets the same scoped job (the earlier verdict stays).
 */

const ENDED = new Set(["idle", "interrupted", "completed", "failed", "stopped"]);

/** Times a reviewer session that died is replaced before the item fails (infrastructure). */
const MAX_REVIEWER_RESTARTS = 3;

/** Every review gets its own checkout at the observed pull request revision. */
function reviewHead(project: Project, pr: FactoryPr) {
  return { headBranch: pr.headBranch, headSha: pr.headSha, baseBranch: baseBranchOf(project) };
}

/**
 * Where the item's next review runs: the settings' reviewer among the providers available now
 * (and not skipped for this item after a provider failure), or its fallback, or waiting.
 */
function chooseReviewer(
  ctx: FactoryContext,
  loop: FactoryLoop,
  item: FactoryItem,
): ReviewerChoice | ReviewerWait {
  const skipped = skippedProviders(item, ctx.now());
  const builder = item.builderSessionId ? ctx.repo.find(item.builderSessionId)?.session : undefined;
  return pickReviewer({
    author: {
      provider: item.builderProvider ?? builder?.provider ?? null,
      model: builder?.model ?? null,
    },
    tuning: withAgentDefaults(ctx, item.projectId, loop.tuning),
    available: ctx.sessions
      .providers(item.projectId)
      .filter((p) => !skipped.some((s) => s.provider === p)),
    unavailable: [...ctx.sessions.unavailable(item.projectId), ...skipped],
    name: (id) => ctx.sessions.displayName(id),
  });
}

/** Whether another provider may review the item now, without this one. */
function reviewsWithout(
  ctx: FactoryContext,
  loop: FactoryLoop,
  item: FactoryItem,
  provider: string,
): boolean {
  const nudges = skipReviewsOn(item.nudges, provider, ctx.now());
  return !chooseReviewer(ctx, loop, { ...item, nudges }).wait;
}

/** Start a reviewer session for the item (the whole review, or the brief given). */
async function startReviewer(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  item: FactoryItem,
  vision: string,
  pr: FactoryPr,
  text?: string,
): Promise<
  | { sessionId: string; provider: string; note: string | null }
  | { status: string }
  | { waiting: string }
> {
  const choice = chooseReviewer(ctx, loop, item);
  if (choice.wait) {
    ctx.store.updateItem(item.id, (i) => reviewWaitsOn(i, choice.provider), { touch: false });
    return { waiting: choice.note };
  }
  // Reviews always need a separate checkout, even with a ready builder pool.
  const { reason } = ctx.sessions.placement(project, choice.provider, false);
  if (reason) return { waiting: `Waiting for review capacity. ${reason}` };
  const res = await ctx.sessions.startReviewer(
    item,
    vision,
    choice,
    choice.note,
    reviewHead(project, pr),
    mayAutoMerge(item, project.factoryLimits),
    text,
    text ? undefined : await briefLessons(ctx, item),
  );
  if (res.status !== "started") return { status: res.status };
  return { sessionId: res.sessionId, provider: choice.provider, note: choice.note };
}

/**
 * The item with a newly started reviewer session. A nudge for its verdict was sent to the
 * session it replaces (one that died, was stopped, or whose provider failed), so it goes with
 * that session: the new reviewer is reminded once itself before its review can fail. A
 * reviewer it takes over from directly (a failed one, for a re-check) is let go as an earlier
 * session, which the loop archives now that it is replaced (#411).
 */
function withReviewer(
  item: FactoryItem,
  res: { sessionId: string; provider: string; note: string | null },
): FactoryItem {
  const { reviewer: _nudged, ...nudges } = withoutProviderWait(item.nudges);
  return {
    ...item,
    ...letGoReviewer(item),
    reviewerSessionId: res.sessionId,
    reviewerProvider: res.provider,
    reviewerNote: res.note,
    nudges,
  };
}

/**
 * A slot for the item's review, ahead of fixes, rebases and builds once its CI passed
 * (`slots.ts`). `wake` is the reviewer session a message wakes, when it is between turns; a
 * message to one mid-turn waits behind that turn and needs no slot.
 */
function reviewSlot(
  ctx: FactoryContext,
  project: Project,
  item: FactoryItem,
  wake?: Session,
): boolean {
  if (wake && isBusy(wake)) return true;
  return claimSlot(ctx, project, reviewTier(item.checks), `review:${item.id}`, { wake: wake?.id });
}

/**
 * Start the independent reviewer (`reviewer-choice.ts`), ask it to look again, or
 * ask it to re-check only a conflict resolution an agent made since it approved.
 */
export async function ensureReviewer(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  item: FactoryItem,
  vision: string,
  pr: FactoryPr,
): Promise<FactoryItem> {
  const old = recheckOf(item);
  if (item.review && old) return requestRecheck(ctx, project, loop, item, vision, pr, old);
  if (item.review) return item;
  if (item.reviewerSessionId) {
    if (!item.nudges.rereview_pending) return item;
    const reviewer = ctx.repo.find(item.reviewerSessionId)?.session;
    if (!reviewSlot(ctx, project, item, reviewer)) {
      return ctx.store.updateItem(
        item.id,
        (i) => ({ ...i, note: "Waiting for a free agent for the re-review" }),
        { touch: false },
      );
    }
    await ctx.sessions.message(item.reviewerSessionId, reReviewPrompt(item));
    return ctx.store.updateItem(item.id, (i) => {
      const { rereview_pending: _p, ...rest } = i.nudges;
      const at = ctx.now().toISOString();
      return { ...i, nudges: withAskedHead({ ...rest, rereview_sent: at }, pr.headSha, at) };
    });
  }
  if (!reviewSlot(ctx, project, item)) {
    return ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: "Waiting for a free agent for the review",
    }));
  }
  const res = await startReviewer(ctx, project, loop, item, vision, pr);
  if ("waiting" in res) return ctx.store.updateItem(item.id, (i) => ({ ...i, note: res.waiting }));
  if ("status" in res) {
    return ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: `Review not started (${res.status})`,
    }));
  }
  return ctx.store.updateItem(item.id, (i) => {
    const next = withReviewer(i, res);
    const nudges = withAskedHead(next.nudges, pr.headSha, ctx.now().toISOString());
    return { ...next, note: null, nudges };
  });
}

/**
 * The PR's head moved after the reviewer approved (an agent resolved conflicts, or new commits
 * came): the reviewer re-checks only what changed since the approved head (`git range-diff`).
 * When the reviewer session can't take the message any more, a fresh reviewer does that same
 * re-check, told what was approved; the earlier verdict stands if it approves. One request at a
 * time, recorded with the head it is about: its verdict answers for that head, and a newer one
 * is asked about once it is in.
 */
async function requestRecheck(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  item: FactoryItem,
  vision: string,
  pr: FactoryPr,
  oldHead: string,
): Promise<FactoryItem> {
  if (recheckSentFor(item) !== null) return item;
  const newHead = pr.headSha ?? "HEAD";
  const at = ctx.now().toISOString();
  const sent = withAskedHead(recheckSent(pr.headSha, at), pr.headSha, at);
  const base = baseBranchOf(project);
  const cause = recheckCause(item) ?? "conflicts";
  const why = recheckWhy(cause, oldHead, pr.headSha);
  const commits = cause === "commits";
  const job = commits ? "re-review them" : "re-check the resolution";
  // CodeHarden (#230): fetched only when a message goes out, so its fallback names a commit.
  const prompt = async (fresh: boolean) => {
    const at = pr.headSha
      ? await ctx.sessions.reviewBase(item.projectId, {
          cwd: null,
          baseBranch: base,
          headBranch: pr.headBranch,
          head: pr.headSha,
        })
      : null;
    return recheckPrompt(item, oldHead, newHead, base, fresh, cause, at?.mergeBase ?? null);
  };
  const reviewer = item.reviewerSessionId
    ? ctx.repo.find(item.reviewerSessionId)?.session
    : undefined;
  if (reviewer && reviewer.status !== "failed" && !reviewer.archivedAt) {
    if (!reviewSlot(ctx, project, item, reviewer)) {
      const note = `${why}: waiting for a free agent to ${job}`;
      return ctx.store.updateItem(item.id, (i) => ({ ...i, note }), { touch: false });
    }
    await ctx.sessions.message(reviewer.id, await prompt(false));
    return ctx.store.updateItem(item.id, (i) => {
      const { reviewer: _nudged, ...nudges } = i.nudges;
      return {
        ...i,
        note: `${why}: ${commits ? "re-review running" : "the reviewer re-checks the conflict resolution"}`,
        nudges: { ...nudges, ...sent },
      };
    });
  }
  if (!reviewSlot(ctx, project, item)) {
    return ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: `${why}: waiting for a free agent to ${job}`,
    }));
  }
  const res = await startReviewer(ctx, project, loop, item, vision, pr, await prompt(true));
  if ("waiting" in res) {
    return ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: `${why}: ${res.waiting.replace(/^Waiting/, "waiting")}`,
    }));
  }
  if ("status" in res) {
    return ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: `${commits ? "Re-review of the new commits" : "Re-check of the conflict resolution"} not started (${res.status})`,
    }));
  }
  return ctx.store.updateItem(item.id, (i) => {
    const next = withReviewer(i, res);
    return {
      ...next,
      note: `${why}: a fresh reviewer ${commits ? "re-reviews them" : "re-checks the conflict resolution"}`,
      nudges: { ...next.nudges, ...sent },
    };
  });
}

/**
 * While checks are pending: nudge a reviewer that ended its turn without a verdict (or without
 * its re-check), and fail the review once it ends again without one and stays idle past the
 * grace period. A reviewer session that died is replaced, up to `MAX_REVIEWER_RESTARTS` times;
 * a pending re-check stays a re-check for the replacement, and the replacement gets its own
 * nudge (`withReviewer`). One whose start the runner didn't answer is waited for a while first,
 * since it may have started (`late-start.ts`), and is then replaced like one that died.
 */
export async function reviewerStalled(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  item: FactoryItem,
): Promise<FactoryLoop> {
  const rechecking = Boolean(item.review && recheckOf(item) && recheckSentFor(item) !== null);
  if ((item.review && !rechecking) || !item.reviewerSessionId || item.nudges.rereview_pending)
    return loop;
  const s = ctx.repo.find(item.reviewerSessionId)?.session;
  if (!s || !ENDED.has(s.status)) return loop;
  // The runner didn't answer its start: it may have started all the same (`late-start.ts`).
  const until = awaitingStart(ctx, s);
  if (until) {
    const note = awaitingStartNote("reviewer", until);
    if (item.note !== note)
      ctx.store.updateItem(item.id, (i) => ({ ...i, note }), { touch: false });
    return loop;
  }
  const cause =
    providerRestarts(item) < MAX_PROVIDER_RESTARTS ? providerFailure(ctx.repo, ctx.inbox, s) : null;
  // A start that failed for its own reason fails here again: only another provider is worth it.
  const staysHere = cause && !providerWide(cause) && !reviewsWithout(ctx, loop, item, s.provider);
  if (cause && !staysHere) return reviewerProviderFailed(ctx, loop, item, s, cause);
  if (s.status === "failed") return reviewerDied(ctx, loop, item, s);
  if (s.status === "stopped") {
    if (item.nudges.reviewer_restarted)
      return failReview(ctx, project, loop, item, "The reviewer session stopped");
    ctx.store.updateItem(item.id, (i) => ({
      ...i,
      // An earlier session now, archived by the loop (`cleanup.ts`) even from its own worktree.
      ...letGoReviewer(i),
      nudges: { ...withoutRecheckRequest(i.nudges), reviewer_restarted: ctx.now().toISOString() },
    }));
    return loop;
  }
  const nudged = item.nudges.reviewer;
  if (!nudged) {
    const at = ctx.now().toISOString();
    ctx.store.updateItem(item.id, (i) => ({ ...i, nudges: { ...i.nudges, reviewer: at } }));
    await ctx.sessions.message(s.id, REVIEWER_NUDGE);
    return loop;
  }
  if (stoppedSinceNudge(s, nudged, ctx.now(), loop.tuning)) {
    // Its environment had already kept it from verifying the change: no revise round for that.
    if (environmentStrikes(item) > 0) {
      return replaceBlockedReviewer(
        ctx,
        loop,
        item,
        "ended without a verdict after its local environment couldn't verify the change",
      );
    }
    return failReview(ctx, project, loop, item, "The reviewer ended without a verdict");
  }
  return loop;
}

/**
 * The reviewer failed because of its provider (usage limit, sign-in, a CLI too old, never
 * started), not the work: a fresh reviewer starts on the fallback, never the same provider, and
 * the failure uses neither a revise round nor the reviewer's restarts. A usage limit, sign-in
 * problem or CLI too old also keeps other factory work off that provider for a while. Its
 * session, which may be waiting to retry after the limit resets, is stopped.
 */
async function reviewerProviderFailed(
  ctx: FactoryContext,
  loop: FactoryLoop,
  item: FactoryItem,
  s: Session,
  cause: ProviderCause,
): Promise<FactoryLoop> {
  if (providerWide(cause)) ctx.sessions.providerFailed(s.provider, cause);
  if (s.status === "idle") await ctx.sessions.stop(s.id);
  const name = ctx.sessions.displayName(s.provider);
  ctx.log?.(`factory: ${item.id}: reviewer on ${s.provider} failed (${cause.reason})`);
  ctx.store.updateItem(item.id, (i) => ({
    ...i,
    // Archived once a fresh reviewer has started (`cleanup.ts`); until then the note says why.
    ...letGoReviewer(i),
    note: `The reviewer stopped: ${unavailableText(name, cause)}. A fresh one starts as soon as an agent can review.`,
    nudges: skipProvider(withoutRecheckRequest(i.nudges), s.provider, cause.until, ctx.now()),
  }));
  return loop;
}

/**
 * The reviewer session died (an error, not a verdict): a fresh reviewer takes over, without a
 * revise round, with the same job (a pending re-check stays a re-check, the earlier verdict
 * stays). When one dies on the same provider again, the next runs where the fallback says
 * (`reviewer-choice.ts`): what keeps failing there wouldn't get better by itself. After
 * `MAX_REVIEWER_RESTARTS` the item fails as an infrastructure failure, with the provider's reason,
 * and waits for a person unless the failure is one that passes (`transient`).
 */
function reviewerDied(
  ctx: FactoryContext,
  loop: FactoryLoop,
  item: FactoryItem,
  s: Session,
): FactoryLoop {
  let n = 0;
  while (item.nudges[`reviewer_failed_${n + 1}`]) n++;
  const words = failureWords(ctx.repo, s);
  const name = ctx.sessions.displayName(s.provider);
  ctx.log?.(`factory: ${item.id}: reviewer on ${s.provider} failed: ${words ?? "no reason given"}`);
  if (n >= MAX_REVIEWER_RESTARTS) {
    const why = words ? `, last on ${name}: ${words}` : "";
    return failItem(ctx, loop, item, `The reviewer session failed ${n + 1} times${why}`, {
      kind: "infrastructure",
      stays: failedForGood(ctx.repo, ctx.inbox, s),
    });
  }
  const now = ctx.now();
  const died = `reviewer_died_${s.provider}`;
  const movesOn = item.nudges[died] !== undefined && reviewsWithout(ctx, loop, item, s.provider);
  ctx.store.updateItem(item.id, (i) => {
    const nudges = {
      ...withoutRecheckRequest(i.nudges),
      [`reviewer_failed_${n + 1}`]: now.toISOString(),
      [died]: now.toISOString(),
    };
    return {
      ...i,
      // Archived once a fresh reviewer has started (`cleanup.ts`).
      ...letGoReviewer(i),
      ...(words ? { note: `The reviewer on ${name} failed: ${words}. A fresh one starts.` } : {}),
      nudges: movesOn ? skipReviewsOn(nudges, s.provider, now) : nudges,
    };
  });
  return loop;
}
