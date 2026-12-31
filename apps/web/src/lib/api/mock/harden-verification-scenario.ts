import type {
  VerificationCheckName,
  VerificationEscape,
  VerificationMeasures,
  VerificationOpenItem,
  VerificationPage,
  VerificationPageDays,
  VerificationProjectView,
  VerificationTrendPoint,
} from "@codeden/contracts";
import {
  VerificationPage as PageSchema,
  VerificationProjectView as ProjectSchema,
  VerificationPrRuns,
} from "@codeden/contracts";
import { all3b, storefront3b } from "./harden-verification-scenario-3b";
import { storefrontTrack } from "./harden-verification-scenario-track";

/**
 * The mock client's Verification page (`VITE_CODEDEN_MOCK=1`, `docs/codeharden-verification-page.md`):
 * made-up figures for the mock world's projects. `?verification=empty|open|releases` in the
 * address picks another scenario when the app loads: no runs yet, one project with one pull
 * request that needs you, or that project with releases, nightly runs and syncs. The default shows several projects with every kind of figure.
 */
export type VerificationVariant = "rich" | "empty" | "open" | "releases";

export function verificationVariantFromUrl(): VerificationVariant {
  if (typeof window === "undefined") return "rich";
  const asked = new URLSearchParams(window.location.search).get("verification");
  return asked === "empty" || asked === "open" || asked === "releases" ? asked : "rich";
}

const DAY_MS = 24 * 60 * 60 * 1000;
const sha = (c: string) => c.repeat(40);

function emptyMeasures(): VerificationMeasures {
  return {
    finishedPrs: 0,
    verifiedPrs: 0,
    firstPassRate: null,
    timeToVerified: { medianMs: null, p90Ms: null },
    timeToFirstFeedbackMs: null,
    costPerVerifiedUsd: null,
    fixRounds: { mean: null, zero: 0, one: 0, twoOrMore: 0, limitReached: 0 },
    failuresByCheck: {},
    failuresByCause: {},
    reuseRate: null,
    flakyRate: null,
    overrides: { accept: 0, acknowledge: 0, merged_unverified: 0 },
    escapes: { count: 0, verifiedMerges: 0, rate: null, byCheck: {} },
    slowestChecks: [],
  };
}

function range(days: number, now: Date): string[] {
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(now.getTime() - (days - 1 - i) * DAY_MS);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
}

/** A smooth made-up day series: a gap every so often, a rate that drifts upward. */
function trend(days: string[], seed: number): VerificationTrendPoint[] {
  return days.map((day, i) => {
    const finished = (i * 7 + seed) % 5 === 0 ? 0 : 1 + ((i + seed) % 4);
    return {
      day,
      finishedPrs: finished,
      firstPassRate: finished ? Math.min(1, 0.45 + 0.01 * i + ((seed + i) % 3) * 0.08) : null,
      timeToVerifiedMs: finished ? (30 + ((i * 13 + seed) % 40)) * 60_000 : null,
      costPerVerifiedUsd: finished ? 1.2 + ((i * 5 + seed) % 9) / 10 : null,
    };
  });
}

function measures(over: Partial<VerificationMeasures>): VerificationMeasures {
  return { ...emptyMeasures(), ...over };
}

function openItem(over: Partial<VerificationOpenItem>, now: Date): VerificationOpenItem {
  return {
    prNumber: 1,
    runId: `run-${over.prNumber ?? 1}`,
    headSha: sha("a"),
    state: "needs_person",
    why: null,
    failures: [],
    fixRounds: 0,
    startedAt: new Date(now.getTime() - 3 * 60 * 60_000).toISOString(),
    finishedAt: new Date(now.getTime() - 2 * 60 * 60_000).toISOString(),
    accepted: false,
    ...over,
  };
}

function escapeRow(over: Partial<VerificationEscape>, now: Date): VerificationEscape {
  return {
    id: `esc-${over.prNumber ?? 1}`,
    projectId: "p-storefront",
    origin: "verification",
    prNumber: 1,
    mergeSha: sha("c"),
    source: "issue",
    ref: null,
    shouldHaveCaught: "unknown",
    cause: "other",
    note: "",
    state: "confirmed",
    dismissedReason: null,
    at: new Date(now.getTime() - 2 * DAY_MS).toISOString(),
    ...over,
  };
}

function project(
  projectId: string,
  over: Partial<VerificationProjectView>,
  days: string[],
): VerificationProjectView {
  return ProjectSchema.parse({
    projectId,
    mode: false,
    active: false,
    measures: emptyMeasures(),
    series: days.map((day) => ({
      day,
      finishedPrs: 0,
      firstPassRate: null,
      timeToVerifiedMs: null,
      costPerVerifiedUsd: null,
    })),
    causes: [],
    runs: 0,
    open: [],
    escapes: [],
    ...over,
  });
}

