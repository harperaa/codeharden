import type {
  VerificationEscape,
  VerificationPage,
  VerificationProjectView,
} from "@codeden/contracts";

/**
 * The mock Verification page's phase 3b figures (`docs/codeharden-verification-page.md`):
 * waiting, process, caught before the pull request, CI on docs-only pushes, classes, factory vs
 * verification, outside review with its tools, and one fix-forward candidate. Made up.
 */

const M = 60_000;
const DAY_MS = 24 * 60 * M;

/** The storefront project's 3b headings, scaled to the window like its other figures. */
export function storefront3b(now: Date, scale: number): Partial<VerificationProjectView> {
  const n = (v: number) => Math.max(1, Math.round(v * scale));
  const candidate: VerificationEscape = {
    id: "esc-ff-118",
    projectId: "p-storefront",
    origin: "verification",
    prNumber: 118,
    mergeSha: "f".repeat(40),
    source: "fix_forward",
    ref: 133,
    state: "candidate",
    shouldHaveCaught: "unknown",
    cause: "other",
    note: "#133 says it fixes #118: Fix the cart badge count after removing an item",
    dismissedReason: null,
    at: new Date(now.getTime() - DAY_MS).toISOString(),
  };
  return {
    escapeCandidates: [candidate],
    process: [
      { cause: "approval_wait", count: n(14), waitedMs: n(14) * 6 * M },
      { cause: "stopped_resumed", count: n(2), waitedMs: n(2) * 35 * M },
      { cause: "merge_conflict", count: n(3), waitedMs: n(3) * 22 * M },
      { cause: "push_after_ready", count: n(2), waitedMs: n(2) * 18 * M },
      { cause: "builder_restarted", count: 1, waitedMs: 4 * M },
    ],
    waiting: {
      needsPerson: { count: n(5), medianMs: 95 * M, p90Ms: 7 * 60 * M },
      verifiedToMerge: { count: n(30), medianMs: 25 * M, p90Ms: 3 * 60 * M },
      approvals: {
        count: n(14),
        totalMs: n(14) * 6 * M,
        medianMs: 4 * M,
        byClass: {
          compound: { count: n(6), totalMs: n(6) * 8 * M },
          package_manager: { count: n(4), totalMs: n(4) * 5 * M },
          network: { count: n(3), totalMs: n(3) * 4 * M },
          git: { count: 1, totalMs: 2 * M },
        },
      },
    },
    caughtBefore: { failed: n(9), caught: n(7), rate: 7 / 9 },
    ciDocsOnly: { headsWithCi: n(48), docsOnlyWithCi: n(5), rate: 5 / 48, ciMs: n(5) * 7 * M },
    classes: [
      {
        changeClass: "docs_only",
        finishedPrs: n(4),
        firstPassRate: 1,
        costPerVerifiedUsd: 0.21,
        verifiedMerges: n(4),
        escapes: 0,
        escapeRate: 0,
      },
      {
        changeClass: "small",
        finishedPrs: n(13),
        firstPassRate: 0.77,
        costPerVerifiedUsd: 1.12,
        verifiedMerges: n(13),
        escapes: 0,
        escapeRate: 0,
      },
      {
        changeClass: "ordinary",
        finishedPrs: n(16),
        firstPassRate: 0.5,
        costPerVerifiedUsd: 2.4,
        verifiedMerges: n(15),
        escapes: 1,
        escapeRate: 1 / n(15),
      },
      {
        changeClass: "sensitive",
        finishedPrs: n(4),
        firstPassRate: 0.25,
        costPerVerifiedUsd: 3.9,
        verifiedMerges: n(3),
        escapes: 0,
        escapeRate: 0,
      },
    ],
    origins: [
      {
        origin: "factory",
        finishedPrs: n(21),
        firstPassRate: 0.52,
        costPerVerifiedUsd: 2.05,
        fixRoundsMean: 0.9,
      },
      {
        origin: "verification",
        finishedPrs: n(37),
        firstPassRate: 0.62,
        costPerVerifiedUsd: 1.84,
        fixRoundsMean: 0.6,
      },
    ],
    outside: {
      confirmed: ["greptile-apps[bot]"],
      seen: ["CodeQL", "coderabbitai[bot]", "greptile-apps[bot]"],
      tools: [
        {
          tool: "greptile-apps[bot]",
          findings: n(11),
          open: 1,
          addressed: n(7),
          possiblyAddressed: 1,
          dismissed: n(2),
        },
      ],
      possiblyAddressed: [
        {
          id: "of-129-1",
          prNumber: 129,
          tool: "greptile-apps[bot]",
          path: "src/cart/total.ts",
          url: null,
          text: "The rounding here drops the last cent when the discount is a percentage.",
        },
      ],
    },
    factoryWithoutHead: 1,
    // Phase 4b: two pull requests that both change the lockfile, one that shares nothing.
    mergeOrder: [
      { prNumber: 134, headSha: "d4e5f60", after: [], advice: null, filesUnknown: false },
      { prNumber: 133, headSha: "a1b2c3d", after: [], advice: null, filesUnknown: false },
      {
        prNumber: 135,
        headSha: "b2c3d4e",
        after: [{ prNumber: 133, files: ["pnpm-lock.yaml"], clashGroup: "dependencies" }],
        advice:
          "merge #133 first; #135 will then need bringing up to date (both change pnpm-lock.yaml)",
        filesUnknown: false,
      },
    ],
  };
}

/** The All projects line's 3b figures. */
export function all3b(scale: number): Partial<VerificationPage["all"]> {
  const n = (v: number) => Math.max(1, Math.round(v * scale));
  return {
    waiting: {
      needsPerson: { count: n(6), medianMs: 80 * M, p90Ms: 6 * 60 * M },
      verifiedToMerge: { count: n(41), medianMs: 22 * M, p90Ms: 3 * 60 * M },
      approvals: { count: n(17), totalMs: n(17) * 6 * M, medianMs: 4 * M, byClass: {} },
    },
    caughtBefore: { failed: n(11), caught: n(8), rate: 8 / 11 },
    ciDocsOnly: { headsWithCi: n(62), docsOnlyWithCi: n(6), rate: 6 / 62, ciMs: n(6) * 7 * M },
    origins: [
      {
        origin: "factory",
        finishedPrs: n(21),
        firstPassRate: 0.52,
        costPerVerifiedUsd: 2.05,
        fixRoundsMean: 0.9,
      },
      {
        origin: "verification",
        finishedPrs: n(49),
        firstPassRate: 0.66,
        costPerVerifiedUsd: 1.64,
        fixRoundsMean: 0.5,
      },
    ],
  };
}
