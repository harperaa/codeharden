// The automatic checks of a release, which take the place of a person's approval: the Release
// CodeHarden workflow (.github/workflows/harden-release.yml) runs this in jobs that hold no
// secret, and its signing and publishing jobs need those jobs (docs/codeharden-release.md).
//
//   node release-gate.mjs version   is this release still to be published, and on which commit
//                                   was its code tested? Outputs `npm_published` and `code_sha`.
//   node release-gate.mjs tests     waits until CI, CodeQL and the end-to-end run have passed
//                                   on that code; starts the end-to-end run when there is none.
//   node release-gate.mjs report    says where those runs stand and never fails (a dry run).
//
// Read from the environment: GH_TOKEN, GITHUB_REPOSITORY, TAG (`v2026.0105.0518`), SHA (the
// commit the tag names), NPM_VERSION, PACKAGE_NAME, BRANCH (the default branch), DRY_RUN and,
// for `tests` and `report`, CODE_SHA. Plain Node, no dependencies: the workflow reads this one
// file from the commit it runs from.
import { appendFileSync } from "node:fs";
import { setTimeout as sleepFor } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/** What a release commit writes (scripts/harden/release.sh), and nothing else. */
export const RELEASE_FILES = ["VERSION", "CODEHARDEN-CHANGELOG.md", "state/upstream-base"];

export const E2E_WORKFLOW = "harden-e2e.yml";
/** The runs a release needs. `path` and `event` are GitHub's own fields of a workflow run. */
export const REQUIRED_RUNS = [
  { name: "CI", path: ".github/workflows/ci.yml", events: ["push"] },
  { name: "CodeQL", path: "dynamic/github-code-scanning/codeql", events: ["dynamic"] },
  {
    name: "The end-to-end run",
    path: `.github/workflows/${E2E_WORKFLOW}`,
    events: ["schedule", "workflow_dispatch"],
    start: true,
  },
];

const POLL_SECONDS = 30;
/** How long a run that nobody has started yet may take to show up. */
const APPEAR_SECONDS = 10 * 60;
const WAIT_SECONDS = 90 * 60;

/** Compares two versions of the form `2026.105.518`; negative when `a` is older. */
export function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/**
 * What is still to do for a version: `{ ok, npmPublished, message }`. `doc` is npm's document
 * of the package (null when there is none), `releasePublished` whether GitHub shows the release.
 */
export function publishState({ doc, version, releasePublished }) {
  const npmPublished = Object.hasOwn(doc?.versions ?? {}, version);
  const latest = doc?.["dist-tags"]?.latest;
  if (/^\d+\.\d+\.\d+$/.test(latest ?? "") && compareVersions(latest, version) > 0) {
    return {
      ok: false,
      npmPublished,
      message: `npm's latest is ${latest}, which is newer than ${version}: publishing this one would move everybody back. Release again instead.`,
    };
  }
  if (npmPublished && releasePublished) {
    return {
      ok: false,
      npmPublished,
      message: `${version} is published already, on npm and on GitHub. There is nothing left to do.`,
    };
  }
  return {
    ok: true,
    npmPublished,
    message: npmPublished
      ? `${version} is on npm already; this run adds what is missing and publishes nothing twice.`
      : `${version} is not published yet.`,
  };
}

/** The commit whose tests count: a release commit's parent, any other commit itself. */
export function testedCommit(commit) {
  const files = commit.files ?? [];
  const onlyRelease =
    commit.parents?.length === 1 &&
    files.length > 0 &&
    files.every((file) => file.status === "modified" && RELEASE_FILES.includes(file.filename));
  return onlyRelease ? commit.parents[0].sha : commit.sha;
}

/**
 * Where one required run stands on one commit: `passed`, `failed`, `running` or `none`, and the
 * run that says so. The newest run decides; a cancelled or skipped one says nothing.
 */
export function runState(runs, required, sha) {
  const [newest] = runs
    .filter(
      (run) =>
        run.head_sha === sha &&
        run.path === required.path &&
        required.events.includes(run.event) &&
        !(run.status === "completed" && ["cancelled", "skipped"].includes(run.conclusion)),
    )
    .sort((a, b) => b.id - a.id);
  if (!newest) return { state: "none" };
  if (newest.status !== "completed") return { state: "running", url: newest.html_url };
  return { state: newest.conclusion === "success" ? "passed" : "failed", url: newest.html_url };
}

/**
 * The verdict on one required run: on the tag's own commit, or on the commit its code was
 * tested on. A failure on the tag's commit is never outweighed by an older pass.
 */
export function verdict(runs, required, { sha, codeSha }) {
  const own = runState(runs, required, sha);
  if (own.state === "failed" || own.state === "passed" || codeSha === sha) return own;
  const parent = runState(runs, required, codeSha);
  if (parent.state === "passed") return parent;
  if (own.state === "running") return own;
  return parent;
}

