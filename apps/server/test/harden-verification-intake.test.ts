import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactoryItem, GithubPr, MergeCheck, Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type IntakeSource, intakeFigures, runIntake } from "../src/harden/verification/intake";
import { factoryRunEnd, failedCiNames } from "../src/harden/verification/intake-factory-rows";
import { commandClass, parseIntakeState } from "../src/harden/verification/intake-state";
import { VerificationRecordDb } from "../src/harden/verification/record-db";
import { sampleSession } from "./helpers";
import { pr as githubPr } from "./support/dashboard-env";
import { removeTree } from "./support/remove-tree";

/**
 * The factory intake (phase 3b, design §3.3): upstream's log read in `seq` order into the record
 * with `origin: factory`, and the process records, over a scripted log.
 */

const T = Date.parse("2026-12-01T10:00:00.000Z");
const at = (min: number) => new Date(T + min * 60_000).toISOString();
const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);

let home: string;
let db: VerificationRecordDb;
let log: Array<{
  seq: number;
  ts: string;
  type: string;
  sessionId: string | null;
  payload: unknown;
}>;

const source: IntakeSource = {
  listAfter: (after, limit) => log.filter((e) => e.seq > after).slice(0, limit),
};
const intake = () => runIntake(db, source, () => ({}) as never);

function push(type: string, payload: unknown, min: number, sessionId: string | null = null) {
  log.push({ seq: log.length + 1, ts: at(min), type, sessionId, payload });
}

const check = (name: MergeCheck["name"], state: MergeCheck["state"], min: number, detail = "") =>
  ({ name, state, detail: detail || null, escalate: false, at: at(min) }) as MergeCheck;

function item(patch: Partial<FactoryItem> = {}): FactoryItem {
  return {
    id: "i1",
    projectId: "p1",
    workKey: "issue:3",
    title: "Add a counter",
    summary: "",
    source: "discovery",
    area: "features",
    acceptanceCriteria: [],
    score: 0.8,
    stage: "verifying",
    type: "feature",
    classification: null,
    trust: "trusted",
    author: null,
    admittedBy: null,
    investigation: null,
    specApproval: null,
    issue: null,
    pr: { number: 4, url: "https://github.com/acme/app/pull/4", state: "open" },
    builderSessionId: "s1",
    builderProvider: "claude",
    reviewerSessionId: "s2",
    reviewerProvider: "codex",
    reviewerNote: null,
    review: null,
    agentReview: true,
    lessonsNote: null,
    followUps: [],
    spotCheck: null,
    checks: [],
    attempts: 0,
    reason: null,
    stop: null,
    failureKind: null,
    rebuiltFrom: null,
    note: null,
    mergeSha: null,
    mergePath: null,
    revertOf: null,
    triageRequestedAt: null,
    nudges: {},
    largeChange: null,
    sessionsArchivedAt: null,
    earlierSessionIds: [],
    sessionIds: ["s1", "s2"],
    itemBudgetSince: null,
    stepSince: null,
    createdAt: at(0),
    updatedAt: at(0),
    mergedAt: null,
    finishedAt: null,
    ...patch,
  } as FactoryItem;
}

const itemEvent = (patch: Partial<FactoryItem>, min: number) =>
  push("factory.item.updated", { item: item(patch) }, min);
const prEvent = (type: string, patch: Partial<GithubPr>, min: number) =>
  push(
    type,
    {
      pr: githubPr("p1", 4, { headSha: HEAD_A, mergeable: "mergeable", ...patch }),
      ...(type === "pr.updated" ? { changes: [] } : {}),
    },
    min,
  );
const sessionEvent = (patch: Partial<Session>, min: number) =>
  push("session.updated", { session: { ...sampleSession, projectId: "p1", ...patch } }, min);

const runs = () => db.runs({ projectId: "p1", prNumber: 4 });
const checks = () => db.checks({ projectId: "p1" });
const kinds = (kind: string) => db.records({ kinds: [kind as never] });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-verification-intake-"));
  db = new VerificationRecordDb({ home });
  log = [];
});

afterEach(() => {
  db.close();
  removeTree(home);
});

