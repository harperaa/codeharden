import { VerificationPage } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acceptHead,
  namedNumbers,
  pageOf,
  personEscape,
  prRunsOf,
  recordAcknowledged,
  regressionEscapes,
} from "../src/harden/verification/page-actions";
import { VerificationRecordUnavailable } from "../src/harden/verification/record-db";
import { createVerificationEnv, type VerificationEnv } from "./support/verification-env";
import { at, T0, vCheck, vFinished, vFix, vStarted } from "./support/verification-fixtures";

/**
 * The Verification page (`docs/codeharden-verification-design.md` §3.5, phase 3a): its shape
 * from real records, open items, accept, a person's escape, escapes from `regression` issues and
 * the Dashboard's acknowledgements.
 */

const A = "a".repeat(40);
const B = "b".repeat(40);
const MERGE = "c".repeat(40);

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
});
afterEach(() => env.close());

const ctx = () => env.service.pageCtx();
const append = (kind: string, payload: unknown, when = T0) =>
  env.service.db.append({ projectId: "p1", at: when, kind, payload } as never);

/** #1 passed after one fix round and merged; #7 (open) failed and needs a person; #8 is running. */
function seed() {
  const r1 = vStarted({ id: "r1", prNumber: 1 });
  append("run.started", r1);
  append("check.finished", vCheck({ runId: "r1", state: "fail", cause: "test_failure" }), at(5));
  append("fix.started", vFix({ runId: "r1", finishedAt: null, outcome: null }), at(6));
  append("fix.finished", vFix({ runId: "r1" }), at(8));
  append("check.finished", vCheck({ id: "c1b", runId: "r1", state: "pass", costUsd: 0.4 }), at(9));
  append("run.finished", vFinished(r1, "passed", at(10)), at(10));
  env.state.merges.push({ number: 1, mergedAt: at(20) });

  const r7 = vStarted({ id: "r7", prNumber: 7, startedAt: at(1) });
  append("run.started", r7, at(1));
  append(
    "check.finished",
    vCheck({
      id: "c7",
      runId: "r7",
      prNumber: 7,
      check: "review",
      stage: 2,
      state: "fail",
      cause: "criterion_unmet",
    }),
    at(4),
  );
  append("run.finished", vFinished(r7, "needs_person", at(5)), at(5));

  append("run.started", vStarted({ id: "r8", prNumber: 8, startedAt: at(2) }), at(2));
}

describe("the page", () => {
  it("parses as VerificationPage, empty before any run", () => {
    const page = VerificationPage.parse(pageOf(ctx(), 7));
    expect(page.range).toHaveLength(7);
    expect(page.projects).toHaveLength(1);
    expect(page.projects[0]?.open).toEqual([]);
    expect(page.all.measures.firstPassRate).toBeNull();
    expect(page.all.series.every((d) => d.finishedPrs === 0)).toBe(true);
  });

  it("shows measures, the trend, causes and open items from the record", () => {
    seed();
    env.minutes(60);
    const page = VerificationPage.parse(pageOf(ctx(), 30));
    const p1 = page.projects[0];
    if (!p1) throw new Error("no project");
    expect(p1.measures.finishedPrs).toBe(2);
    expect(p1.measures.verifiedPrs).toBe(1);
    expect(p1.measures.firstPassRate).toBe(0);
    expect(p1.measures.escapes.verifiedMerges).toBe(1);
    expect(p1.runs).toBe(3);
    // Today is the last day of the trend.
    expect(p1.series.at(-1)).toMatchObject({ finishedPrs: 2, firstPassRate: 0 });
    expect(p1.causes.map((c) => c.cause).sort()).toEqual(["criterion_unmet", "test_failure"]);
    expect(p1.open.map((o) => [o.prNumber, o.state])).toEqual([
      [7, "needs_person"],
      [8, "running"],
    ]);
    expect(p1.open[0]).toMatchObject({
      failures: [{ check: "review", cause: "criterion_unmet" }],
      accepted: false,
    });
  });

  it("leaves out a needs-you run on a pull request that is no longer open", () => {
    seed();
    env.state.pr.state = "closed";
    const page = pageOf(ctx(), 7);
    expect(page.projects[0]?.open.map((o) => o.prNumber)).toEqual([8]);
  });

  it("gives a pull request's runs with their checks and fix rounds", () => {
    seed();
    const runs = prRunsOf(env.service.db, "p1", 1);
    expect(runs.runs).toHaveLength(1);
    expect(runs.runs[0]?.checks).toHaveLength(2);
    expect(runs.runs[0]?.fixes).toEqual([
      expect.objectContaining({ id: "fix-1", outcome: "pushed" }),
    ]);
  });
});

describe("accept", () => {
  it("records one accept for the latest head, with the checks that didn't pass", () => {
    seed();
    const req = { projectId: "p1", prNumber: 7, headSha: A, reason: "Read it myself" };
    const first = acceptHead(ctx(), req);
    expect(first).toMatchObject({ kind: "accept", prNumber: 7, headSha: A });
    expect(first.checks).toContain("review");
    expect(acceptHead(ctx(), req).id).toBe(first.id);
    expect(pageOf(ctx(), 7).projects[0]?.open[0]?.accepted).toBe(true);
  });

  it("refuses another head, a running run and a passed one", () => {
    seed();
    const req = { projectId: "p1", reason: "x" };
    expect(() => acceptHead(ctx(), { ...req, prNumber: 7, headSha: B })).toThrow(/newer/);
    expect(() => acceptHead(ctx(), { ...req, prNumber: 8, headSha: A })).toThrow(/still being/);
    expect(() => acceptHead(ctx(), { ...req, prNumber: 1, headSha: A })).toThrow(/passed/);
    expect(() => acceptHead(ctx(), { ...req, prNumber: 99, headSha: A })).toThrow(
      /no verification/,
    );
  });
});

