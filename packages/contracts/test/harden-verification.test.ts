import { describe, expect, it } from "vitest";
import {
  DEFAULT_VERIFICATION_CI_CAUSE_NAMES,
  GetVerificationInput,
  MergeCheckName,
  VERIFICATION_AUDIT_DETAIL_MAX,
  VERIFICATION_AUDIT_REUSE_MS,
  VERIFICATION_MAX_DELTA_CHAIN,
  VerificationAudit,
  VerificationCheckName,
  VerificationCheckResult,
  VerificationEscape,
  VerificationFinding,
  VerificationFindingConfirm,
  VerificationFixRound,
  VerificationLesson,
  VerificationMeasures,
  VerificationModeView,
  VerificationOverride,
  VerificationProjectSettings,
  VerificationRecord,
  VerificationRecordMarkerFile,
  VerificationRecordStatus,
  VerificationReview,
  VerificationReviewSubmission,
  VerificationRun,
  VerificationSettingsFile,
  VerificationSettingsPatch,
  VerifyPullRequestInput,
} from "../src/index";

/** Verification phase 1 contracts (`docs/codeharden-verification-design.md` §4). */

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const at = "2026-12-01T10:00:00.000Z";
const sha = "a".repeat(40);

const run: VerificationRun = {
  id: "run-1",
  projectId: "p1",
  origin: "verification",
  prNumber: 12,
  headSha: sha,
  changeKey: null,
  diffKey: null,
  trigger: "request",
  cause: null,
  requestedBy: { kind: "pm", sessionId: "pm-1" },
  changeClass: "small",
  areas: ["apps/server/src"],
  reviewerUsed: { provider: "codex", model: null, effort: null },
  outside: true,
  outsideUnread: [],
  prSession: { sessionId: null, startedBy: null },
  full: true,
  previousRunId: null,
  factoryItemId: null,
  factoryStage: null,
  sourceSeq: null,
  pushDocsOnly: null,
  state: "running",
  startedAt: at,
  finishedAt: null,
};

const storedReview: VerificationReview = {
  id: "rv-1",
  projectId: "p1",
  runId: "run-1",
  prNumber: 12,
  headSha: sha,
  diffKey: "dk-1",
  inputKey: "ik-1",
  settingsKey: "sk-1",
  scope: "whole",
  deltaFrom: null,
  chain: 0,
  verdict: {
    verdict: "approve",
    summary: "Looks right",
    criteria: [{ criterion: "does it", met: true }],
    vision: { aligned: true },
    tests: { adequate: true },
    security: { concerns: [] },
    lessons: [],
  },
  reviewer: { provider: "codex", model: null, effort: null },
  at,
};

const storedAudit: VerificationAudit = {
  id: "au-1",
  projectId: "p1",
  runId: "run-1",
  prNumber: 12,
  headSha: sha,
  inputKey: "ak-1",
  ok: false,
  detail: "1 high severity vulnerability",
  at,
};

const check: VerificationCheckResult = {
  id: "c1",
  runId: "run-1",
  projectId: "p1",
  prNumber: 12,
  headSha: sha,
  check: "local_tests",
  stage: 3,
  state: "fail",
  escalate: false,
  detail: "2 files failed",
  cause: "test_failure",
  startedAt: at,
  finishedAt: at,
  durationMs: 1200,
  durationApproximate: false,
  sourceSeq: null,
  costUsd: null,
  tokens: null,
  inputKey: "k",
  checkVersion: 1,
  reused: { fromRunId: "run-0", inputKey: "k" },
  flaky: true,
  flakyItems: ["a.test.ts"],
  auditSkipped: null,
  actor: { kind: "model", provider: "codex", model: "gpt", sessionId: "s2", crossProvider: true },
};

const fix: VerificationFixRound = {
  id: "f1",
  runId: "run-1",
  origin: "verification",
  prNumber: 12,
  round: 1,
  kind: "fix",
  failures: [{ check: "review", cause: null }],
  findings: [],
  fixer: { kind: "fixer_session", sessionId: "s3", provider: "claude-code" },
  startedAt: at,
  finishedAt: null,
  outcome: null,
  newHead: null,
  turnedGreen: [],
  costUsd: 0.3,
  sourceSeq: null,
  update: null,
};

const override: VerificationOverride = {
  id: "o1",
  projectId: "p1",
  origin: "verification",
  prNumber: 12,
  headSha: sha,
  kind: "merged_unverified",
  checks: [],
  reason: "",
  at,
};

