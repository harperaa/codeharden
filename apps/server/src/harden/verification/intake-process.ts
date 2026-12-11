import type { ApprovalRequestItem, GithubPr, Session } from "@codeden/contracts";
import type { z } from "zod";
import { endFactoryRunOnClose, onFactoryHead } from "./intake-factory";
import {
  commandClass,
  type IntakeCtx,
  prKey,
  recordProcess,
  type SessionMemo,
} from "./intake-state";

/**
 * Process records (`docs/codeharden-verification-design.md` §3.3, "Process causes") read from
 * upstream's log: approval waits, stops and resumes, pushes after a pull request was ready,
 * conflicts and runner restarts, each only in a session that owns a pull request the record
 * knows (factory builders included). Pure over the event and the intake's state.
 */

const RESUMED = new Set(["starting", "running", "queued"]);

const waited = (from: string, to: string) => Math.max(0, Date.parse(to) - Date.parse(from));

/** The known pull request a session owns, if the record knows it. */
function ownedPr(c: IntakeCtx, s: SessionMemo | undefined): number | null {
  if (!s || s.pr === null) return null;
  return c.tx.knowsPr(s.projectId, s.pr) ? s.pr : null;
}

/** `pr.opened` / `pr.updated` / `pr.closed` / `pr.merged`. */
export function onPr(c: IntakeCtx, type: string, pr: GithubPr): void {
  const { state, event, tx } = c;
  const key = prKey(pr.projectId, pr.number);
  if (type === "pr.closed" || type === "pr.merged") {
    delete state.conflicts[key];
    if (type === "pr.closed" && pr.mergedAt === null) {
      state.closed[key] = true;
      endFactoryRunOnClose(c, pr.projectId, pr.number);
    }
    return;
  }
  // Reopened (upstream reports it as `pr.updated`): no longer closed for a retried item's run.
  if (pr.state === "open") delete state.closed[key];
  const before = state.heads[key];
  if (pr.headSha) state.heads[key] = pr.headSha;
  // A conflict, timed from `conflicting` to `mergeable` again. Every wait starts only once the
  // record knows the pull request: time before its first run isn't counted.
  if (
    pr.mergeable === "conflicting" &&
    !state.conflicts[key] &&
    tx.knowsPr(pr.projectId, pr.number)
  ) {
    state.conflicts[key] = event.ts;
  }
  const since = state.conflicts[key];
  if (pr.mergeable === "mergeable" && since) {
    delete state.conflicts[key];
    if (tx.knowsPr(pr.projectId, pr.number)) {
      recordProcess(c, {
        projectId: pr.projectId,
        cause: "merge_conflict",
        sessionId: pr.sessionId,
        prNumber: pr.number,
        factoryItemId: state.prItem[key] ?? null,
        commandClass: null,
        action: null,
        reason: null,
        waitedMs: waited(since, event.ts),
        startedAt: since,
      });
    }
  }
  if (before && pr.headSha && pr.headSha !== before) pushAfterReady(c, pr, before);
  if (pr.headSha && pr.headSha !== before) onFactoryHead(c, pr.projectId, pr.number);
}

/**
 * A new head on a pull request that was already being verified, or whose factory item had passed
 * every check, that no fix round or update brought (§3.3, `push_after_ready`). The time lost is
 * from the first run on the head it replaced to the push.
 */
function pushAfterReady(c: IntakeCtx, pr: GithubPr, before: string): void {
  const { state, tx, event } = c;
  const key = prKey(pr.projectId, pr.number);
  const runs = tx.runs(pr.projectId, pr.number);
  const onBefore = runs.filter((r) => r.headSha === before);
  const first = onBefore[0];
  if (!first) return;
  const itemId = state.prItem[key];
  const memo = itemId ? state.items[itemId] : undefined;
  let ready: boolean;
  if (first.origin === "factory") {
    // Every check passed (or skipped), with no revise round under way.
    const checks = Object.values(memo?.checks ?? {});
    ready =
      !!memo &&
      memo.round === null &&
      checks.length > 0 &&
      checks.every((ch) => ch.state === "pass" || ch.state === "skipped");
  } else {
    // A verification run had started on it; a round in flight or one that pushed this head
    // brought it.
    const fixes = tx.fixes(pr.projectId, pr.number);
    ready = !fixes.some((f) => f.outcome === null || f.newHead === pr.headSha);
  }
  if (!ready) return;
  recordProcess(c, {
    projectId: pr.projectId,
    cause: "push_after_ready",
    sessionId: pr.sessionId,
    prNumber: pr.number,
    factoryItemId: itemId ?? null,
    commandClass: null,
    action: null,
    reason: null,
    waitedMs: waited(first.startedAt, event.ts),
    startedAt: first.startedAt,
  });
}

