import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OutsideReview } from "../src/harden/verification/outside-review";
import type { OutsideAlert, OutsideComment, OutsideRead } from "../src/harden/verification/ports";
import {
  APPROVE,
  createVerificationEnv,
  failing,
  SHA_A,
  type VerificationEnv,
} from "./support/verification-env";
import { T0, vStarted } from "./support/verification-fixtures";

/**
 * Follow-ups from the review of #158 (#157's fix): severity reads kept per project and pull
 * request, a round's hold on a finding ending once it is listed for a person or opened again, a
 * pass that finds a newer run on its pull request, and a listing still owed when it closes.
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
const outside = (projectId = "p1") =>
  env.service.db.findings({ projectId }).filter((f) => f.source === "outside_review");
const start = async () => {
  await env.service.consider("p1", 7);
  await env.settle();
};
const flushUntil = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((r) => setImmediate(r));
};
const toldOf = (needle: string) => env.state.pm.filter((m) => m.text.includes(needle));
const ALERT = "CodeQL: src/a.ts:10";

/** Run 1 fails on SHA_A with a round carrying the high alert; then a run asked for on the same
 * head needs a person at stage 0 (a protected path) and lists the carried alert. */
async function carriedThenListed() {
  env.state.checks.set(SHA_A, failing());
  env.state.outside.alerts = [alert()];
  await start();
  await env.service.submitReview(env.reviewer(), APPROVE);
  env.minutes(11);
  await env.settle();
  expect(runs()[0]?.state).toBe("failed");
  const [round] = env.service.db.records({ kinds: ["fix.started"] });
  expect(round?.payload).toMatchObject({ findings: [outside()[0]?.id] });
  env.state.project = {
    ...env.state.project,
    factoryLimits: { ...env.state.project.factoryLimits, protectedPaths: ["src/**"] },
  };
  await env.service.request("p1", 7, "pm-1");
  await env.settle();
  expect(runs().at(-1)).toMatchObject({ state: "needs_person", headSha: SHA_A });
  expect(outside()).toMatchObject([{ state: "listed_for_person" }]);
}

describe("1. severity reads of one alert seen by two projects", () => {
  it("keeps each project's rise apart, and each alert's in one sync", async () => {
    const review = new OutsideReview(env.ports, env.service.db);
    const runIn = (projectId: string) =>
      vStarted({ id: `run-${projectId}`, projectId, prNumber: 7, headSha: SHA_A });
    for (const projectId of ["p1", "p2"]) {
      env.service.db.append({ projectId, at: T0, kind: "run.started", payload: runIn(projectId) });
    }
    const second = alert({ url: "u:2", startLine: 30, endLine: 30, severity: "medium" });
    env.state.outside = reads({ alerts: [alert({ severity: "medium" }), second] });
    await review.sync(runIn("p1"), ["CodeQL"], true);
    await review.sync(runIn("p2"), ["CodeQL"], true);
    expect(outside("p1").map((f) => f.state)).toEqual(["listed_for_person", "listed_for_person"]);
    expect(outside("p2").map((f) => f.state)).toEqual(["listed_for_person", "listed_for_person"]);
    // The first alert rises, the second stays medium, in the same read for both projects.
    env.state.outside = reads({ alerts: [alert(), second] });
    await review.sync(runIn("p1"), ["CodeQL"], true);
    await review.sync(runIn("p2"), ["CodeQL"], true);
    for (const projectId of ["p1", "p2"]) {
      const byUrl = new Map(outside(projectId).map((f) => [f.url, f.state]));
      expect(byUrl.get(alert().url)).toBe("open");
      expect(byUrl.get("u:2")).toBe("listed_for_person");
    }
  });
});

describe("2. a carried alert listed by a run that needs a person", () => {
  it("is reported on a later pass after the pull request closed, though a round carried it", async () => {
    env.state.noPm = true;
    await carriedThenListed();
    expect(toldOf(ALERT)).toEqual([]);
    expect(outside()[0]?.reportedAt).toBeNull();
    env.state.pr = { ...env.state.pr, state: "merged" };
    env.state.noPm = false;
    await env.settle();
    expect(toldOf(ALERT)).toHaveLength(1);
    expect(toldOf(ALERT)[0]?.sessionId).toBe("pm-1");
  });
});

describe("3. a carried alert listed, then lowered and raised again on its head", () => {
  it("is taken up again and reported, not held by the old round", async () => {
    await carriedThenListed();
    expect(toldOf(ALERT)).toHaveLength(1);
    env.state.outside.alerts = [alert({ severity: "medium" })];
    await env.settle();
    env.state.outside.alerts = [alert()];
    await env.settle();
    // The head's last run needs a person, so no alert run can take it: listed and told again.
    expect(toldOf(ALERT)).toHaveLength(2);
    expect(outside()).toMatchObject([{ state: "listed_for_person" }]);
  });
});

describe("4. a pass that finds a newer run on its pull request after GitHub answers", () => {
  it("records and reports nothing: the newer run's report names what it found", async () => {
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs()[0]?.state).toBe("passed");
    env.state.outside.comments = [comment()];
    let release = () => {};
    env.state.outsideHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reads0 = env.state.outsideReads;
    const tick = env.service.tick();
    await flushUntil(() => env.state.outsideReads > reads0);
    await env.service.request("p1", 7, "pm-1");
    expect(runs()).toHaveLength(2);
    env.state.outsideHold = null;
    release();
    await tick;
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs()[1]?.state).toBe("passed");
    const told = toldOf(`${TOOL}: src/a.ts:3`);
    expect(told).toHaveLength(1);
    expect(told[0]?.sessionId).toBe("pm-1");
  });
});

describe("5. a listing a refused write deferred, when the pull request closes", () => {
  it("is listed and reported by a later pass", async () => {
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
    expect(outside()).toMatchObject([{ state: "open" }]);
    env.state.pr = { ...env.state.pr, state: "merged" };
    db.append = append;
    env.service.setMode("p1", true);
    await env.settle();
    expect(outside()).toMatchObject([{ state: "listed_for_person" }]);
    expect(toldOf(`${TOOL}: src/a.ts:3`)).toHaveLength(1);
  });
});
