import type { DashboardActionRequest, DashboardMergeAckId, GithubPr } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ServiceError } from "../src/services/errors";
import {
  createDashboardEnv,
  type DashboardEnv,
  inboxItem,
  pr,
  withFiles,
} from "./support/dashboard-env";

/**
 * The two tiers of the merge offer (`merge-rule.ts`): never offered and never merged from here,
 * or offered behind an acknowledgement of each reason, exactly the set the server computes now.
 */
let env: DashboardEnv;
beforeEach(() => {
  env = createDashboardEnv();
});
afterEach(() => env.close());

const headOf = (n: number) => `${n}`.padEnd(40, "a");
const itemOf = async (n: number) =>
  (await env.service.rollup()).items.find((i) => i.pr?.number === n);

async function code(req: DashboardActionRequest): Promise<string> {
  try {
    await env.service.act(req, false);
  } catch (error) {
    if (error instanceof ServiceError) return `${error.status} ${error.code}`;
    throw error;
  }
  return "merged";
}

/** A merge request as the confirm would send it, from what the page shows now. */
async function mergeReq(
  n: number,
  acknowledged?: DashboardMergeAckId[],
): Promise<DashboardActionRequest> {
  const item = await itemOf(n);
  return {
    itemId: item?.id ?? `pr:p1:${n}`,
    action: "merge",
    head: headOf(n),
    seen: item?.pr?.fingerprint,
    acknowledged: acknowledged ?? item?.mergeAcknowledgements?.map((a) => a.id),
  };
}

const checks = (failed: number, pending: number, skipped = 0): GithubPr["checks"] => ({
  state: failed ? "failure" : pending ? "pending" : "success",
  total: 1 + failed + pending + skipped,
  passed: 1,
  failed,
  pending,
  checks: [
    { name: "lint", status: "completed", conclusion: "success", url: null },
    ...Array.from({ length: failed }, (_, i) => ({
      name: `fail-${i}`,
      status: "completed",
      conclusion: "failure",
      url: null,
    })),
    ...Array.from({ length: pending }, (_, i) => ({
      name: `run-${i}`,
      status: "in_progress",
      conclusion: null,
      url: null,
    })),
  ],
});

describe("merge: never offered, never merged from here", () => {
  it("refuses each never-offered case through the action route, even when asked", async () => {
    env.prs.set("p1", [
      pr("p1", 1, { checks: checks(1, 0) }), // a failed check
      pr("p1", 2, { checks: checks(0, 1) }), // checks still running
      pr("p1", 3, {
        checks: {
          state: "success",
          total: 1,
          passed: 1,
          failed: 0,
          pending: 0,
          checks: [{ name: "test", status: "completed", conclusion: "skipped", url: null }],
        },
      }), // no real passing check
      pr("p1", 4, { mergeable: "conflicting" }),
      pr("p1", 5, { reviewDecision: "changes_requested" }),
      pr("p1", 6, { headBranch: "sync/2026-11-30" }),
      pr("p1", 7, { sessionId: "s-held" }),
      pr("p1", 8, { state: "draft" }),
    ]);
    // The draft is on the dashboard only when something names it.
    env.inbox.push(
      inboxItem("rv8", {
        kind: "pr_review",
        pr: { number: 8, url: "https://github.com/acme/p1/pull/8", state: "draft" },
      }),
    );
    env.sandboxes = {
      holds: [
        {
          sessionId: "s-held",
          projectId: "p1",
          repo: "acme/p1",
          reason: "refs_unreadable",
          check: "after",
          changes: [],
          moreChanges: 0,
          detail: null,
          stopped: [],
          raisedAt: env.now.toISOString(),
        },
      ],
      holdsUnreadable: false,
      mustStop: [],
      mustStopUnreadable: false,
      kept: [],
      spending: [],
      links: [],
    };
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) env.files.set(`p1:${n}`, []);
    await withFiles(env, "p1", 1);
    const expected: Record<number, string> = {
      1: "409 not_offered",
      2: "409 not_offered",
      3: "409 not_offered",
      4: "409 not_offered",
      5: "409 not_offered",
      6: "409 sync_no_merge",
      7: "409 not_offered",
      8: "409 not_offered",
    };
    for (const [n, want] of Object.entries(expected)) {
      const item = await itemOf(Number(n));
      expect(
        item?.actions.map((a) => a.kind),
        `#${n}`,
      ).not.toContain("merge");
      expect(await code(await mergeReq(Number(n), [])), `#${n}`).toBe(want);
    }
    expect(env.calls.filter((c) => c.name === "merge")).toEqual([]);
  });
});

