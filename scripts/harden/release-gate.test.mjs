// The automatic checks of a release (release-gate.mjs), with GitHub's and npm's answers made
// up and no waiting: what is still to publish, which commit's tests count, and that nothing but
// a pass on that code lets a release go on.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  client,
  compareVersions,
  E2E_WORKFLOW,
  main,
  publishState,
  REQUIRED_RUNS,
  testedCommit,
  waitForRuns,
} from "./release-gate.mjs";
import { triggers, workflowFile } from "./test-support/workflow.mjs";

const SHA = "a".repeat(40);
const PARENT = "b".repeat(40);
const CI = ".github/workflows/ci.yml";
const CODEQL = "dynamic/github-code-scanning/codeql";
const E2E = `.github/workflows/${E2E_WORKFLOW}`;
const EVENT = { [CI]: "push", [CODEQL]: "dynamic", [E2E]: "schedule" };

let ids = 0;
const run = (path, sha = PARENT, more = {}) => ({
  id: ++ids,
  path,
  event: EVENT[path],
  head_sha: sha,
  status: "completed",
  conclusion: "success",
  html_url: `https://github.example/${ids}`,
  ...more,
});
const passed = () => [run(CI), run(CODEQL), run(E2E)];

/** The workflows GitHub lists; a run's `path` tells whose it is. */
const WORKFLOWS = [".github/workflows/other.yml", CI, CODEQL, E2E];
/** GitHub's answer to a question about workflows or their runs, newest first and in pages. */
function listed(path, runs, workflows = WORKFLOWS) {
  const { pathname, searchParams } = new URL(path, "https://github.example");
  const size = Number(searchParams.get("per_page"));
  const from = (Number(searchParams.get("page")) - 1) * size;
  if (pathname === "/actions/workflows") {
    const all = workflows.map((one, id) => ({ id, path: one }));
    return { workflows: all.slice(from, from + size) };
  }
  const [, id] = /^\/actions\/workflows\/(\d+)\/runs$/.exec(pathname);
  const mine = runs
    .filter((r) => r.path === workflows[id] && r.head_sha === searchParams.get("head_sha"))
    .sort((a, b) => b.id - a.id);
  return { workflow_runs: mine.slice(from, from + size) };
}

/** Waits on `steps`, the runs GitHub lists at each look; the last one stays. */
async function wait(steps, { post, workflows, ...env } = {}) {
  const posts = [];
  const lines = [];
  let look = 0;
  let slept = 0;
  const api = {
    get: async (path) => listed(path, steps[Math.min(look, steps.length - 1)], workflows),
    post: async (path, body) => {
      posts.push([path, body]);
      await post?.(posts.length);
    },
  };
  const error = await waitForRuns({ SHA, CODE_SHA: PARENT, TAG: "v2026.0105.0518", ...env }, api, {
    sleep: async (seconds) => {
      look += 1;
      slept += seconds;
    },
    log: (line) => lines.push(line),
  }).then(
    () => null,
    (e) => e.message,
  );
  return { error, posts, slept, log: lines.join("\n") };
}

describe("which version is still to be published", () => {
  const doc = (latest, ...versions) => ({
    "dist-tags": { latest },
    versions: Object.fromEntries(versions.map((v) => [v, {}])),
  });
  const version = "2026.105.518";

  it("goes on with a new version, a package's first one, and one that is on npm alone", () => {
    expect(publishState({ doc: null, version, releasePublished: false })).toMatchObject({
      ok: true,
      npmPublished: false,
    });
    const older = doc("2025.1231.2359", "2025.1231.2359");
    expect(publishState({ doc: older, version, releasePublished: false }).ok).toBe(true);
    const there = doc(version, version);
    expect(publishState({ doc: there, version, releasePublished: false })).toMatchObject({
      ok: true,
      npmPublished: true,
    });
  });

  it("stops at a version that is out everywhere, and at one older than npm's latest", () => {
    const there = doc(version, version);
    expect(publishState({ doc: there, version, releasePublished: true }).ok).toBe(false);
    const newer = doc("2026.1230.1149", version, "2026.1230.1149");
    for (const releasePublished of [true, false]) {
      expect(publishState({ doc: newer, version, releasePublished }).message).toContain("newer");
    }
  });

  it("compares versions as numbers, not as text", () => {
    expect(compareVersions("2026.105.518", "2026.1230.9")).toBeLessThan(0);
    expect(compareVersions("2026.1230.1149", "2026.1230.949")).toBeGreaterThan(0);
    expect(compareVersions("2026.1.1", "2026.1.1")).toBe(0);
  });
});