/** GitHub's and npm's answers, by plain HTTPS. */
export function client(env) {
  const base = `${env.GITHUB_API_URL || "https://api.github.com"}/repos/${env.GITHUB_REPOSITORY}`;
  const request = async (path, init = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${env.GH_TOKEN}`,
        "x-github-api-version": "2022-11-28",
      },
    });
    if (response.status === 404 && !init.method) return null;
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${path}`);
    return response.status === 204 ? null : response.json().catch(() => null);
  };
  return {
    get: (path) => request(path),
    post: (path, body) => request(path, { method: "POST", body: JSON.stringify(body) }),
    npmDocument: async (name) => {
      const url = `https://registry.npmjs.org/${encodeURIComponent(name).replace(/^%40/, "@")}`;
      const response = await fetch(url, { headers: { "cache-control": "no-cache" } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}`);
      return response.json();
    },
  };
}

export async function checkVersion(env, api) {
  const doc = await api.npmDocument(env.PACKAGE_NAME || "codeharden");
  // Only a published release is found by its tag; a draft is not.
  const release = await api.get(`/releases/tags/${env.TAG}`);
  const state = publishState({
    doc,
    version: env.NPM_VERSION,
    releasePublished: Boolean(release) && release.draft !== true,
  });
  const commit = await api.get(`/commits/${env.SHA}`);
  if (!commit) throw new Error(`GitHub does not know the commit ${env.SHA}`);
  return { ...state, codeSha: testedCommit(commit) };
}

async function runsOn(api, { sha, codeSha }) {
  const found = [];
  for (const commit of new Set([sha, codeSha])) {
    const page = await api.get(`/actions/runs?head_sha=${commit}&per_page=100`);
    found.push(...(page?.workflow_runs ?? []));
  }
  return found;
}

/** Waits for the required runs; throws when one failed, never came or took too long. */
export async function waitForRuns(env, api, { sleep, log }) {
  const commits = { sha: env.SHA, codeSha: env.CODE_SHA };
  let started = false;
  const said = new Map();
  for (let waited = 0; ; waited += POLL_SECONDS) {
    const runs = await runsOn(api, commits);
    let open = 0;
    for (const required of REQUIRED_RUNS) {
      const { state, url } = verdict(runs, required, commits);
      if (said.get(required.name) !== state) {
        log(`${required.name}: ${state}${url ? ` (${url})` : ""}`);
        said.set(required.name, state);
      }
      if (state === "passed") continue;
      open += 1;
      if (state === "failed") {
        throw new Error(
          `${required.name} did not pass on this release's code: ${url}. Nothing was signed or published. If the failure was not the code's, run that run again until it passes, then run this one's failed jobs again.`,
        );
      }
      if (state === "none" && required.start && !started) {
        log(`${required.name}: starting it on ${env.TAG}`);
        await api.post(`/actions/workflows/${E2E_WORKFLOW}/dispatches`, { ref: env.TAG });
        started = true;
      } else if (state === "none" && waited >= APPEAR_SECONDS) {
        throw new Error(
          `${required.name} has no run on this release's code (${env.CODE_SHA}). Nothing was signed or published.`,
        );
      }
    }
    if (open === 0) return;
    if (waited >= WAIT_SECONDS) {
      throw new Error("The tests of this release's code are still running after 90 minutes.");
    }
    await sleep(POLL_SECONDS);
  }
}

export async function main(command, env, api, { sleep, log }) {
  const dryRun = env.DRY_RUN === "true";
  if (command === "version") {
    const { ok, npmPublished, message, codeSha } = await checkVersion(env, api);
    if (!ok && !dryRun) throw new Error(message);
    log(ok ? message : `::warning::A real run would stop here. ${message}`);
    log(`The code of ${env.TAG} was tested on ${codeSha}.`);
    if (env.GITHUB_OUTPUT) {
      appendFileSync(env.GITHUB_OUTPUT, `npm_published=${npmPublished}\ncode_sha=${codeSha}\n`);
    }
    return;
  }
  if (command === "tests") return waitForRuns(env, api, { sleep, log });
  if (command === "report") {
    const commits = { sha: env.SHA, codeSha: env.CODE_SHA };
    const runs = await runsOn(api, commits);
    for (const required of REQUIRED_RUNS) {
      const { state, url } = verdict(runs, required, commits);
      const line = `${required.name}: ${state}${url ? ` (${url})` : ""}`;
      if (state === "failed") log(`::warning::A real run would stop here. ${line}`);
      else log(line);
    }
    return;
  }
  throw new Error(`unknown command "${command ?? ""}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv[2], process.env, client(process.env), {
      sleep: (seconds) => sleepFor(seconds * 1000),
      log: console.log,
    });
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
