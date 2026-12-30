import type { VerificationReleaseView } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activeCountOf } from "../src/harden/verification/active-count";
import type { TrackJob } from "../src/harden/verification/track/ports";
import { RELEASE_WORKFLOW_JOBS } from "../src/harden/verification/track/release-jobs";
import {
  AFTER_MS,
  job,
  recordedWorld,
  releaseJobs,
  releaseRun,
  scriptedTrack,
  TAG,
  type TrackWorld,
  workflowRun,
} from "./support/track-env";
import { createVerificationEnv, type VerificationEnv } from "./support/verification-env";

/**
 * A release made by "Release CodeHarden" (`docs/codeharden-verification-page.md`, "Which job is
 * which step"). `harden-verification-track-release.test.ts` has the releases before it.
 */

let env: VerificationEnv;
let world: TrackWorld;

const RUN = 60;
const FILE = "harden-release.yml";

beforeEach(() => {
  world = recordedWorld();
  world.runs.set("harden-desktop.yml", []);
  world.runs.set(FILE, [releaseRun(RUN)]);
  world.jobs.set(RUN, releaseJobs());
  env = createVerificationEnv({ untouched: true, track: scriptedTrack(world).port });
  env.state.nowMs = AFTER_MS;
});
afterEach(() => env.close());

const tick = async () => {
  await env.service.tracker?.tick();
};
const release = (): VerificationReleaseView => {
  const found = env.service.tracker
    ?.view("p1", new Date(0).toISOString())
    .releases.find((r) => r.tag === TAG);
  if (!found) throw new Error("no release");
  return found;
};
const step = (id: string) => release().steps.find((s) => s.id === id);
const states = () => Object.fromEntries(release().steps.map((s) => [s.id, s.state]));

/** The run's jobs with some changed: a conclusion, or null for a job GitHub never listed. */
const jobsWith = (change: Record<string, string | null>, inner: Record<string, string> = {}) =>
  world.jobs.set(
    RUN,
    releaseJobs().flatMap((j): TrackJob[] => {
      const to = change[j.name];
      if (to === null) return [];
      const steps = j.steps.map((s) =>
        inner[s.name] && s.conclusion === "success" ? { ...s, conclusion: inner[s.name] ?? "" } : s,
      );
      return [{ ...j, steps: to === "skipped" ? [] : steps, conclusion: to ?? j.conclusion }];
    }),
  );
const nothingOut = () => {
  world.npm = { latest: null, versions: {} };
  world.releases = [];
};

