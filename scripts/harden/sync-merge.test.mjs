// The owner's decision on a sync pull request, carried out (sync-merge.sh), in scratch git
// repositories against a stub `gh` that only records a merge: no network, and the clock is the
// test's. Nothing is merged unless every condition holds, and nothing ever with --admin.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { at, fork, github, REPO, verdict } from "./test-support/cooldown.mjs";
import { sh } from "./test-support/scratch.mjs";

const SYNC = "sync/2026-11-23";
const APPROVED = at(23, "14:55");
const WORKFLOW = readFileSync(
  new URL("../../.github/workflows/upstream-sync-merge.yml", import.meta.url),
  "utf8",
);

/**
 * A fork on GitHub (a bare repository as `origin`) with an open sync pull request #7, approved
 * on the 23rd at 14:55, whose upstream commit arrived on upstream's branch on `arrived`.
 * `protectedFile` makes the upstream commit add a file under scripts/harden/.
 */
function syncPullRequest({ arrived = at(21), protectedFile = false } = {}) {
  const repo = fork();
  const gh = github();
  // The working branch has the workflow file the protected paths are read from.
  mkdirSync(join(repo.dir, ".github", "workflows"), { recursive: true });
  writeFileSync(join(repo.dir, ".github", "workflows", "upstream-sync-merge.yml"), WORKFLOW);
  repo.git("add", ".github");
  repo.git("commit", "--quiet", "-m", "ci: the sync workflow");
  const base = repo.git("rev-parse", "up");
  let upstream;
  if (protectedFile) {
    repo.git("checkout", "--quiet", "up");
    mkdirSync(join(repo.dir, "scripts", "harden"), { recursive: true });
    upstream = repo.commit("scripts/harden/theirs.sh", "feat: upstream adds a script");
    repo.git("checkout", "--quiet", "harden");
  } else {
    upstream = repo.upstreamCommit();
  }
  const head = repo.syncBranch(SYNC);
  const remote = mkdtempSync(join(tmpdir(), "codeharden-merge-fork-"));
  sh(remote, "git", ["init", "--quiet", "--bare"]);
  sh(remote, "git", ["config", "uploadpack.allowReachableSHA1InWant", "true"]);
  repo.git("remote", "add", "origin", remote);
  repo.git("push", "--quiet", "origin", "harden", SYNC);
  gh.pull(7, { head, ref: SYNC, labels: ["sync-approved"] });
  gh.labelEvents(7, [[APPROVED, "labeled", "sync-approved"]]);
  gh.pushes(SYNC, [[at(23, "14:50"), head, "branch_creation"]]);
  gh.branch("up", [
    [arrived, upstream],
    [at(19), base, "branch_creation"],
  ]);
  gh.checkRuns(head, [
    ["Build, test and install", "completed", "success"],
    ["CodeQL", "completed", "skipped"],
  ]);
  gh.openPulls([{ number: 7, head: { sha: head, ref: SYNC } }]);
  const tmp = mkdtempSync(join(tmpdir(), "codeharden-merge-tmp-"));
  const env = {
    ...gh.env,
    UPSTREAM_REPO: "example/upstream",
    UPSTREAM_BRANCH: "up",
    UPSTREAM_URL: repo.dir,
    HARDEN_BRANCH: "harden",
    FORK_CONFIG_NO_GH: "1",
    SYNC_COOLDOWN_NOW: at(24, "10:00"),
    TMPDIR: tmp,
  };
  const run = (args, extra = {}) => {
    const result = repo.run("sync-merge.sh", args, { ...env, ...extra });
    return { ...result, ...verdict(result.out) };
  };
  return { repo, gh, head, upstream, run, tmp };
}

