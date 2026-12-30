import type { FactoryItem, VerificationRunFinished } from "@codeden/contracts";
import { checkRow, factoryCause, factoryEscapes, factoryRunEnd } from "./intake-factory-rows";
import { type IntakeCtx, type ItemMemo, prKey, recordProcess } from "./intake-state";
import type { PrRun } from "./record-db";

/**
 * The factory's work, read only (`docs/codeharden-verification-design.md` §3.3, "The factory's
 * work"): a run per head of a factory item's pull request, its checks as they change, its revise
 * rounds as fix rounds, revert and spot-check escapes, and its lessons, all `origin: factory`.
 * Pure over the event and the intake's state; nothing here writes a `FactoryItem` or reads the
 * factory's store.
 */

const DECIDED = new Set(["pass", "fail", "skipped"]);

const ms = (iso: string) => Date.parse(iso);

function memoOf(c: IntakeCtx, item: FactoryItem): ItemMemo {
  const memo = c.state.items[item.id] ?? {
    projectId: item.projectId,
    pr: null,
    stage: item.stage,
    builder: null,
    runId: null,
    runHead: null,
    runStartedAt: null,
    runEnded: false,
    checks: {},
    attempts: 0,
    round: null,
    escaped: [],
  };
  c.state.items[item.id] = memo;
  return memo;
}

/** The run row the intake keeps as the item's current run. */
function currentRun(c: IntakeCtx, memo: ItemMemo): PrRun | null {
  if (!memo.runId || memo.pr === null) return null;
  return c.tx.runs(memo.projectId, memo.pr).find((r) => r.id === memo.runId) ?? null;
}

function endRun(c: IntakeCtx, memo: ItemMemo, state: VerificationRunFinished["state"]): void {
  const run = currentRun(c, memo);
  memo.runEnded = true;
  if (run?.state !== "running") return;
  const { event } = c;
  c.tx.attempt(() =>
    c.tx.append({
      projectId: run.projectId,
      at: event.ts,
      kind: "run.finished",
      payload: {
        ...run,
        state,
        finishedAt: event.ts,
        factoryStage: memo.stage,
        sourceSeq: event.seq,
      } as VerificationRunFinished,
    }),
  );
}

/** Start the run of `head`, ending the item's run on another head first (`superseded`). */
function startRun(c: IntakeCtx, itemId: string, memo: ItemMemo, head: string): void {
  if (memo.pr === null) return;
  if (memo.runId && !memo.runEnded) endRun(c, memo, "superseded");
  const { event } = c;
  const previous = memo.runId;
  const id = `fr-${event.seq}-${itemId}`;
  const started = c.tx.attempt(() =>
    c.tx.append({
      projectId: memo.projectId,
      at: event.ts,
      kind: "run.started",
      payload: {
        id,
        projectId: memo.projectId,
        origin: "factory",
        prNumber: memo.pr as number,
        headSha: head,
        changeKey: null,
        diffKey: null,
        trigger: "factory",
        cause: null,
        requestedBy: { kind: "factory" },
        factoryItemId: itemId,
        factoryStage: memo.stage,
        sourceSeq: event.seq,
        pushDocsOnly: null,
        changeClass: null,
        areas: null,
        reviewerUsed: null,
        outside: false,
        outsideUnread: [],
        prSession: { sessionId: memo.builder, startedBy: "factory" },
        full: true,
        previousRunId: previous,
        state: "running",
        startedAt: event.ts,
        finishedAt: null,
      },
    }),
  );
  // A run the record refused (another run active on the pull request) is no run of the item.
  if (!started) return;
  memo.runId = id;
  memo.runHead = head;
  memo.runStartedAt = event.ts;
  memo.runEnded = false;
  // The checks read so far were the old head's: the new run's rows start from what changes next.
}

/**
 * A pull request's head became known or changed: the item it belongs to starts its run there
 * (§3.3: a run's `run.started` is written at whichever comes later, the item's event or the head's).
 */
