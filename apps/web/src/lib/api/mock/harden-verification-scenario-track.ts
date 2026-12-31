import type {
  VerificationHeadChecks,
  VerificationNightly,
  VerificationProjectView,
  VerificationReleaseStep,
  VerificationReleaseView,
  VerificationSyncView,
  VerificationTrackedCheck,
  VerificationTrackState,
} from "@codeden/contracts";

/**
 * The mock Verification page with releases, nightly runs and syncs (`?verification=releases`,
 * `docs/codeharden-verification-page.md`): one release under way, one partly published before
 * it, one that failed at npm and is history, and one that passed. Made up.
 */

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const REPO = "https://github.com/acme/storefront";
const sha = (c: string) => c.repeat(40);
const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString();

function check(
  name: string,
  state: VerificationTrackState,
  over: Partial<VerificationTrackedCheck> = {},
): VerificationTrackedCheck {
  const ran = state === "passed" || state === "failed";
  return {
    name,
    group: "CI",
    state,
    why: null,
    url: state === "missing" ? null : `${REPO}/actions/runs/1/job/${name.length}`,
    startedAt: ran || state === "running" ? iso(50 * MIN) : null,
    finishedAt: ran ? iso(44 * MIN) : null,
    attempt: 1,
    ...over,
  };
}

/** Every check of a pull request's head: one failed, one missing, some skipped with why. */
export function mockHeadChecks(
  projectId: string,
  prNumber: number,
  over: Partial<VerificationHeadChecks> = {},
): VerificationHeadChecks {
  return {
    projectId,
    headSha: sha("a"),
    prNumber,
    readAt: iso(MIN),
    settled: true,
    checks: [
      check("Test (2/3)", "failed", { attempt: 2 }),
      check("Build and install", "missing", {
        why: "It was expected on this commit and never reported.",
      }),
      check("CI result", "passed"),
      check("CodeQL", "passed", { group: "github-advanced-security", attempt: null }),
      check("Test (1/3)", "passed"),
      check("Test (3/3)", "passed"),
      check("Typecheck and lint", "passed"),
      check("No looser classifier verdicts", "skipped", {
        group: "Classifier comparison",
        url: null,
        attempt: null,
        why: "Its workflow's path or branch filter leaves this change out.",
      }),
      check("Playwright end-to-end", "skipped", {
        group: "Nightly end-to-end",
        why: "Runs nightly on main, not on pull requests. The last run there: passed.",
      }),
    ],
    sync: false,
    labels: [],
    seen: null,
    ...over,
  };
}

type StepStates = Partial<Record<string, VerificationTrackState>>;

function steps(states: StepStates, why: Partial<Record<string, string>>) {
  const all: Array<[string, string, VerificationReleaseStep["group"]]> = [
    ["ci", "CI result", "checks"],
    ["codeql", "CodeQL", "checks"],
    ["nightly", "Nightly end-to-end", "checks"],
    ["package_build", "Package build and packed install", "package"],
    ["tarball", "Tarball checks", "package"],
    ["npm_publish", "npm publish", "npm"],
    ["npm_latest", "npm `latest`", "npm"],
    ["npx_start", "Starts with npx", "npm"],
    ["installers_macos_build", "macOS installers: build", "installers"],
    ["installers_macos_signing", "macOS installers: signing", "installers"],
    ["installers_macos_launch", "macOS installers: launch check", "installers"],
    ["installers_windows_build", "Windows installers: build", "installers"],
    ["installers_windows_launch", "Windows installers: launch check", "installers"],
    ["installers_linux_build", "Linux installers: build", "installers"],
    ["installers_linux_launch", "Linux installers: launch check", "installers"],
    ["github_release", "GitHub release with its files", "github"],
  ];
  return all.map(([id, label, group]): VerificationReleaseStep => {
    const c = check(label, states[id] ?? "passed", { why: why[id] ?? null });
    const { state, url, startedAt, finishedAt, attempt } = c;
    return { id, label, group, state, why: c.why, url, startedAt, finishedAt, attempt };
  });
}

function release(
  tag: string,
  daysAgo: number,
  over: Partial<VerificationReleaseView>,
  states: StepStates = {},
  why: Partial<Record<string, string>> = {},
): VerificationReleaseView {
  const commit = sha(tag.slice(-1));
  return {
    projectId: "p-storefront",
    tag,
    version: tag.slice(1),
    commit,
    codeCommit: sha("c"),
    taggedAt: iso(daysAgo * DAY + 40 * MIN),
    startedBy: { login: "sam", how: "terminal" },
    state: "passed",
    failedStep: null,
    todo: null,
    steps: steps(states, why),
    rehearsal: null,
    url: `${REPO}/releases/tag/${tag}`,
    lastActivityAt: iso(daysAgo * DAY),
    needsYou: false,
    supersededBy: null,
    checks: mockHeadChecks("p-storefront", 1, {
      prNumber: null,
      headSha: commit,
      checks: [
        check("Build and install", "passed"),
        check("CI result", "passed"),
        check("Typecheck and lint", "passed"),
        check("Test (…/…)", "skipped", {
          why: "Its condition leaves it out on a push: it runs on pull requests.",
        }),
      ],
    }),
    ...over,
  };
}