describe("which commit's tests count", () => {
  const file = (filename, status = "modified") => ({ filename, status });
  const commit = (files, parents = [PARENT]) => ({
    sha: SHA,
    parents: parents.map((sha) => ({ sha })),
    files,
  });

  it("is the parent of a release commit, which changes the version and changelog files only", () => {
    const three = ["CODEHARDEN-CHANGELOG.md", "VERSION", "state/upstream-base"];
    expect(testedCommit(commit(three.map((name) => file(name))))).toBe(PARENT);
    expect(testedCommit(commit(three.slice(0, 2).map((name) => file(name))))).toBe(PARENT);
  });

  it("is the commit itself for everything else", () => {
    for (const other of [
      commit([file("VERSION"), file("apps/cli/src/cli.ts")]),
      commit([file("VERSION")], [PARENT, "c".repeat(40)]),
      commit([file("VERSION", "renamed")]),
      commit([]),
      commit(undefined),
    ]) {
      expect(testedCommit(other)).toBe(SHA);
    }
  });
});

describe("waiting for the tests of a release's code", () => {
  it("goes on at once when all three passed on the parent, or on the release's own commit", async () => {
    expect(await wait([passed()])).toMatchObject({ error: null, posts: [], slept: 0 });
    const own = [CI, CODEQL, E2E].map((path) => run(path, SHA));
    expect(await wait([own])).toMatchObject({ error: null, posts: [], slept: 0 });
  });

  it("stops at a failure, and lets no older pass outweigh one on the release's own commit", async () => {
    for (const path of [CI, CODEQL, E2E]) {
      const others = passed().filter((r) => r.path !== path);
      const failed = await wait([[...others, run(path, PARENT, { conclusion: "failure" })]]);
      expect(failed.error).toContain("did not pass on this release's code");
      const own = await wait([[...passed(), run(path, SHA, { conclusion: "failure" })]]);
      expect(own.error).toContain("did not pass");
    }
    for (const conclusion of ["timed_out", "action_required", "startup_failure", "neutral", null]) {
      const others = passed().filter((r) => r.path !== CI);
      expect((await wait([[...others, run(CI, PARENT, { conclusion })]])).error).toContain("CI");
    }
  });

  it("takes the newest run: a pass after a failure counts, a failure after a pass too", async () => {
    const again = [run(E2E, PARENT, { conclusion: "failure" }), ...passed()];
    expect((await wait([again])).error).toBeNull();
    const worse = [...passed(), run(E2E, PARENT, { conclusion: "failure" })];
    expect((await wait([worse])).error).toContain("The end-to-end run did not pass");
  });

  it("waits for a run that is under way", async () => {
    const going = passed().filter((r) => r.path !== CI);
    const result = await wait([
      [...going, run(CI, PARENT, { status: "in_progress", conclusion: null })],
      [...going, run(CI)],
    ]);
    expect(result).toMatchObject({ error: null, slept: 60 });
  });

  it("finds the runs of a busy commit, whatever else ran on it and however often", async () => {
    // Hundreds of newer runs of another workflow, and of the same one that say nothing.
    const other = { event: "issue_comment" };
    const many = (path, more) => Array.from({ length: 250 }, () => run(path, PARENT, more));
    const noise = () => [
      ...many(".github/workflows/other.yml", other),
      ...many(CI, { event: "pull_request" }),
    ];
    expect(await wait([[...passed(), ...noise()]])).toMatchObject({ error: null, slept: 0 });
    const others = passed().filter((r) => r.path !== CI);
    const failed = [...others, run(CI, PARENT, { conclusion: "failure" }), ...noise()];
    expect((await wait([failed])).error).toContain("CI did not pass");
    // The workflows themselves come in pages too.
    const workflows = [...Array.from({ length: 120 }, (_, i) => `${i}.yml`), CI, CODEQL, E2E];
    expect((await wait([passed()], { workflows })).error).toBeNull();
  });

  it("never takes a missing workflow or list for a pass", async () => {
    const gone = await wait([passed()], { workflows: [CI, E2E] });
    expect(gone.error).toContain("CodeQL has no run");
    const env = { SHA, CODE_SHA: PARENT, TAG: "v1" };
    for (const answer of [null, {}, { workflows: null }]) {
      const api = { get: async () => answer };
      await expect(waitForRuns(env, api, { log() {} })).rejects.toThrow("has no list");
    }
  });

  it("looks again when GitHub does not say whether it started the end-to-end run", async () => {
    const rest = passed().filter((r) => r.path !== E2E);
    const unsure = Object.assign(new Error("GitHub answered 502"), { unsure: true });
    // It had arrived: the run is there at the next look, and is not started twice.
    const mine = run(E2E, SHA, { event: "workflow_dispatch" });
    const post = async () => {
      throw unsure;
    };
    const arrived = await wait([rest, [...rest, mine]], { post });
    expect(arrived.error).toBeNull();
    expect(arrived.posts).toHaveLength(1);
    // It had not: it is started again, and given up in the end.
    const second = async (n) => {
      if (n === 1) throw unsure;
    };
    const again = await wait([rest, rest, [...rest, mine]], { post: second });
    expect(again.error).toBeNull();
    expect(again.posts).toHaveLength(2);
    expect((await wait([rest], { post })).error).toContain("502");
    // A rate limit that asks for longer than the next look is waited out before it.
    const limit = Object.assign(new Error("GitHub answered 429"), { unsure: true, wait: 200 });
    const later = async (n) => {
      if (n === 1) throw limit;
    };
    const waited = await wait([rest, rest, rest, [...rest, mine]], { post: later });
    expect(waited).toMatchObject({ error: null, slept: 200 + 60 });
    const refused = async () => {
      throw new Error("GitHub answered 403");
    };
    const no = await wait([rest], { post: refused });
    expect(no.error).toContain("403");
    expect(no.posts).toHaveLength(1);
  });

  it("starts the end-to-end run on the tag when the code has none, once, and waits for it", async () => {
    const rest = passed().filter((r) => r.path !== E2E);
    const mine = (more) => run(E2E, SHA, { event: "workflow_dispatch", ...more });
    const result = await wait([
      rest,
      rest,
      [...rest, mine({ status: "queued", conclusion: null })],
      [...rest, mine()],
    ]);
    expect(result.error).toBeNull();
    expect(result.posts).toEqual([
      [`/actions/workflows/${E2E_WORKFLOW}/dispatches`, { ref: "v2026.0105.0518" }],
    ]);
  });

  it("does not take a run of another kind, commit or a cancelled one for the real thing", async () => {
    const wrong = [
      run(CI, PARENT, { event: "pull_request" }),
      run(".github/workflows/other.yml", PARENT, { event: "push" }),
      run(CI, PARENT, { conclusion: "cancelled" }),
    ];
    const others = passed().filter((r) => r.path !== CI);
    const result = await wait([[...others, ...wrong]]);
    expect(result.error).toContain("CI has no run on this release's code");
    // It waited for a run that GitHub had not listed yet, but not for ever.
    expect(result.slept).toBe(600);
  });

  it("gives up on a run that never ends", async () => {
    const going = passed().filter((r) => r.path !== CI);
    const result = await wait([
      [...going, run(CI, PARENT, { status: "in_progress", conclusion: null })],
    ]);
    expect(result.error).toContain("still running after 90 minutes");
  });

  it("names workflows and triggers that exist here", () => {
    for (const { path, events } of REQUIRED_RUNS) {
      if (!path.startsWith(".github/")) continue;
      const on = triggers(workflowFile(path.split("/").at(-1)));
      for (const event of events) expect(on, path).toMatch(new RegExp(`^ {2}${event}:`, "m"));
    }
  });
});

