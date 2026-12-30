import { DatabaseSync } from "node:sqlite";
import type { VerificationReleaseView } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activeCountOf } from "../src/harden/verification/active-count";
import { VERIFICATION_SCHEMA_VERSION } from "../src/harden/verification/projections";
import { GithubRateLimitError } from "../src/services/github/client";
import {
  AFTER_MS,
  addRelease,
  buildJob,
  CODE_SHA,
  checkRun,
  desktopJobs,
  githubRelease,
  job,
  NPM_VERSION,
  nightlyJobs,
  nightlyRun,
  RELEASE_SHA,
  recordedWorld,
  releaseHead,
  releaseRun,
  scriptedTrack,
  TAG,
  type TrackWorld,
  workflowRun,
} from "./support/track-env";
import { createVerificationEnv, type VerificationEnv } from "./support/verification-env";

/**
 * Releases and nightly runs on the Verification page (`docs/codeharden-verification-page.md`,
 * "Releases"), against GitHub's and npm's recorded answers: real SQLite, no network.
 */

let env: VerificationEnv;
let world: TrackWorld;
let calls: Record<string, number>;

const DESKTOP = "harden-desktop.yml";
const NIGHTLY = "harden-e2e.yml";
const RUN = 52796133366;

beforeEach(() => {
  world = recordedWorld();
  const track = scriptedTrack(world);
  calls = track.calls;
  env = createVerificationEnv({ untouched: true, track: track.port });
  env.state.nowMs = AFTER_MS;
});
afterEach(() => env.close());

const tick = async (minutes = 0) => {
  env.minutes(minutes);
  await env.service.tracker?.tick();
};
const view = () => {
  const v = env.service.tracker?.view("p1", new Date(0).toISOString());
  if (!v) throw new Error("no tracker");
  return v;
};
const release = (tag = TAG): VerificationReleaseView => {
  const found = view().releases.find((r) => r.tag === tag);
  if (!found) throw new Error(`no release ${tag}`);
  return found;
};
const step = (id: string, tag = TAG) => release(tag).steps.find((s) => s.id === id);
const states = (tag = TAG) => Object.fromEntries(release(tag).steps.map((s) => [s.id, s.state]));
const records = (kind: "release.recorded" | "nightly.recorded" | "head_checks.recorded") =>
  env.service.db.records({ kinds: [kind] });
const running = () => activeCountOf(env.service.pageCtx());

