import type { GithubPr } from "@codeden/contracts";
import type { WorkflowFile } from "../../src/harden/verification/ci-filters";
import type {
  TrackCheckRun,
  TrackCommit,
  TrackGithubRelease,
  TrackHead,
  TrackJob,
  TrackNpm,
  TrackPort,
  TrackTag,
  TrackWorkflowRun,
} from "../../src/harden/verification/track/ports";

/**
 * GitHub and npm as recorded on 2026-12-30 for this repository's releases, behind a scripted
 * `TrackPort`: the job names, steps, times and files are what the APIs answered. Tests change
 * `world` and count `calls`; nothing here reaches the network.
 */

/** v2026.1230.1149: its commit, and the released code (its first parent). */
export const RELEASE_SHA = "bab8110bbc08d50328d49b5ea6f4b2b0e4bb08af";
export const CODE_SHA = "d61b8a9d7".padEnd(40, "0");
export const TAG = "v2026.1230.1149";
export const NPM_VERSION = "2026.1230.1149";
/** After everything the release did. */
export const AFTER_MS = Date.parse("2026-12-30T21:00:00.000Z");

/** How GitHub names a matrix job it skipped before making its shards. */
export const SKIPPED_SHARDS = `Test (\${{ matrix.shard }}/\${{ strategy.job-total }})`;

const RUN_URL = "https://github.com/harperaa/codeharden/actions/runs";

export function job(name: string, conclusion: string | null, patch: Partial<TrackJob> = {}) {
  const done = conclusion !== null;
  return {
    name,
    status: done ? "completed" : "in_progress",
    conclusion,
    attempt: 1,
    url: `${RUN_URL}/52796133366/job/${name.length}`,
    startedAt: "2026-12-30T19:57:54.000Z",
    finishedAt: done ? "2026-12-30T20:12:34.000Z" : null,
    steps: [],
    ...patch,
  } satisfies TrackJob;
}

const inner = (name: string, conclusion: string) => ({
  name,
  status: "completed",
  conclusion,
  startedAt: "2026-12-30T20:07:43.000Z",
  finishedAt: "2026-12-30T20:12:08.000Z",
});

/** One system's build job with its recorded steps; `failing` is the step that failed. */
export function buildJob(system: "macos" | "ubuntu" | "windows", failing?: string): TrackJob {
  const own = {
    macos: "Check the macOS signatures",
    ubuntu: "Check the Linux app starts and quits",
    windows: "Check the Windows app starts and quits",
  };
  const order = ["Build the installers", own.macos, own.ubuntu, own.windows];
  const at = failing ? order.indexOf(failing) : -1;
  const steps = order.map((name, i) => {
    const mine = i === 0 || name === own[system];
    if (!mine || (at >= 0 && i > at)) return inner(name, "skipped");
    return inner(name, name === failing ? "failure" : "success");
  });
  const name = system === "ubuntu" ? "build (ubuntu-latest)" : `build and sign (${system}-latest)`;
  return job(name, failing ? "failure" : "success", { steps });
}

export function workflowRun(id: number, patch: Partial<TrackWorkflowRun> = {}): TrackWorkflowRun {
  return {
    id,
    name: "Desktop installers",
    title: `Desktop installers ${TAG} (sign and publish)`,
    path: ".github/workflows/harden-desktop.yml",
    event: "workflow_dispatch",
    headSha: RELEASE_SHA,
    headBranch: "harden",
    status: "completed",
    conclusion: "success",
    attempt: 1,
    suiteId: id * 10,
    actor: "harperaa",
    url: `${RUN_URL}/${id}`,
    createdAt: "2026-12-30T16:52:37.000Z",
    updatedAt: "2026-12-30T20:14:30.000Z",
    ...patch,
  };
}

export const nightlyRun = (id: number, headSha: string, patch: Partial<TrackWorkflowRun> = {}) =>
  workflowRun(id, {
    name: "Nightly end-to-end",
    title: "Nightly end-to-end",
    path: ".github/workflows/harden-e2e.yml",
    headSha,
    updatedAt: "2026-12-30T16:47:00.000Z",
    createdAt: "2026-12-30T16:10:00.000Z",
    ...patch,
  });

export const nightlyJobs = (failed?: string): TrackJob[] =>
  ["Real-browser and real-process suites", "Playwright end-to-end", "Report to the issue"].map(
    (name) => job(name, name === failed ? "failure" : "success"),
  );

