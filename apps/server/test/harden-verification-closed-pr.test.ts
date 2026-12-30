import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VERIFICATION_STATUS_CONTEXT } from "../src/harden/verification/ci";
import { SWITCHED_OFF_TEXT, verifyInboxId } from "../src/harden/verification/closed-pr";
import { pageOf } from "../src/harden/verification/page-actions";
import {
  APPROVE,
  createVerificationEnv,
  failing,
  SHA_A,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Issue #227 through the service: a listed check whose workflow's path filter this pull request
 * doesn't match isn't waited for, one it matches still is, and a merged or closed pull request's
 * "needs you" item is resolved and its pending status finished.
 */

const COMPARE = "No looser classifier verdicts";
const WORKFLOW = {
  path: ".github/workflows/harden-classifier-compare.yml",
  text: `on:
  pull_request:
    paths:
      - "packages/providers/src/policy/**"
jobs:
  compare:
    name: ${COMPARE}
    runs-on: ubuntu-latest
    steps: [{ run: echo }]
`,
};
const ITEM = verifyInboxId("p1", 7);

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
  env.service.setMode("p1", true);
  setUp();
});
function setUp() {
  const settings = env.service.settings.project("p1");
  env.service.settings.setProject("p1", {
    ...settings,
    ciChecks: { names: ["test", COMPARE], source: "person", confirmedAt: null },
  });
  env.state.workflows.set(SHA_A, [WORKFLOW]);
  env.state.workflows.set("main", [WORKFLOW]);
}
afterEach(() => env.close());

const lastRun = () => env.service.db.runs({ projectId: "p1", prNumber: 7 }).at(-1);
const ciCheck = () =>
  env.service.db
    .checks({ runId: lastRun()?.id ?? "" })
    .filter((c) => c.check === "ci")
    .at(-1);

/** A run on the head, past the CI start grace, with its review approved. */
async function runPastGrace(): Promise<void> {
  await env.service.consider("p1", 7);
  await env.settle();
  env.minutes(6);
  await env.service.submitReview(env.reviewer(), APPROVE);
  await env.settle(2);
}

/** A run that ended needing a person: CI failed and no fix round is left. */
async function needsPerson(): Promise<void> {
  env.state.tuning = { ...env.state.tuning, maxFixAttempts: 0 };
  env.state.checks.set(SHA_A, failing());
  await runPastGrace();
  expect(lastRun()?.state).toBe("needs_person");
}

/** A run CI never reported on: the head touches the filtered paths, the check never came. */
async function withoutCi(): Promise<void> {
  env.state.pr.files = ["src/a.ts", "src/a.test.ts", "packages/providers/src/policy/rules.ts"];
  await runPastGrace();
  expect(lastRun()?.state).toBe("not_verified");
}

/** As where nobody ever chose: on by default. */
const nobodyChose = () => {
  env.close();
  env = createVerificationEnv({ untouched: true });
  setUp();
};

describe("path-filtered CI checks", () => {
  it("passes a head the filter doesn't match without waiting for the check", async () => {
    await runPastGrace();
    expect(lastRun()?.state).toBe("passed");
    expect(ciCheck()?.state).toBe("pass");
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "success" });
    expect(env.state.inbox).toEqual([]);
  });

  it("isn't verified when the filter matches and the check never reported", async () => {
    await withoutCi();
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "ci_not_started" });
  });

  it("keeps the check required when the workflow files can't be read", async () => {
    env.state.workflows.clear();
    await runPastGrace();
    expect(lastRun()?.state).toBe("not_verified");
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "ci_not_started" });
  });

  it("reads only the base branch's files for a pull request from outside", async () => {
    env.state.linked = false;
    env.state.sandbox = "docker";
    env.state.own = false;
    env.state.workflows.delete(SHA_A);
    const run = async () => {
      await env.service.request("p1", 7, null);
      await env.settle();
      env.minutes(6);
      await env.settle(2);
      return ciCheck()?.state;
    };
    expect(await run()).toBe("pass");
    // One that changes workflow files may change what runs, so nothing is left out.
    env.close();
    env = createVerificationEnv();
    setUp();
    env.state.linked = false;
    env.state.sandbox = "docker";
    env.state.pr.files = ["src/a.ts", ".github/workflows/new.yml"];
    expect(await run()).not.toBe("pass");
  });
});