describe("a release", () => {
  it("passes, with every step, its time and its job", async () => {
    await tick();
    expect(release()).toMatchObject({
      version: "2026.1230.1149",
      commit: RELEASE_SHA,
      codeCommit: CODE_SHA,
      startedBy: { login: "harperaa", how: "terminal" },
      state: "passed",
      failedStep: null,
      todo: null,
      needsYou: false,
    });
    expect(states()).toEqual({
      ci: "passed",
      codeql: "passed",
      nightly: "passed",
      package_build: "passed",
      // Published from a terminal: nobody recorded these, and that isn't called a pass.
      tarball: "not_recorded",
      npm_publish: "passed",
      npm_latest: "passed",
      npx_start: "not_recorded",
      installers_macos_build: "passed",
      installers_macos_launch: "passed",
      installers_macos_signing: "passed",
      installers_windows_build: "passed",
      installers_windows_launch: "passed",
      installers_windows_signing: "not_recorded",
      installers_linux_build: "passed",
      installers_linux_launch: "passed",
      installers_linux_signing: "not_recorded",
      github_release: "passed",
      "job:Check the tag": "passed",
    });
    expect(step("npm_publish")?.finishedAt).toBe("2026-12-30T20:09:13.697Z");
    expect(step("installers_macos_signing")).toMatchObject({
      url: expect.stringContaining("/job/"),
      finishedAt: "2026-12-30T20:12:08.000Z",
    });
    expect(step("nightly")?.url).toContain("52794259820");
    expect(step("github_release")?.why).toBe("15 files.");
  });

  it("lists every check on its commit, the skipped tests with why, and no hourly run", async () => {
    await tick();
    const checks = release().checks?.checks ?? [];
    expect(checks.find((c) => c.name.startsWith("Test ("))).toMatchObject({
      name: "Test (…/…)",
      state: "skipped",
      why: "Its condition leaves it out on a push: it runs on pull requests.",
    });
    expect(checks.map((c) => c.name)).not.toContain("Evaluate");
    expect(checks.map((c) => c.name)).toContain("Analyze (actions)");
  });

  it("is partly published with npm out and the installers missing", async () => {
    world.releases = [];
    world.runs.set(DESKTOP, []);
    await tick();
    expect(release()).toMatchObject({ state: "running" });
    // Nothing more came in two hours.
    await tick(3 * 60);
    expect(release()).toMatchObject({
      state: "partly_published",
      failedStep: "GitHub release with its files",
      needsYou: true,
    });
    // This commit has no other workflow that publishes.
    expect(release().todo).toMatch(/Start the "Desktop installers" workflow/);
    expect(release().todo).not.toContain("Release CodeHarden");
    expect(states()).toMatchObject({
      npm_publish: "passed",
      installers_macos_build: "missing",
      github_release: "missing",
    });
  });

  it("is partly published with the installers out and npm missing", async () => {
    world.npm = { latest: null, versions: {} };
    await tick(3 * 60);
    expect(release()).toMatchObject({
      state: "partly_published",
      failedStep: "npm publish",
      needsYou: true,
    });
    expect(release().todo).toMatch(/publish\.sh/);
  });

  it("fails at a system's own check, and says which", async () => {
    world.releases = [];
    world.runs.set(DESKTOP, [workflowRun(RUN, { conclusion: "failure" })]);
    world.jobs.set(RUN, [
      buildJob("ubuntu"),
      buildJob("macos", "Check the macOS signatures"),
      buildJob("windows"),
      job("Attach to the release and publish it", "skipped"),
    ]);
    await tick();
    expect(release()).toMatchObject({
      state: "partly_published",
      failedStep: "macOS installers: signing",
    });
    expect(states()).toMatchObject({
      installers_macos_build: "passed",
      installers_macos_signing: "failed",
      installers_windows_build: "passed",
    });
    expect(release().todo).toMatch(/re-run its failed jobs.*"Desktop installers" again/);
  });

  it("follows a re-run after a failure, and keeps one release", async () => {
    world.releases = [];
    world.runs.set(DESKTOP, [workflowRun(RUN, { conclusion: "failure" })]);
    world.jobs.set(RUN, [buildJob("macos", "Build the installers")]);
    await tick();
    expect(release().state).toBe("partly_published");

    world.runs.set(DESKTOP, [
      workflowRun(RUN, { status: "in_progress", conclusion: null, attempt: 2 }),
    ]);
    world.jobs.set(RUN, [job("build and sign (macos-latest)", null, { attempt: 2 })]);
    await tick(1);
    expect(release()).toMatchObject({ state: "running", needsYou: false, todo: null });
    expect(step("installers_macos_build")).toMatchObject({ state: "running", attempt: 2 });
    expect(running()).toEqual({ active: 1, releases: 1, syncs: 0 });
    // Switched off, it isn't followed any more, so it doesn't count as running for ever.
    env.service.setMode("p1", false);
    expect(running()).toEqual({ active: 0, releases: 0, syncs: 0 });
    env.service.setMode("p1", true);

    world.runs.set(DESKTOP, [workflowRun(RUN, { attempt: 2 })]);
    world.jobs.set(
      RUN,
      desktopJobs().map((j) => ({ ...j, attempt: 2 })),
    );
    world.releases = [githubRelease()];
    await tick(1);
    expect(release()).toMatchObject({ state: "passed" });
    expect(step("installers_macos_build")?.attempt).toBe(2);
    expect(view().releases).toHaveLength(1);
    expect(running()).toEqual({ active: 0, releases: 0, syncs: 0 });
  });

  it("isn't passed while a check never reported: that one is missing", async () => {
    world.runs.set(NIGHTLY, []);
    const head = releaseHead();
    world.heads.set(RELEASE_SHA, {
      ...head,
      runs: head.runs.filter((r) => r.name !== "CI result"),
    });
    await tick();
    expect(release()).toMatchObject({ state: "incomplete", needsYou: false });
    expect(states()).toMatchObject({ ci: "missing", nightly: "missing" });
    expect(release().checks?.checks.find((c) => c.name === "CI result")).toMatchObject({
      state: "missing",
      why: "It was expected on this commit and never reported.",
    });
  });

  it("isn't changed by a dry run or another tag's run", async () => {
    world.runs.set(DESKTOP, [
      workflowRun(RUN + 2, { title: `Desktop installers ${TAG} (dry run)`, conclusion: "failure" }),
      workflowRun(RUN + 1, {
        title: "Desktop installers v2026.1229.1000 (sign and publish)",
        conclusion: "failure",
      }),
      workflowRun(RUN),
    ]);
    await tick();
    expect(release().state).toBe("passed");
  });

  it("shows a job no row names under its own name, and its failure", async () => {
    world.jobs.set(RUN, [...desktopJobs(), job("Something new", "failure")]);
    await tick();
    expect(step("job:Something new")).toMatchObject({ state: "failed", group: "other" });
    expect(release()).toMatchObject({ state: "failed", failedStep: "Something new" });
  });

  const headWith = (name: string, conclusion: string) => {
    const head = releaseHead();
    const runs = head.runs.map((r) => (r.name.startsWith(name) ? { ...r, conclusion } : r));
    world.heads.set(RELEASE_SHA, { ...head, runs });
  };
  const jobsWith = (system: string, inner: string) =>
    desktopJobs().map((j) =>
      j.name.includes(system)
        ? {
            ...j,
            steps: j.steps.map((s) => (s.name === inner ? { ...s, conclusion: "skipped" } : s)),
          }
        : j,
    );
  it.each([
    ["the CI result", "ci", () => headWith("CI result", "skipped")],
    ["CodeQL", "codeql", () => headWith("Analyze (actions)", "skipped")],
    ["the package build", "package_build", () => headWith("Build and install", "skipped")],
    [
      "the signing check",
      "installers_macos_signing",
      () => world.jobs.set(RUN, jobsWith("macos", "Check the macOS signatures")),
    ],
    [
      "a launch check",
      "installers_linux_launch",
      () => world.jobs.set(RUN, jobsWith("ubuntu", "Check the Linux app starts and quits")),
    ],
  ])("isn't passed when %s was skipped", async (_what, id, skip) => {
    skip();
    await tick();
    expect(step(id)?.state).toBe("skipped");
    expect(release()).toMatchObject({ state: "incomplete", needsYou: false });
  });

  it("lists every failed job, one that shares a step's words or another job's name too", async () => {
    world.jobs.set(RUN, [
      ...desktopJobs(),
      job("Check npm's provenance", "failure"),
      job("Check the macos archive", "failure"),
      job("Notify", "failure"),
      job("Notify", "failure"),
    ]);
    await tick();
    for (const id of [
      "job:Check npm's provenance",
      "job:Check the macos archive",
      "job:Notify",
      "job:Notify:2",
    ]) {
      expect(step(id)?.state, id).toBe("failed");
    }
    expect(states()).toMatchObject({ npm_publish: "passed", installers_macos_build: "passed" });
    expect(release().state).toBe("failed");
  });

  it("waits for the owner's approval in words, however long it takes, and isn't failed", async () => {
    world.releases = [];
    world.runs.set(DESKTOP, [workflowRun(RUN, { status: "waiting", conclusion: null })]);
    const waiting = { status: "waiting", startedAt: null };
    world.jobs.set(RUN, [
      job("Check the tag", "success"),
      buildJob("ubuntu"),
      job("build and sign (macos-latest)", null, waiting),
      job("build and sign (windows-latest)", null, waiting),
    ]);
    await tick(24 * 60);
    expect(release()).toMatchObject({ state: "running", needsYou: false, todo: null });
    for (const id of ["installers_macos_build", "installers_windows_build"]) {
      expect(step(id)).toMatchObject({ state: "waiting", why: expect.stringMatching(/approval/) });
    }
    expect(states()).toMatchObject({
      npm_publish: "passed",
      installers_linux_launch: "passed",
      github_release: "queued",
    });
  });

  it("shows its dry run as a rehearsal, which never changes how it stands", async () => {
    const dry = { title: `Desktop installers ${TAG} (dry run)` };
    env.ports.github.repo = () => ({ fullName: "acme/p1", defaultBranch: "harden" });
    world.releases = [];
    world.npm = { latest: null, versions: {} };
    world.runs.set(DESKTOP, [
      workflowRun(RUN - 1, { ...dry, status: "in_progress", conclusion: null }),
      workflowRun(RUN - 2, { ...dry, conclusion: "failure" }),
      // Another branch's version of the workflow rehearses that branch.
      workflowRun(RUN + 5, { ...dry, headBranch: "rehearsal/x", conclusion: "failure" }),
    ]);
    env.state.nowMs = Date.parse("2026-12-30T17:00:00.000Z");
    await tick();
    expect(release()).toMatchObject({
      state: "running",
      rehearsal: { state: "running", startedBy: "harperaa" },
    });
    expect(running()).toMatchObject({ releases: 1 });
    expect(states()).toMatchObject({ installers_macos_build: "queued" });
    // Then the real one.
    const { runs, releases, npm } = recordedWorld();
    Object.assign(world, { releases, npm });
    const own = runs.get(DESKTOP) ?? [];
    world.runs.set(DESKTOP, [...own, workflowRun(RUN - 1, { ...dry, conclusion: "failure" })]);
    env.state.nowMs = AFTER_MS;
    await tick();
    expect(release()).toMatchObject({ state: "passed", rehearsal: { state: "failed" } });
  });

  describe("where the repository has the release workflow too", () => {
    const FILE = "harden-release.yml";
    beforeEach(() => {
      const path = `.github/workflows/${FILE}`;
      world.workflows = [...world.workflows, { path, text: "on: workflow_dispatch\njobs: {}\n" }];
    });

    it("asks for none of that workflow's jobs of a release made without it", async () => {
      await tick();
      expect(release()).toMatchObject({ state: "passed", startedBy: { how: "terminal" } });
      expect(step("release_check")).toBeUndefined();
    });

    it("asks for none of them either when its run stopped and the release was made without it", async () => {
      world.runs.set(FILE, [releaseRun(RUN - 1, { conclusion: "failure" })]);
      world.jobs.set(RUN - 1, [job("Check the release", "failure")]);
      await tick();
      expect(release()).toMatchObject({ state: "passed", startedBy: { how: "terminal" } });
    });

    it("names it as the way to go on", async () => {
      world.npm = { latest: null, versions: {} };
      await tick(3 * 60);
      expect(release()).toMatchObject({ state: "partly_published", failedStep: "npm publish" });
      expect(release().todo).toMatch(/Start the "Release CodeHarden" workflow/);
    });
  });
});