describe("merge: offered with an acknowledgement", () => {
  beforeEach(async () => {
    env.viewer = null; // the author ("owner") isn't trusted
    env.prs.set("p1", [pr("p1", 12)]);
    await withFiles(env, "p1", 12, [".github/workflows/ci.yml", "src/auth/login.ts"]);
  });

  it("offers Merge… with each reason and its specifics, and merges once all are acknowledged", async () => {
    const item = await itemOf(12);
    expect(item?.actions[0]).toMatchObject({ kind: "merge", label: "Merge…", primary: true });
    // Protected and sensitive files are one tick, each file listed once with why.
    expect(item?.mergeAcknowledgements?.map((a) => a.id)).toEqual([
      "protected_files",
      "untrusted_author",
      "no_tests",
    ]);
    expect(item?.mergeAcknowledgements?.[0]?.files).toEqual([
      { path: ".github/workflows/ci.yml", why: ["protected", "CI and release"] },
      { path: "src/auth/login.ts", why: ["Auth, tokens, secrets"] },
    ]);
    expect(item?.mergeAcknowledgements?.[1]?.confirm).toBe("I trust owner for this change");
    // The scores stay capped exactly as before: only the button changed.
    expect(item?.assessment.confidence?.value).toBeLessThanOrEqual(25);
    expect(await code(await mergeReq(12))).toBe("merged");
    expect(env.calls.filter((c) => c.name === "merge")).toHaveLength(1);
    // Verification's record gets what the person vouched for, once, after the merge.
    expect(env.calls.filter((c) => c.name === "acknowledged")).toEqual([
      {
        name: "acknowledged",
        args: ["p1", 12, headOf(12), ["no_tests", "protected_files", "untrusted_author"]],
      },
    ]);
  });

  it("refuses a missing, partial or stale acknowledgement", async () => {
    const all = (await itemOf(12))?.mergeAcknowledgements?.map((a) => a.id) ?? [];
    const missing = await mergeReq(12);
    delete missing.acknowledged;
    expect(await code(missing)).toBe("409 acknowledge_required");
    expect(await code(await mergeReq(12, all.slice(1)))).toBe("409 acknowledge_required");
    expect(await code(await mergeReq(12, [...all, "large_change"]))).toBe(
      "409 acknowledge_required",
    );
    expect(await code(await mergeReq(12, [...all, all[0] as DashboardMergeAckId]))).toBe(
      "409 acknowledge_required",
    );
    expect(env.calls.filter((c) => c.name === "merge")).toEqual([]);
  });

  it("refuses when the set changed between the dialog and the click", async () => {
    // The dialog was made while the author wasn't trusted...
    const shown = await mergeReq(12);
    expect(shown.acknowledged).toContain("untrusted_author");
    // ...and the app's account (the author) is trusted by the click: one reason fewer. The
    // reasons are part of the fingerprint, so what was seen changed.
    env.viewer = "owner";
    expect(await code(shown)).toBe("409 state_changed");
    // The current fingerprint with the old ticks is still refused: they must be exactly the set.
    expect(await code(await mergeReq(12, shown.acknowledged))).toBe("409 acknowledge_required");
    // The other way round: trusted when the dialog was made, untrusted by the click.
    const trusted = await mergeReq(12);
    expect(trusted.acknowledged).not.toContain("untrusted_author");
    env.viewer = null;
    expect(await code(trusted)).toBe("409 state_changed");
    expect(await code(await mergeReq(12, trusted.acknowledged))).toBe("409 acknowledge_required");
    expect(env.calls.filter((c) => c.name === "merge")).toEqual([]);
  });

  it("keeps the plain confirm for a pull request with nothing to acknowledge", async () => {
    env.viewer = "owner";
    env.prs.set("p1", [pr("p1", 12), pr("p1", 13)]);
    await withFiles(env, "p1", 13, ["src/a.ts", "src/a.test.ts"]);
    const item = await itemOf(13);
    expect(item?.actions[0]).toMatchObject({ kind: "merge", label: "Merge" });
    expect(item?.mergeAcknowledgements).toBeUndefined();
    expect(await code(await mergeReq(13, []))).toBe("merged");
  });
});
