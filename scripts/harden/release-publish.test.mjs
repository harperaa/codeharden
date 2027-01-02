// release.sh from the commit to the workflow that publishes, and run again after it stopped:
// nothing is released twice. A scratch repository, a bare one as its `origin`, and a stub `gh`
// (test-support/cooldown.mjs): nothing here touches GitHub. Also what the changelog entry says
// about upstream's changes.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { at, fork, github, REPO } from "./test-support/cooldown.mjs";
import { sh } from "./test-support/scratch.mjs";

const TAG = "v2026.1123.0905";
const NOW = "2026.1123.0905 2026-11-23 09:05";
const LATER = { RELEASE_NOW: "2026.1123.0910 2026-11-23 09:10" };
const START = `workflow run harden-release.yml --repo ${REPO} --ref harden -f tag=${TAG} -f dry-run=false`;

/** A fork with one commit to release and an `origin` that is where the fork is. */
function released() {
  const repo = fork();
  const gh = github();
  const remote = mkdtempSync(join(tmpdir(), "codeharden-release-remote-"));
  sh(remote, "git", ["init", "--quiet", "--bare"]);
  repo.git("remote", "add", "origin", remote);
  repo.git("push", "--quiet", "origin", "harden", "v2026.1122.2006");
  const inState = (name) => join(gh.env.GH_STATE, name);
  return {
    ...repo,
    gh,
    remote,
    release: (args, env = {}) =>
      repo.run("release.sh", ["--upstream-ref", "up", ...args], {
        RELEASE_NOW: NOW,
        ...gh.env,
        GITHUB_REPOSITORY: REPO,
        HARDEN_BRANCH: "harden",
        UPSTREAM_URL: repo.dir,
        UPSTREAM_BRANCH: "up",
        ...env,
      }),
    /** The workflow runs GitHub lists, newest first. */
    runs: (rows) =>
      writeFileSync(
        inState("release-runs.json"),
        JSON.stringify(
          rows.map((row, i) => ({
            databaseId: 100 - i,
            displayTitle: `Release ${TAG} (sign and publish)`,
            status: "completed",
            conclusion: "success",
            headSha: repo.git("rev-parse", "HEAD"),
            url: `https://github.example/runs/${100 - i}`,
            ...row,
          })),
        ),
      ),
    fail: (...calls) => writeFileSync(inState("fail"), `${calls.join("\n")}\n`),
    started: () =>
      existsSync(inState("started"))
        ? readFileSync(inState("started"), "utf8").trim().split("\n")
        : [],
    remoteTags: () => sh(remote, "git", ["tag", "-l"]).out.split("\n"),
    remoteTip: () => sh(remote, "git", ["rev-parse", "harden"]).out,
  };
}

