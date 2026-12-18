import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyInboxId } from "../src/harden/verification/closed-pr";
import {
  APPROVE,
  createVerificationEnv,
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
  const settings = env.service.settings.project("p1");
  env.service.settings.setProject("p1", {
    ...settings,
    ciChecks: { names: ["test", COMPARE], source: "person", confirmedAt: null },
  });
  env.state.workflows.set(SHA_A, [WORKFLOW]);
  env.state.workflows.set("main", [WORKFLOW]);
});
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

/** A run that ended needing a person: the head touches the filtered paths, the check never came. */
async function needsPerson(): Promise<void> {
  env.state.pr.files = ["src/a.ts", "src/a.test.ts", "packages/providers/src/policy/rules.ts"];
  await runPastGrace();
  expect(lastRun()?.state).toBe("needs_person");
}

describe("path-filtered CI checks", () => {
  it("passes a head the filter doesn't match without waiting for the check", async () => {
    await runPastGrace();
    expect(lastRun()?.state).toBe("passed");
    expect(ciCheck()?.state).toBe("pass");
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "success" });
    expect(env.state.inbox).toEqual([]);
  });

  it("still asks a person when the filter matches and the check never reported", async () => {
    await needsPerson();
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "ci_not_started" });
    expect(env.state.inbox.map((i) => i.id)).toEqual([ITEM]);
    expect(env.state.posted.at(-1)?.state).toBe("pending");
  });

  it("keeps the check required when the workflow files can't be read", async () => {
    env.state.workflows.clear();
    await runPastGrace();
    expect(lastRun()?.state).toBe("needs_person");
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "ci_not_started" });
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
