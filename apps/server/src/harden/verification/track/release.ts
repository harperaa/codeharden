import {
  hardenNpmVersion,
  type VerificationNightly,
  type VerificationRelease,
  type VerificationReleaseState,
  type VerificationReleaseStep,
  type VerificationTrackedCheck,
  type VerificationTrackState,
} from "@codeden/contracts";
import { isActive, isBad, stateOf } from "./checks";
import type {
  TrackCommit,
  TrackGithubRelease,
  TrackJob,
  TrackNpm,
  TrackTag,
  TrackWorkflowRun,
} from "./ports";
import {
  BUILD_STEP,
  INSTALLER_SYSTEMS,
  type InstallerSystem,
  RELEASE_CHECKS,
  RELEASE_FILES,
  RELEASE_JOBS,
} from "./release-jobs";

/**
 * One release, step by step, from what GitHub and npm report
 * (`docs/codeharden-verification-page.md`, "Releases"). Pure: the facts in, the release out, so
 * reading it again gives the same answer and a re-run replaces what it re-ran.
 */

export interface ReleaseFacts {
  projectId: string;
  packageName: string;
  tag: TrackTag;
  commit: TrackCommit;
  /** Every check on the release's commit. */
  checks: readonly VerificationTrackedCheck[];
  /** The newest nightly run of the released code; null when none ran on it. */
  nightly: VerificationNightly | null;
  /** The nightly step of a release that had passed: it stays as it was. */
  nightlyStep: VerificationReleaseStep | null;
  /** The publishing runs that count, newest first, each with its latest attempt's jobs. */
  runs: ReadonlyArray<{ run: TrackWorkflowRun; jobs: readonly TrackJob[] }>;
  npm: TrackNpm;
  github: TrackGithubRelease | null;
  now: Date;
}

/** How long a release with nothing under way may still go on before what is absent is missing. */
export const RELEASE_GRACE_MS = 2 * 60 * 60_000;

type Step = VerificationReleaseStep;

const step = (
  id: string,
  label: string,
  group: Step["group"],
  state: VerificationTrackState,
  more: Partial<Step> = {},
): Step => ({
  id,
  label,
  group,
  state,
  why: null,
  url: null,
  startedAt: null,
  finishedAt: null,
  attempt: null,
  ...more,
});

const fromCheck = (c: VerificationTrackedCheck): Partial<Step> => ({
  why: c.why,
  url: c.url,
  startedAt: c.startedAt,
  finishedAt: c.finishedAt,
  attempt: c.attempt,
});

const jobState = (j: Pick<TrackJob, "status" | "conclusion">) => stateOf(j);

const fromJob = (j: TrackJob): Partial<Step> => ({
  url: j.url,
  startedAt: j.startedAt,
  finishedAt: j.finishedAt,
  attempt: j.attempt,
  ...(jobState(j) === "waiting" ? { why: "Waiting for the owner's approval on GitHub." } : {}),
});

/** The worst of several checks as one step (CodeQL has a job per language). */
function together(
  id: string,
  label: string,
  group: Step["group"],
  found: readonly VerificationTrackedCheck[],
  missing: string,
): Step {
  const worst =
    found.find((c) => isBad(c.state)) ??
    found.find((c) => isActive(c.state)) ??
    found.find((c) => c.state !== "passed") ??
    found[0];
  if (!worst) return step(id, label, group, "missing", { why: missing });
  return step(id, label, group, worst.state, fromCheck(worst));
}

function nightlyStep(f: ReleaseFacts): Step {
  if (f.nightlyStep) return f.nightlyStep;
  const nightly = f.nightly;
  if (!nightly) {
    return step("nightly", "Nightly end-to-end", "checks", "missing", {
      why: "No nightly end-to-end run tested the released code.",
    });
  }
  return step("nightly", "Nightly end-to-end", "checks", nightly.state, {
    why:
      nightly.headSha === f.commit.sha
        ? null
        : "Ran on the released code, the commit before the release's own.",
    url: nightly.url,
    startedAt: nightly.startedAt,
    finishedAt: nightly.finishedAt,
    attempt: nightly.attempt,
  });
}