const escapeRow: VerificationEscape = {
  id: "e1",
  projectId: "p1",
  origin: "verification",
  prNumber: 12,
  mergeSha: sha,
  source: "issue",
  ref: 40,
  state: "confirmed",
  shouldHaveCaught: "unknown",
  cause: "defect",
  note: "",
  dismissedReason: null,
  at,
};

const lesson: VerificationLesson = {
  id: "l1",
  projectId: "p1",
  origin: "verification",
  text: "Run lint before pushing.",
  key: "run lint before pushing",
  cause: "lint",
  area: null,
  runId: "run-1",
  prNumber: 12,
  reviewerProvider: null,
  times: 2,
  state: "replaced_by_check",
  createdAt: at,
  lastSeenAt: at,
  changedAt: at,
  replacedBy: { issue: 50, pr: 51 },
  importedFrom: null,
};

const finding: VerificationFinding = {
  id: "fd1",
  projectId: "p1",
  origin: "verification",
  prNumber: 12,
  runId: "run-1",
  headSha: sha,
  source: "reviewer",
  tool: null,
  ruleId: null,
  severity: null,
  cause: "defect",
  path: "src/a.ts",
  lines: null,
  text: "Off by one in the loop",
  url: null,
  state: "open",
  touchedBy: null,
  confirmedBy: null,
  dismissedReason: null,
  reportedAt: null,
  at,
};

const outsideFinding: VerificationFinding = {
  ...finding,
  id: "fd2",
  source: "outside_review",
  tool: "CodeQL",
  ruleId: "js/sql-injection",
  severity: "high",
  cause: "security_concern",
  lines: { start: 3, end: 4 },
  url: "https://github.com/acme/p1/security/code-scanning/1",
  state: "addressed",
  touchedBy: { headSha: "b".repeat(40) },
  confirmedBy: "alert_fixed",
  reportedAt: at,
};

/** A preflight: a run with `trigger: preflight` and no pull request or head yet. */
const preflight: VerificationRun = {
  ...run,
  id: "pf1",
  prNumber: null,
  headSha: null,
  changeKey: "c".repeat(64),
  diffKey: null,
  trigger: "preflight",
  requestedBy: { kind: "session", sessionId: "s1" },
  changeClass: null,
  reviewerUsed: null,
  outside: false,
  prSession: { sessionId: "s1", startedBy: "user" },
};

/** A preflight's stage 0 check: no pull request or head either. */
const preflightCheck: VerificationCheckResult = {
  ...check,
  id: "pc1",
  runId: "pf1",
  prNumber: null,
  headSha: null,
  check: "test_results",
  stage: 0,
  detail: "No test results",
  cause: "missing_test_results",
  inputKey: "",
  reused: null,
  flaky: false,
  flakyItems: [],
  actor: { kind: "code" },
};

