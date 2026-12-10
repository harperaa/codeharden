import type { VerificationFinding } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeFinding, claimReport, endReport } from "../src/harden/verification/outside-review";
import type { OutsideAlert, OutsideComment, OutsideRead } from "../src/harden/verification/ports";
import { runPreflight } from "../src/harden/verification/preflight";
import type { VerificationRecordDb } from "../src/harden/verification/record-db";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Verification phase 2b follow-ups from the review of #149 (#153, items 5–13): admission on a
 * pull request that closed meanwhile, preflight during a reset, a comparison that never holds a
 * run, the confirmed tools read after GitHub answers, alerts read again before a pass is
 * superseded, a comparison a report claim blocked, report claims that fail part way, and a
 * severity GitHub raised.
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

/** The record, with `append` refused for the finding `bad` names (a write that fails). */
function refusing(db: VerificationRecordDb, bad: () => string | null): VerificationRecordDb {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "append") {
        return (r: { payload: { id?: string } }) => {
          if (r.payload.id && r.payload.id === bad()) throw new Error("disk full");
          return (target.append as (x: unknown) => unknown)(r);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("5. an alert run's admission on a pull request that closed meanwhile", () => {
  it("starts nothing when GitHub's details say it merged, and lists the alert for a person", async () => {
    await passed();
    env.state.detailsState = "merged";
    env.state.outside.alerts = [alert()];
    await env.settle();
    expect(runs()).toHaveLength(1);
    expect(runs()[0]?.state).toBe("passed");
    expect(outside()).toMatchObject([{ state: "listed_for_person" }]);
  });

  it("reads the pull request again in the final guard, before superseding the pass", async () => {
    await passed();
    env.state.mergeOnDetails = true;
    env.state.outside.alerts = [alert()];
    await env.settle();
    expect(runs()).toHaveLength(1);
    expect(runs()[0]?.state).toBe("passed");
    expect(env.state.posted.at(-1)?.state).toBe("success");
  });
});

describe("6. a preflight started during a record reset", () => {
  it("asks nothing of the runner or GitHub and opens", async () => {
    const result = await runPreflight(
      { ports: env.ports, db: env.service.db, modeActive: () => true, live: () => false },
      "owner",
      { title: "Add a feature", body: "" },
    );
    expect(result).toEqual({ line: null });
    expect(env.state.diffs).toEqual([]);
  });
});

describe("7. a slow line comparison", () => {
  it("never holds a run past its own checks, and touches the finding once GitHub answers", async () => {
    env.state.outside.comments = [comment()];
    await start();
    env.state.pr.headSha = SHA_B;
    env.state.patches.set(`${SHA_A}...${SHA_B}:src/a.ts`, "@@ -3,2 +3,2 @@\n-a\n-b\n+c\n+d");
    let release = () => {};
    env.state.compareHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    env.minutes(11);
    await env.settle(2);
    expect(runs().at(-1)).toMatchObject({ headSha: SHA_B, state: "passed" });
    env.state.compareHold = null;
    release();
    await env.settle();
    expect(outside()).toMatchObject([
      { state: "possibly_addressed", touchedBy: { headSha: SHA_B } },
    ]);
  });
});

describe("8. late findings taken in with the tools confirmed now", () => {
  it("records nothing of a tool a person unconfirmed while GitHub answered", async () => {
    await passed();
    let release = () => {};
    env.state.outsideHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    env.state.outside.alerts = [alert()];
    const reads0 = env.state.outsideReads;
    const tick = env.service.tick();
    await flushUntil(() => env.state.outsideReads > reads0);
    env.service.setOutsideReviewers("p1", [TOOL]);
    env.state.outsideHold = null;
    release();
    await tick;
    expect(outside()).toEqual([]);
    expect(runs()).toHaveLength(1);
  });
});

describe("9. alerts read again before a passed run is superseded", () => {
  it("starts no run for an alert GitHub fixed meanwhile", async () => {
    await passed();
    env.state.outsideNext = [reads({ alerts: [alert()] })];
    env.state.outside = reads({ alerts: [alert({ state: "fixed" })] });
    await env.settle();
    expect(runs()).toHaveLength(1);
    expect(outside()).toMatchObject([{ state: "addressed", confirmedBy: "alert_fixed" }]);
    expect(env.state.posted.at(-1)?.state).toBe("success");
  });

  it("keeps the alert pending when the refresh can't read code scanning, and starts it later", async () => {
    await passed();
    env.state.outsideNext = [
      reads({ alerts: [alert()] }),
      reads({ unread: [{ source: "code_scanning", error: "GitHub is down" }] }),
    ];
    env.state.outside = reads({ alerts: [alert()] });
    await env.settle();
    expect(runs()).toHaveLength(1);
    expect(outside()).toMatchObject([{ state: "open" }]);
    await env.settle();
    expect(runs()).toHaveLength(2);
    expect(runs()[1]).toMatchObject({ trigger: "alert", headSha: SHA_A });
  });
});

describe("10. a touching comparison a report claim blocked", () => {
  it("is asked again once the report was delivered", async () => {
    await start();
    env.state.pr.headSha = SHA_B;
    await start();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("passed");
    env.state.patches.set(`${SHA_A}...${SHA_B}:src/a.ts`, "@@ -3,2 +3,2 @@\n-a\n-b\n+c\n+d");
    env.state.outside.comments = [comment({ commit: SHA_A })];
    // Recorded listed, then reported: touchable from the next pass on.
    await env.settle();
    expect(outside()[0]?.reportedAt).not.toBeNull();
    let release = () => {};
    env.state.compareHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const compares = env.state.compares;
    const tick = env.service.tick();
    await flushUntil(() => env.state.compares > compares);
    // While GitHub compares, the finding is due for a report again (a reopened alert's way).
    const [found] = outside();
    changeFinding(env.service.db, now, found as VerificationFinding, { reportedAt: null });
    env.state.compareHold = null;
    release();
    await tick;
    await env.settle(2);
    expect(outside()).toMatchObject([
      { state: "possibly_addressed", touchedBy: { headSha: SHA_B } },
    ]);
  });
});

describe("11 and 12. report claims when a write is refused", () => {
  /** Two late comments listed for a person and not reported yet (no PM to tell). */
  const twoListed = async () => {
    await passed();
    env.state.noPm = true;
    env.state.outside.comments = [comment(), comment({ startLine: 8, line: 9, url: "u:2" })];
    await env.settle();
    const listed = outside();
    expect(listed.map((f) => [f.state, f.reportedAt])).toEqual([
      ["listed_for_person", null],
      ["listed_for_person", null],
    ]);
    return listed as [VerificationFinding, VerificationFinding];
  };

  it("11. gives back every finding of a failed send even when one write is refused", async () => {
    const [first, second] = await twoListed();
    const db = env.service.db;
    const claim = claimReport(db, now, [first, second]);
    expect(claim.findings).toHaveLength(2);
    expect(() =>
      endReport(
        refusing(db, () => first.id),
        now,
        claim,
        false,
      ),
    ).not.toThrow();
    const byId = new Map(outside().map((f) => [f.id, f]));
    expect(byId.get(second.id)?.reportedAt).toBeNull();
    // The one whose write was refused is still due for a report.
    expect(claimReport(db, now, [byId.get(first.id) as VerificationFinding]).findings).toHaveLength(
      1,
    );
  });

  it("12. claims all or nothing, leaving no finding marked reported without a claim", async () => {
    const [first, second] = await twoListed();
    const db = env.service.db;
    let claim: ReturnType<typeof claimReport> | undefined;
    expect(() => {
      claim = claimReport(
        refusing(db, () => second.id),
        now,
        [first, second],
      );
    }).not.toThrow();
    expect(claim?.findings).toEqual([]);
    expect(outside().map((f) => f.reportedAt)).toEqual([null, null]);
    // Both can be claimed by the next send.
    expect(claimReport(db, now, outside()).findings).toHaveLength(2);
  });
});

describe("13. a severity GitHub raised on an alert already recorded", () => {
  it("starts the late alert run once the alert reads high", async () => {
    await passed();
    env.state.outside.alerts = [alert({ severity: "medium" })];
    await env.settle();
    expect(outside()).toMatchObject([{ severity: "medium", state: "listed_for_person" }]);
    expect(runs()).toHaveLength(1);
    env.state.outside.alerts = [alert({ severity: "critical" })];
    await env.settle();
    expect(runs()).toHaveLength(2);
    expect(runs()[1]).toMatchObject({ trigger: "alert", headSha: SHA_A });
    // The record keeps the severity first read; the judgement uses GitHub's.
    expect(outside()[0]?.severity).toBe("medium");
  });
});