function checkSteps(f: ReleaseFacts): Step[] {
  const named = (re: RegExp) => f.checks.filter((c) => re.test(c.name));
  const never = "It never reported on the release's commit.";
  return [
    together("ci", "CI result", "checks", named(RELEASE_CHECKS.ci), never),
    together("codeql", "CodeQL", "checks", named(RELEASE_CHECKS.codeql), never),
    nightlyStep(f),
    together(
      "package_build",
      "Package build and packed install",
      "package",
      named(RELEASE_CHECKS.package),
      never,
    ),
  ];
}

/** One of a job's own steps as a release step. */
function innerStep(
  id: string,
  label: string,
  job: TrackJob | undefined,
  name: RegExp,
  absent: string,
): Step {
  if (!job) return step(id, label, "installers", "missing", { why: absent });
  const state = jobState(job);
  const inner = job.steps.find((s) => name.test(s.name));
  if (!inner) {
    if (isActive(state)) return step(id, label, "installers", state, fromJob(job));
    return step(id, label, "installers", "not_recorded", {
      url: job.url,
      why: "The workflow had no such check for this release.",
    });
  }
  const own = stateOf(inner);
  return step(id, label, "installers", own, {
    ...fromJob(job),
    startedAt: inner.startedAt,
    finishedAt: inner.finishedAt,
    ...(own === "skipped" ? { why: "An earlier step of its job didn't pass." } : {}),
  });
}

function installerSteps(system: InstallerSystem, job: TrackJob | undefined): Step[] {
  const id = `installers_${system.id}`;
  const label = `${system.label} installers`;
  const absent = "No installers were built and published for this release.";
  const build = innerStep(`${id}_build`, `${label}: build`, job, BUILD_STEP, absent);
  // Signing first: where one script checks both, its failure is named by the signature.
  const rest = [
    system.signing
      ? innerStep(`${id}_signing`, `${label}: signing`, job, system.signing, absent)
      : step(`${id}_signing`, `${label}: signing`, "installers", "not_recorded", {
          why: system.unsigned,
        }),
    innerStep(`${id}_launch`, `${label}: launch check`, job, system.launch, absent),
  ];
  // A job that failed outside the steps named here (its set-up, its upload) still failed.
  if (job && isBad(jobState(job)) && ![build, ...rest].some((s) => isBad(s.state))) {
    const failed = job.steps.find((s) => isBad(stateOf(s)));
    return [
      {
        ...build,
        ...fromJob(job),
        state: jobState(job),
        why: failed ? `Its job failed at "${failed.name}".` : null,
      },
      ...rest,
    ];
  }
  return [build, ...rest];
}

/** The release's jobs, each given to one step at most; the ones left over are listed as they are. */
interface Jobs {
  /** The job a step is about: the first one so named that wasn't skipped. */
  of(step: string): TrackJob | undefined;
  /** What the job was for is there, and yet it failed: it is listed on its own too. */
  alsoFailed(job: TrackJob | undefined): boolean;
}

/** npm's facts as steps: the registry says what is published, whatever job or person did it. */
function npmSteps(f: ReleaseFacts, jobs: Jobs): Step[] {
  const version = hardenNpmVersion(f.tag.name.replace(/^v/, ""));
  const at = f.npm.versions[version] ?? null;
  const page = `https://www.npmjs.com/package/${f.packageName}/v/${version}`;
  const newer = Object.entries(f.npm.versions).some(
    ([v, t]) => v !== version && at !== null && Date.parse(t) > Date.parse(at),
  );
  const terminal = "Published from a terminal: its own checks aren't recorded on GitHub.";
  const recorded = (id: string, label: string, group: Step["group"]): Step => {
    const job = jobs.of(id);
    if (job) return step(id, label, group, jobState(job), fromJob(job));
    return at
      ? step(id, label, group, "not_recorded", { why: terminal })
      : step(id, label, group, "queued", { why: "npm doesn't have this version yet." });
  };
  const publishJob = jobs.of("npm_publish");
  const publish = at
    ? step("npm_publish", "npm publish", "npm", "passed", {
        ...(publishJob ? fromJob(publishJob) : {}),
        why: jobs.alsoFailed(publishJob)
          ? "npm has this version, but the job that publishes it didn't pass."
          : publishJob
            ? null
            : "Published from a terminal; read from the npm registry.",
        url: publishJob?.url ?? page,
        finishedAt: new Date(at).toISOString(),
      })
    : publishJob && jobState(publishJob) !== "passed"
      ? step("npm_publish", "npm publish", "npm", jobState(publishJob), fromJob(publishJob))
      : step("npm_publish", "npm publish", "npm", "missing", {
          why: "npm doesn't have this version.",
        });
  const latest = !at
    ? step("npm_latest", "npm `latest`", "npm", "queued", {
        why: "npm doesn't have this version yet.",
      })
    : f.npm.latest === version
      ? step("npm_latest", "npm `latest`", "npm", "passed", { url: page })
      : newer
        ? step("npm_latest", "npm `latest`", "npm", "not_recorded", {
            why: "A later release is `latest` now.",
          })
        : step(
            "npm_latest",
            "npm `latest`",
            "npm",
            // The registry can take a few minutes to say so.
            f.now.getTime() - Date.parse(at) < 30 * 60_000 ? "running" : "failed",
            { why: `\`latest\` is ${f.npm.latest ?? "not set"}, not ${version}.` },
          );
  return [
    recorded("tarball", "Tarball checks", "package"),
    publish,
    latest,
    recorded("npx_start", "Starts with npx", "npm"),
  ];
}