export function verificationScenario(variant: VerificationVariant) {
  const page = (days: VerificationPageDays): VerificationPage => PageSchema.parse(build(days));
  const build = (days: VerificationPageDays): unknown => {
    const now = new Date();
    const days_ = range(days, now);
    const base = {
      days,
      range: days_,
      generatedAt: now.toISOString(),
      record: null,
    };
    if (variant === "empty") {
      return {
        ...base,
        all: {
          measures: emptyMeasures(),
          series: trend(days_, 0).map((p) => ({
            ...p,
            finishedPrs: 0,
            firstPassRate: null,
            timeToVerifiedMs: null,
            costPerVerifiedUsd: null,
          })),
        },
        projects: [project("p-storefront", {}, days_), project("p-billing", {}, days_)],
      };
    }
    const scale = days / 30;
    const storefront = project(
      "p-storefront",
      {
        mode: true,
        active: true,
        runs: Math.round(41 * scale),
        measures: measures({
          finishedPrs: Math.round(37 * scale),
          verifiedPrs: Math.round(33 * scale),
          firstPassRate: 0.62,
          timeToVerified: { medianMs: 41 * 60_000, p90Ms: 130 * 60_000 },
          timeToFirstFeedbackMs: 9 * 60_000,
          costPerVerifiedUsd: 1.84,
          fixRounds: { mean: 0.6, zero: 22, one: 9, twoOrMore: 4, limitReached: 2 },
          failuresByCheck: { ci: 9, review: 5, ui_evidence: 4, test_results: 2 },
          failuresByCause: {
            test_failure: 9,
            criterion_unmet: 5,
            missing_ui_evidence: 4,
            lint: 3,
            type_error: 2,
          },
          reuseRate: null,
          flakyRate: 0.03,
          overrides: { accept: 2, acknowledge: 3, merged_unverified: 1 },
          escapes: { count: 1, verifiedMerges: 37, rate: 1 / 37, byCheck: { tests: 1 } },
          slowestChecks: [
            { check: "review", results: 35, p50Ms: 9 * 60_000, p90Ms: 22 * 60_000 },
            { check: "ci", results: 41, p50Ms: 7 * 60_000, p90Ms: 14 * 60_000 },
            { check: "security", results: 35, p50Ms: 40_000, p90Ms: 70_000 },
          ],
        }),
        series: trend(days_, 1),
        causes: [
          { cause: "test_failure", counts: days_.map((_, i) => (i % 4 === 0 ? 1 : 0)) },
          { cause: "criterion_unmet", counts: days_.map((_, i) => (i % 6 === 2 ? 1 : 0)) },
          { cause: "missing_ui_evidence", counts: days_.map((_, i) => (i % 7 === 3 ? 1 : 0)) },
        ],
        open: [
          openItem(
            {
              prNumber: 131,
              state: "needs_person",
              failures: [{ check: "protected_paths", cause: "protected_path" }],
            },
            now,
          ),
          openItem(
            {
              prNumber: 128,
              state: "failed",
              fixRounds: 2,
              failures: [{ check: "ci", cause: "test_failure" }],
              headSha: sha("b"),
            },
            now,
          ),
          openItem(
            {
              prNumber: 129,
              state: "failed",
              failures: [{ check: "size", cause: "oversize" }],
              headSha: sha("f"),
            },
            now,
          ),
          openItem({ prNumber: 135, state: "running", finishedAt: null, headSha: sha("d") }, now),
          openItem({ prNumber: 136, state: "running", finishedAt: null, headSha: sha("e") }, now),
        ],
        // #135 and #136 above.
        inVerification: 2,
        escapes: [
          escapeRow(
            {
              prNumber: 122,
              ref: 140,
              note: "Regression issue #140: checkout total rounds wrong",
              shouldHaveCaught: "tests",
              cause: "defect",
            },
            now,
          ),
        ],
        ...storefront3b(now, scale),
      },
      days_,
    );
    if (variant === "open" || variant === "releases") {
      const one = {
        ...storefront,
        ...(variant === "releases" ? storefrontTrack() : {}),
        open: [storefront.open[0] as VerificationOpenItem],
        inVerification: 0,
        escapes: [],
      };
      return { ...base, all: { measures: one.measures, series: one.series }, projects: [one] };
    }
    const billing = project(
      "p-billing",
      {
        mode: true,
        active: true,
        runs: Math.round(14 * scale),
        measures: measures({
          finishedPrs: Math.round(12 * scale),
          verifiedPrs: Math.round(11 * scale),
          firstPassRate: 0.75,
          timeToVerified: { medianMs: 28 * 60_000, p90Ms: 61 * 60_000 },
          costPerVerifiedUsd: 1.1,
          fixRounds: { mean: 0.3, zero: 9, one: 3, twoOrMore: 0, limitReached: 0 },
          failuresByCheck: { ci: 3, review: 1 },
          failuresByCause: { type_error: 2, test_failure: 1, defect: 1 },
          escapes: { count: 0, verifiedMerges: 11, rate: 0, byCheck: {} },
          slowestChecks: [{ check: "ci", results: 14, p50Ms: 5 * 60_000, p90Ms: 8 * 60_000 }],
        }),
        series: trend(days_, 3),
        causes: [{ cause: "type_error", counts: days_.map((_, i) => (i % 9 === 1 ? 1 : 0)) }],
        open: [
          openItem(
            {
              prNumber: 58,
              state: "not_verified",
              why: "ci: No CI check reported on this commit",
              failures: [{ check: "ci", cause: "ci_not_started" }],
            },
            now,
          ),
        ],
      },
      days_,
    );
    const notes = project("p-notes", { runs: 2 }, days_);
    return {
      ...base,
      all: {
        measures: measures({
          ...storefront.measures,
          finishedPrs: storefront.measures.finishedPrs + billing.measures.finishedPrs,
          verifiedPrs: storefront.measures.verifiedPrs + billing.measures.verifiedPrs,
          firstPassRate: 0.66,
          costPerVerifiedUsd: 1.64,
        }),
        series: trend(days_, 2),
        ...all3b(scale),
      },
      projects: [storefront, billing, notes],
    };
  };

  /** A pull request's runs, built from its open item (its state, head and failures) when it has one. */
  const prRuns = (projectId: string, prNumber: number): VerificationPrRuns => {
    const now = Date.now();
    const item = page(30)
      .projects.find((p) => p.projectId === projectId)
      ?.open.find((o) => o.prNumber === prNumber);
    const started = new Date(now - 3 * 60 * 60_000).toISOString();
    const finished =
      item?.state === "running" ? null : new Date(now - 2 * 60 * 60_000).toISOString();
    const failing = new Map((item?.failures ?? []).map((f) => [f.check, f.cause]));
    const run = {
      id: `run-${prNumber}`,
      projectId,
      origin: "verification" as const,
      prNumber,
      headSha: item?.headSha ?? sha("a"),
      changeKey: null,
      diffKey: null,
      trigger: "mode" as const,
      cause: null,
      requestedBy: { kind: "mode" as const },
      changeClass: "ordinary" as const,
      reviewerUsed: { provider: "codex", model: null, effort: null },
      outside: false,
      prSession: { sessionId: null, startedBy: null },
      full: true,
      previousRunId: null,
      state: item?.state ?? ("passed" as const),
      startedAt: started,
      finishedAt: finished,
    };
    const check = (name: VerificationCheckName, min: number) => {
      const state = failing.has(name) ? ("fail" as const) : ("pass" as const);
      return {
        id: `${prNumber}-${name}`,
        runId: run.id,
        projectId,
        prNumber,
        headSha: run.headSha,
        check: name,
        stage: name === "ci" ? 1 : name === "review" ? 2 : 0,
        state,
        escalate: false,
        detail: state === "fail" ? `Failed: ${failing.get(name) ?? "unknown"}` : "",
        cause: state === "fail" ? (failing.get(name) ?? null) : null,
        startedAt: started,
        finishedAt: new Date(Date.parse(started) + min * 60_000).toISOString(),
        durationMs: min * 60_000,
        costUsd: name === "review" ? 0.62 : null,
        tokens: null,
        inputKey: "",
        checkVersion: 1,
        reused: null,
        flaky: false,
        flakyItems: [],
        auditSkipped: null,
        actor: { kind: name === "review" ? ("model" as const) : ("code" as const) },
      };
    };
    const names = new Set<VerificationCheckName>([
      "protected_paths",
      "ci",
      "review",
      ...failing.keys(),
    ]);
    return VerificationPrRuns.parse({
      projectId,
      prNumber,
      runs: [
        {
          run,
          checks: [...names].map((n) => check(n, n === "ci" ? 7 : n === "review" ? 12 : 1)),
          fixes: [],
        },
      ],
      overrides: [],
      escapes: [],
      // #135 went over the size limit with its project manager's yes.
      sizeAllowances:
        prNumber === 135
          ? [
              {
                id: "size-135",
                projectId,
                prNumber,
                sessionId: null,
                reason: "One generated client: it can't be split",
                allowedBy: { kind: "pm", sessionId: "pm-storefront" },
                measured: { lines: 5421, files: 48 },
                ceiling: { lines: 6506, files: 58 },
                carriedFrom: null,
                at: started,
              },
            ]
          : [],
    });
  };

  return { page, prRuns };
}
