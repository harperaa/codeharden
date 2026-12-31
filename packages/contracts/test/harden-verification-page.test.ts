import { describe, expect, it } from "vitest";
import {
  VerificationAcceptRequest,
  VerificationActiveCount,
  VerificationEscapeRequest,
  VerificationPage,
  VerificationPageDays,
  VerificationPrRuns,
  VerificationVerifyResult,
} from "../src/index";

/** The Verification page's contracts (`docs/codeharden-verification-design.md` §3.5, §4). */

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const at = "2026-12-01T10:00:00.000Z";
const sha = "a".repeat(40);
const measures = {
  finishedPrs: 1,
  verifiedPrs: 1,
  firstPassRate: 1,
  timeToVerified: { medianMs: 60_000, p90Ms: 60_000 },
  timeToFirstFeedbackMs: null,
  costPerVerifiedUsd: 0.4,
  fixRounds: { mean: 0, zero: 1, one: 0, twoOrMore: 0, limitReached: 0 },
  failuresByCheck: {},
  failuresByCause: {},
  reuseRate: null,
  flakyRate: null,
  overrides: { accept: 0, acknowledge: 0, merged_unverified: 0 },
  escapes: { count: 0, verifiedMerges: 1, rate: 0, byCheck: {} },
  slowestChecks: [],
};
const point = {
  day: "2026-12-01",
  finishedPrs: 1,
  firstPassRate: 1,
  timeToVerifiedMs: 60_000,
  costPerVerifiedUsd: 0.4,
};

describe("the Verification page's contracts", () => {
  it("round-trips the page with a project, its open items, causes and escapes", () => {
    const page = {
      days: 7,
      range: ["2026-12-01"],
      generatedAt: at,
      record: null,
      all: { measures, series: [point] },
      projects: [
        {
          projectId: "p1",
          mode: true,
          active: true,
          measures,
          series: [point],
          causes: [{ cause: "test_failure", counts: [2] }],
          runs: 3,
          open: [
            {
              prNumber: 7,
              runId: "r7",
              headSha: sha,
              state: "needs_person",
              failures: [{ check: "review", cause: "criterion_unmet" }],
              fixRounds: 2,
              startedAt: at,
              finishedAt: at,
              accepted: false,
            },
            {
              prNumber: 8,
              runId: "r8",
              headSha: sha,
              state: "not_verified",
              why: "ci: No CI check reported",
              failures: [{ check: "ci", cause: "ci_not_started" }],
              fixRounds: 0,
              startedAt: at,
              finishedAt: at,
              accepted: false,
            },
          ],
          escapes: [
            {
              id: "e1",
              projectId: "p1",
              origin: "verification",
              prNumber: 1,
              mergeSha: sha,
              source: "issue",
              ref: 30,
              shouldHaveCaught: "unknown",
              cause: "other",
              note: "Regression issue #30",
              at,
            },
          ],
        },
      ],
    };
    // A phase 3a page still parses: phase 3b's fields take their defaults.
    expect(roundTrip(VerificationPage, page)).toEqual(VerificationPage.parse(page));
    expect(roundTrip(VerificationPage, page)).toMatchObject(page);
    expect(() => VerificationPage.parse({ ...page, days: 14 })).toThrow();
    expect(() => VerificationPageDays.parse(30)).not.toThrow();
  });

  it("round-trips a pull request's runs, and the requests with their defaults", () => {
    const runs = { projectId: "p1", prNumber: 7, runs: [], overrides: [], escapes: [] };
    expect(roundTrip(VerificationPrRuns, runs)).toEqual({
      ...runs,
      preflights: [],
      sizeAllowances: [],
    });
    const accept = { projectId: "p1", prNumber: 7, headSha: sha, reason: "Read it" };
    expect(roundTrip(VerificationAcceptRequest, accept)).toEqual(accept);
    expect(() => VerificationAcceptRequest.parse({ ...accept, reason: "  " })).toThrow();
    expect(() => VerificationAcceptRequest.parse({ ...accept, extra: 1 })).toThrow();
    expect(
      roundTrip(VerificationEscapeRequest, { projectId: "p1", prNumber: 1, note: "Broke it" }),
    ).toEqual({
      projectId: "p1",
      prNumber: 1,
      note: "Broke it",
      shouldHaveCaught: "unknown",
      cause: "other",
    });
    const verify = { kind: "started", text: "Verifying #7." };
    expect(roundTrip(VerificationVerifyResult, verify)).toEqual(verify);
  });

  it("round-trips the sidebar's active count, a whole number not below 0", () => {
    const count = { active: 3, releases: 1, syncs: 1 };
    expect(roundTrip(VerificationActiveCount, count)).toEqual(count);
    // An answer from a server that counts pull requests only.
    expect(roundTrip(VerificationActiveCount, { active: 0 })).toEqual({
      active: 0,
      releases: 0,
      syncs: 0,
    });
    expect(() => VerificationActiveCount.parse({ active: -1 })).toThrow();
    expect(() => VerificationActiveCount.parse({ active: 1.5 })).toThrow();
    expect(() => VerificationActiveCount.parse({})).toThrow();
  });
});