describe("escapes", () => {
  it("records a person's escape only against a verified, merged pull request", async () => {
    seed();
    const req = {
      projectId: "p1",
      prNumber: 1,
      shouldHaveCaught: "tests" as const,
      cause: "defect" as const,
      note: "Broke sign-out",
    };
    await expect(personEscape(ctx(), req)).rejects.toThrow(/isn't merged/);
    env.state.merged.set(1, {
      title: "Add",
      body: "",
      mergeSha: MERGE,
      baseBranch: "main",
      headSha: A,
    });
    expect(await personEscape(ctx(), req)).toMatchObject({ source: "person", mergeSha: MERGE });
    await expect(personEscape(ctx(), { ...req, prNumber: 7 })).rejects.toThrow(/never verified/);
  });

  it("records a trusted author's regression issue once, and nothing for anyone else's", async () => {
    seed();
    env.state.merged.set(1, {
      title: "Add",
      body: "",
      mergeSha: MERGE,
      baseBranch: "main",
      headSha: A,
    });
    env.state.regressionIssues.push(
      { number: 30, author: "me", title: "Sign-out broke", body: "Since #1 merged" },
      { number: 31, author: "stranger", title: "Also #1", body: "" },
      { number: 32, author: "me", title: "From #7", body: "and #99" },
    );
    const asked = new Map<string, number>();
    expect(await regressionEscapes(ctx(), env.state.project, asked)).toBe(1);
    expect(await regressionEscapes(ctx(), env.state.project, asked)).toBe(0);
    const escapes = prRunsOf(env.service.db, "p1", 1).escapes;
    expect(escapes).toEqual([expect.objectContaining({ source: "issue", ref: 30, prNumber: 1 })]);
  });

  it("is recorded by the service's tick", async () => {
    seed();
    env.state.merged.set(1, {
      title: "Add",
      body: "",
      mergeSha: MERGE,
      baseBranch: "main",
      headSha: A,
    });
    env.state.regressionIssues.push({ number: 30, author: "me", title: "Broke", body: "#1" });
    await env.settle();
    expect(prRunsOf(env.service.db, "p1", 1).escapes).toHaveLength(1);
  });

  it("reads #n references, not anchors or entities", () => {
    expect(namedNumbers("Fixes #12, see #3 and &#39; or a#5")).toEqual([12, 3]);
  });
});

describe("the Dashboard's acknowledgements", () => {
  it("are recorded for a pull request the record knows, with the checks they vouch for", () => {
    seed();
    const ov = recordAcknowledged(ctx(), "p1", 7, A, ["protected_files", "untrusted_author"]);
    expect(ov).toMatchObject({ kind: "acknowledge", checks: ["protected_paths"] });
    expect(pageOf(ctx(), 30).projects[0]?.measures.overrides.acknowledge).toBe(1);
  });

  it("record nothing for an unknown pull request or no acknowledgement", () => {
    seed();
    expect(recordAcknowledged(ctx(), "p1", 42, A, ["no_tests"])).toBeNull();
    expect(recordAcknowledged(ctx(), "p1", 7, A, [])).toBeNull();
  });
});

describe("review fixes", () => {
  const merged = () =>
    env.state.merged.set(1, {
      title: "Add",
      body: "",
      mergeSha: MERGE,
      baseBranch: "main",
      headSha: A,
    });

  it("doesn't count a released (not_sent) fix round", () => {
    seed();
    append(
      "fix.finished",
      vFix({ id: "fix-7", runId: "r7", prNumber: 7, outcome: "not_sent" }),
      at(6),
    );
    append("fix.finished", vFix({ id: "fix-7b", runId: "r7", prNumber: 7 }), at(7));
    expect(pageOf(ctx(), 7).projects[0]?.open[0]?.fixRounds).toBe(1);
  });

  it("answers the record's reason when a row can't be read during the page read", () => {
    const db = env.service.db;
    const broken = Object.assign(Object.create(db), {
      status: () => db.status(),
      records: () => {
        throw new VerificationRecordUnavailable("unreadable", "A row can't be read.");
      },
    });
    const page = VerificationPage.parse(pageOf({ ...ctx(), db: broken }, 7));
    expect(page.record).toBe("A row can't be read.");
  });

  it("records no escape once a new record was started", async () => {
    seed();
    merged();
    const stale = { ...ctx(), live: () => false };
    await expect(
      personEscape(stale, {
        projectId: "p1",
        prNumber: 1,
        shouldHaveCaught: "unknown",
        cause: "other",
        note: "x",
      }),
    ).rejects.toThrow(/new verification record/);
    env.state.regressionIssues.push({ number: 30, author: "me", title: "Broke", body: "#1" });
    expect(await regressionEscapes(stale, env.state.project, new Map())).toBe(0);
    expect(prRunsOf(env.service.db, "p1", 1).escapes).toEqual([]);
  });

  it("records one escape when two passes overlap", async () => {
    seed();
    merged();
    env.state.regressionIssues.push({ number: 30, author: "me", title: "Broke", body: "#1" });
    await Promise.all([
      regressionEscapes(ctx(), env.state.project, new Map()),
      regressionEscapes(ctx(), env.state.project, new Map()),
    ]);
    expect(prRunsOf(env.service.db, "p1", 1).escapes).toHaveLength(1);
  });
});