describe("asking GitHub and npm", () => {
  const env = { GH_TOKEN: "t", GITHUB_REPOSITORY: "example/app" };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  /** Answers in turn: a response, or an error for a dropped connection. The last one stays. */
  function asked(...answers) {
    const waits = [];
    let calls = 0;
    const fetch = async () => {
      const answer = answers[Math.min(calls, answers.length - 1)]();
      calls += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const api = client(env, { fetch, sleep: async (seconds) => waits.push(seconds) });
    return { api, waits, calls: () => calls };
  }
  const dropped = () => new TypeError("fetch failed");
  const half = () => new Response('{"workflow_runs": [');

  it("asks again after a 5xx, a dropped connection and half an answer", async () => {
    const { api, waits } = asked(
      () => json({}, 502),
      dropped,
      half,
      () => json({ ok: 1 }),
    );
    expect(await api.get("/x")).toEqual({ ok: 1 });
    expect(waits).toEqual([5, 15, 30]);
    const npm = asked(
      () => json({}, 503),
      () => json({ versions: {} }),
    );
    expect(await npm.api.npmDocument("example")).toEqual({ versions: {} });
  });

  it("is an error, never an empty answer, when that goes on", async () => {
    for (const answer of [() => json({}, 500), dropped, half]) {
      const { api, calls } = asked(answer);
      await expect(api.get("/x")).rejects.toThrow("5 times in a row");
      expect(calls()).toBe(5);
      await expect(api.npmDocument("example")).rejects.toThrow("5 times in a row");
    }
  });

  const limited = (status, headers = {}, message = "") =>
    new Response(JSON.stringify({ message }), { status, headers });

  it("waits out a rate limit within the same tries, as long as it asks for", async () => {
    const ok = () => json({ ok: 1 });
    const { api, waits } = asked(
      () => limited(429, { "retry-after": "2" }),
      () => limited(403, { "retry-after": "120" }),
      () => limited(403, {}, "You have exceeded a secondary rate limit."),
      () => limited(429),
      ok,
    );
    expect(await api.get("/x")).toEqual({ ok: 1 });
    // Never sooner than asked, and never sooner than after a server error.
    expect(waits).toEqual([5, 120, 30, 60]);
    const reset = String(Math.floor(Date.now() / 1000) + 200);
    const used = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset };
    const primary = asked(() => limited(403, used), ok);
    expect(await primary.api.get("/x")).toEqual({ ok: 1 });
    expect(primary.waits[0]).toBeGreaterThan(190);
    expect(primary.waits[0]).toBeLessThanOrEqual(201);
  });

  it("is an error when a rate limit goes on, or asks for more than five minutes", async () => {
    const going = asked(() => limited(429, { "retry-after": "1" }));
    await expect(going.api.get("/x")).rejects.toThrow("5 times in a row");
    expect(going.calls()).toBe(5);
    const long = asked(() => limited(403, { "retry-after": "301" }));
    await expect(long.api.get("/x")).rejects.toThrow("lasts another 301 seconds");
    expect(long.calls()).toBe(1);
    // A refusal with requests left is no rate limit.
    const no = asked(() => limited(403, { "x-ratelimit-remaining": "900" }, "Forbidden"));
    await expect(no.api.get("/x")).rejects.toThrow("GitHub answered 403");
    expect(no.calls()).toBe(1);
  });

  it('takes only a 404 for "there is none", and any other refusal at its word', async () => {
    expect(await asked(() => json({}, 404)).api.get("/x")).toBeNull();
    for (const status of [401, 403, 422]) {
      const { api, calls } = asked(() => json({}, status));
      await expect(api.get("/x")).rejects.toThrow(`GitHub answered ${status}`);
      expect(calls()).toBe(1);
    }
  });

  it("sends a request to start something once, and says when it can't tell what became of it", async () => {
    for (const [answer, unsure] of [
      [() => json({}, 502), true],
      [dropped, true],
      [() => json({}, 422), false],
      [() => json({}, 403), false],
      [() => limited(429, { "retry-after": "90" }), true],
      [() => limited(429, { "retry-after": "900" }), false],
    ]) {
      const { api, calls } = asked(answer);
      const error = await api.post("/x", {}).catch((e) => e);
      expect(Boolean(error.unsure)).toBe(unsure);
      expect(calls()).toBe(1);
    }
    await asked(() => new Response(null, { status: 204 })).api.post("/x", {});
  });
});