describe("factory runs from the item's events", () => {
  it("starts a run once both the item and the head are known, and records decided checks", () => {
    // The item's event comes before the pull request's: the run starts at the head's event.
    itemEvent({ checks: [check("ci", "pending", 1)] }, 1);
    expect(intake()).toBe(1);
    expect(runs()).toHaveLength(0);
    expect(intakeFigures(db).state.items.i1?.runId).toBeNull();
    prEvent("pr.opened", {}, 2);
    itemEvent(
      {
        checks: [
          check("ci", "fail", 5, "CI failed: lint, test and 2 more"),
          check("size", "pass", 3),
        ],
      },
      5,
    );
    intake();
    expect(runs()).toEqual([
      expect.objectContaining({
        origin: "factory",
        trigger: "factory",
        headSha: HEAD_A,
        factoryItemId: "i1",
        state: "running",
        requestedBy: { kind: "factory" },
      }),
    ]);
    // Pending states are never rows; decided ones are, marked approximate.
    expect(checks().map((c) => [c.check, c.state, c.durationApproximate])).toEqual([
      ["ci", "fail", true],
      ["size", "pass", true],
    ]);
    // Read again: nothing is written twice.
    expect(intake()).toBe(0);
    expect(checks()).toHaveLength(2);
  });

  it("makes a run per head: the old one superseded, a revise round a fix round", () => {
    prEvent("pr.opened", {}, 1);
    itemEvent({ checks: [check("review", "pass", 2)] }, 2);
    itemEvent({ checks: [check("review", "fail", 3)], attempts: 1 }, 3);
    prEvent("pr.updated", { headSha: HEAD_B }, 4);
    itemEvent({ checks: [check("review", "pass", 6)], attempts: 1 }, 6);
    intake();
    expect(runs().map((r) => [r.headSha, r.state])).toEqual([
      [HEAD_A, "superseded"],
      [HEAD_B, "running"],
    ]);
    const fixes = db.records({ kinds: ["fix.started", "fix.finished"] });
    expect(fixes.map((r) => r.kind)).toEqual(["fix.started", "fix.finished"]);
    expect(fixes[1]?.payload).toMatchObject({
      origin: "factory",
      round: 1,
      outcome: "pushed",
      newHead: HEAD_B,
      turnedGreen: ["review"],
    });
  });

  it("doesn't finish a round from the failures its own head left behind", () => {
    prEvent("pr.opened", {}, 1);
    itemEvent({ checks: [check("review", "fail", 2)] }, 2);
    itemEvent({ checks: [check("review", "fail", 2)], attempts: 1 }, 3);
    prEvent("pr.updated", { headSha: HEAD_B }, 4);
    // The new head's item event carries head A's failure, unchanged.
    itemEvent({ checks: [check("review", "fail", 2)], attempts: 1 }, 5);
    intake();
    expect(kinds("fix.finished")).toHaveLength(0);
    itemEvent({ checks: [check("review", "pass", 7)], attempts: 1 }, 7);
    intake();
    expect(kinds("fix.finished")[0]?.payload).toMatchObject({
      outcome: "pushed",
      turnedGreen: ["review"],
    });
  });

  it("ends the old pull request's run when a rebuild opens its replacement", () => {
    prEvent("pr.opened", {}, 1);
    itemEvent({}, 2);
    push("pr.opened", { pr: githubPr("p1", 5, { headSha: HEAD_B, mergeable: "mergeable" }) }, 3);
    itemEvent(
      {
        pr: { number: 5, url: "https://github.com/acme/app/pull/5", state: "open" },
        rebuiltFrom: { number: 4, url: "https://github.com/acme/app/pull/4", state: "open" },
      },
      4,
    );
    intake();
    expect(runs().map((r) => r.state)).toEqual(["abandoned"]);
    expect(db.runs({ projectId: "p1", prNumber: 5 }).map((r) => r.state)).toEqual(["running"]);
  });

  it("ends the run by the stage table, and a merge with a check not passed is abandoned", () => {
    prEvent("pr.opened", {}, 1);
    itemEvent({ checks: [check("ci", "pass", 2), check("review", "fail", 2)] }, 2);
    itemEvent(
      {
        stage: "merged",
        mergeSha: "c".repeat(40),
        checks: [check("ci", "pass", 2), check("review", "fail", 2)],
      },
      3,
    );
    intake();
    expect(runs()[0]?.state).toBe("abandoned");
    expect(kinds("override.recorded")[0]?.payload).toMatchObject({
      kind: "merged_unverified",
      checks: ["review"],
    });
  });

  it("records a revert and a spot-check problem as escapes, once each", () => {
    prEvent("pr.opened", {}, 1);
    const merged = { stage: "merged" as const, mergeSha: "c".repeat(40) };
    itemEvent({ ...merged, checks: [check("ci", "pass", 2)] }, 2);
    const spot: FactoryItem["spotCheck"] = {
      reason: "sampled",
      state: "problem",
      sampledAt: at(3),
      checkedAt: at(3),
      note: "Broke the header",
      issue: null,
    };
    itemEvent({ ...merged, spotCheck: spot }, 3);
    itemEvent({ ...merged, spotCheck: spot }, 4);
    itemEvent({ ...merged, stage: "reverted", spotCheck: spot }, 5);
    intake();
    expect(intakeFigures(db).skipped).toBe(0);
    expect(kinds("escape.recorded").map((r) => (r.payload as { source: string }).source)).toEqual([
      "spot_check",
      "revert",
    ]);
  });

  it("counts an unparseable event of a known type, and reads past it", () => {
    push("factory.item.updated", { item: { id: 7 } }, 1);
    push("factory.lesson.updated", "{not json", 1);
    push("something.else", {}, 1);
    prEvent("pr.opened", {}, 2);
    expect(intake()).toBe(4);
    expect(intakeFigures(db).skipped).toBe(2);
    expect(db.intakeCursor().cursor).toBe(4);
  });

  it("leaves the cursor where it was when a batch fails, and writes none of it", () => {
    prEvent("pr.opened", {}, 1);
    itemEvent({ checks: [check("ci", "fail", 2, "CI failed: lint")] }, 2);
    const throwing = () => {
      throw new Error("settings unreadable");
    };
    expect(() => runIntake(db, source, throwing)).toThrow("settings unreadable");
    expect(db.intakeCursor().cursor).toBe(0);
    expect(runs()).toHaveLength(0);
    // The next pass reads it all again, once.
    intake();
    expect(runs()).toHaveLength(1);
    expect(checks()).toHaveLength(1);
  });
});

