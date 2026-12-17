import type { VerificationFinding } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeFinding } from "../src/harden/verification/outside-review";
import type { OutsideAlert, OutsideComment, OutsideRead } from "../src/harden/verification/ports";
import {
  APPROVE,
  createVerificationEnv,
  failing,
  passing,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Verification outside-alert follow-ups from the review of #156 (#157): a severity that drops
 * and rises again, a scanning failure after the last tool was unconfirmed, a report a refused
 * listing write must not stop, the tools read live in the pre-admission refresh, a lowered high
 * alert, live alerts from an older head in a failed run's report, an alert reopened after a
 * round carried it, and a report owed on a pull request that left the open list.
 */

const TOOL = "review-bot[bot]";
const comment = (over: Partial<OutsideComment> = {}): OutsideComment => ({
  author: TOOL,
  path: "src/a.ts",
  startLine: 3,
  line: 4,
  commit: SHA_A,
  url: "https://github.com/acme/p1/pull/7#discussion_r1",
  text: "a finding",
  resolved: false,
  ...over,
});
const alert = (over: Partial<OutsideAlert> = {}): OutsideAlert => ({
  tool: "CodeQL",
  ruleId: "js/sql-injection",
  tags: ["security"],
  severity: "high",
  state: "open",
  dismissedReason: null,
  path: "src/a.ts",
  startLine: 10,
  endLine: 10,
  commit: SHA_A,
  url: "https://github.com/acme/p1/security/code-scanning/1",
  text: "Query built from user input",
  ...over,
});
const reads = (over: Partial<OutsideRead>): OutsideRead => ({
  comments: [],
  alerts: [],
  unread: [],
  ...over,
});

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
  env.service.setMode("p1", true);
  env.service.setOutsideReviewers("p1", [TOOL, "CodeQL"]);
});
afterEach(() => env.close());

const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
const outside = () =>
  env.service.db.findings({ projectId: "p1" }).filter((f) => f.source === "outside_review");
const start = async () => {
  await env.service.consider("p1", 7);
  await env.settle();
};
const passed = async () => {
  await start();
  await env.service.submitReview(env.reviewer(), APPROVE);
  await env.settle();
  expect(runs().at(-1)?.state).toBe("passed");
};
const flushUntil = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setImmediate(r));
};
const now = () => new Date("2026-12-01T10:30:00.000Z");
const toldOf = (needle: string) => env.state.pm.filter((m) => m.text.includes(needle));

describe("1. an alert whose severity rises again", () => {
  it("starts the alert run when a listed alert first read high drops and then rises again", async () => {
    await passed();
    // First read high, then read medium by the refresh before admission: no run, and listed.
    env.state.outsideNext = [reads({ alerts: [alert()] })];
    env.state.outside = reads({ alerts: [alert({ severity: "medium" })] });
    await env.settle();
    expect(runs()).toHaveLength(1);
    const [found] = outside();
    changeFinding(env.service.db, now, found as VerificationFinding, {
      state: "listed_for_person",
      reportedAt: now().toISOString(),
    });
    // Raised to high again: a new escalation, which calls for its run.
    env.state.outside = reads({ alerts: [alert()] });
    await env.settle();
    expect(runs()).toHaveLength(2);
    expect(runs()[1]).toMatchObject({ trigger: "alert", headSha: SHA_A });
    // The record keeps the severity first read.
    expect(outside()[0]?.severity).toBe("high");
  });

  it("reopens and reports a raised alert once per rise, not on every pass while it stays high", async () => {
    await passed();
    env.state.outside.alerts = [alert({ severity: "medium" })];
    await env.settle();
    expect(toldOf("CodeQL: src/a.ts:10")).toHaveLength(1);
    // Raised to critical; the pull request merged meanwhile, so no run can take it: listed again.
    env.state.detailsState = "merged";
    env.state.outside.alerts = [alert({ severity: "critical" })];
    await env.settle();
    expect(runs()).toHaveLength(1);
    expect(toldOf("CodeQL: src/a.ts:10")).toHaveLength(2);
    await env.settle(3);
    expect(toldOf("CodeQL: src/a.ts:10")).toHaveLength(2);
    expect(outside()).toMatchObject([{ state: "listed_for_person", severity: "medium" }]);
  });
});

describe("2. a scanning failure after the last tool was unconfirmed", () => {
  it("is skipped, as when no tool was confirmed at the start", async () => {
    const logs: string[] = [];
    env.ports.log = (line) => {
      logs.push(line);
    };
    await start();
    env.state.outside = reads({ unread: [{ source: "code_scanning", error: "GitHub is down" }] });
    let release = () => {};
    env.state.outsideHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reads0 = env.state.outsideReads;
    // The verdict's own step reads the tools; the last one is unconfirmed while GitHub answers.
    await env.service.submitReview(env.reviewer(), APPROVE);
    await flushUntil(() => env.state.outsideReads > reads0);
    expect(env.state.outsideReads).toBe(reads0 + 1);
    env.service.setOutsideReviewers("p1", []);
    env.state.outsideHold = null;
    release();
    await flushUntil(() => runs()[0]?.state !== "running");
    expect(logs.filter((l) => l.includes("code scanning alerts couldn't be read"))).toEqual([]);
    expect(runs()[0]).toMatchObject({ state: "passed" });
  });
});

