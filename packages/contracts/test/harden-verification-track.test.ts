import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  VerificationHeadChecks,
  VerificationNightly,
  VerificationPrChecks,
  VerificationPrHead,
  VerificationProjectSettings,
  VerificationProjectView,
  VerificationRecord,
  VerificationRelease,
  VerificationReleaseView,
  VerificationSyncView,
  VerificationTrackedCheck,
} from "../src/index";

/** What the Verification page follows on GitHub (`docs/codeharden-verification-page.md`). */

const at = "2026-12-30T16:49:00.000Z";
const sha = "b".repeat(40);
const roundTrip = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const check = {
  name: "Test (1/3)",
  group: "CI",
  state: "passed",
  why: null,
  url: "https://github.com/acme/p1/actions/runs/1/job/2",
  startedAt: at,
  finishedAt: at,
  attempt: 2,
};
const head = {
  projectId: "p1",
  headSha: sha,
  prNumber: null,
  readAt: at,
  settled: true,
  checks: [check],
  sync: false,
  labels: [],
  seen: null,
};
const release = {
  projectId: "p1",
  tag: "v2026.1230.1149",
  version: "2026.1230.1149",
  commit: sha,
  codeCommit: null,
  taggedAt: at,
  startedBy: { login: "me", how: "terminal" },
  state: "partly_published",
  failedStep: "npm publish",
  todo: "Publish it.",
  steps: [
    {
      id: "npm_publish",
      label: "npm publish",
      group: "npm",
      state: "missing",
      why: "npm doesn't have this version.",
      url: null,
      startedAt: null,
      finishedAt: null,
      attempt: null,
    },
  ],
  rehearsal: {
    state: "passed",
    startedBy: "me",
    startedAt: at,
    url: null,
  },
  url: null,
  lastActivityAt: at,
};
const nightly = {
  projectId: "p1",
  runId: 52794259820,
  attempt: 1,
  headSha: sha,
  event: "schedule",
  startedBy: null,
  state: "passed",
  startedAt: at,
  finishedAt: at,
  url: null,
  jobs: [check],
};
const sync = {
  prNumber: 9,
  title: "Sync upstream",
  url: "https://github.com/acme/p1/pull/9",
  headSha: sha,
  state: "needs_you",
  stage: "The owner decides the merge.",
  reviews: [{ name: "Second sync review", verdict: "approved", at: null, url: null }],
  updatedAt: at,
  checks: { ...head, prNumber: 9, sync: true, labels: ["sync-approved"] },
};

describe("what the Verification page follows", () => {
  it("round-trips a head's checks, a release, a nightly run and a sync", () => {
    expect(roundTrip(VerificationHeadChecks, head)).toEqual(head);
    expect(roundTrip(VerificationRelease, release)).toEqual(release);
    const unrehearsed = { ...release, rehearsal: undefined };
    expect(roundTrip(VerificationRelease, unrehearsed).rehearsal).toBeNull();
    const view = { ...release, needsYou: true, supersededBy: null, checks: head };
    expect(roundTrip(VerificationReleaseView, view)).toEqual(view);
    expect(roundTrip(VerificationNightly, nightly)).toEqual(nightly);
    expect(roundTrip(VerificationSyncView, sync)).toEqual(sync);
    const answer = { projectId: "p1", prNumber: 9, checks: sync.checks, problem: null };
    expect(roundTrip(VerificationPrChecks, answer)).toEqual(answer);
    const { prNumber, title, url } = sync;
    const pr = { prNumber, title, url, headSha: sha, state: "merged", counts: { passed: 2 } };
    expect(roundTrip(VerificationPrHead, pr)).toEqual({ ...pr, ciPassed: null });
    expect(roundTrip(VerificationPrHead, { ...pr, ciPassed: false }).ciPassed).toBe(false);
  });

  it("takes them as records", () => {
    for (const [kind, payload] of [
      ["head_checks.recorded", { ...head, seen: "0123456789abcdef" }],
      ["release.recorded", release],
      ["release.removed", { projectId: "p1", tag: release.tag }],
      ["nightly.recorded", nightly],
    ]) {
      const record = { seq: 1, projectId: "p1", at, kind, payload };
      expect(roundTrip(VerificationRecord, record)).toEqual(record);
    }
  });

  it("knows no state it would have to guess about", () => {
    expect(VerificationTrackedCheck.safeParse({ ...check, state: "neutral" }).success).toBe(false);
    expect(VerificationRelease.safeParse({ ...release, state: "ok" }).success).toBe(false);
  });

  it("keeps an older answer and older settings readable", () => {
    const shape = VerificationProjectView.shape;
    expect(shape.releases.parse(undefined)).toEqual([]);
    expect(shape.nightlies.parse(undefined)).toEqual([]);
    expect(shape.syncs.parse(undefined)).toEqual([]);
    expect(shape.releasesReadAt.parse(undefined)).toBeNull();
    expect(shape.releasesReadAt.parse(at)).toBe(at);
    // Written before the choice was dated: nobody is taken to have chosen.
    expect(VerificationProjectSettings.parse({ mode: false }).modeChosenAt).toBeNull();
  });
});
