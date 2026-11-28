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
function syncPullRequest({ arrived = at(21), protectedFile = false, onTop = false } = {}) {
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
  let head = repo.syncBranch(SYNC);
  if (onTop) {
    // A commit of the fork's on top of the merge: not one plain merge any more.
    repo.git("checkout", "--quiet", SYNC);
    head = repo.commit(
      "fork-switch.txt",
      "fix(harden): switch an upstream feature off in the fork",
    );
    repo.git("checkout", "--quiet", "harden");
  }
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

  it("refuses on hold or not approved, read from the labels first, and when pushed since the approval", () => {
    const held = syncPullRequest();
    held.gh.pull(7, { head: held.head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
    expect(refused(held).short).toContain("has the label sync-hold");

    const unapproved = syncPullRequest();
    unapproved.gh.pull(7, { head: unapproved.head, ref: SYNC, labels: [] });
    expect(refused(unapproved).short).toContain("does not have the label sync-approved");

    // The label is on the pull request, but its timeline has no record of it being applied:
    // the rule, which goes by the timeline, refuses it.
    const unrecorded = syncPullRequest();
    unrecorded.gh.labelEvents(7, []);
    expect(refused(unrecorded).short).toContain("the sync rule does not hold (not-approved)");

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

  it("can't tell, and merges nothing, when the tip it fetched is not the tip GitHub reports", () => {
    const sync = syncPullRequest();
    // GitHub's record says upstream's branch is somewhere else than what was fetched.
    sync.gh.branch("up", [[at(21), "9".repeat(40)]]);
    for (const mode of ["check", "merge"]) {
      const result = sync.run([mode, "7", "--head", sync.head]);
      expect(result.code).toBe(2);
      expect(result.state).toBe("unknown");
      expect(result.short).toBe("Nothing was merged: the pull request could not be looked at.");
      expect(result.detail).toContain(`but GitHub reports its tip at ${"9".repeat(40)}`);
    }
    expect(sync.gh.merges()).toEqual([]);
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

  describe("a waiver of the quarantine", () => {
    /** A sync still in quarantine, with the owner's waiver for its upstream commit at its head. */
    const waivedSync = () => {
      const sync = syncPullRequest({ arrived: at(23, "10:00") });
      sync.gh.waiverRun({
        upstream: sync.upstream,
        pullRequest: 7,
        commit: sync.head,
        started: at(24, "09:00"),
      });
      return sync;
    };

    it("merges a waived sync that meets everything else", () => {
      const sync = waivedSync();
      const result = sync.run(["merge", "7", "--head", sync.head]);
      expect(result.code).toBe(0);
      expect(result.state).toBe("merged");
      expect(sync.gh.merges()).toHaveLength(1);
    });

    it("never merges a waived sync on hold, never approved, or whose approval was taken off", () => {
      const held = waivedSync();
      held.gh.pull(7, { head: held.head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
      expect(refused(held).short).toContain("has the label sync-hold");

      const never = waivedSync();
      never.gh.pull(7, { head: never.head, ref: SYNC, labels: [] });
      never.gh.labelEvents(7, []);
      expect(refused(never).short).toContain("does not have the label sync-approved");

      const removed = waivedSync();
      removed.gh.pull(7, { head: removed.head, ref: SYNC, labels: [] });
      removed.gh.labelEvents(7, [
        [APPROVED, "labeled", "sync-approved"],
        [at(24), "unlabeled", "sync-approved"],
      ]);
      expect(refused(removed).short).toContain("does not have the label sync-approved");
    });

    it("never merges a waived sync pushed to since its approval, however the labels read", () => {
      const pushed = waivedSync();
      pushed.gh.pushes(SYNC, [[at(24, "09:30"), pushed.head]]);
      expect(refused(pushed).short).toContain("(head-moved)");
    });
  });

  describe("a sync the owner reviewed although it is not one plain merge, or changes protected paths", () => {
    /** Like PR #61: a fork commit on top of the merge, and a change under scripts/harden/. */
    const reviewed = (options = {}) =>
      syncPullRequest({ onTop: true, protectedFile: true, ...options });
    const merge = (sync, sha = sync.head) =>
      sync.run(["merge", "7", "--head", sync.head, "--owner-reviewed", sha]);

    it("is refused without the owner's review of its head", () => {
      const sync = reviewed();
      const result = refused(sync);
      expect(result.short).toContain(
        "is neither upstream code nor one merge of upstream with harden",
      );
      expect(result.detail).toContain(`--owner-reviewed ${sync.head}`);
    });

    it("is refused when the review names another commit", () => {
      const sync = reviewed();
      const result = merge(sync, "b".repeat(40));
      expect(result.code).toBe(1);
      expect(result.short).toContain(
        `--owner-reviewed names bbbbbbbb, not the head ${sync.head.slice(0, 8)}`,
      );
      expect(sync.gh.merges()).toEqual([]);
    });

    it("is merged with it, and says what was lifted and why", () => {
      const sync = reviewed();
      const result = merge(sync);
      expect(result.err).not.toContain("fatal");
      expect(result.code).toBe(0);
      expect(result.state).toBe("merged");
      expect(result.lifted).toBe(
        "the head is not one plain merge of upstream with harden; it changes protected paths: scripts/harden/theirs.sh",
      );
      expect(result.detail).toContain("Lifted on the review of this head by the owner");
      expect(sync.gh.merges()).toEqual([
        `pr merge 7 --repo ${REPO} --merge --match-head-commit ${sync.head}`,
      ]);
    });

    it("keeps every other condition: hold, approval, push since approval, quarantine, checks", () => {
      const refusedWith = (sync, text, code = 1) => {
        const result = merge(sync);
        expect(result.code).toBe(code);
        expect(result.state).not.toBe("merged");
        expect(result.short).toContain(text);
        expect(sync.gh.merges()).toEqual([]);
      };
      const held = reviewed();
      held.gh.pull(7, { head: held.head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
      refusedWith(held, "has the label sync-hold");

      const unapproved = reviewed();
      unapproved.gh.pull(7, { head: unapproved.head, ref: SYNC, labels: ["sync-needs-review"] });
      refusedWith(unapproved, "does not have the label sync-approved");

      const pushed = reviewed();
      pushed.gh.pushes(SYNC, [[at(24, "09:00"), pushed.head]]);
      refusedWith(pushed, "(head-moved)");

      const young = reviewed({ arrived: at(23, "10:00") });
      refusedWith(young, "(quarantined)");

      const failing = reviewed();
      failing.gh.checkRuns(failing.head, [["CodeQL", "completed", "failure"]]);
      refusedWith(failing, "not every check has passed");
    });
  });

  describe("checks still running on the head, as right after the label is added", () => {
    /** A sync whose "Sync quarantine" job, started by the label, is still running. */
    const running = () => {
      const sync = syncPullRequest();
      sync.gh.checkRuns(sync.head, [
        ["Build, test and install", "completed", "success"],
        ["Evaluate", "in_progress", null],
      ]);
      return sync;
    };
    const finished = (sync, conclusion = "success") =>
      sync.gh.checkRuns(sync.head, [
        ["Build, test and install", "completed", "success"],
        ["Evaluate", "completed", conclusion],
      ]);

    it("waits for them, and merges once they passed", () => {
      const sync = running();
      sync.gh.afterSleep(2, () => finished(sync));
      const result = sync.run(["merge", "7", "--head", sync.head]);
      expect(result.code).toBe(0);
      expect(result.state).toBe("merged");
      expect(sync.gh.sleeps()).toEqual([15, 15]);
      expect(sync.gh.merges()).toEqual([
        `pr merge 7 --repo ${REPO} --merge --match-head-commit ${sync.head}`,
      ]);
    });

    it("refuses, and merges nothing, when one of them then fails", () => {
      const sync = running();
      sync.gh.afterSleep(1, () => finished(sync, "failure"));
      const result = refused(sync);
      expect(result.short).toContain("not every check has passed: completed failure Evaluate;");
      expect(sync.gh.sleeps()).toEqual([15]);
    });

    it("answers not-ready, naming them, when they are still running at the limit", () => {
      const sync = running();
      const result = refused(sync);
      expect(result.state).toBe("not-ready");
      expect(result.short).toContain("checks are still running: Evaluate;");
      expect(result.detail).toContain("Still so after waiting 5 minutes");
      // Five minutes of pauses, and none of them real.
      expect(sync.gh.sleeps().reduce((a, b) => a + b, 0)).toBe(300);
    });

    it("refuses when the head moves during the wait", () => {
      const sync = running();
      sync.gh.afterSleep(1, () => {
        sync.gh.pull(7, { head: "c".repeat(40), ref: SYNC, labels: ["sync-approved"] });
        finished(sync);
      });
      const result = refused(sync);
      expect(result.short).toContain("something was pushed");
    });

    it("refuses when sync-hold is added during the wait, read again after it", () => {
      const sync = running();
      sync.gh.afterSleep(1, () => {
        sync.gh.pull(7, { head: sync.head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
        finished(sync);
      });
      const result = refused(sync);
      expect(result.short).toContain("has the label sync-hold");
    });

    it("refuses a check that failed from the start at once, without waiting", () => {
      const sync = running();
      sync.gh.checkRuns(sync.head, [
        ["Build, test and install", "completed", "failure"],
        ["Evaluate", "in_progress", null],
      ]);
      const result = refused(sync);
      expect(result.short).toContain(
        "not every check has passed: completed failure Build, test and install;",
      );
      expect(sync.gh.sleeps()).toEqual([]);
    });

    it("waits for GitHub to work out mergeability, within the same wait", () => {
      const sync = syncPullRequest();
      sync.gh.pull(7, {
        head: sync.head,
        ref: SYNC,
        labels: ["sync-approved"],
        mergeable: null,
        mergeableState: "unknown",
      });
      sync.gh.afterSleep(1, () =>
        sync.gh.pull(7, { head: sync.head, ref: SYNC, labels: ["sync-approved"] }),
      );
      const result = sync.run(["check", "7", "--head", sync.head]);
      expect(result.code).toBe(0);
      expect(result.state).toBe("ready");
      expect(sync.gh.sleeps()).toEqual([15]);
    });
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
