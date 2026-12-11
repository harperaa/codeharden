import {
  FactoryTuning,
  type ReviewVerdict,
  VERIFICATION_MAX_DELTA_CHAIN,
  type VerificationReview,
} from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  cleanVerdict,
  planReview,
  reviewInputKey,
  reviewSettingsKey,
} from "../src/harden/verification/reuse";

/**
 * The reuse rule for the review (`docs/codeharden-verification-design.md` §3.2, phase 4): a
 * stored verdict is reused only when what it judged didn't change, a delta review follows a head
 * that descends from the reviewed one, and anything unknown means a whole review.
 */

const A = "a".repeat(40);
const B = "b".repeat(40);
const tuning = FactoryTuning.parse({});
const brief = { baseBranch: "main", title: "Add a thing", body: "It adds the thing." };
const settingsKey = reviewSettingsKey({ outside: false, tuning, ...brief });

const approve: ReviewVerdict = {
  verdict: "approve",
  summary: "Looks right",
  criteria: [{ criterion: "does it", met: true }],
  vision: { aligned: true },
  tests: { adequate: true },
  security: { concerns: [] },
  lessons: [],
};

const stored = (over: Partial<VerificationReview> = {}): VerificationReview => ({
  id: "rv-1",
  projectId: "p1",
  runId: "run-1",
  prNumber: 7,
  headSha: A,
  diffKey: "dk-1",
  inputKey: reviewInputKey({ diffKey: "dk-1", headSha: A, settingsKey }),
  settingsKey,
  scope: "whole",
  deltaFrom: null,
  chain: 0,
  verdict: approve,
  reviewer: { provider: "codex", model: null, effort: null },
  at: "2026-12-01T10:00:00.000Z",
  ...over,
});

const plan = (over: Partial<Parameters<typeof planReview>[0]> = {}) =>
  planReview({
    outside: false,
    headSha: B,
    diffKey: "dk-1",
    settingsKey,
    previous: stored(),
    descends: true,
    ...over,
  });