describe("the backfill", () => {
  const older = () => {
    addRelease(world, "v2026.1218.0858", {
      at: "2026-12-18T14:00:00.000Z",
      npmAt: "2026-12-18T15:54:30.000Z",
      github: true,
      run: 501,
      nightly: 401,
    });
    // No nightly ran on it.
    addRelease(world, "v2026.1217.1755", {
      at: "2026-12-17T23:00:00.000Z",
      npmAt: "2026-12-17T23:30:00.000Z",
      github: true,
      run: 502,
    });
    // Installers and the GitHub release, never on npm.
    addRelease(world, "v2026.1201.1514", {
      at: "2026-12-01T20:20:00.000Z",
      github: true,
      run: 503,
      nightly: 403,
    });
    // On npm, never a GitHub release.
    addRelease(world, "v2026.1201.1417", {
      at: "2026-12-01T19:20:00.000Z",
      npmAt: "2026-12-01T20:01:01.000Z",
      nightly: 404,
    });
  };

  it("fills in the releases cut before the update, and their nightly runs", async () => {
    older();
    await tick();
    expect(view().releases.map((r) => [r.tag, r.state])).toEqual([
      [TAG, "passed"],
      ["v2026.1218.0858", "passed"],
      ["v2026.1217.1755", "incomplete"],
      ["v2026.1201.1514", "partly_published"],
      ["v2026.1201.1417", "partly_published"],
    ]);
    expect(view().nightlies.map((n) => n.runId)).toEqual([52794259820, 404, 403, 401]);
    // A newer release is out: nobody is asked to publish the old ones now.
    expect(release("v2026.1201.1514")).toMatchObject({
      needsYou: false,
      todo: null,
      supersededBy: "v2026.1217.1755",
    });
    expect(step("npm_latest", "v2026.1218.0858")).toMatchObject({
      state: "not_recorded",
      why: "A later release is `latest` now.",
    });
  });

  it("doubles nothing: a second pass, a restart and a rebuild add no record", async () => {
    older();
    await tick();
    const counts = () => [
      records("release.recorded").length,
      records("nightly.recorded").length,
      records("head_checks.recorded").length,
    ];
    expect(counts()).toEqual([5, 4, 5]);
    const before = view();
    await tick(1);
    env.restart();
    await tick(1);
    await tick(15);
    expect(counts()).toEqual([5, 4, 5]);
    env.service.db.rebuild();
    expect(view().nightlies).toEqual(before.nightlies);
    expect(view().releases.map((r) => ({ ...r, checks: null }))).toEqual(
      before.releases.map((r) => ({ ...r, checks: null })),
    );
  });

  it("records a nightly's re-run as its own attempt and shows the newest", async () => {
    world.runs.set(NIGHTLY, [nightlyRun(9, CODE_SHA, { conclusion: "failure" })]);
    world.jobs.set(9, nightlyJobs("Playwright end-to-end"));
    await tick();
    expect(states()).toMatchObject({ nightly: "failed" });
    expect(release()).toMatchObject({ state: "failed", failedStep: "Nightly end-to-end" });
    world.runs.set(NIGHTLY, [nightlyRun(9, CODE_SHA, { attempt: 2 })]);
    world.jobs.set(9, nightlyJobs());
    await tick(1);
    await tick(1);
    expect(records("nightly.recorded")).toHaveLength(2);
    expect(view().nightlies).toMatchObject([{ runId: 9, attempt: 2, state: "passed" }]);
    expect(release().state).toBe("passed");
  });

  it("keeps a passed release passed, whatever a later night on its commit says", async () => {
    await tick();
    const before = release();
    world.runs.set(NIGHTLY, [
      nightlyRun(52794259999, RELEASE_SHA, { status: "in_progress", conclusion: null }),
      nightlyRun(52794259820, CODE_SHA),
    ]);
    await tick(1);
    expect(view().nightlies).toHaveLength(2);
    expect(release().steps).toEqual(before.steps);
    world.runs.set(NIGHTLY, [
      nightlyRun(52794259999, RELEASE_SHA, { conclusion: "failure" }),
      nightlyRun(52794259820, CODE_SHA, { attempt: 2, conclusion: "failure" }),
    ]);
    await tick(1);
    env.restart();
    await tick(1);
    expect(release().state).toBe("passed");
    expect(records("release.recorded")).toHaveLength(1);
  });

  it("keeps a failed nightly the release's own, and lets a later one fill a gap", async () => {
    world.runs.set(NIGHTLY, []);
    await tick();
    expect(release().state).toBe("incomplete");
    const failed = nightlyRun(9, RELEASE_SHA, { conclusion: "failure" });
    world.runs.set(NIGHTLY, [failed]);
    await tick(1);
    expect(release()).toMatchObject({ state: "failed", failedStep: "Nightly end-to-end" });
    world.runs.set(NIGHTLY, [nightlyRun(10, RELEASE_SHA), failed]);
    await tick(1);
    expect(step("nightly")).toMatchObject({ state: "failed", url: failed.url });
  });

  it("drops a release whose tag GitHub no longer lists, for good", async () => {
    older();
    world.releases = [];
    world.runs.set(DESKTOP, [workflowRun(RUN, { status: "in_progress", conclusion: null })]);
    await tick();
    expect(release().state).toBe("running");
    world.tags = world.tags.filter((t) => t.name !== TAG);
    await tick(1);
    expect(view().releases.map((r) => r.tag)).not.toContain(TAG);
    expect(view().releases).toHaveLength(4);
    expect(running()).toMatchObject({ releases: 0 });
    env.restart();
    env.service.db.rebuild();
    expect(view().releases).toHaveLength(4);
    world.tags = [];
    await tick(1);
    expect(view().releases).toEqual([]);
  });

  it("drops nothing older than a full list of tags reaches", async () => {
    older();
    await tick();
    world.tags = [
      { name: "v2026.1218.0858", sha: "a".repeat(40) },
      ...Array.from({ length: 99 }, (_, i) => ({ name: `w${i}`, sha: "b".repeat(40) })),
    ];
    await tick(1);
    expect(view().releases.map((r) => r.tag)).toEqual([
      "v2026.1218.0858",
      "v2026.1217.1755",
      "v2026.1201.1514",
      "v2026.1201.1417",
    ]);
  });

  it("reads the others when one release can't be read, and says when it last read them all", async () => {
    older();
    const [, second] = world.tags;
    world.failing.set(`head:${second?.sha}`, new Error("404"));
    await tick();
    expect(view().releases).toHaveLength(4);
    expect(view().releasesReadAt).toBeNull();
    world.failing.clear();
    await tick(1);
    expect(view().releases).toHaveLength(5);
    expect(view().releasesReadAt).toBe(env.ports.now().toISOString());
  });

  it("asks little once it is filled in: ended jobs and older commits aren't read again", async () => {
    older();
    await tick();
    const { jobs, head, commit } = calls;
    await tick(1);
    expect(calls).toMatchObject({ jobs, head, commit });
  });

  it("follows no other project's releases", async () => {
    world.own = false;
    await tick();
    expect(view()).toMatchObject({ releases: [], nightlies: [] });
    expect(calls.npm).toBeUndefined();
  });

  it("follows nothing while verification is off", async () => {
    env.service.setMode("p1", false);
    await tick();
    expect(calls).toEqual({});
  });
});