function githubStep(f: ReleaseFacts, jobs: Jobs): Step {
  const id = "github_release";
  const job = jobs.of(id);
  const label = "GitHub release with its files";
  const more = job ? fromJob(job) : {};
  const r = f.github;
  const working = job !== undefined && isActive(jobState(job));
  if (r && !r.draft) {
    const missing = RELEASE_FILES.filter((n) => !r.files.some((x) => n.file.test(x)));
    if (missing.length === 0) {
      return step(id, label, "github", "passed", {
        ...more,
        url: r.url,
        finishedAt: r.publishedAt,
        why: jobs.alsoFailed(job)
          ? `${r.files.length} files, but the job that publishes them didn't pass.`
          : `${r.files.length} files.`,
      });
    }
    return step(id, label, "github", working ? "running" : "failed", {
      ...more,
      url: r.url,
      why: `Published without ${missing.map((m) => m.name).join(", ")}.`.slice(0, 500),
    });
  }
  if (job && jobState(job) !== "passed" && jobState(job) !== "skipped") {
    return step(id, label, "github", jobState(job), more);
  }
  return step(id, label, "github", "missing", {
    ...more,
    url: r?.url ?? null,
    why: r ? "The release is still a draft." : "The tag has no GitHub release.",
  });
}

/** Every step of a release, in the order it happens. */
export function releaseSteps(f: ReleaseFacts): Step[] {
  const all = f.runs.flatMap((r) => r.jobs);
  const used = new Set<TrackJob>();
  // A run has a job per system that ran and one that was left out (dry run or signed), so the
  // step's is the newest that wasn't skipped. Any other that ran is listed under its own name.
  const take = (own: readonly TrackJob[]) => {
    const job = own.find((j) => jobState(j) !== "skipped");
    if (job) used.add(job);
    return job;
  };
  const isInstaller = (j: TrackJob) => INSTALLER_SYSTEMS.some((s) => s.job.test(j.name));
  const jobs: Jobs = {
    of(id) {
      // The first row that names a job decides which step it is.
      const mine = all.filter(
        (j) => !isInstaller(j) && RELEASE_JOBS.find((r) => r.job.test(j.name))?.step === id,
      );
      return take(mine) ?? mine[0];
    },
    alsoFailed(job) {
      if (!job || !isBad(jobState(job))) return false;
      used.delete(job);
      return true;
    },
  };
  const installers = INSTALLER_SYSTEMS.flatMap((system) =>
    installerSteps(system, take(all.filter((j) => !used.has(j) && system.job.test(j.name)))),
  );
  const npm = npmSteps(f, jobs);
  const github = githubStep(f, jobs);
  const names = new Map<string, number>();
  const others = all
    .filter((j) => !used.has(j) && jobState(j) !== "skipped")
    .map((j) => {
      const nth = (names.get(j.name) ?? 0) + 1;
      names.set(j.name, nth);
      const id = `job:${j.name.slice(0, 300)}${nth > 1 ? `:${nth}` : ""}`;
      return step(id, j.name.slice(0, 300), "other", jobState(j), fromJob(j));
    });
  const [tarball, ...rest] = npm as [Step, ...Step[]];
  return [...checkSteps(f), tarball, ...rest, ...installers, github, ...others];
}