/** The jobs of the signed run that published v2026.1230.1149. */
export const desktopJobs = (): TrackJob[] => [
  job("Check the tag", "success"),
  buildJob("ubuntu"),
  buildJob("macos"),
  buildJob("windows"),
  job("Attach to the release and publish it", "success"),
];

/** A real run of "Release CodeHarden" (`harden-release.yml`). */
export const releaseRun = (id: number, patch: Partial<TrackWorkflowRun> = {}) =>
  workflowRun(id, {
    name: "Release CodeHarden",
    title: `Release ${TAG} (sign and publish)`,
    path: ".github/workflows/harden-release.yml",
    ...patch,
  });

/** Its jobs and the steps read from them, as the workflow file names them. */
export function releaseJobs(): TrackJob[] {
  const build = (os: string, ran: string[]) =>
    job(`Build (${os}-latest)`, "success", {
      steps: [
        "Build the installers",
        "Build the macOS app",
        "Check the Linux app starts and quits",
        "Check the Windows app starts and quits",
      ].map((name) => inner(name, ran.includes(name) ? "success" : "skipped")),
    });
  return [
    job("Check the release", "success"),
    job("Wait for the tests of this code", "success"),
    job("Unit tests (1/3)", "success"),
    job("Unit tests (2/3)", "success"),
    job("Unit tests (3/3)", "success"),
    job("Pack the npm package", "success"),
    build("windows", ["Build the installers", "Check the Windows app starts and quits"]),
    build("macos", ["Build the macOS app"]),
    build("ubuntu", ["Build the installers", "Check the Linux app starts and quits"]),
    job("Sign and notarize the macOS app", "success"),
    job("Pack the macOS installers", "success", {
      steps: [
        inner("Pack the installers", "success"),
        inner("Check the macOS signatures", "success"),
      ],
    }),
    job("Check the lists of installers", "success"),
    job("Publish on npm", "success"),
    job("Attach the installers and publish the release", "success"),
    job("Verify what was published", "success", { steps: [inner("npx starts it", "success")] }),
  ];
}

let nextId = 1000;
export function checkRun(
  name: string,
  conclusion: string | null,
  patch: Partial<TrackCheckRun> = {},
): TrackCheckRun {
  nextId += 1;
  return {
    id: nextId,
    name,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    app: "github-actions",
    suiteId: 1,
    url: `${RUN_URL}/1/job/${nextId}`,
    startedAt: "2026-12-30T16:49:20.000Z",
    finishedAt: conclusion === null ? null : "2026-12-30T16:58:00.000Z",
    ...patch,
  };
}

const ciRun = (event: string, headSha: string, patch: Partial<TrackWorkflowRun> = {}) =>
  workflowRun(1, {
    name: "CI",
    title: "CI",
    path: ".github/workflows/ci.yml",
    event,
    headSha,
    suiteId: 1,
    ...patch,
  });

/** What GitHub reported on the release's commit: the tests don't run on a push. */
export const releaseHead = (headSha = RELEASE_SHA): TrackHead => ({
  runs: [
    checkRun("Detect changes", "success"),
    checkRun("Typecheck and lint", "success"),
    checkRun(SKIPPED_SHARDS, "skipped"),
    checkRun("Build and install", "success"),
    checkRun("CI result", "success"),
    checkRun("Analyze (javascript-typescript)", "success", { suiteId: 2 }),
    checkRun("Analyze (actions)", "success", { suiteId: 2 }),
    // The hourly workflow reports on whatever commit is newest.
    checkRun("Evaluate", "success", { suiteId: 3 }),
  ],
  statuses: [],
  workflows: [
    ciRun("push", headSha),
    workflowRun(2, {
      name: "CodeQL",
      path: ".github/workflows/codeql.yml",
      event: "push",
      suiteId: 2,
    }),
    workflowRun(3, {
      name: "Sync quarantine report",
      path: ".github/workflows/sync-cooldown.yml",
      event: "schedule",
      suiteId: 3,
    }),
  ],
});

/** A pull request's head on which every job reported. */
export const prHead = (headSha: string): TrackHead => ({
  runs: [
    checkRun("Detect changes", "success"),
    checkRun("Typecheck and lint", "success"),
    checkRun("Test (1/3)", "success"),
    checkRun("Test (2/3)", "success"),
    checkRun("Test (3/3)", "success"),
    checkRun("Build and install", "success"),
    checkRun("CI result", "success"),
    checkRun("CodeQL", "success", { app: "github-advanced-security", suiteId: 9 }),
  ],
  statuses: [],
  workflows: [ciRun("pull_request", headSha)],
});