describe("3. a run's report when listing a finding is refused", () => {
  it("still sends the requested report, and a later pass lists the finding", async () => {
    env.service.setMode("p1", false);
    env.state.checks.set(SHA_A, failing());
    env.state.outside.comments = [comment()];
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    const db = env.service.db;
    const append = db.append.bind(db);
    db.append = ((r: Parameters<typeof db.append>[0]) => {
      if (r.kind === "finding.changed" && r.payload.state === "listed_for_person") {
        throw new Error("disk full");
      }
      return append(r);
    }) as typeof db.append;
    env.minutes(11);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("failed");
    expect(env.state.pm.filter((m) => m.sessionId === "pm-1")).toHaveLength(1);
    expect(outside()).toMatchObject([{ state: "open" }]);
    // The write works again: the late pass lists the finding the run's end couldn't, and tells.
    db.append = append;
    env.service.setMode("p1", true);
    await env.settle();
    expect(outside()).toMatchObject([{ state: "listed_for_person" }]);
    expect(toldOf(`${TOOL}: src/a.ts:3`)).toHaveLength(1);
  });
});

describe("4. the pre-admission refresh", () => {
  it("records nothing of a tool a person unconfirmed while GitHub answered it", async () => {
    await passed();
    env.state.outside = reads({
      alerts: [alert(), alert({ severity: "medium", url: "u:9", startLine: 30, endLine: 30 })],
    });
    env.state.outsideNext = [reads({ alerts: [alert()] })];
    let releaseFirst = () => {};
    env.state.outsideHold = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const reads0 = env.state.outsideReads;
    const tick = env.service.tick();
    await flushUntil(() => env.state.outsideReads > reads0);
    // The pass's own read answers; the refresh's read is held.
    let releaseRefresh = () => {};
    env.state.outsideHold = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    releaseFirst();
    await flushUntil(() => env.state.outsideReads > reads0 + 1);
    expect(env.state.outsideReads).toBe(reads0 + 2);
    env.service.setOutsideReviewers("p1", [TOOL]);
    env.state.outsideHold = null;
    releaseRefresh();
    await tick;
    expect(outside().map((f) => f.url)).toEqual([alert().url]);
    expect(runs()).toHaveLength(1);
  });
});

describe("5. a high alert GitHub lowered before its run started", () => {
  it("is listed for a person and reported", async () => {
    await passed();
    env.state.outsideNext = [reads({ alerts: [alert()] })];
    env.state.outside = reads({ alerts: [alert({ severity: "medium" })] });
    await env.settle(2);
    expect(runs()).toHaveLength(1);
    expect(outside()).toMatchObject([{ state: "listed_for_person", severity: "high" }]);
    expect(toldOf("CodeQL: src/a.ts:10")).toHaveLength(1);
  });
});

describe("6. a failed run's report", () => {
  it("names the live alerts from an older head that failed its security check", async () => {
    env.service.setMode("p1", false);
    env.state.pr.headSha = SHA_B;
    env.state.outside.alerts = [alert({ commit: SHA_A })];
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ state: "failed", headSha: SHA_B });
    const report = env.state.pm.filter((m) => m.sessionId === "pm-1");
    expect(report).toHaveLength(1);
    expect(report[0]?.text).toContain("CodeQL: src/a.ts:10");
    expect(outside()[0]?.reportedAt).not.toBeNull();
  });
});

describe("7. an alert GitHub reopened after a round carried it", () => {
  it("starts its alert run: the reopened alert isn't the one the round carried", async () => {
    env.state.checks.set(SHA_A, failing());
    env.state.outside.alerts = [alert()];
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle();
    expect(runs()[0]?.state).toBe("failed");
    expect(env.service.db.records({ kinds: ["fix.started"] })).toHaveLength(1);
    // Fixed, CI green, and a run asked for on the same head passes.
    env.state.outside.alerts = [alert({ state: "fixed" })];
    env.state.checks.set(SHA_A, passing());
    await env.settle();
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs()).toHaveLength(2);
    expect(runs()[1]?.state).toBe("passed");
    // GitHub reopens it on the passed head.
    env.state.outside.alerts = [alert()];
    await env.settle();
    expect(runs()).toHaveLength(3);
    expect(runs()[2]).toMatchObject({ trigger: "alert", headSha: SHA_A });
  });
});

describe("8. a report owed on a pull request that left the open list", () => {
  it("is sent once a PM can be told", async () => {
    await passed();
    env.state.noPm = true;
    env.state.detailsState = "merged";
    env.state.outside.alerts = [alert()];
    await env.settle();
    expect(outside()).toMatchObject([{ state: "listed_for_person", reportedAt: null }]);
    env.state.pr = { ...env.state.pr, state: "merged" };
    env.state.noPm = false;
    await env.settle();
    expect(toldOf("CodeQL: src/a.ts:10")).toHaveLength(1);
    expect(outside()[0]?.reportedAt).not.toBeNull();
  });
});