const TERMINAL = "Published from a terminal: its own checks aren't recorded on GitHub.";
const APPROVAL = "Waiting for the owner's approval on GitHub.";

function nightly(runId: number, daysAgo: number, state: VerificationTrackState) {
  const run: VerificationNightly = {
    projectId: "p-storefront",
    runId,
    attempt: 1,
    headSha: sha("c"),
    event: "schedule",
    startedBy: null,
    state,
    startedAt: iso(daysAgo * DAY + 9 * 60 * MIN),
    finishedAt: iso(daysAgo * DAY + 8 * 60 * MIN),
    url: `${REPO}/actions/runs/${runId}`,
    jobs: [
      check("Real-browser and real-process suites", "passed", { group: "Nightly end-to-end" }),
      check("Playwright end-to-end", state, { group: "Nightly end-to-end" }),
    ],
  };
  return run;
}

function sync(prNumber: number, over: Partial<VerificationSyncView>): VerificationSyncView {
  return {
    prNumber,
    title: "Sync upstream",
    url: `${REPO}/pull/${prNumber}`,
    headSha: sha("d"),
    state: "running",
    stage: "3 checks still going.",
    reviews: [{ name: "Second sync review", verdict: "none yet", at: null, url: null }],
    updatedAt: iso(30 * MIN),
    checks: mockHeadChecks("p-storefront", prNumber, {
      sync: true,
      settled: false,
      checks: [
        check("Test (1/3)", "running"),
        check("Test (2/3)", "running"),
        check("CI result", "queued"),
        check("Sync quarantine", "skipped", {
          group: null,
          url: null,
          why: "It is reported once the second review has approved the sync.",
        }),
      ],
    }),
    ...over,
  };
}

/** The storefront project's followed work. */
export function storefrontTrack(): Partial<VerificationProjectView> {
  const partly = "v2026.1229.0915";
  return {
    releases: [
      release(
        "v2026.1230.1149",
        0,
        {
          state: "running",
          rehearsal: {
            state: "passed",
            startedBy: "sam",
            startedAt: iso(35 * MIN),
            url: `${REPO}/actions/runs/2`,
          },
          url: null,
        },
        {
          tarball: "not_recorded",
          npx_start: "not_recorded",
          installers_macos_build: "waiting",
          installers_macos_signing: "waiting",
          installers_macos_launch: "waiting",
          installers_windows_build: "waiting",
          installers_windows_launch: "waiting",
          github_release: "queued",
        },
        {
          tarball: TERMINAL,
          npx_start: TERMINAL,
          installers_macos_build: APPROVAL,
          installers_macos_signing: APPROVAL,
          installers_macos_launch: APPROVAL,
          installers_windows_build: APPROVAL,
          installers_windows_launch: APPROVAL,
        },
      ),
      release(
        partly,
        1,
        {
          state: "partly_published",
          failedStep: "npm publish",
          needsYou: true,
          todo: `Publish ${partly} to npm: scripts/harden/publish.sh on a clean checkout of the tag.`,
        },
        { npm_publish: "missing", npm_latest: "missing", npx_start: "missing", tarball: "missing" },
        { npm_publish: "npm doesn't have this version." },
      ),
      release(
        "v2026.1227.1602",
        3,
        {},
        { tarball: "not_recorded", npx_start: "not_recorded" },
        { tarball: TERMINAL, npx_start: TERMINAL },
      ),
      release(
        "v2026.1226.1010",
        4,
        { state: "failed", failedStep: "npm publish", supersededBy: "v2026.1227.1602" },
        { npm_publish: "failed" },
      ),
    ],
    releasesReadAt: iso(2 * MIN),
    nightlies: [nightly(902, 0, "passed"), nightly(901, 1, "failed")],
    syncs: [
      sync(141, { title: "Sync upstream to 0.18.0" }),
      sync(139, {
        title: "Sync upstream to 0.17.2",
        state: "needs_you",
        stage: "Approved by the review: the owner decides the merge.",
        reviews: [{ name: "Second sync review", verdict: "approved", at: iso(DAY), url: null }],
        checks: mockHeadChecks("p-storefront", 139, {
          sync: true,
          checks: [
            check("Test (1/3)", "passed"),
            check("Test (2/3)", "passed"),
            check("Test (3/3)", "passed"),
            check("CI result", "passed"),
            check("Sync quarantine", "passed", { group: null, url: null, attempt: null }),
          ],
        }),
      }),
    ],
    prs: [
      {
        prNumber: 131,
        title: "Keep the cart when signing in",
        url: `${REPO}/pull/131`,
        headSha: sha("a"),
        state: "open",
        counts: { passed: 5, failed: 1, missing: 1, skipped: 2 },
        ciPassed: null,
      },
      {
        prNumber: 138,
        title: "Show the delivery date at checkout",
        url: `${REPO}/pull/138`,
        headSha: sha("f"),
        state: "open",
        counts: { passed: 7, skipped: 2 },
        ciPassed: true,
      },
      {
        prNumber: 137,
        title: "Describe the checkout API",
        url: `${REPO}/pull/137`,
        headSha: sha("e"),
        state: "merged",
        counts: { passed: 7, skipped: 2 },
        ciPassed: null,
      },
    ],
  };
}