describe("release.sh --publish", () => {
  it("commits, tags, pushes both and starts the workflow on the branch, for a real run", () => {
    const repo = released();
    const result = repo.release(["--publish"]);
    expect(result.code).toBe(0);
    expect(repo.remoteTip()).toBe(repo.git("rev-parse", "HEAD"));
    expect(repo.remoteTags()).toContain(TAG);
    expect(repo.started()).toEqual([START]);
    expect(result.out).toContain(`Started the workflow that publishes ${TAG}`);
  });

  it("--push starts nothing; a later --publish starts the workflow without a second release", () => {
    const repo = released();
    expect(repo.release(["--push"]).code).toBe(0);
    expect(repo.started()).toEqual([]);
    const head = repo.git("rev-parse", "HEAD");
    expect(repo.release(["--push"], LATER).out).toContain(`This is the release ${TAG} already`);
    const result = repo.release(["--publish"], LATER);
    expect(result.code).toBe(0);
    expect(repo.started()).toEqual([START]);
    expect(repo.git("rev-parse", "HEAD")).toBe(head);
    expect(repo.remoteTags()).toEqual(["v2026.1122.2006", TAG]);
  });

  it("only reports a run that is under way or done, and takes a dry run for neither", () => {
    const repo = released();
    repo.release(["--push"]);
    repo.runs([{ status: "in_progress", conclusion: "" }]);
    expect(repo.release(["--publish"], LATER).out).toContain(
      "is publishing v2026.1123.0905 already",
    );
    repo.runs([{}]);
    expect(repo.release(["--publish"], LATER).out).toContain(
      `${TAG} is published: https://github.example/runs/100`,
    );
    expect(repo.started()).toEqual([]);
    repo.runs([
      { displayTitle: `Release ${TAG} (dry run)` },
      { displayTitle: "Release v2026.1122.2006 (sign and publish)" },
    ]);
    expect(repo.release(["--publish"], LATER).code).toBe(0);
    expect(repo.started()).toEqual([START]);
  });

  it("goes on with a failed run's failed jobs, or starts a new run when the branch has moved", () => {
    const repo = released();
    repo.release(["--push"]);
    repo.runs([{ conclusion: "failure" }]);
    expect(repo.release(["--publish"], LATER).out).toContain("goes on with v2026.1123.0905");
    expect(repo.started()).toEqual([`run rerun 100 --repo ${REPO} --failed`]);

    const moved = released();
    moved.release(["--push"]);
    moved.runs([{ conclusion: "failure", headSha: "a".repeat(40) }]);
    expect(moved.release(["--publish"], LATER).code).toBe(0);
    expect(moved.started()).toEqual([START]);

    // GitHub reruns a run for 30 days only.
    const old = released();
    old.release(["--push"]);
    old.runs([{ conclusion: "failure" }]);
    old.fail("RERUN");
    expect(old.release(["--publish"], LATER).code).toBe(0);
    expect(old.started()).toEqual([START]);
  });

  it("says that the release is pushed when the workflow can't be started, and goes on later", () => {
    const repo = released();
    repo.fail("START");
    const result = repo.release(["--publish"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain(`${TAG} is pushed; run this again to publish it`);
    repo.fail("nothing");
    expect(repo.release(["--publish"], LATER).code).toBe(0);
    expect(repo.started()).toEqual([START]);
    expect(repo.remoteTags()).toEqual(["v2026.1122.2006", TAG]);
  });

  it("makes a release that never reached the remote anew, with nothing of a hand edit left", () => {
    const repo = released();
    const base = repo.git("rev-parse", "HEAD");
    expect(repo.release([]).code).toBe(0);
    const changelog = join(repo.dir, "CODEHARDEN-CHANGELOG.md");
    writeFileSync(
      changelog,
      readFileSync(changelog, "utf8").replace("- feat: our own change", "- something else"),
    );
    repo.git("commit", "--quiet", "--amend", "--no-edit", "-a");
    repo.git("tag", "-f", "-a", TAG, "-m", "by hand");
    const result = repo.release(["--publish"], LATER);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`The release ${TAG} was made here but never pushed.`);
    expect(repo.git("rev-parse", "HEAD^")).toBe(base);
    expect(repo.remoteTags()).toEqual(["v2026.1122.2006", "v2026.1123.0910"]);
    expect(repo.git("tag", "-l").split("\n")).not.toContain(TAG);
    expect(readFileSync(changelog, "utf8")).toContain("- feat: our own change");
    expect(repo.started()[0]).toContain("tag=v2026.1123.0910");
  });

  it("leaves a local release alone when its commit changes more than a release does", () => {
    const repo = released();
    repo.release([]);
    writeFileSync(join(repo.dir, "own.txt"), "more\n");
    repo.git("commit", "--quiet", "--amend", "--no-edit", "-a");
    repo.git("tag", "-f", "-a", TAG, "-m", "by hand");
    const head = repo.git("rev-parse", "HEAD");
    const result = repo.release(["--push"], LATER);
    expect(result.code).toBe(1);
    expect(result.err).toContain("its commit changes more than a release does");
    expect(repo.git("rev-parse", `${TAG}^{commit}`)).toBe(head);
  });

  it("pushes only from where the remote's branch is", () => {
    const ahead = released();
    ahead.commit("unpushed.txt", "feat: not merged");
    const result = ahead.release(["--publish"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("this checkout is not where harden is on origin");
    expect(ahead.remoteTags()).toEqual(["v2026.1122.2006"]);
    expect(ahead.started()).toEqual([]);
  });

  it("a dry run writes, pushes and starts nothing", () => {
    const repo = released();
    const head = repo.git("rev-parse", "HEAD");
    expect(repo.release(["--publish", "--dry-run"]).code).toBe(0);
    expect(repo.git("rev-parse", "HEAD")).toBe(head);
    expect(repo.remoteTags()).toEqual(["v2026.1122.2006"]);
    expect(repo.started()).toEqual([]);
  });
});

describe("the changelog entry", () => {
  it("lists every upstream commit, also under a git configured to show signatures", () => {
    const repo = fork();
    const gh = github();
    const base = repo.git("rev-parse", "up");
    repo.upstreamCommit("upstream-2.txt", "fix: upstream two");
    repo.upstreamCommit("upstream-3.txt", "docs: 100% of %s, and a \\n");
    const upstream = repo.upstreamCommit("upstream-4.txt", "feat: upstream four");
    const head = repo.syncBranch();
    const mergeCommit = repo.merge("sync/2026-11-23", 7);
    gh.branch("up", [
      [at(21, "10:00"), upstream],
      [at(19), base, "branch_creation"],
    ]);
    const pr = gh.pull(7, { head, ref: "sync/2026-11-23", merged: at(23, "13:00"), mergeCommit });
    gh.labelEvents(7, [[at(21, "12:00"), "labeled", "sync-approved"]]);
    gh.pushes("sync/2026-11-23", [[at(21, "11:00"), head, "branch_creation"]]);
    gh.closedPulls([pr]);
    repo.git("config", "log.showSignature", "true");
    const result = repo.run("release.sh", ["--upstream-ref", "up", "--dry-run"], {
      RELEASE_NOW: NOW,
      ...gh.env,
      GITHUB_REPOSITORY: REPO,
      HARDEN_BRANCH: "harden",
      UPSTREAM_URL: repo.dir,
      UPSTREAM_BRANCH: "up",
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "### upstream (leonvanzyl/codeden)\n- feat: upstream four\n- docs: 100% of %s, and a \\n\n- fix: upstream two\n",
    );
  });
});