/** What to do about a release, by the step it stopped at. */
function todoOf(f: ReleaseFacts, at: Step | undefined, state: VerificationReleaseState) {
  const tag = f.tag.name;
  const rerun = `Open the job, fix the cause and re-run its failed jobs on GitHub`;
  if (!at || (state !== "failed" && state !== "partly_published")) return null;
  const inRun = at.attempt !== null && isBad(at.state);
  switch (at.group) {
    case "npm":
    case "package":
      if (at.id === "package_build") break;
      if (at.id === "npm_latest") return `Check \`latest\` on npm and point it at ${tag}.`;
      return inRun
        ? `${rerun}, or publish ${tag} by hand with scripts/harden/publish.sh on a clean checkout of the tag.`
        : `Publish ${tag} to npm: scripts/harden/publish.sh on a clean checkout of the tag.`;
    case "installers":
    case "github":
      return inRun
        ? `${rerun}, or start "Desktop installers" again for ${tag}.`
        : `Start the "Desktop installers" workflow for ${tag} with the dry run off.`;
    case "other":
      return `${rerun}.`;
    default:
      break;
  }
  return `Open the check and fix the cause on the branch. If it was a passing fault, re-run it; otherwise cut a new release: ${tag} keeps its commit.`;
}

/** The newest time anything is known to have happened to the release. */
function lastActivity(f: ReleaseFacts, steps: readonly Step[]): string {
  const times = [
    f.commit.at,
    f.github?.publishedAt,
    ...f.runs.map((r) => r.run.updatedAt),
    ...steps.filter((s) => s.group === "npm" || s.group === "package").map((s) => s.finishedAt),
  ].flatMap((t) => (t ? [Date.parse(t)] : []));
  return new Date(Math.max(...times)).toISOString();
}

/** The release as it stands. */
export function buildRelease(f: ReleaseFacts): VerificationRelease {
  let steps = releaseSteps(f);
  const lastActivityAt = lastActivity(f, steps);
  const underWay = f.runs.some((r) => isActive(stateOf(r.run)));
  const fresh = f.now.getTime() - Date.parse(lastActivityAt) < RELEASE_GRACE_MS;
  const byId = (id: string) => steps.find((s) => s.id === id) as Step;
  const npmOut = byId("npm_publish").state === "passed";
  const githubOut = byId("github_release").state === "passed";
  const bad = steps.find((s) => isBad(s.state));

  let state: VerificationReleaseState;
  let failed: Step | undefined;
  if (underWay) state = "running";
  else if (npmOut && githubOut) {
    const required = steps.filter((s) => s.group !== "other");
    if (bad) {
      state = "failed";
      failed = bad;
    } else if (required.some((s) => isActive(s.state))) state = "running";
    // A step that was left out verified nothing, so it is no more a pass than one that never came.
    else {
      const left = required.some((s) => s.state === "missing" || s.state === "skipped");
      state = left ? "incomplete" : "passed";
    }
  } else if (npmOut || githubOut) {
    // One side is out. The other may still be on its way, unless its publishing failed.
    const stopped = steps.find((s) => isBad(s.state) && s.group !== "checks");
    if (!stopped && fresh) state = "running";
    else {
      state = "partly_published";
      failed = stopped ?? byId(npmOut ? "github_release" : "npm_publish");
    }
  } else if (bad) {
    state = "failed";
    failed = bad;
  } else state = fresh || steps.some((s) => isActive(s.state) && s.url) ? "running" : "incomplete";

  // While it is going on, what hasn't come yet is waited for, not missing.
  if (state === "running") {
    steps = steps.map((s) =>
      s.state === "missing" && s.group !== "checks"
        ? { ...s, state: "queued" as const, why: "Not yet." }
        : s,
    );
  }
  // Nothing under way: what never came isn't "queued" any more.
  else {
    steps = steps.map((s) =>
      s.state === "queued" && s.url === null ? { ...s, state: "missing" as const } : s,
    );
  }
  const workflow = f.runs.find((r) => r.run.path.endsWith("/harden-release.yml"))?.run;
  return {
    projectId: f.projectId,
    tag: f.tag.name,
    version: f.tag.name.replace(/^v/, ""),
    commit: f.commit.sha,
    codeCommit: f.commit.parent,
    taggedAt: f.commit.at,
    startedBy: workflow
      ? { login: workflow.actor, how: "workflow" }
      : { login: f.commit.login, how: "terminal" },
    state,
    failedStep: failed?.label ?? null,
    todo: todoOf(f, failed, state),
    steps: steps.slice(0, 200),
    url: f.github?.url ?? null,
    lastActivityAt,
  };
}
