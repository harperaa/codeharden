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

/** A look takes about seven requests, and GitHub allows a workflow 1,000 an hour. */
const POLL_SECONDS = 60;
/** How long a run that nobody has started yet may take to show up. */
const APPEAR_SECONDS = 10 * 60;
const WAIT_SECONDS = 90 * 60;
/** The waits before a question is asked again that got a 5xx or no answer; then it is an error. */
const RETRY_SECONDS = [5, 15, 30, 60];
/** The longest wait a rate limit may ask for; a longer one is an error at once. */
const RATE_LIMIT_SECONDS = 5 * 60;
const PER_PAGE = 100;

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

/**
 * The seconds a refusal asks to wait when it is a rate limit (0 when it names none), and null
 * for any other refusal. GitHub answers 403 or 429, with `retry-after`, with a used-up
 * `x-ratelimit-remaining` and the time it is filled up again, or with the message alone.
 */
export async function rateLimitWait(response, now = Date.now()) {
  if (response.status !== 403 && response.status !== 429) return null;
  const after = response.headers.get("retry-after");
  if (after !== null) {
    const seconds = /^\d+$/.test(after) ? Number(after) : (Date.parse(after) - now) / 1000;
    return Math.max(0, Math.ceil(seconds)) || 0;
  }
  if (response.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    return Math.max(0, Math.ceil(reset - now / 1000)) || 0;
  }
  const said = await response.text().catch(() => "");
  return response.status === 429 || /rate limit/i.test(said) ? 0 : null;
}

/**
 * GitHub's and npm's answers, by plain HTTPS. A question that gets a 5xx, a rate limit, no
 * answer or half of one is asked again a few times, and is an error after that: never an empty
 * answer.
 */
export function client(env, { fetch = globalThis.fetch, sleep }) {
  const base = `${env.GITHUB_API_URL || "https://api.github.com"}/repos/${env.GITHUB_REPOSITORY}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${env.GH_TOKEN}`,
    "x-github-api-version": "2022-11-28",
  };
  const send = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
  const read = async (who, url, init) => {
    for (const wait of [...RETRY_SECONDS, null]) {
      let problem;
      let asked = 0;
      try {
        const response = await send(url, init);
        if (response.ok) return await response.json();
        if (response.status === 404) return null;
        problem = `${who} answered ${response.status} to ${url}`;
        if (response.status < 500) {
          asked = await rateLimitWait(response);
          if (asked === null) throw Object.assign(new Error(problem), { final: true });
          problem += ", a rate limit";
          if (asked > RATE_LIMIT_SECONDS) {
            const error = new Error(`${problem} that lasts another ${asked} seconds`);
            throw Object.assign(error, { final: true });
          }
        }
      } catch (error) {
        if (error.final) throw error;
        problem = `${who} did not answer ${url} (${error.message})`;
      }
      if (wait === null) throw new Error(`${problem}, ${RETRY_SECONDS.length + 1} times in a row`);
      await sleep(Math.max(wait, asked));
    }
  };
  return {
    get: (path) => read("GitHub", `${base}${path}`, { headers }),
    // Sent once: whether it arrived is for the caller to find out (`unsure`).
    post: async (path, body) => {
      const init = { method: "POST", headers, body: JSON.stringify(body) };
      const response = await send(`${base}${path}`, init).catch((error) => {
        throw Object.assign(new Error(`GitHub did not answer ${path} (${error.message})`), {
          unsure: true,
        });
      });
      if (!response.ok) {
        const wait = await rateLimitWait(response);
        throw Object.assign(new Error(`GitHub answered ${response.status} to ${path}`), {
          unsure: response.status >= 500 || (wait !== null && wait <= RATE_LIMIT_SECONDS),
          wait: wait ?? 0,
        });
      }
    },
    npmDocument: (name) =>
      read("npm", `https://registry.npmjs.org/${encodeURIComponent(name).replace(/^%40/, "@")}`, {
        headers: { "cache-control": "no-cache" },
      }),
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

/** Every entry of a list GitHub hands out in pages. */
async function allPages(api, path, name) {
  const found = [];
  for (let page = 1; ; page++) {
    const mark = path.includes("?") ? "&" : "?";
    const answer = await api.get(`${path}${mark}per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(answer?.[name])) throw new Error(`GitHub has no list at ${path}`);
    found.push(...answer[name]);
    if (answer[name].length < PER_PAGE) return found;
  }
}

/**
 * The runs of the required workflows on the two commits. Each workflow is asked for its own: a
 * busy commit has hundreds of runs of others, which would push these off the list.
 */
async function runsOn(api, { sha, codeSha }) {
  const workflows = await allPages(api, "/actions/workflows", "workflows");
  const found = [];
  for (const { path } of REQUIRED_RUNS) {
    const workflow = workflows.find((one) => one.path === path);
    if (!workflow) continue;
    for (const commit of new Set([sha, codeSha])) {
      const runs = `/actions/workflows/${workflow.id}/runs?head_sha=${commit}`;
      found.push(...(await allPages(api, runs, "workflow_runs")));
    }
  }
  return found;
}

/** Waits for the required runs; throws when one failed, never came or took too long. */
export async function waitForRuns(env, api, { sleep, log }) {
  const commits = { sha: env.SHA, codeSha: env.CODE_SHA };
  let started = false;
  let unsure = 0;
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
        try {
          await api.post(`/actions/workflows/${E2E_WORKFLOW}/dispatches`, { ref: env.TAG });
          started = true;
        } catch (error) {
          // It may have arrived all the same: the next look finds the run, or starts it again.
          unsure += 1;
          if (!error.unsure || unsure > RETRY_SECONDS.length) throw error;
          log(`${error.message}; looking again`);
          if (error.wait > POLL_SECONDS) await sleep(error.wait - POLL_SECONDS);
        }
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
    const sleep = (seconds) => sleepFor(seconds * 1000);
    const api = client(process.env, { sleep });
    await main(process.argv[2], process.env, api, { sleep, log: console.log });
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