describe("a pull request nothing could judge", () => {
  const open = () =>
    pageOf(env.service.pageCtx(), 30).projects.find((p) => p.projectId === "p1")?.open;

  it("asks nobody where verification is only on by default, and says why", async () => {
    nobodyChose();
    await withoutCi();
    expect(env.state.posted.at(-1)).toMatchObject({
      sha: SHA_A,
      state: "error",
      description: expect.stringMatching(/^Not verified: ci: Listed CI checks didn't report/),
    });
    expect(env.state.inbox).toEqual([]);
    expect(env.state.pm).toEqual([]);
    expect(open()).toMatchObject([
      { prNumber: 7, state: "not_verified", why: expect.stringContaining(COMPARE) },
    ]);
  });

  it("tells the PM first where a person switched it on", async () => {
    await withoutCi();
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.pm[0]?.text).toContain(COMPARE);
    expect(env.state.inbox).toEqual([]);
    expect(env.state.posted.at(-1)?.state).toBe("error");
  });

  it("asks that person only when there is no PM to tell, and stops asking once it is over", async () => {
    env.state.noPm = true;
    await withoutCi();
    expect(env.state.inbox).toMatchObject([{ id: ITEM, title: "#7 couldn't be verified" }]);
    env.state.pr.state = "merged";
    env.restart();
    await env.settle();
    expect(env.state.closedInbox).toEqual([{ id: ITEM, note: "The pull request was merged" }]);
  });

  it("sends a CI check that failed to a fix round, though another one never reported", async () => {
    nobodyChose();
    env.state.checks.set(SHA_A, failing());
    env.state.pr.files = ["src/a.ts", "src/a.test.ts", "packages/providers/src/policy/rules.ts"];
    await runPastGrace();
    expect(lastRun()?.state).toBe("failed");
    expect(ciCheck()).toMatchObject({ state: "fail", escalate: false, cause: "test_failure" });
    expect(env.state.messages).toHaveLength(1);
    expect(env.state.messages[0]?.text).toContain("CI failed: test.");
    expect(env.state.messages[0]?.text).toContain(COMPARE);
    expect(env.state.posted.at(-1)?.state).toBe("failure");
  });

  it("says a CI check failed to whoever asked for the run", async () => {
    env.state.checks.set(SHA_A, failing());
    env.state.pr.files = ["src/a.ts", "src/a.test.ts", "packages/providers/src/policy/rules.ts"];
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    env.minutes(6);
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle(2);
    expect(lastRun()?.state).toBe("failed");
    expect(env.state.pm[0]?.text).toContain("CI failed: test.");
    expect(env.state.pm[0]?.text).not.toContain("Nothing was found wrong");
  });

  it("posts no commit status where the project has no CI at all", async () => {
    env.close();
    env = createVerificationEnv({ untouched: true });
    env.ports.github.mergedHeads = async () => [];
    env.state.checks.set(SHA_A, { runs: [], statuses: [] });
    await runPastGrace();
    expect(lastRun()?.state).toBe("not_verified");
    expect(env.state.posted).toEqual([]);
    env.state.pr.state = "merged";
    await env.settle();
    expect(env.state.posted).toEqual([]);
  });

  it("posts none there either when the app restarted during the run", async () => {
    env.close();
    env = createVerificationEnv({ untouched: true });
    env.ports.github.mergedHeads = async () => [];
    env.state.checks.set(SHA_A, { runs: [], statuses: [] });
    await env.service.consider("p1", 7);
    await env.settle();
    env.restart();
    await env.service.resume();
    await env.settle();
    env.minutes(6);
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle(2);
    expect(env.service.db.runs().map((r) => r.state)).toEqual(["not_verified"]);
    expect(env.state.posted).toEqual([]);
  });

  it("posts one as soon as something reports on its head", async () => {
    env.close();
    env = createVerificationEnv({ untouched: true });
    env.ports.github.mergedHeads = async () => [];
    await runPastGrace();
    expect(env.state.posted.map((p) => p.state)).toEqual(["pending", "error"]);
  });

  it("still fixes a failure that was found beside it", async () => {
    nobodyChose();
    env.state.auditResult = { ok: false, detail: "Audit failed: left-pad" };
    env.state.tuning = { ...env.state.tuning, auditCommand: "pnpm audit" };
    env.state.pr.files = ["src/a.ts", "src/a.test.ts", "packages/providers/src/policy/rules.ts"];
    await runPastGrace();
    expect(lastRun()?.state).toBe("failed");
    expect(env.state.messages[0]?.text).toContain("security");
    expect(env.state.messages[0]?.text).not.toContain(COMPARE);
  });
});