describe("the review's reuse rule", () => {
  it("reuses a passed verdict when the diff key is known and unchanged (a push that only merged the default branch in)", () => {
    expect(plan()).toMatchObject({ kind: "reuse", from: { runId: "run-1" } });
    // Whatever GitHub says about descent: an equal diff key is the factory's own approval rule.
    expect(plan({ descends: false }).kind).toBe("reuse");
    expect(plan({ descends: null }).kind).toBe("reuse");
  });

  it("reuses a passed verdict on the same head (an alert run)", () => {
    const p = plan({ headSha: A, descends: null });
    expect(p).toMatchObject({ kind: "reuse" });
    expect(p.kind === "reuse" && p.why).toMatch(/same head/);
  });

  it("never reuses when the diff key is unknown, on either side", () => {
    expect(plan({ diffKey: null, descends: false }).kind).toBe("whole");
    expect(plan({ headSha: A, diffKey: null }).kind).toBe("whole");
    expect(plan({ previous: stored({ diffKey: null }), descends: false }).kind).toBe("whole");
    expect(plan({ headSha: A, previous: stored({ diffKey: null }) }).kind).toBe("whole");
  });

  it("never reuses a verdict any part of which failed", () => {
    const failed: ReviewVerdict[] = [
      { ...approve, verdict: "request_changes" },
      { ...approve, verdict: "reject" },
      { ...approve, criteria: [{ criterion: "does it", met: false }] },
      { ...approve, vision: { aligned: false } },
      { ...approve, tests: { adequate: false } },
      { ...approve, security: { concerns: ["leaks a token"] } },
    ];
    for (const verdict of failed) {
      expect(cleanVerdict(verdict)).toBe(false);
      // The same head: nothing to delta from, so a whole review.
      expect(plan({ headSha: A, previous: stored({ verdict }) }).kind).toBe("whole");
      // A later head that descends: a delta review that carries the failed verdict, never a reuse.
      expect(plan({ previous: stored({ verdict }) })).toMatchObject({ kind: "delta", chain: 1 });
    }
    expect(cleanVerdict(approve)).toBe(true);
  });

  it("never reuses after a settings change, and never across outside and own reviews", () => {
    const other = reviewSettingsKey({
      outside: false,
      tuning: { ...tuning, reviewerModel: "m2" },
      ...brief,
    });
    expect(other).not.toBe(settingsKey);
    expect(plan({ settingsKey: other })).toMatchObject({ kind: "whole" });
    const outsideKey = reviewSettingsKey({ outside: true, tuning, ...brief });
    expect(outsideKey).not.toBe(settingsKey);
    expect(plan({ settingsKey: outsideKey }).kind).toBe("whole");
    // An outside pull request is always reviewed whole, even under its own settings.
    expect(
      plan({
        outside: true,
        settingsKey: outsideKey,
        previous: stored({ settingsKey: outsideKey }),
      }).kind,
    ).toBe("whole");
  });

  it("reviews whole after the base branch, the title or the description changed (the acceptance criteria)", () => {
    const changed = [
      { ...brief, baseBranch: "release" },
      { ...brief, title: "Add another thing" },
      { ...brief, body: "It adds the thing, and also removes one." },
      { ...brief, title: null, body: null },
    ];
    for (const c of changed) {
      const key = reviewSettingsKey({ outside: false, tuning, ...c });
      expect(key).not.toBe(settingsKey);
      // Not reused on an equal diff key, and no delta from a review given for other criteria.
      expect(plan({ settingsKey: key }).kind).toBe("whole");
      expect(plan({ settingsKey: key, diffKey: "dk-2" }).kind).toBe("whole");
    }
    expect(reviewSettingsKey({ outside: false, tuning, ...brief })).toBe(settingsKey);
  });

  it("never reviews only the delta when either diff key is unknown", () => {
    const p = plan({ diffKey: null });
    expect(p.kind).toBe("whole");
    expect(p.kind === "whole" && p.why).toMatch(/unknown/);
    expect(plan({ diffKey: "dk-2", previous: stored({ diffKey: null }) }).kind).toBe("whole");
  });

  it("reviews only the delta for a head that descends from the reviewed one, at most twice in a row", () => {
    const moved = { diffKey: "dk-2" };
    expect(plan(moved)).toMatchObject({ kind: "delta", chain: 1, from: { headSha: A } });
    const once = stored({ scope: "delta", deltaFrom: "c".repeat(40), chain: 1 });
    expect(plan({ ...moved, previous: once })).toMatchObject({ kind: "delta", chain: 2 });
    const twice = stored({ scope: "delta", deltaFrom: "c".repeat(40), chain: 2 });
    expect(twice.chain).toBe(VERIFICATION_MAX_DELTA_CHAIN);
    const p = plan({ ...moved, previous: twice });
    expect(p.kind).toBe("whole");
    expect(p.kind === "whole" && p.why).toMatch(/delta reviews came in a row/);
  });

  it("reviews whole when the head doesn't descend (a force push or a rebase), or GitHub can't say", () => {
    expect(plan({ diffKey: "dk-2", descends: false }).kind).toBe("whole");
    expect(plan({ diffKey: "dk-2", descends: null }).kind).toBe("whole");
  });

  it("reviews whole when nothing was reviewed before", () => {
    expect(plan({ previous: null }).kind).toBe("whole");
  });

  it("keys a review by its settings and diff, and by the head when the diff is unknown", () => {
    const k = (diffKey: string | null, headSha = A, s = settingsKey) =>
      reviewInputKey({ diffKey, headSha, settingsKey: s });
    expect(k("dk-1")).toBe(k("dk-1", B));
    expect(k("dk-1")).not.toBe(k("dk-2"));
    expect(k("dk-1")).not.toBe(k("dk-1", A, "other"));
    expect(k(null, A)).not.toBe(k(null, B));
  });
});
