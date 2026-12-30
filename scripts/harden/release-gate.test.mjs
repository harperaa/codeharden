// The automatic checks of a release (release-gate.mjs), with GitHub's and npm's answers made
// up and no waiting: what is still to publish, which commit's tests count, and that nothing but
// a pass on that code lets a release go on.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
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

/** Waits on `steps`, the runs GitHub lists at each look; the last one stays. */
async function wait(steps, env = {}) {
  const posts = [];
  const lines = [];
  let look = 0;
  let slept = 0;
  const api = {
    get: async (path) => {
      const sha = /head_sha=([0-9a-f]+)/.exec(path)[1];
      const runs = steps[Math.min(look, steps.length - 1)];
      return { workflow_runs: runs.filter((r) => r.head_sha === sha) };
    },
    post: async (path, body) => posts.push([path, body]),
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
    expect(result).toMatchObject({ error: null, slept: 30 });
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

describe("the commands", () => {
  const published = { "dist-tags": { latest: "2026.105.518" }, versions: { "2026.105.518": {} } };
  const api = (release, runs = []) => ({
    npmDocument: async () => published,
    get: async (path) => {
      if (path.startsWith("/releases/tags/")) return release;
      if (path.startsWith("/actions/runs")) return { workflow_runs: runs };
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