describe("the commands", () => {
  const published = { "dist-tags": { latest: "2026.105.518" }, versions: { "2026.105.518": {} } };
  const api = (release, runs = []) => ({
    npmDocument: async () => published,
    get: async (path) => {
      if (path.startsWith("/releases/tags/")) return release;
      if (path.startsWith("/actions/")) return listed(path, runs);
      return {
        sha: SHA,
        parents: [{ sha: PARENT }],
        files: [{ filename: "VERSION", status: "modified" }],
      };
    },
  });
  const env = { TAG: "v2026.0105.0518", SHA, CODE_SHA: PARENT, NPM_VERSION: "2026.105.518" };

  it("`version` hands on what is published and which commit was tested, and stops a real run", async () => {
    const output = join(mkdtempSync(join(tmpdir(), "codeharden-gate-")), "output");
    const lines = [];
    const log = (line) => lines.push(line);
    await main("version", { ...env, GITHUB_OUTPUT: output }, api(null), { log });
    expect(readFileSync(output, "utf8")).toBe(`npm_published=true\ncode_sha=${PARENT}\n`);
    const out = api({ draft: false });
    await expect(main("version", env, out, { log })).rejects.toThrow("published already");
    await main("version", { ...env, DRY_RUN: "true" }, out, { log });
    expect(lines.join("\n")).toContain("::warning::A real run would stop here.");
  });

  it("`report` says where the runs stand and stops nothing", async () => {
    const lines = [];
    const runs = [run(CI), run(CODEQL, PARENT, { conclusion: "failure" })];
    await main("report", env, api(null, runs), { log: (line) => lines.push(line) });
    expect(lines[0]).toMatch(/^CI: passed/);
    expect(lines[1]).toMatch(/^::warning::A real run would stop here\. CodeQL: failed/);
    expect(lines[2]).toBe("The end-to-end run: none");
    await expect(main("other", env, api(null), {})).rejects.toThrow("unknown command");
  });
});