describe("process records", () => {
  beforeEach(() => {
    // The record knows the pull request: the factory's run on it.
    prEvent("pr.opened", {}, 0);
    itemEvent({ checks: [] }, 0);
  });

  it("times an approval, with the command's class", () => {
    const approval = (status: string, command: string) => ({
      item: {
        id: "ap1",
        status,
        kind: "approval_request",
        requestId: "q1",
        action: "command",
        title: "Run it",
        command,
      },
    });
    push("agent.item.started", approval("in_progress", "cat <<EOF > x"), 1, "s1");
    push("agent.item.completed", approval("completed", "cat <<EOF > x"), 4, "s1");
    intake();
    expect(db.processes("p1")).toEqual([
      expect.objectContaining({
        cause: "approval_wait",
        commandClass: "compound",
        waitedMs: 3 * 60_000,
        prNumber: 4,
        factoryItemId: "i1",
      }),
    ]);
  });

  it("records a stop and resume, with the factory's reason", () => {
    itemEvent({ stop: { sessionId: "s1", reason: "Out of budget", by: "pm", at: at(1) } }, 1);
    sessionEvent({ id: "s1", status: "stopped" }, 1);
    sessionEvent({ id: "s1", status: "running" }, 11);
    intake();
    expect(db.processes("p1")).toEqual([
      expect.objectContaining({
        cause: "stopped_resumed",
        reason: "Out of budget",
        waitedMs: 10 * 60_000,
      }),
    ]);
  });

  it("records a runner restart until the next turn, and a conflict until mergeable", () => {
    sessionEvent({ id: "s1", status: "running" }, 1);
    push(
      "agent.turn.interrupted",
      { type: "turn.interrupted", threadId: "t", turnId: "u", reason: "runner_restart" },
      2,
      "s1",
    );
    push("agent.turn.started", { type: "turn.started" }, 5, "s1");
    prEvent("pr.updated", { mergeable: "conflicting" }, 6);
    prEvent("pr.updated", { mergeable: "mergeable" }, 9);
    intake();
    expect(db.processes("p1").map((p) => [p.cause, p.waitedMs])).toEqual([
      ["builder_restarted", 3 * 60_000],
      ["merge_conflict", 3 * 60_000],
    ]);
  });

  it("records a push after every check passed", () => {
    itemEvent({ checks: [check("ci", "pass", 2), check("review", "pass", 2)] }, 2);
    prEvent("pr.updated", { headSha: HEAD_B }, 7);
    intake();
    expect(db.processes("p1")).toEqual([
      expect.objectContaining({ cause: "push_after_ready", waitedMs: 7 * 60_000 }),
    ]);
  });

  it("is kept through a rebuild of the projections", () => {
    sessionEvent({ id: "s1", status: "stopped" }, 1);
    sessionEvent({ id: "s1", status: "running" }, 2);
    intake();
    const before = db.projectionRows();
    expect(before.process).toHaveLength(1);
    db.rebuild();
    expect(db.projectionRows()).toEqual(before);
  });
});

describe("pure pieces", () => {
  it("classes commands", () => {
    expect(commandClass("ls && rm x")).toBe("compound");
    expect(commandClass("echo $(whoami)")).toBe("compound");
    expect(commandClass("curl https://x")).toBe("network");
    expect(commandClass("gh pr view 1")).toBe("network");
    expect(commandClass("git push")).toBe("git");
    expect(commandClass("pnpm install")).toBe("package_manager");
    expect(commandClass("ls -la")).toBe("other");
    expect(commandClass(undefined)).toBeNull();
  });

  it("reads failed CI names and the stage table", () => {
    expect(failedCiNames("CI failed: lint, test and 2 more")).toEqual(["lint", "test"]);
    expect(failedCiNames("CI failed: see the PR")).toEqual([]);
    const base = { checks: [], stop: null, failureKind: null };
    expect(factoryRunEnd({ ...base, stage: "watching" }, false)?.state).toBe("passed");
    expect(factoryRunEnd({ ...base, stage: "escalated" }, false)?.state).toBe("needs_person");
    expect(factoryRunEnd({ ...base, stage: "failed", failureKind: "stuck" }, false)?.state).toBe(
      "needs_person",
    );
    expect(factoryRunEnd({ ...base, stage: "failed" }, false)?.state).toBe("failed");
    expect(factoryRunEnd({ ...base, stage: "verifying" }, true)?.state).toBe("abandoned");
    expect(factoryRunEnd({ ...base, stage: "verifying" }, false)).toBeNull();
    expect(parseIntakeState("not json").skipped).toBe(0);
  });
});