describe("switching verification off", () => {
  const off = { sha: SHA_A, state: "error", description: SWITCHED_OFF_TEXT };

  it("finishes the status it left pending and takes back what it asked", async () => {
    await needsPerson();
    expect(env.state.posted.at(-1)?.state).toBe("pending");
    env.service.setMode("p1", false);
    await env.settle();
    expect(env.state.posted.at(-1)).toEqual(off);
    expect(env.state.closedInbox).toEqual([{ id: ITEM, note: "Verification was switched off" }]);
  });

  it("leaves nothing pending of a run that was still going", async () => {
    env.state.tuning = { ...env.state.tuning, maxFixAttempts: 0 };
    await env.service.consider("p1", 7);
    await env.settle();
    env.service.setMode("p1", false);
    env.state.failRead = true;
    await env.settle(3);
    expect(lastRun()?.state).toBe("error");
    expect(env.state.posted.at(-1)).toEqual(off);
    expect(env.state.inbox).toEqual([]);
  });

  it("leaves a verified head's status as it is", async () => {
    await runPastGrace();
    env.service.setMode("p1", false);
    await env.settle();
    expect(env.state.posted.at(-1)?.state).toBe("success");
  });

  it("finishes at the next start what GitHub couldn't be told, once", async () => {
    await needsPerson();
    env.state.failStatus = true;
    env.service.setMode("p1", false);
    await env.settle();
    expect(env.state.posted.at(-1)?.state).toBe("pending");
    env.state.failStatus = false;
    const status = (state: string) => ({
      ...failing(),
      statuses: [{ context: VERIFICATION_STATUS_CONTEXT, state }],
    });
    env.state.checks.set(SHA_A, status("pending"));
    env.restart();
    await env.settle();
    expect(env.state.posted.at(-1)).toEqual(off);
    const posts = env.state.posted.length;
    env.state.checks.set(SHA_A, status("error"));
    env.restart();
    await env.settle(2);
    expect(env.state.posted).toHaveLength(posts);
  });
});

describe("a merged or closed pull request", () => {
  it("resolves its item and finishes its status on a merge after a person was needed", async () => {
    await needsPerson();
    env.state.pr.state = "merged";
    env.service.onEvent("pr.merged", { projectId: "p1", number: 7 });
    await env.settle();
    expect(env.state.closedInbox).toEqual([{ id: ITEM, note: "The pull request was merged" }]);
    expect(env.state.posted.at(-1)).toMatchObject({
      sha: SHA_A,
      state: "error",
      description: expect.stringMatching(/^Not verified: merged/),
    });
  });

  it("resolves its item and finishes its status when it is closed", async () => {
    await needsPerson();
    env.state.pr.state = "closed";
    env.service.onEvent("pr.closed", { projectId: "p1", number: 7 });
    await env.settle();
    expect(env.state.closedInbox).toEqual([{ id: ITEM, note: "The pull request was closed" }]);
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "error" });
  });

  it("finishes the status of a run closed while it was still going", async () => {
    await env.service.consider("p1", 7);
    await env.settle();
    env.state.pr.state = "closed";
    env.service.onEvent("pr.closed", { projectId: "p1", number: 7 });
    await env.settle();
    expect(lastRun()?.state).toBe("abandoned");
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "error" });
  });

  it("leaves a verified head's status as it is", async () => {
    await runPastGrace();
    env.state.pr.state = "merged";
    env.service.onEvent("pr.merged", { projectId: "p1", number: 7 });
    await env.settle();
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "success" });
  });

  it("settles items left open before an upgrade once, at the next start", async () => {
    await needsPerson();
    // Merged while the app was stopped (or before this version): no event reached it.
    env.state.pr.state = "merged";
    env.restart();
    await env.settle();
    expect(env.state.closedInbox).toEqual([{ id: ITEM, note: "The pull request was merged" }]);
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "error" });
    const posts = env.state.posted.length;
    await env.settle(2);
    expect(env.state.posted).toHaveLength(posts);
  });

  it("leaves an open pull request's item open at the start", async () => {
    await needsPerson();
    env.restart();
    await env.settle();
    expect(env.state.closedInbox).toEqual([]);
  });
});
