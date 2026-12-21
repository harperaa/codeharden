import type { Octokit } from "@octokit/rest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readOutside } from "../src/harden/verification/outside-read";
import type { OutsideAlert, OutsideComment } from "../src/harden/verification/ports";
import {
  APPROVE,
  createVerificationEnv,
  failing,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Verification phase 2b follow-ups (#153): a late report never names an alert a dispatched fix
 * round carried; GitHub's comparison is read once per commit pair; a requested run that fails
 * without a round reports its outside findings; code scanning alerts are read even when the
 * review threads can't be.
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

describe("a late report after a fix round", () => {
  it("never names a high alert the dispatched round carried", async () => {
    env.state.checks.set(SHA_A, failing());
    env.state.outside.alerts = [alert()];
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("failed");
    const [round] = env.service.db.records({ kinds: ["fix.started"] });
    expect(round?.payload).toMatchObject({ findings: [outside()[0]?.id] });
    await env.settle(2);
    const late = env.state.pm.filter((m) => /after the run ended/.test(m.text));
    expect(late).toEqual([]);
    expect(outside()).toMatchObject([{ state: "open", reportedAt: null }]);
  });
});

describe("comparing a later head", () => {
  it("asks GitHub once per commit pair, whatever the number of findings", async () => {
    env.state.outside.comments = [
      comment(),
      comment({ startLine: 20, line: 21, url: "u:2" }),
      comment({ path: "src/b.ts", url: "u:3" }),
    ];
    await start();
    expect(outside()).toHaveLength(3);
    env.state.patches.set(`${SHA_A}...${SHA_B}:src/a.ts`, "@@ -3,2 +3,2 @@\n-a\n-b\n+c\n+d");
    env.state.patches.set(`${SHA_A}...${SHA_B}:src/b.ts`, "@@ -40,1 +40,1 @@\n-a\n+b");
    const compares = env.state.compares;
    env.state.pr.headSha = SHA_B;
    await start();
    expect(env.state.compares - compares).toBe(1);
    // Each finding is judged on its own path and lines.
    const byUrl = new Map(outside().map((f) => [f.url, f.state]));
    expect(byUrl.get(comment().url)).toBe("possibly_addressed");
    expect(byUrl.get("u:2")).toBe("open");
    expect(byUrl.get("u:3")).toBe("open");
  });
});

describe("a requested run that fails without a fix round", () => {
  it("names the outside findings in the PM's report", async () => {
    env.service.setMode("p1", false);
    env.service.setOutsideReviewers("p1", [TOOL]);
    env.state.checks.set(SHA_A, failing());
    env.state.outside.comments = [comment()];
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("failed");
    expect(env.service.db.records({ kinds: ["fix.started"] })).toEqual([]);
    const report = env.state.pm.filter((m) => m.sessionId === "pm-1");
    expect(report).toHaveLength(1);
    expect(report[0]?.text).toContain(`${TOOL}: src/a.ts:3`);
    expect(outside()[0]?.reportedAt).not.toBeNull();
  });
});

describe("reading code scanning alerts", () => {
  it("reads the alerts even when the review threads can't be read", async () => {
    let alertReads = 0;
    const octokit = {
      graphql: async () => {
        throw new Error("GraphQL is down");
      },
      paginate: async () => {
        alertReads += 1;
        return [];
      },
      rest: { codeScanning: { listAlertsForRepo: {} } },
    } as unknown as Octokit;
    const run = <T>(fn: (k: Octokit) => Promise<T>) => fn(octokit);
    const read = await readOutside(run, { owner: "acme", repo: "p1" }, 7).catch(
      (error: unknown) => error,
    );
    expect(alertReads).toBe(1);
    expect(read).not.toBeInstanceOf(Error);
    expect(read).toMatchObject({
      comments: [],
      alerts: [],
      unread: [{ source: "review_threads", error: "GraphQL is down" }],
    });
  });

  it("starts the alert run after a pass while the review threads keep failing", async () => {
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs()[0]?.state).toBe("passed");
    env.state.outside = {
      comments: [],
      alerts: [alert()],
      unread: [{ source: "review_threads", error: "more than 2000 review threads on #7" }],
    };
    await env.settle();
    expect(runs()).toHaveLength(2);
    expect(runs()[1]).toMatchObject({ trigger: "alert", headSha: SHA_A, state: "running" });
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "pending" });
  });

  it("names the review threads in the run's record when a run is judged without them", async () => {
    env.state.outside.unread = [{ source: "review_threads", error: "GraphQL is down" }];
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ state: "passed", outsideUnread: ["review_threads"] });
  });

  it("never passes a run whose alerts can't be read, and names code scanning in its record", async () => {
    env.state.outside.unread = [{ source: "code_scanning", error: "Resource not accessible" }];
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle(3);
    // Three failed steps end it `error` (the mode may then try the head again).
    expect(runs()[0]).toMatchObject({ state: "error", outsideUnread: ["code_scanning"] });
    expect(env.state.posted.map((p) => p.state)).not.toContain("success");
  });
});

describe("a round recorded as not_sent", () => {
  it("carries nothing: its alert is still reported when the run then fails without a round", async () => {
    env.state.checks.set(SHA_A, failing());
    env.state.outside.alerts = [alert()];
    env.state.failMessage = true;
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle();
    const finished = env.service.db.records({ kinds: ["fix.finished"] });
    expect(finished.map((r) => r.payload)).toMatchObject([{ outcome: "not_sent" }]);
    expect(runs().at(-1)?.state).toBe("running");
    // The mode is switched off: the run now fails without a round of its own.
    env.service.setMode("p1", false);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("failed");
    const told = env.state.pm.filter((m) => m.text.includes("CodeQL: src/a.ts:10"));
    expect(told).toHaveLength(1);
    expect(outside()).toMatchObject([{ state: "listed_for_person" }]);
    expect(outside()[0]?.reportedAt).not.toBeNull();
  });
});