describe("a restart in the middle", () => {
  it("reads the release again and finishes it, from the state it was left in", async () => {
    world.releases = [];
    world.npm = { latest: null, versions: {} };
    world.runs.set(DESKTOP, [workflowRun(RUN, { status: "in_progress", conclusion: null })]);
    world.jobs.set(RUN, [buildJob("ubuntu"), job("build and sign (macos-latest)", null)]);
    world.heads.set(RELEASE_SHA, {
      ...releaseHead(),
      runs: [checkRun("CI result", null), checkRun("Analyze (actions)", "success")],
    });
    await tick();
    expect(release().state).toBe("running");
    env.restart();
    // Before anything is read again, the page still has what was known.
    expect(release().state).toBe("running");

    // Everything happened while the app was off.
    const after = recordedWorld();
    Object.assign(world, {
      releases: after.releases,
      npm: after.npm,
      runs: after.runs,
      jobs: after.jobs,
      heads: after.heads,
    });
    await tick(24 * 60);
    expect(release()).toMatchObject({ state: "passed" });
    expect(states()).toMatchObject({ ci: "passed", installers_macos_build: "passed" });
    expect(view().releases).toHaveLength(1);
  });

  it("writes nothing of a pass that a new record overtook", async () => {
    let open = () => {};
    world.hold = new Promise((resolve) => {
      open = resolve;
    });
    const pass = env.service.tracker?.tick();
    await new Promise((resolve) => setImmediate(resolve));
    env.service.tracker?.clear();
    open();
    await pass;
    expect(records("release.recorded")).toEqual([]);
  });
});