/** The workflow files, cut to what decides which jobs a commit gets. */
export const WORKFLOWS: WorkflowFile[] = [
  {
    path: ".github/workflows/ci.yml",
    text: [
      "name: CI",
      "on:",
      "  push:",
      "    branches: [harden, main]",
      "  pull_request:",
      "jobs:",
      "  changes:",
      "    name: Detect changes",
      "  static:",
      "    name: Typecheck and lint",
      "  test:",
      `    name: Test (\${{ matrix.shard }}/\${{ strategy.job-total }})`,
      "    strategy:",
      "      matrix:",
      "        shard: [1, 2, 3]",
      "  package:",
      "    name: Build and install",
      "  result:",
      "    name: CI result",
    ].join("\n"),
  },
  {
    path: ".github/workflows/harden-classifier-compare.yml",
    text: [
      "name: Classifier comparison",
      "on:",
      "  pull_request:",
      "    paths:",
      '      - "packages/providers/src/policy/**"',
      "jobs:",
      "  compare:",
      "    name: No looser classifier verdicts",
    ].join("\n"),
  },
];

export const RELEASE_FILES_OUT = [
  "CodeHarden-2026.1230.1149-arm64.dmg",
  "CodeHarden-2026.1230.1149-arm64.dmg.blockmap",
  "CodeHarden-2026.1230.1149-arm64.zip",
  "CodeHarden-2026.1230.1149-arm64.zip.blockmap",
  "CodeHarden-2026.1230.1149-x64.dmg",
  "CodeHarden-2026.1230.1149-x64.dmg.blockmap",
  "CodeHarden-2026.1230.1149-x64.zip",
  "CodeHarden-2026.1230.1149-x64.zip.blockmap",
  "CodeHarden-2026.1230.1149-x86_64.AppImage",
  "CodeHarden-Setup-2026.1230.1149.exe",
  "CodeHarden-Setup-2026.1230.1149.exe.blockmap",
  "codeharden_2026.1230.1149_amd64.deb",
  "latest-linux.yml",
  "latest-mac.yml",
  "latest.yml",
];

export const githubRelease = (
  tag = TAG,
  patch: Partial<TrackGithubRelease> = {},
): TrackGithubRelease => ({
  tag,
  draft: false,
  publishedAt: "2026-12-30T20:14:27.000Z",
  url: `https://github.com/harperaa/codeharden/releases/tag/${tag}`,
  files: RELEASE_FILES_OUT,
  ...patch,
});

export interface TrackWorld {
  open: GithubPr[];
  closed: GithubPr[];
  labels: Map<number, string[]>;
  paths: Map<number, string[]>;
  heads: Map<string, TrackHead>;
  workflows: WorkflowFile[];
  /** The commits and branches whose workflow files were read, in order. */
  filesOf: string[];
  /** What the last pass said is still followed. */
  kept: ReadonlySet<string>;
  tags: TrackTag[];
  commits: Map<string, TrackCommit>;
  runs: Map<string, TrackWorkflowRun[]>;
  releases: TrackGithubRelease[];
  jobs: Map<number, TrackJob[]>;
  npm: TrackNpm;
  /** The project's releases are followed. */
  own: boolean;
  /** Every read fails with this while set. */
  fail: Error | null;
  /** One kind of read (`workflowFiles`), or one of a kind (`head:<sha>`), fails with this. */
  failing: Map<string, Error>;
  /** Whether CI passed, by pull request; not known without an entry. */
  ciPassed: Map<number, boolean>;
  /** While set, `tags` waits for it before it answers. */
  hold: Promise<void> | null;
}