describe("the owner's decision on a sync pull request", () => {
  it("says it is ready, and merges it only when asked, with a merge commit at that head and never --admin", () => {
    const { gh, head, run, tmp } = syncPullRequest();
    const check = run(["check", "7", "--head", head]);
    expect(check.err).toBe("");
    expect(check.code).toBe(0);
    expect(check.state).toBe("ready");
    expect(check.short).toContain("is ready for the owner's decision");
    expect(gh.merges()).toEqual([]);
    const merged = run(["merge", "7", "--head", head]);
    expect(merged.code).toBe(0);
    expect(merged.state).toBe("merged");
    expect(gh.merges()).toEqual([`pr merge 7 --repo ${REPO} --merge --match-head-commit ${head}`]);
    expect(gh.merges().join("\n")).not.toContain("--admin");
    // The scratch repository is gone, and nothing of it was taken into this checkout.
    expect(readdirSync(tmp)).toEqual([]);
  });

  /** Merging is refused, and nothing is merged. */
  const refused = (sync, args, code = 1) => {
    const result = sync.run(args ?? ["merge", "7", "--head", sync.head]);
    expect(result.code).toBe(code);
    expect(result.state).not.toBe("merged");
    expect(result.short).toMatch(/^Not merged: /);
    expect(sync.gh.merges()).toEqual([]);
    return result;
  };

  it("refuses a head other than the one the owner said yes to: a push after the yes voids it", () => {
    const sync = syncPullRequest();
    const result = refused(sync, ["merge", "7", "--head", "a".repeat(40)]);
    expect(result.short).toContain("something was pushed");
  });

  it("refuses when the rule does not hold: on hold, not approved, pushed since the approval", () => {
    const held = syncPullRequest();
    held.gh.pull(7, { head: held.head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
    expect(refused(held).short).toContain("the sync rule does not hold (held)");

    const unapproved = syncPullRequest();
    unapproved.gh.pull(7, { head: unapproved.head, ref: SYNC, labels: [] });
    expect(refused(unapproved).short).toContain("(not-approved)");

    const pushed = syncPullRequest();
    pushed.gh.pushes(SYNC, [[at(24, "09:00"), pushed.head]]);
    expect(refused(pushed).short).toContain("(head-moved)");
  });

  it("refuses while an upstream commit is in quarantine, and says can't tell when GitHub can't say", () => {
    const young = syncPullRequest({ arrived: at(23, "10:00") });
    expect(refused(young).short).toContain("(quarantined)");

    const blind = syncPullRequest();
    blind.gh.fail("repos/example/upstream/activity");
    const result = refused(blind, undefined, 2);
    expect(result.state).toBe("unknown");
  });

  it("refuses a sync that changes a protected path: that one is the owner's to merge themself", () => {
    const sync = syncPullRequest({ protectedFile: true });
    const result = refused(sync);
    expect(result.short).toContain("changes protected paths: scripts/harden/theirs.sh");
  });

  it("refuses when a check failed or none ran, or GitHub doesn't report it mergeable", () => {
    const failing = syncPullRequest();
    failing.gh.checkRuns(failing.head, [["Build, test and install", "completed", "failure"]]);
    expect(refused(failing).short).toContain("not every check has passed");

    const none = syncPullRequest();
    none.gh.checkRuns(none.head, []);
    expect(refused(none).short).toContain("has no checks yet");

    const conflicted = syncPullRequest();
    conflicted.gh.pull(7, {
      head: conflicted.head,
      ref: SYNC,
      labels: ["sync-approved"],
      mergeable: false,
      mergeableState: "dirty",
    });
    expect(refused(conflicted).short).toContain("doesn't report #7 as mergeable");
  });

  it("refuses a pull request that is not a sync", () => {
    const sync = syncPullRequest();
    sync.gh.pull(7, { head: sync.head, ref: "codeden/feature", labels: ["sync-approved"] });
    expect(refused(sync).short).toContain("is not a sync pull request");
  });

  it("says so when GitHub refuses the merge itself", () => {
    const sync = syncPullRequest();
    sync.gh.fail("MERGE");
    const result = sync.run(["merge", "7", "--head", sync.head]);
    expect(result.code).toBe(1);
    expect(result.short).toBe("Not merged: GitHub refused the merge of #7.");
  });

  it("refuses a malformed request before it asks anything", () => {
    const sync = syncPullRequest();
    for (const args of [
      ["merge", "7"],
      ["merge", "7", "--head", sync.head.slice(0, 8)],
      ["merge", "x", "--head", sync.head],
    ]) {
      expect(sync.run(args).code).toBe(2);
    }
    expect(sync.gh.calls()).toEqual([]);
  });

  it("checks every open sync pull request for the daily workflow, and merges none", () => {
    const sync = syncPullRequest();
    const result = sync.run(["check-all"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("::notice::#7 at");
    expect(result.out).toContain(
      "Nothing is merged by this workflow: the owner decides in CodeHarden.",
    );
    expect(sync.gh.merges()).toEqual([]);
  });
});