describe("GitHub's rate limit", () => {
  it("stops asking until the limit is over, then goes on", async () => {
    world.fail = new GithubRateLimitError(AFTER_MS + 10 * 60_000);
    await tick();
    const asked = { ...calls };
    world.fail = null;
    await tick(5);
    expect(calls).toEqual(asked);
    await tick(6);
    expect(release().state).toBe("passed");
  });

  it("keeps the last reading when GitHub can't be reached", async () => {
    await tick();
    world.fail = new Error("offline");
    await tick(30);
    expect(release().state).toBe("passed");
  });
});

describe("an older record", () => {
  it("keeps every row, an allowed size too, when it gets the new tables", async () => {
    env.service.setMode("p1", false);
    env.service.setMode("p1", true);
    const at = env.ports.now().toISOString();
    env.service.db.append({
      projectId: "p1",
      at,
      kind: "size.allowed",
      payload: {
        id: "size-1",
        projectId: "p1",
        prNumber: 7,
        sessionId: null,
        reason: "An initial scaffold",
        allowedBy: { kind: "person", sessionId: null },
        measured: { lines: 5421, files: 48 },
        ceiling: { lines: 6506, files: 58 },
        carriedFrom: null,
        at,
      },
    });
    const before = env.service.db.records();
    expect(before.map((r) => r.kind)).toContain("size.allowed");
    const { file } = env.service.db;
    env.service.db.close();
    const raw = new DatabaseSync(file);
    for (const t of ["head_checks", "releases", "nightlies"]) raw.exec(`DROP TABLE ${t}`);
    raw.prepare("UPDATE meta SET value = '10' WHERE key = 'schema'").run();
    raw.close();
    env.restart();
    expect(VERIFICATION_SCHEMA_VERSION).toBe(11);
    expect(env.service.db.status().state).toBe("ok");
    expect(env.service.db.records()).toEqual(before);
    await tick();
    expect(release().state).toBe("passed");
    expect(NPM_VERSION).toBe("2026.1230.1149");
  });
});