/** v2026.1230.1149 as it stood once everything was out. */
export function recordedWorld(): TrackWorld {
  return {
    open: [],
    closed: [],
    labels: new Map(),
    paths: new Map(),
    heads: new Map([[RELEASE_SHA, releaseHead()]]),
    workflows: WORKFLOWS,
    filesOf: [],
    kept: new Set(),
    tags: [{ name: TAG, sha: RELEASE_SHA }],
    commits: new Map([
      [
        RELEASE_SHA,
        {
          sha: RELEASE_SHA,
          parent: CODE_SHA,
          login: "harperaa",
          at: "2026-12-30T16:49:12.000Z",
        },
      ],
    ]),
    runs: new Map([
      ["harden-e2e.yml", [nightlyRun(52794259820, CODE_SHA)]],
      ["harden-desktop.yml", [workflowRun(52796133366)]],
    ]),
    releases: [githubRelease()],
    jobs: new Map([
      [52794259820, nightlyJobs()],
      [52796133366, desktopJobs()],
    ]),
    npm: { latest: NPM_VERSION, versions: { [NPM_VERSION]: "2026-12-30T20:09:13.697Z" } },
    own: true,
    fail: null,
    failing: new Map(),
    ciPassed: new Map(),
    hold: null,
  };
}

/** Add an older release to the world: its commit, checks and what of it is out. */
export function addRelease(
  world: TrackWorld,
  tag: string,
  opts: { at: string; npmAt?: string; github?: boolean; run?: number; nightly?: number },
): { sha: string; code: string } {
  const digits = tag.replace(/\D/g, "");
  const sha = `a${digits}`.padEnd(40, "0");
  const code = `c${digits}`.padEnd(40, "0");
  world.tags.push({ name: tag, sha });
  world.commits.set(sha, { sha, parent: code, login: "harperaa", at: opts.at });
  world.heads.set(sha, releaseHead(sha));
  if (opts.npmAt) {
    const version = tag.slice(1).split(".").map(Number).join(".");
    world.npm.versions[version] = opts.npmAt;
  }
  if (opts.github) world.releases.push(githubRelease(tag, { publishedAt: opts.at }));
  const add = (file: string, run: TrackWorkflowRun, jobs: TrackJob[]) => {
    world.runs.set(file, [...(world.runs.get(file) ?? []), run]);
    world.jobs.set(run.id, jobs);
  };
  if (opts.run !== undefined) {
    const title = `Desktop installers ${tag} (sign and publish)`;
    add(
      "harden-desktop.yml",
      workflowRun(opts.run, { title, headSha: sha, createdAt: opts.at, updatedAt: opts.at }),
      desktopJobs(),
    );
  }
  if (opts.nightly !== undefined) {
    add("harden-e2e.yml", nightlyRun(opts.nightly, code), nightlyJobs());
  }
  return { sha, code };
}

export function scriptedTrack(world: TrackWorld) {
  const calls: Record<string, number> = {};
  const count = (name: string, one?: string) => {
    calls[name] = (calls[name] ?? 0) + 1;
    const failure = world.fail ?? world.failing.get(name) ?? world.failing.get(`${name}:${one}`);
    if (failure) throw failure;
  };
  const port: TrackPort = {
    asked: () => Object.values(calls).reduce((n, c) => n + c, 0),
    prs: (_p, state) => (state === "open" ? world.open : world.closed),
    pr: (_p, number) => [...world.open, ...world.closed].find((p) => p.number === number) ?? null,
    ciPassed: (pr) => world.ciPassed.get(pr.number) ?? null,
    labels: async (_p, number) => {
      count("labels");
      return world.labels.get(number) ?? [];
    },
    paths: async (_p, number) => {
      count("paths");
      return { paths: world.paths.get(number) ?? ["apps/server/src/a.ts"], complete: true };
    },
    head: async (_p, sha) => {
      count("head", sha);
      return structuredClone(world.heads.get(sha) ?? { runs: [], statuses: [], workflows: [] });
    },
    workflowFiles: async (_p, ref) => {
      count("workflowFiles");
      world.filesOf.push(ref);
      return world.workflows;
    },
    keepOnly: (_p, refs) => {
      world.kept = refs;
    },
    tags: async () => {
      count("tags");
      if (world.hold) await world.hold;
      return structuredClone(world.tags);
    },
    runsOf: async (_p, file) => {
      count("runsOf");
      return structuredClone(world.runs.get(file) ?? []);
    },
    releases: async () => {
      count("releases");
      return structuredClone(world.releases);
    },
    jobs: async (_p, run) => {
      count("jobs");
      return structuredClone(world.jobs.get(run.id) ?? []);
    },
    commit: async (_p, sha) => {
      count("commit");
      const commit = world.commits.get(sha);
      if (!commit) throw new Error(`no commit ${sha}`);
      return commit;
    },
    npm: async () => {
      count("npm");
      return structuredClone(world.npm);
    },
    releaseOf: () => (world.own ? { packageName: "codeharden" } : null),
  };
  return { port, calls };
}