export function onFactoryHead(c: IntakeCtx, projectId: string, number: number): void {
  const itemId = c.state.prItem[prKey(projectId, number)];
  const memo = itemId ? c.state.items[itemId] : undefined;
  const head = c.state.heads[prKey(projectId, number)];
  if (!itemId || !memo || !head || memo.pr !== number || memo.runHead === head) return;
  // Only an item at work starts a run from a head's event: a finished item's run is started (and
  // ended) by its own event, which knows how it ended.
  if (!isRunning(memo)) return;
  startRun(c, itemId, memo, head);
}

const isRunning = (memo: ItemMemo) => memo.stage === "building" || memo.stage === "verifying";

/** `pr.closed` unmerged: the item's run there ends `abandoned`, whatever its stage. */
export function endFactoryRunOnClose(c: IntakeCtx, projectId: string, number: number): void {
  const itemId = c.state.prItem[prKey(projectId, number)];
  const memo = itemId ? c.state.items[itemId] : undefined;
  if (!memo || memo.pr !== number || !memo.runId || memo.runEnded) return;
  if (memo.round) finishRound(c, memo, "stopped");
  endRun(c, memo, "abandoned");
}

/** `factory.item.updated`: everything an item's change says, compared with its previous event. */
export function onFactoryItem(c: IntakeCtx, item: FactoryItem): void {
  const { state, tx, event } = c;
  const memo = memoOf(c, item);
  const before = { ...memo, checks: { ...memo.checks } };
  if (item.pr) {
    // A rebuild opens its replacement before it closes the old pull request: the old one's run
    // ends here, while `memo.pr` still names it, and its round with it.
    if (memo.pr !== null && memo.pr !== item.pr.number && memo.runId && !memo.runEnded) {
      if (memo.round) finishRound(c, memo, "stopped");
      endRun(c, memo, "abandoned");
    }
    memo.pr = item.pr.number;
    state.prItem[prKey(item.projectId, item.pr.number)] = item.id;
  }
  // A new builder replaced the one before: its first turn ends the restart's wait.
  // Timed only once the record knows its pull request, as every wait is.
  if (
    before.builder &&
    item.builderSessionId &&
    item.builderSessionId !== before.builder &&
    memo.pr !== null &&
    tx.knowsPr(item.projectId, memo.pr)
  ) {
    state.swaps[item.builderSessionId] = { itemId: item.id, at: event.ts };
  }
  memo.builder = item.builderSessionId;
  memo.stage = item.stage;
  for (const sid of [item.builderSessionId, item.reviewerSessionId]) {
    if (!sid) continue;
    const s = state.sessions[sid];
    if (s) {
      s.pr = memo.pr ?? s.pr;
      s.itemId = item.id;
    } else {
      state.sessions[sid] = {
        projectId: item.projectId,
        pr: memo.pr,
        itemId: item.id,
        status: null,
        stoppedAt: null,
        stopReason: null,
        interruptedAt: null,
      };
    }
  }
  if (item.stop) {
    const s = state.sessions[item.stop.sessionId];
    if (s) s.stopReason = item.stop.reason.slice(0, 200);
  }
  // A rebuild replaced a pull request that kept conflicting (§3.3, `merge_conflict`).
  if (item.rebuiltFrom && !memo.rebuilt) {
    memo.rebuilt = true;
    const old = item.rebuiltFrom.number;
    const since = state.conflicts[prKey(item.projectId, old)];
    if (tx.knowsPr(item.projectId, old)) {
      recordProcess(c, {
        projectId: item.projectId,
        cause: "merge_conflict",
        sessionId: item.builderSessionId,
        prNumber: old,
        factoryItemId: item.id,
        commandClass: null,
        action: null,
        reason: null,
        waitedMs: since ? Math.max(0, ms(event.ts) - ms(since)) : 0,
        startedAt: since ?? event.ts,
      });
    }
  }

  const head = memo.pr !== null ? state.heads[prKey(item.projectId, memo.pr)] : undefined;
  if (head && (memo.runHead !== head || (memo.runEnded && isRunning(memo)))) {
    startRun(c, item.id, memo, head);
  }

  if (memo.runId && !memo.runEnded && memo.runHead) {
    // Checks whose state or time changed, once decided.
    for (const check of item.checks) {
      const was = before.checks[check.name];
      if (was && was.state === check.state && was.at === check.at) continue;
      memo.checks[check.name] = { state: check.state, at: check.at, runId: memo.runId };
      if (!DECIDED.has(check.state)) continue;
      const startedAt =
        was && ms(was.at) <= ms(check.at) ? was.at : (memo.runStartedAt ?? check.at);
      const row = checkRow(c, item, memo, check, startedAt);
      tx.attempt(() =>
        tx.append({
          projectId: item.projectId,
          at: event.ts,
          kind: "check.finished",
          payload: row,
        }),
      );
    }
    // A revise round: `attempts` rose.
    if (item.attempts > before.attempts && before.attempts >= 0 && memo.pr !== null) {
      finishRound(c, memo, "stopped");
      const failures = item.checks
        .filter((ch) => ch.state === "fail")
        .map((ch) => ({ check: ch.name, cause: factoryCause(c, item, ch) }));
      const id = `ff-${event.seq}-${item.id}`;
      const started = tx.attempt(() =>
        tx.append({
          projectId: item.projectId,
          at: event.ts,
          kind: "fix.started",
          payload: {
            id,
            runId: memo.runId as string,
            origin: "factory",
            prNumber: memo.pr as number,
            round: item.attempts,
            kind: "fix",
            failures,
            findings: [],
            fixer: {
              kind: "owning_session",
              ...(item.builderSessionId ? { sessionId: item.builderSessionId } : {}),
              ...(item.builderProvider ? { provider: item.builderProvider } : {}),
            },
            startedAt: event.ts,
            finishedAt: null,
            outcome: null,
            newHead: null,
            turnedGreen: [],
            costUsd: null,
            sourceSeq: event.seq,
            update: null,
          },
        }),
      );
      if (started) {
        memo.round = {
          id,
          runId: memo.runId as string,
          round: item.attempts,
          startedAt: event.ts,
          failures,
        };
      }
    }
    // The round's next head decided what it carried: which checks turned green. Only results read
    // in that head's run count; the failures carried over from the round's head don't.
    const round = memo.round;
    if (round && round.runId !== memo.runId) {
      const decided = round.failures.every((f) => {
        const now = memo.checks[f.check];
        return !!now && now.runId === memo.runId && DECIDED.has(now.state);
      });
      if (decided) finishRound(c, memo, "pushed");
    }
    const end = factoryRunEnd(item, state.closed[prKey(item.projectId, memo.pr ?? 0)] === true);
    if (end) {
      if (memo.round) finishRound(c, memo, memo.round.runId === memo.runId ? "gave_up" : "pushed");
      const run = currentRun(c, memo);
      endRun(c, memo, end.state);
      if (end.notPassed.length && run) {
        tx.attempt(() =>
          tx.append({
            projectId: item.projectId,
            at: event.ts,
            kind: "override.recorded",
            payload: {
              id: `fo-${event.seq}-${item.id}`,
              projectId: item.projectId,
              origin: "factory",
              prNumber: run.prNumber,
              headSha: run.headSha,
              kind: "merged_unverified",
              checks: end.notPassed,
              reason: "The factory merged it with checks not passed",
              at: event.ts,
            },
          }),
        );
      }
    }
  }
  memo.attempts = item.attempts;
  factoryEscapes(c, item, memo);
}

/** Close the item's open round: what turned green on the head that followed it. */
function finishRound(
  c: IntakeCtx,
  memo: ItemMemo,
  outcome: "pushed" | "gave_up" | "stopped",
): void {
  const round = memo.round;
  if (!round || memo.pr === null) return;
  memo.round = null;
  const moved = round.runId !== memo.runId;
  const turnedGreen = moved
    ? round.failures
        .filter((f) => {
          const now = memo.checks[f.check];
          return now?.state === "pass" && now.runId === memo.runId;
        })
        .map((f) => f.check)
    : [];
  const fix = c.tx.fixes(memo.projectId, memo.pr).find((f) => f.id === round.id);
  if (!fix) return;
  c.tx.attempt(() =>
    c.tx.append({
      projectId: memo.projectId,
      at: c.event.ts,
      kind: "fix.finished",
      payload: {
        ...fix,
        finishedAt: c.event.ts,
        outcome: moved ? "pushed" : outcome,
        newHead: moved ? memo.runHead : null,
        turnedGreen,
      },
    }),
  );
}