/** Global `session.created` / `session.updated`: ownership, and stopped → resumed. */
export function onSession(c: IntakeCtx, session: Session): void {
  if (!session.projectId) return;
  const { state, event } = c;
  const s: SessionMemo = state.sessions[session.id] ?? {
    projectId: session.projectId,
    pr: null,
    itemId: null,
    status: null,
    stoppedAt: null,
    stopReason: null,
    interruptedAt: null,
  };
  state.sessions[session.id] = s;
  if (session.pr) s.pr = session.pr.number;
  if (session.status === "stopped" && s.status !== "stopped" && ownedPr(c, s) !== null) {
    s.stoppedAt = event.ts;
  }
  if (s.status === "stopped" && RESUMED.has(session.status) && s.stoppedAt) {
    const pr = ownedPr(c, s);
    if (pr !== null) {
      recordProcess(c, {
        projectId: s.projectId,
        cause: "stopped_resumed",
        sessionId: session.id,
        prNumber: pr,
        factoryItemId: s.itemId,
        commandClass: null,
        action: null,
        // Logged only for a factory builder or reviewer stopped with a reason.
        reason: s.itemId ? s.stopReason : null,
        waitedMs: waited(s.stoppedAt, event.ts),
        startedAt: s.stoppedAt,
      });
    }
    s.stoppedAt = null;
    s.stopReason = null;
  }
  s.status = session.status;
}

/** An approval request started or answered (`agent.item.started` / `agent.item.completed`). */
export function onApproval(
  c: IntakeCtx,
  item: z.infer<typeof ApprovalRequestItem>,
  completed: boolean,
): void {
  const { state, event } = c;
  const sid = event.sessionId;
  if (!sid) return;
  const key = `${sid}:${item.id}`;
  if (!completed) {
    if (ownedPr(c, state.sessions[sid]) !== null) state.approvals[key] ??= event.ts;
    return;
  }
  const started = state.approvals[key];
  delete state.approvals[key];
  if (!started) return;
  const s = state.sessions[sid];
  const pr = ownedPr(c, s);
  if (!s || pr === null) return;
  recordProcess(c, {
    projectId: s.projectId,
    cause: "approval_wait",
    sessionId: sid,
    prNumber: pr,
    factoryItemId: s.itemId,
    commandClass: commandClass(item.command),
    action: item.action,
    reason: null,
    waitedMs: waited(started, event.ts),
    startedAt: started,
  });
}

/** `agent.turn.interrupted` with `runner_restart`, and the next `agent.turn.started`. */
export function onTurn(c: IntakeCtx, kind: "interrupted" | "started", reason?: string): void {
  const { state, event } = c;
  const sid = event.sessionId;
  if (!sid) return;
  const s = state.sessions[sid];
  if (kind === "interrupted") {
    if (reason === "runner_restart" && s && ownedPr(c, s) !== null) s.interruptedAt ??= event.ts;
    return;
  }
  const swap = state.swaps[sid];
  const since = s?.interruptedAt ?? swap?.at ?? null;
  if (s) s.interruptedAt = null;
  delete state.swaps[sid];
  if (!since) return;
  const memo = swap ? state.items[swap.itemId] : undefined;
  const projectId = s?.projectId ?? memo?.projectId;
  const pr = s
    ? ownedPr(c, s)
    : memo && memo.pr !== null && c.tx.knowsPr(memo.projectId, memo.pr)
      ? memo.pr
      : null;
  if (!projectId || pr === null) return;
  recordProcess(c, {
    projectId,
    cause: "builder_restarted",
    sessionId: sid,
    prNumber: pr,
    factoryItemId: swap?.itemId ?? s?.itemId ?? null,
    commandClass: null,
    action: null,
    reason: null,
    waitedMs: waited(since, event.ts),
    startedAt: since,
  });
}