describe("a release made by the release workflow", () => {
  it("passes with every job in its step, and none left over", async () => {
    await tick();
    expect(states()).toEqual({
      ci: "passed",
      codeql: "passed",
      nightly: "passed",
      package_build: "passed",
      release_check: "passed",
      release_tests: "passed",
      unit_tests_1: "passed",
      unit_tests_2: "passed",
      unit_tests_3: "passed",
      tarball: "passed",
      installers_windows_build: "passed",
      installers_windows_launch: "passed",
      installers_windows_signing: "not_recorded",
      installers_macos_build: "passed",
      installers_macos_signing: "passed",
      installers_macos_pack: "passed",
      installers_macos_launch: "passed",
      installers_linux_build: "passed",
      installers_linux_launch: "passed",
      installers_linux_signing: "not_recorded",
      installers_lists: "passed",
      npm_publish: "passed",
      npm_latest: "passed",
      github_release: "passed",
      npx_start: "passed",
      published_check: "passed",
    });
    expect(release()).toMatchObject({
      state: "passed",
      todo: null,
      startedBy: { login: "harperaa", how: "workflow" },
    });
  });

  const names = RELEASE_WORKFLOW_JOBS.map((j) => j.name);
  it.each(names)('isn\'t passed when "%s" was skipped or never ran', async (name) => {
    for (const to of ["skipped", null]) {
      jobsWith({ [name]: to });
      env.restart();
      await tick();
      expect(release(), String(to)).toMatchObject({ state: "incomplete", needsYou: false });
    }
  });

  it.each(names)('fails when "%s" failed', async (name) => {
    world.runs.set(FILE, [releaseRun(RUN, { conclusion: "failure" })]);
    jobsWith({ [name]: "failure" });
    await tick();
    expect(release()).toMatchObject({ state: "failed", needsYou: true });
  });

  it("names the step it stopped at, and says how to go on", async () => {
    nothingOut();
    world.runs.set(FILE, [releaseRun(RUN, { conclusion: "failure" })]);
    jobsWith({
      "Publish on npm": "failure",
      "Attach the installers and publish the release": "skipped",
      "Verify what was published": "skipped",
    });
    await tick();
    expect(release()).toMatchObject({ state: "failed", failedStep: "npm publish" });
    expect(release().todo).toMatch(/re-run its failed jobs.*"Release CodeHarden" again/);
    expect(activeCountOf(env.service.pageCtx())).toMatchObject({ releases: 0 });
  });

  it("names a job's own failed step, and one outside the steps shown", async () => {
    nothingOut();
    world.runs.set(FILE, [releaseRun(RUN, { conclusion: "failure" })]);
    jobsWith(
      { "Pack the macOS installers": "failure" },
      { "Check the macOS signatures": "failure" },
    );
    await tick();
    expect(release().failedStep).toBe("macOS installers: signature and launch check");
    expect(states()).toMatchObject({ installers_macos_pack: "passed" });

    jobsWith({ "Build (ubuntu-latest)": "failure" });
    env.restart();
    await tick();
    expect(release().failedStep).toBe("Linux installers: build");
  });

  it("shows both facts when npm has the version and its job failed", async () => {
    world.runs.set(FILE, [releaseRun(RUN, { conclusion: "failure" })]);
    jobsWith({ "Publish on npm": "failure" });
    await tick();
    expect(step("npm_publish")).toMatchObject({
      state: "passed",
      why: "npm has this version, but the job that publishes it didn't pass.",
    });
    expect(step("job:Publish on npm")).toMatchObject({ state: "failed" });
    expect(release()).toMatchObject({ state: "failed", failedStep: "Publish on npm" });
  });

  it("is running while its run is, with what hasn't come yet queued", async () => {
    nothingOut();
    world.runs.set(FILE, [releaseRun(RUN, { status: "in_progress", conclusion: null })]);
    world.jobs.set(RUN, [
      job("Check the release", "success"),
      job("Wait for the tests of this code", null),
      job("Build (macos-latest)", null),
    ]);
    await tick();
    expect(release()).toMatchObject({ state: "running", todo: null });
    expect(states()).toMatchObject({
      release_check: "passed",
      release_tests: "running",
      installers_macos_build: "running",
      installers_macos_signing: "queued",
      npm_publish: "queued",
      published_check: "queued",
    });
  });

  it("isn't made by a dry run", async () => {
    world.runs.set(FILE, [
      releaseRun(RUN + 1, { title: `Release ${TAG} (dry run)`, conclusion: "failure" }),
      releaseRun(RUN),
    ]);
    await tick();
    expect(release().state).toBe("passed");
    world.runs.set(FILE, [releaseRun(RUN + 1, { title: `Release ${TAG} (dry run)` })]);
    env.restart();
    await tick();
    expect(release().startedBy.how).toBe("terminal");
  });

  it("counts alone where it ran, whatever an older installers run did", async () => {
    world.runs.set("harden-desktop.yml", [workflowRun(50, { conclusion: "failure" })]);
    world.jobs.set(50, [job("build and sign (macos-latest)", "failure")]);
    await tick();
    expect(release().state).toBe("passed");
  });

  it("lists a job it doesn't know, and its failure fails the release", async () => {
    world.jobs.set(RUN, [...releaseJobs(), job("Something new", "failure")]);
    await tick();
    expect(step("job:Something new")).toMatchObject({ state: "failed", group: "other" });
    expect(release()).toMatchObject({ state: "failed", failedStep: "Something new" });
  });
});