describe("verification records", () => {
  it("adds local_tests to the factory's merge checks", () => {
    expect(VerificationCheckName.options).toEqual([...MergeCheckName.options, "local_tests"]);
  });

  it("round-trips every record shape", () => {
    expect(roundTrip(VerificationRun, run)).toEqual(run);
    expect(roundTrip(VerificationCheckResult, check)).toEqual(check);
    expect(roundTrip(VerificationFixRound, fix)).toEqual(fix);
    const released = { ...fix, outcome: "not_sent" as const };
    expect(roundTrip(VerificationFixRound, released)).toEqual(released);
    // An update (phase 4b): no round used, and the merge it answers.
    const update = {
      ...fix,
      round: null,
      kind: "update" as const,
      failures: [],
      update: { mergedPr: 11, mergeSha: "m".repeat(40), base: "main", fromHead: sha, attempt: 1 },
    };
    expect(roundTrip(VerificationFixRound, update)).toEqual(update);
    expect(() => VerificationFixRound.parse({ ...update, update: null })).toThrow();
    expect(() => VerificationFixRound.parse({ ...update, round: 1 })).toThrow();
    expect(() => VerificationFixRound.parse({ ...fix, update: update.update })).toThrow();
    expect(roundTrip(VerificationOverride, override)).toEqual(override);
    expect(roundTrip(VerificationEscape, escapeRow)).toEqual(escapeRow);
    expect(roundTrip(VerificationLesson, lesson)).toEqual(lesson);
    expect(roundTrip(VerificationFinding, finding)).toEqual(finding);
    expect(roundTrip(VerificationFinding, outsideFinding)).toEqual(outsideFinding);
    expect(roundTrip(VerificationRun, preflight)).toEqual(preflight);
    expect(roundTrip(VerificationCheckResult, preflightCheck)).toEqual(preflightCheck);
    expect(roundTrip(VerificationRun, { ...run, trigger: "alert" })).toMatchObject({
      trigger: "alert",
    });
    // A run whose last step couldn't read one outside source says which.
    const unread = { ...run, outsideUnread: ["review_threads" as const] };
    expect(roundTrip(VerificationRun, unread)).toEqual(unread);
    expect(() => VerificationRun.parse({ ...run, outsideUnread: ["comments"] })).toThrow();
  });

  it("keeps a preflight, and only a preflight, without a pull request or head", () => {
    expect(() => VerificationRun.parse({ ...preflight, prNumber: 12 })).toThrow();
    expect(() => VerificationRun.parse({ ...preflight, headSha: sha })).toThrow();
    expect(() => VerificationRun.parse({ ...preflight, state: "needs_person" })).toThrow();
    expect(() => VerificationRun.parse({ ...preflight, state: "not_verified" })).toThrow();
    expect(() => VerificationRun.parse({ ...preflight, state: "superseded" })).toThrow();
    expect(() => VerificationRun.parse({ ...run, prNumber: null, headSha: null })).toThrow();
    expect(() => VerificationRun.parse({ ...run, changeKey: "k" })).toThrow();
    // Its own error ends it `error`, with the cause.
    const error = {
      ...preflight,
      state: "error",
      cause: "provider_unavailable",
      changeKey: null,
      finishedAt: at,
    };
    expect(roundTrip(VerificationRun, error)).toEqual(error);
    // A check has both or neither.
    expect(() => VerificationCheckResult.parse({ ...preflightCheck, headSha: sha })).toThrow();
    expect(() => VerificationCheckResult.parse({ ...check, prNumber: null })).toThrow();
  });

  it("says what confirmed a finding only when it is addressed, and why only when dismissed", () => {
    expect(() => VerificationFinding.parse({ ...outsideFinding, state: "open" })).toThrow();
    expect(() =>
      VerificationFinding.parse({ ...finding, state: "possibly_addressed", confirmedBy: "person" }),
    ).toThrow();
    expect(() =>
      VerificationFinding.parse({ ...finding, dismissedReason: "false positive" }),
    ).toThrow();
    const dismissed = { ...finding, state: "dismissed", dismissedReason: "false positive" };
    expect(roundTrip(VerificationFinding, dismissed)).toEqual(dismissed);
  });

  it("reads rows stored under phase 1's contract with the new fields' defaults", () => {
    const strip = <T extends object>(v: T, keys: string[]) =>
      Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)));
    expect(
      VerificationRun.parse(
        strip(run, [
          "origin",
          "changeClass",
          "reviewerUsed",
          "outside",
          "outsideUnread",
          "changeKey",
          "cause",
          "factoryItemId",
          "factoryStage",
          "sourceSeq",
          "pushDocsOnly",
        ]),
      ),
    ).toEqual({
      ...run,
      changeClass: null,
      reviewerUsed: null,
      outside: false,
    });
    expect(
      VerificationFixRound.parse(strip(fix, ["origin", "kind", "findings", "sourceSeq", "update"])),
    ).toEqual(fix);
    expect(
      VerificationCheckResult.parse(strip(check, ["durationApproximate", "sourceSeq"])),
    ).toEqual(check);
    expect(
      VerificationFinding.parse(
        strip(finding, ["touchedBy", "confirmedBy", "dismissedReason", "reportedAt"]),
      ),
    ).toEqual(finding);
    expect(VerificationLesson.parse(strip(lesson, ["origin", "importedFrom"]))).toEqual(lesson);
    expect(VerificationOverride.parse(strip(override, ["origin"]))).toEqual(override);
    expect(
      VerificationEscape.parse(strip(escapeRow, ["origin", "state", "dismissedReason"])),
    ).toEqual(escapeRow);
  });

  it("round-trips the reviewer's submission, the settings patch and the mode view", () => {
    const sub = {
      verdict: "request_changes",
      summary: "Needs a test",
      criteria: [{ criterion: "Does X", met: false }],
      vision: { aligned: true },
      tests: { adequate: false },
      security: { concerns: [] },
      lessons: [{ text: "Add a test with each fix.", cause: "missing_tests" }],
      findings: [{ cause: "missing_tests", path: "src/a.ts", text: "No test" }],
    };
    expect(roundTrip(VerificationReviewSubmission, sub)).toMatchObject(sub);
    expect(
      VerificationReviewSubmission.safeParse({ ...sub, findings: [{ cause: "nope", text: "x" }] })
        .success,
    ).toBe(false);
    expect(roundTrip(VerificationSettingsPatch, { mode: true })).toEqual({ mode: true });
    // Only the mode and the confirmed tools: nothing else rides in through the route.
    expect(VerificationSettingsPatch.safeParse({ mode: true, ciChecks: null }).success).toBe(false);
    expect(VerificationSettingsPatch.safeParse({}).success).toBe(false);
    const tools = { outsideReviewers: ["CodeQL", "greptile-apps[bot]"], confirm: true };
    expect(roundTrip(VerificationSettingsPatch, tools)).toEqual(tools);
    // Tools are taken only with a confirmation.
    expect(VerificationSettingsPatch.safeParse({ outsideReviewers: ["CodeQL"] }).success).toBe(
      false,
    );
    expect(roundTrip(VerificationFindingConfirm, {})).toEqual({ note: "" });
    const view = { projectId: "p1", mode: true, active: false, blocked: "why", record: null };
    const off = { test: null, testRelated: null, confirmedAt: null };
    expect(roundTrip(VerificationModeView, view)).toEqual({
      ...view,
      chosen: false,
      reviewByClass: {},
      localTests: off,
    });
    expect(VerificationProjectSettings.parse({}).smallChangeLines).toBe(50);
  });

  it("takes the reviewer per change class, never for a sensitive change (phase 4b)", () => {
    expect(VerificationProjectSettings.parse({}).reviewByClass).toEqual({});
    const byClass = {
      docs_only: { model: "haiku", effort: "low" },
      ordinary: { model: null, effort: "high" },
    };
    expect(roundTrip(VerificationSettingsPatch, { reviewByClass: byClass })).toEqual({
      reviewByClass: byClass,
    });
    expect(
      roundTrip(VerificationProjectSettings, { reviewByClass: byClass }).reviewByClass,
    ).toEqual(byClass);
    // An empty record clears every class.
    expect(roundTrip(VerificationSettingsPatch, { reviewByClass: {} })).toEqual({
      reviewByClass: {},
    });
    const bad = (reviewByClass: unknown) =>
      VerificationSettingsPatch.safeParse({ reviewByClass }).success;
    // A sensitive change always keeps the factory's reviewer: no key for it.
    expect(bad({ sensitive: { model: "haiku", effort: "low" } })).toBe(false);
    expect(bad({ small: { model: "haiku", effort: "nope" } })).toBe(false);
    expect(bad({ small: { model: "", effort: null } })).toBe(false);
    expect(bad({ small: { model: null, effort: null, provider: "codex" } })).toBe(false);
    const view = {
      projectId: "p1",
      mode: false,
      chosen: true,
      active: false,
      blocked: null,
      record: null,
      reviewByClass: byClass,
      localTests: { test: "make test", testRelated: null, confirmedAt: "2026-12-17T10:00:00.000Z" },
    };
    expect(roundTrip(VerificationModeView, view)).toEqual(view);
  });

  it("round-trips every record kind", () => {
    const payloads: [VerificationRecord["kind"], unknown][] = [
      ["run.started", run],
      ["check.finished", check],
      ["run.finished", { ...run, state: "needs_person", finishedAt: at }],
      ["run.finished", { ...run, state: "not_verified", finishedAt: at }],
      ["fix.started", fix],
      [
        "fix.finished",
        { ...fix, finishedAt: at, outcome: "pushed", newHead: sha, turnedGreen: ["review"] },
      ],
      ["override.recorded", override],
      ["escape.recorded", escapeRow],
      ["flaky.recorded", { check: "ci", items: ["x"], runId: "run-1" }],
      ["lesson.recorded", lesson],
      ["lesson.changed", { ...lesson, state: "retired" }],
      ["mode.changed", { mode: true, by: "person" }],
      ["finding.recorded", finding],
      ["finding.changed", outsideFinding],
      ["run.started", preflight],
      ["check.finished", preflightCheck],
      ["run.finished", { ...preflight, state: "failed", finishedAt: at }],
      ["review.recorded", storedReview],
      ["review.recorded", { ...storedReview, scope: "delta", deltaFrom: "b".repeat(40), chain: 2 }],
      ["audit.recorded", storedAudit],
      ["audit.recorded", { ...storedAudit, ok: true, detail: "`pnpm audit` passed" }],
    ];
    payloads.forEach(([kind, payload], i) => {
      const record = { seq: i + 1, at, projectId: "p1", kind, payload };
      expect(roundTrip(VerificationRecord, record)).toEqual(record);
    });
  });

  it("refuses a stored audit without an input key or with an over-long detail", () => {
    expect(() => VerificationAudit.parse({ ...storedAudit, inputKey: "" })).toThrow();
    expect(() =>
      VerificationAudit.parse({
        ...storedAudit,
        detail: "x".repeat(VERIFICATION_AUDIT_DETAIL_MAX + 1),
      }),
    ).toThrow();
    expect(VERIFICATION_AUDIT_REUSE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("keeps a stored review's scope, the head it extends and its chain consistent", () => {
    expect(VerificationReview.parse(storedReview).chain).toBe(0);
    // A delta names the head it extends and counts at least one; a whole review neither.
    expect(() => VerificationReview.parse({ ...storedReview, scope: "delta" })).toThrow();
    expect(() => VerificationReview.parse({ ...storedReview, chain: 1 })).toThrow();
    expect(() => VerificationReview.parse({ ...storedReview, deltaFrom: sha })).toThrow();
    // No more than two delta reviews in a row.
    expect(() =>
      VerificationReview.parse({
        ...storedReview,
        scope: "delta",
        deltaFrom: sha,
        chain: VERIFICATION_MAX_DELTA_CHAIN + 1,
      }),
    ).toThrow();
  });

  it("refuses a started run that isn't running, a finished one that is, and another project", () => {
    const rec = (kind: string, payload: unknown, projectId = "p1") => ({
      seq: 1,
      at,
      projectId,
      kind,
      payload,
    });
    expect(() =>
      VerificationRecord.parse(rec("run.started", { ...run, state: "passed", finishedAt: at })),
    ).toThrow();
    expect(() =>
      VerificationRecord.parse(rec("run.started", { ...run, finishedAt: at })),
    ).toThrow();
    expect(() => VerificationRecord.parse(rec("run.finished", run))).toThrow();
    expect(() =>
      VerificationRecord.parse(rec("run.finished", { ...run, state: "passed", finishedAt: null })),
    ).toThrow();
    for (const [kind, payload] of [
      ["run.started", run],
      ["check.finished", check],
      ["override.recorded", override],
      ["escape.recorded", escapeRow],
      ["lesson.recorded", lesson],
    ] as const) {
      expect(() => VerificationRecord.parse(rec(kind, payload, "p2"))).toThrow(/project/);
    }
    // Payloads without a project of their own take the record's.
    expect(VerificationRecord.parse(rec("fix.started", fix, "p2")).projectId).toBe("p2");
  });

  it("refuses a payload of another kind, and limits", () => {
    expect(() =>
      VerificationRecord.parse({
        seq: 1,
        at,
        projectId: "p1",
        kind: "run.started",
        payload: check,
      }),
    ).toThrow();
    expect(() =>
      VerificationRecord.parse({
        seq: 0,
        at,
        projectId: "p1",
        kind: "mode.changed",
        payload: { mode: true, by: "person" },
      }),
    ).toThrow();
    expect(() =>
      VerificationRecord.parse({
        seq: 1,
        at,
        projectId: "p1",
        kind: "mode.changed",
        payload: { mode: true, by: "pm" },
      }),
    ).toThrow();
    expect(() => VerificationCheckResult.parse({ ...check, detail: "x".repeat(501) })).toThrow();
    expect(() =>
      VerificationCheckResult.parse({ ...check, flakyItems: Array(21).fill("a") }),
    ).toThrow();
    expect(() => VerificationLesson.parse({ ...lesson, text: "x".repeat(301) })).toThrow();
    expect(() => VerificationCheckResult.parse({ ...check, cause: "made_up" })).toThrow();
  });
});

describe("verification settings and measures", () => {
  it("fills every default for an empty project", () => {
    const settings = VerificationProjectSettings.parse({});
    expect(settings).toEqual({
      mode: false,
      modeChosenAt: null,
      modeNoticeAt: null,
      smallChangeLines: 50,
      localTests: { test: null, testRelated: null, confirmedAt: null },
      ciCauseNames: DEFAULT_VERIFICATION_CI_CAUSE_NAMES,
      ciChecks: null,
      waitForReviewMinutes: 10,
      stallMinutes: 30,
      ciPendingMinutes: 120,
      outsideReviewers: { names: [], confirmedAt: null },
      reviewByClass: {},
    });
    // The defaults are a copy: changing one project's doesn't change another's.
    settings.ciCauseNames.lint?.push("biome");
    expect(VerificationProjectSettings.parse({}).ciCauseNames.lint).toEqual(["lint"]);
  });

  it("round-trips the settings file", () => {
    const file = {
      version: 1,
      projects: {
        p1: {
          ...VerificationProjectSettings.parse({ mode: true }),
          localTests: { test: "pnpm test", testRelated: "pnpm vitest related", confirmedAt: at },
          ciChecks: { names: ["CI result"], source: "person", confirmedAt: at },
        },
      },
    };
    expect(roundTrip(VerificationSettingsFile, file)).toEqual(file);
    // A list filled from branch protection keeps the app each required check must come from.
    const fromProtection = {
      ...file,
      projects: {
        p1: {
          ...file.projects.p1,
          ciChecks: {
            names: ["CI result", "external"],
            source: "branch_protection",
            appIds: { "CI result": 15368 },
            confirmedAt: null,
          },
        },
      },
    };
    expect(roundTrip(VerificationSettingsFile, fromProtection)).toEqual(fromProtection);
    expect(() =>
      VerificationSettingsFile.parse({
        version: 1,
        projects: { p1: { ciChecks: { names: [], source: "somewhere", confirmedAt: null } } },
      }),
    ).toThrow();
    expect(VerificationSettingsFile.parse({ version: 1 })).toEqual({ version: 1, projects: {} });
    expect(() => VerificationSettingsFile.parse({ version: 2, projects: {} })).toThrow();
  });

  it("round-trips the tools' inputs, the record status and its marker", () => {
    expect(roundTrip(VerifyPullRequestInput, { number: 3, reason: "before merge" })).toEqual({
      number: 3,
      reason: "before merge",
    });
    expect(() => VerifyPullRequestInput.parse({ number: 0 })).toThrow();
    expect(() => VerifyPullRequestInput.parse({ number: 1, reason: "x".repeat(201) })).toThrow();
    expect(roundTrip(GetVerificationInput, { number: 3 })).toEqual({ number: 3 });
    expect(roundTrip(VerificationRecordStatus, { state: "newer", reason: "why" })).toEqual({
      state: "newer",
      reason: "why",
    });
    expect(roundTrip(VerificationRecordMarkerFile, { version: 1, createdAt: at })).toEqual({
      version: 1,
      createdAt: at,
    });
    const named = { version: 1 as const, createdAt: at, recordId: "rec-1" };
    expect(roundTrip(VerificationRecordMarkerFile, named)).toEqual(named);
    expect(VerificationRecordMarkerFile.safeParse({ ...named, recordId: "" }).success).toBe(false);
  });

  it("round-trips measures, with null for empty denominators", () => {
    const measures = {
      finishedPrs: 0,
      verifiedPrs: 0,
      firstPassRate: null,
      timeToVerified: { medianMs: null, p90Ms: null },
      timeToFirstFeedbackMs: null,
      costPerVerifiedUsd: null,
      fixRounds: { mean: null, zero: 0, one: 0, twoOrMore: 0, limitReached: 0 },
      failuresByCheck: { ci: 2 },
      failuresByCause: { test_failure: 2 },
      reuseRate: null,
      flakyRate: 0.1,
      overrides: { accept: 0, acknowledge: 1, merged_unverified: 0 },
      escapes: { count: 0, verifiedMerges: 0, rate: null, byCheck: { unknown: 1 } },
      slowestChecks: [{ check: "ci", results: 2, p50Ms: 10, p90Ms: 20 }],
    };
    expect(roundTrip(VerificationMeasures, measures)).toEqual(measures);
    expect(() => VerificationMeasures.parse({ ...measures, firstPassRate: 1.5 })).toThrow();
  });
});
