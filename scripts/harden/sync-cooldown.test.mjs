// The rule (sync-cooldown.sh) and the status it shows (sync-cooldown-report.sh), in a scratch
// repository against a stub `gh`: no network, and the clock is the test's. The one wait is the
// quarantine: a sync may be merged once it is approved and its upstream commit has been on
// upstream's branch for 48 hours, by GitHub's record of the branch.
import { describe, expect, it } from "vitest";
import {
  at,
  fork,
  github,
  pathWithoutGh,
  REPO,
  script,
  verdict,
} from "./test-support/cooldown.mjs";
import { sh } from "./test-support/scratch.mjs";

const SYNC = "sync/2026-11-23";
const APPROVED = at(23, "14:55");
const UPSTREAM = "example/upstream";
const UPSTREAM_BRANCH = "main";
/** A call about upstream's record of its branch, as the stub sees it. */
const UPSTREAM_RECORD = `repos/${UPSTREAM}/activity`;

/**
 * A fork with an open sync pull request #7, approved on the 23rd at 14:55 and not touched
 * since. Its upstream commit arrived on upstream's branch at `arrived` (by default the 21st,
 * so it is out of quarantine from the 23rd at 12:00, before the approval).
 */
function approvedSync({ branch = "harden", arrived = at(21) } = {}) {
  const repo = fork(branch);
  const gh = github();
  const base = repo.git("rev-parse", "up");
  const upstream = repo.upstreamCommit();
  const head = repo.syncBranch(SYNC);
  gh.pull(7, { head, ref: SYNC, labels: ["sync-approved"], base: branch });
  gh.labelEvents(7, [[APPROVED, "labeled", "sync-approved"]]);
  gh.pushes(SYNC, [[at(23, "14:50"), head, "branch_creation"]]);
  /** Upstream's record: by default `upstream` arrived at `arrived`, after `base`. */
  const record = (rows = [[arrived, upstream]]) =>
    gh.branch(UPSTREAM_BRANCH, [...rows, [at(19), base, "branch_creation"]]);
  record();
  const env = {
    ...gh.env,
    UPSTREAM_REPO: UPSTREAM,
    UPSTREAM_BRANCH,
    FORK_CONFIG_NO_GH: "1",
  };
  const ask = (now, extra = {}) => {
    const result = repo.run(
      "sync-cooldown.sh",
      ["pull-request", "7", "--upstream-ref", "up", "--target-ref", branch, "--branch", branch],
      { ...env, SYNC_COOLDOWN_NOW: now, ...extra },
    );
    return { ...result, ...verdict(result.out) };
  };
  const report = (now, args = ["pull-request", "7"], extra = {}) => {
    const result = repo.run(
      "sync-cooldown-report.sh",
      [...args, "--upstream-ref", "up", "--target-ref", branch],
      { ...env, SYNC_COOLDOWN_NOW: now, HARDEN_BRANCH: branch, ...extra },
    );
    return { ...result, ...verdict(result.out) };
  };
  return { repo, gh, base, upstream, head, ask, report, record, env };
}

describe("the rule's clock", () => {
  const source = `. "${script("sync-cooldown.sh")}"`;
  const epoch = (text) =>
    sh(process.cwd(), "bash", ["-c", `${source}; cd_epoch "$1"`, "bash", text]);

  it("reads GitHub's times exactly, leap days and century years included", () => {
    for (const text of [
      "1970-01-01T00:00:00Z",
      "2000-02-29T23:59:59Z",
      "2024-02-29T12:00:00Z",
      "2026-11-23T14:55:33Z",
      "2026-12-31T23:59:59Z",
      "2027-01-01T00:00:00Z",
      "2100-03-01T00:00:00Z",
    ]) {
      expect(epoch(text).out).toBe(String(Date.parse(text) / 1000));
    }
    expect(epoch("2026-11-23T14:55:33.123Z").out).toBe(
      String(Date.parse("2026-11-23T14:55:33Z") / 1000),
    );
  });

  it("refuses a time it can't read instead of guessing", () => {
    for (const text of ["2026-11-23T14:55:33-05:00", "2026-11-23 14:55:33", "yesterday", ""]) {
      expect(epoch(text).code).toBe(1);
    }
  });

  it("writes a moment back in UTC", () => {
    const time = (seconds, form = "") =>
      sh(process.cwd(), "bash", ["-c", `${source}; cd_time "$1" $2`, "bash", String(seconds), form])
        .out;
    for (const text of ["2026-11-25T14:55:33Z", "2024-02-29T00:00:00Z", "2027-01-01T00:00:59Z"]) {
      const seconds = Date.parse(text) / 1000;
      expect(time(seconds, "iso")).toBe(text);
      expect(time(seconds)).toBe(`${text.slice(0, 10)} ${text.slice(11, 16)} UTC`);
    }
  });
});

describe("the rule, for an open pull request", () => {
  it("holds at once when it is approved and its upstream commit is out of quarantine: no wait after the approval", () => {
    const { ask, upstream, head } = approvedSync();
    // Five minutes after the approval.
    const result = ask(at(23, "15:00"));
    expect(result.code).toBe(0);
    expect(result.state).toBe("satisfied");
    expect(result.status).toBe("success");
    expect(result.short).toBe(
      `Ready: upstream ${upstream.slice(0, 8)} out of quarantine, approved 2026-11-23 14:55 UTC, nothing pushed since.`,
    );
    expect(result.detail).toContain("It waits for the owner's decision in CodeHarden.");
    expect(result.ready).toBe("");
    expect(result.upstream).toBe(upstream);
    expect(result.head).toBe(head);
  });

  it("does not hold while the upstream commit is in quarantine, even with sync-approved, and says until when", () => {
    const { ask, upstream } = approvedSync({ arrived: at(23, "10:00") });
    const result = ask(at(24, "10:00"));
    expect(result.code).toBe(1);
    expect(result.state).toBe("quarantined");
    expect(result.status).toBe("pending");
    expect(result.short).toBe(
      `Upstream ${upstream.slice(0, 8)} in quarantine until 2026-11-25 10:00 UTC (approved 2026-11-23 14:55 UTC). Not a CI check.`,
    );
    expect(result.ready).toBe("2026-11-25T10:00:00Z");
    // One second short of 48 hours on upstream's branch is still short.
    expect(ask("2026-11-25T09:59:59Z").state).toBe("quarantined");
    expect(ask(at(25, "10:00")).state).toBe("satisfied");
  });

  it("goes by when the commit arrived on upstream's branch, also for a commit that came in the middle of a push", () => {
    const { repo, ask, record, upstream } = approvedSync();
    // One push brought the sync's upstream commit and a newer one; only its tip is on record.
    const newer = repo.upstreamCommit("upstream-3.txt", "feat: upstream three");
    record([[at(23, "18:00"), newer]]);
    const result = ask(at(24, "10:00"));
    expect(result.state).toBe("quarantined");
    expect(result.ready).toBe("2026-11-25T18:00:00Z");
    expect(result.upstream).toBe(upstream);
  });

  it("judges every upstream commit a head brings: an upstream side branch merged into the working branch", () => {
    // The working branch already has U2, out of quarantine. Upstream then merged an old side
    // branch, F, an hour before; the sync head is F with the working branch merged into it, so
    // it has two merge bases with upstream, U2 and F, and git names only one of them.
    const repo = fork();
    const gh = github();
    const base = repo.git("rev-parse", "up");
    const u2 = repo.upstreamCommit();
    repo.git("merge", "--quiet", "--no-ff", "up", "-m", "Merge upstream U2");
    repo.git("checkout", "--quiet", "-b", "side", base);
    const f = repo.commit("side.txt", "feat: an old side branch of upstream");
    repo.git("checkout", "--quiet", "up");
    repo.git("merge", "--quiet", "--no-ff", "side", "-m", "Merge the side branch");
    const merged = repo.git("rev-parse", "up");
    repo.git("checkout", "--quiet", "-b", SYNC, f);
    repo.git("merge", "--quiet", "--no-ff", "harden", "-m", "Merge harden into upstream F");
    const head = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "--quiet", "harden");
    expect(repo.git("merge-base", "--all", head, "up").split("\n").sort()).toEqual([f, u2].sort());

    gh.labelEvents(7, [[APPROVED, "labeled", "sync-approved"]]);
    gh.branch(UPSTREAM_BRANCH, [
      [at(24, "09:00"), merged],
      [at(21), u2],
      [at(19), base, "branch_creation"],
    ]);
    const env = { ...gh.env, UPSTREAM_REPO: UPSTREAM, UPSTREAM_BRANCH, FORK_CONFIG_NO_GH: "1" };
    const ask = (ref, now) => {
      gh.pull(7, { head, ref, labels: ["sync-approved"] });
      gh.pushes(ref, [[at(23, "14:50"), head, "branch_creation"]]);
      const result = repo.run(
        "sync-cooldown.sh",
        [
          "pull-request",
          "7",
          "--upstream-ref",
          "up",
          "--target-ref",
          "harden",
          "--branch",
          "harden",
        ],
        { ...env, SYNC_COOLDOWN_NOW: now },
      );
      return { ...result, ...verdict(result.out) };
    };
    const early = ask(SYNC, at(24, "10:00"));
    expect(early.code).toBe(1);
    expect(early.state).toBe("quarantined");
    expect(early.short).toBe(
      `Upstream ${f.slice(0, 8)} in quarantine until 2026-11-26 09:00 UTC (approved 2026-11-23 14:55 UTC). Not a CI check.`,
    );
    // The same head on a branch with another name is a sync too: F is not in the working branch.
    expect(ask("codeden/side", at(24, "10:00")).state).toBe("quarantined");
    // Once F is out of quarantine as well, it holds.
    expect(ask(SYNC, at(26, "09:00")).state).toBe("satisfied");
  });

  it("does not hold when upstream's history was rewritten inside the quarantine", () => {
    const { ask, record, upstream, base } = approvedSync();
    record([
      [at(24, "08:00"), "a".repeat(40)],
      [at(23, "20:00"), "f".repeat(40), "force_push", upstream],
      [at(21), upstream],
    ]);
    void base;
    const result = ask(at(24, "10:00"));
    expect(result.code).toBe(1);
    expect(result.state).toBe("rewritten");
    expect(result.status).toBe("pending");
    expect(result.short).toBe(
      "Upstream's history was rewritten: nothing is out of quarantine before 2026-11-25 20:00 UTC. Not a CI check.",
    );
    expect(result.detail).toContain(`force_push: ${upstream} became ${"f".repeat(40)}`);
    expect(result.detail).toContain("Tell the owner.");
  });

  it("fails when the head branch was pushed after the approval, however long ago that was", () => {
    const { ask, gh, head } = approvedSync();
    gh.pushes(SYNC, [
      [at(24, "09:00"), head, "force_push"],
      [at(23, "14:50"), "a".repeat(40), "branch_creation"],
    ]);
    const result = ask(at(28));
    expect(result.code).toBe(1);
    expect(result.state).toBe("head-moved");
    expect(result.status).toBe("failure");
    expect(result.short).toBe(
      "Pushed 2026-11-24 09:00 UTC, after the approval (2026-11-23 14:55 UTC). Re-apply sync-approved. Not a CI check.",
    );
  });

  it("counts a push in the same second as the approval as after it", () => {
    // GitHub's times are whole seconds, so the order inside one can't be known.
    const { ask, gh, head } = approvedSync();
    gh.pushes(SYNC, [
      [APPROVED, head],
      [at(23, "14:50"), "a".repeat(40), "branch_creation"],
    ]);
    const result = ask(at(28));
    expect(result.code).toBe(1);
    expect(result.state).toBe("head-moved");
    expect(result.short).toBe(
      "Pushed 2026-11-23 14:55 UTC, in the same second as the approval (2026-11-23 14:55 UTC). Re-apply sync-approved. Not a CI check.",
    );
    // One second earlier it is before the approval.
    gh.pushes(SYNC, [["2026-11-23T14:54:59Z", head]]);
    expect(ask(at(28)).state).toBe("satisfied");
  });

  it("holds again once the label is re-applied after a push, from the newest time it was applied", () => {
    const { ask, gh, head } = approvedSync();
    gh.pushes(SYNC, [[at(24, "09:00"), head]]);
    expect(ask(at(24, "09:20")).state).toBe("head-moved");
    gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24, "09:30"), "unlabeled", "sync-approved"],
      [at(24, "09:31"), "labeled", "sync-approved"],
    ]);
    expect(ask(at(24, "09:32")).state).toBe("satisfied");
  });

  it("is not approved without the label, or once it was taken off again", () => {
    const { ask, gh, head } = approvedSync();
    gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24), "unlabeled", "sync-approved"],
    ]);
    gh.pull(7, { head, ref: SYNC, labels: [] });
    const removed = ask(at(28));
    expect(removed.code).toBe(1);
    expect(removed.state).toBe("not-approved");
    expect(removed.short).toBe(
      "Not approved yet: sync-approved is the second review's verdict. Not a CI check.",
    );
    // The timeline alone is not enough for an open pull request: the label must be on it now.
    gh.labelEvents(7, [[APPROVED, "labeled", "sync-approved"]]);
    expect(ask(at(28)).state).toBe("not-approved");
  });

  it("stays pending on hold, and holds once the hold is taken off", () => {
    const { ask, gh, head } = approvedSync();
    gh.pull(7, { head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
    gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24), "labeled", "sync-hold"],
    ]);
    const held = ask(at(28));
    expect(held.code).toBe(1);
    expect(held.state).toBe("held");
    expect(held.status).toBe("pending");
    expect(held.short).toBe("On hold (label sync-hold). Not a CI check.");
    gh.pull(7, { head, ref: SYNC, labels: ["sync-approved"] });
    gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24), "labeled", "sync-hold"],
      [at(27), "unlabeled", "sync-hold"],
    ]);
    expect(ask(at(28)).state).toBe("satisfied");
  });

  it("asks upstream's record only once the labels and pushes allow a merge", () => {
    const { ask, gh, head } = approvedSync();
    gh.pull(7, { head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
    expect(ask(at(24)).state).toBe("held");
    expect(gh.calls().filter((call) => call.includes(`repos/${UPSTREAM}/`))).toEqual([]);
  });

  it("does not look at sync-needs-review: the owner decides on that one, once it is green", () => {
    const { ask, gh, head } = approvedSync({ arrived: at(23, "10:00") });
    gh.pull(7, { head, ref: SYNC, labels: ["sync-approved", "sync-needs-review"] });
    gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24), "labeled", "sync-needs-review"],
    ]);
    expect(ask(at(24, "10:00")).state).toBe("quarantined");
    expect(ask(at(26)).state).toBe("satisfied");
  });

  it("is pending while GitHub's push record is not at the head, and red for a head in another repository", () => {
    const { ask, gh, head } = approvedSync();
    gh.pushes(SYNC, [[at(23, "14:50"), "b".repeat(40)]]);
    const behind = ask(at(28));
    expect(behind.code).toBe(1);
    expect(behind.state).toBe("unsettled");
    expect(behind.status).toBe("pending");
    gh.pushes(SYNC, []);
    expect(ask(at(28)).state).toBe("unsettled");

    gh.pull(7, { head, ref: SYNC, labels: ["sync-approved"], repo: "someone/else" });
    const foreign = ask(at(28));
    expect(foreign.state).toBe("foreign");
    expect(foreign.status).toBe("failure");
  });

  it("leaves a pull request that brings no upstream commits alone, and asks GitHub nothing more", () => {
    const { repo, gh, env } = approvedSync();
    repo.git("checkout", "--quiet", "-b", "feature/x", "harden");
    const head = repo.commit("feature.txt", "feat: ours");
    repo.git("checkout", "--quiet", "harden");
    gh.pull(8, { head, ref: "feature/x" });
    const args = [
      "pull-request",
      "8",
      "--upstream-ref",
      "up",
      "--target-ref",
      "harden",
      "--branch",
      "harden",
    ];
    const result = repo.run("sync-cooldown.sh", args, env);
    expect(result.code).toBe(0);
    expect(verdict(result.out).state).toBe("not-a-sync");
    expect(gh.calls()).toHaveLength(1);
    // Nor one into another branch.
    gh.pull(8, { head, ref: "sync/elsewhere", base: "release-1" });
    expect(verdict(repo.run("sync-cooldown.sh", args, env).out).state).toBe("not-a-sync");
  });

  it("applies to any branch that carries new upstream commits, whatever its name", () => {
    const { repo, gh, env, upstream } = approvedSync();
    repo.git("checkout", "--quiet", "-b", "codeden/bring-upstream", "harden");
    repo.git("merge", "--quiet", "--no-ff", "up", "-m", "Merge upstream");
    const head = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "--quiet", "harden");
    gh.pull(9, { head, ref: "codeden/bring-upstream" });
    gh.pushes("codeden/bring-upstream", [[at(23), head]]);
    const result = repo.run(
      "sync-cooldown.sh",
      ["pull-request", "9", "--upstream-ref", "up", "--target-ref", "harden", "--branch", "harden"],
      { ...env, SYNC_COOLDOWN_NOW: at(28) },
    );
    expect(result.code).toBe(1);
    expect(verdict(result.out)).toMatchObject({ state: "not-approved", upstream });
  });

  it("works in a fork whose working branch has another name", () => {
    const { ask } = approvedSync({ branch: "trunk", arrived: at(23, "10:00") });
    expect(ask(at(24)).state).toBe("quarantined");
    expect(ask(at(26)).state).toBe("satisfied");
  });

  it("keeps every status line within the 140 characters GitHub shows", () => {
    const { ask, gh, head, record, upstream } = approvedSync({ arrived: at(23, "10:00") });
    const lines = [ask(at(24)).short, ask(at(26)).short];
    record([
      [at(24, "08:00"), "a".repeat(40)],
      [at(23, "20:00"), "f".repeat(40), "force_push", upstream],
      [at(21), upstream],
    ]);
    lines.push(ask(at(24, "10:00")).short);
    gh.pull(7, { head, ref: `${SYNC}-${"long-branch-name-".repeat(6)}`, labels: ["sync-hold"] });
    lines.push(ask(at(26)).short);
    for (const line of lines) {
      expect(line.length).toBeGreaterThan(20);
      expect(line.length).toBeLessThanOrEqual(140);
    }
  });
});

describe("the rule, for a merged pull request: the moment of the merge counts", () => {
  /** #7 merged on the 26th at 13:00; asked on the 28th. */
  const mergedSync = (arrived) => {
    const sync = approvedSync({ arrived });
    sync.gh.pull(7, { head: sync.head, ref: SYNC, labels: [], merged: at(26, "13:00") });
    return sync;
  };

  it("holds when the upstream commit had been on upstream's branch for 48 hours by the merge", () => {
    const { ask } = mergedSync(at(24, "13:00"));
    const result = ask(at(28));
    expect(result.code).toBe(0);
    expect(result.state).toBe("satisfied");
  });

  it("does not hold when it was merged earlier than that, however long ago the merge is now", () => {
    const { ask } = mergedSync("2026-11-24T13:00:01Z");
    const result = ask(at(28));
    expect(result.code).toBe(1);
    expect(result.state).toBe("quarantined");
    expect(result.ready).toBe("2026-11-26T13:00:01Z");
  });

  it("ignores what upstream did after the merge, a forced push included", () => {
    const { ask, record, upstream } = mergedSync(at(24));
    record([
      [at(27), "f".repeat(40), "force_push", upstream],
      [at(24), upstream],
    ]);
    expect(ask(at(28)).state).toBe("satisfied");
  });
});

describe("the rule, when GitHub can't be asked", () => {
  it("is not a yes when a call fails", () => {
    for (const pattern of ["pulls/7", "timeline", `GET repos/${REPO}/activity`]) {
      const { ask, gh } = approvedSync();
      gh.fail(pattern);
      const result = ask(at(28));
      expect(result.code).toBe(2);
      expect(result.state).toBe("unknown");
      expect(result.status).toBe("error");
      expect(result.detail).toContain("GitHub did not answer");
    }
  });

  it("is not a yes when upstream's record can't be had, does not reach back 48 hours or does not fit together", () => {
    const unknown = (result) => {
      expect(result.code).toBe(2);
      expect(result.state).toBe("unknown");
      expect(result.short).toBe("The sync rule could not be evaluated; see the run.");
      return result.detail;
    };
    for (const pattern of [UPSTREAM_RECORD, `repos/${UPSTREAM}/git/ref`]) {
      const { ask, gh } = approvedSync();
      gh.fail(pattern);
      expect(unknown(ask(at(24)))).toContain("GitHub did not answer");
    }
    {
      const { ask, gh, upstream } = approvedSync();
      gh.branch(UPSTREAM_BRANCH, [[at(23, "20:00"), upstream]]);
      expect(unknown(ask(at(24)))).toContain("has no update that is 48 hours old or older");
    }
    {
      const { ask, gh, upstream, base } = approvedSync();
      gh.branch(
        UPSTREAM_BRANCH,
        [
          [at(21), upstream],
          [at(19), base],
        ],
        "9".repeat(40),
      );
      expect(unknown(ask(at(24)))).toContain("is not at the branch's tip");
    }
    {
      const { ask, record, upstream } = approvedSync();
      record([
        [at(23, "20:00"), "b".repeat(40), "push", "c".repeat(40)],
        [at(21), upstream],
      ]);
      expect(unknown(ask(at(24)))).toContain("does not fit together");
    }
  });

  it("is not a yes without the fork's upstream", () => {
    const { ask } = approvedSync();
    const result = ask(at(24), { UPSTREAM_REPO: "not a repository" });
    expect(result.code).not.toBe(0);
    expect(result.state).not.toBe("satisfied");
  });

  it("is not a yes without gh, without a repository to ask, or without the head commit", () => {
    const { ask, gh, repo } = approvedSync();
    const missing = ask(at(28), { PATH: pathWithoutGh() });
    expect(missing.code).toBe(2);
    expect(missing.detail).toContain("the GitHub CLI (gh) is not on PATH");

    const nowhere = ask(at(28), { SYNC_COOLDOWN_REPO: "" });
    expect(nowhere.code).toBe(2);
    expect(nowhere.detail).toContain("there is no repository to ask");

    gh.pull(7, { head: "c".repeat(40), ref: SYNC, labels: ["sync-approved"] });
    const gone = ask(at(28));
    expect(gone.code).toBe(2);
    expect(gone.detail).toContain("is not in this clone");
    expect(repo.git("status", "--porcelain")).toBe("");
  });

  it("is not a yes when the head is not the one the caller saw", () => {
    const { repo, env } = approvedSync();
    const result = repo.run(
      "sync-cooldown.sh",
      [
        "pull-request",
        "7",
        "--upstream-ref",
        "up",
        "--target-ref",
        "harden",
        "--branch",
        "harden",
        "--head",
        "d".repeat(40),
      ],
      { ...env, SYNC_COOLDOWN_NOW: at(28) },
    );
    expect(result.code).toBe(2);
    expect(verdict(result.out).detail).toContain("head changed while it was being looked at");
  });
});

describe("the owner's waiver", () => {
  /** A sync whose upstream commit is still in quarantine on the 24th at 10:00. */
  const young = () => approvedSync({ arrived: at(23, "10:00") });

  it("makes the pull request green at once, and says who waived it", () => {
    const { ask, gh, upstream, head } = young();
    const id = gh.waiverRun({ upstream, pullRequest: 7, commit: head, started: at(24, "09:00") });
    const result = ask(at(24, "10:00"));
    expect(result.code).toBe(0);
    expect(result.state).toBe("waived");
    expect(result.status).toBe("success");
    expect(result.short).toBe(
      "Quarantine waived by the owner (approved by example, 2026-11-24 09:00 UTC).",
    );
    expect(result.url).toBe(`https://github.example/runs/${id}`);
  });

  it("stands in for the quarantine only: a hold, a missing approval or a push since the approval stay", () => {
    // On hold.
    const held = young();
    held.gh.waiverRun({
      upstream: held.upstream,
      pullRequest: 7,
      commit: held.head,
      started: at(24, "09:00"),
    });
    held.gh.pull(7, { head: held.head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
    held.gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24), "labeled", "sync-hold"],
    ]);
    expect(held.ask(at(24, "10:00")).state).toBe("held");
    // Never approved, and approved once but the label taken off.
    const never = young();
    never.gh.waiverRun({
      upstream: never.upstream,
      pullRequest: 7,
      commit: never.head,
      started: at(24, "09:00"),
    });
    never.gh.pull(7, { head: never.head, ref: SYNC, labels: [] });
    never.gh.labelEvents(7, []);
    expect(never.ask(at(24, "10:00")).state).toBe("not-approved");
    never.gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24), "unlabeled", "sync-approved"],
    ]);
    expect(never.ask(at(24, "10:00")).state).toBe("not-approved");
    // Pushed after the approval, at the same head the waiver names.
    const pushed = young();
    pushed.gh.waiverRun({
      upstream: pushed.upstream,
      pullRequest: 7,
      commit: pushed.head,
      started: at(24, "09:00"),
    });
    pushed.gh.pushes(SYNC, [[at(24, "09:30"), pushed.head]]);
    const moved = pushed.ask(at(24, "10:00"));
    expect(moved.state).toBe("head-moved");
    expect(moved.code).toBe(1);
  });

  it("covers a quarantine GitHub's record can't tell", () => {
    const { ask, gh, upstream, head } = young();
    gh.fail(UPSTREAM_RECORD);
    expect(ask(at(24, "10:00")).state).toBe("unknown");
    gh.waiverRun({ upstream, pullRequest: 7, commit: head, started: at(24, "09:00") });
    const result = ask(at(24, "10:00"));
    expect(result.code).toBe(0);
    expect(result.state).toBe("waived");
  });

  it("is for one head: after a push the new head is not waived, whatever GitHub's push record says", () => {
    const { ask, gh, repo, upstream, head } = young();
    gh.waiverRun({ upstream, pullRequest: 7, commit: head, started: at(24, "09:00") });
    expect(ask(at(24, "10:00")).state).toBe("waived");
    // Something more is pushed to the sync branch.
    repo.git("checkout", "--quiet", SYNC);
    const moved = repo.commit("resolution.txt", "fix: another resolution");
    repo.git("checkout", "--quiet", "harden");
    gh.pull(7, { head: moved, ref: SYNC, labels: ["sync-approved"] });
    // Even with a push record that still shows the old push only.
    const stale = ask(at(24, "10:00"));
    expect(stale.code).toBe(1);
    expect(stale.state).toBe("unsettled");
    gh.pushes(SYNC, [[at(24, "09:30"), moved]]);
    const result = ask(at(24, "10:00"));
    expect(result.state).toBe("head-moved");
    // Nothing of the waiver for the other head is left in the verdict.
    expect(result.url).toBe("");
  });

  /** The state with one run of the waiver workflow that differs from a waiver as `run` says. */
  const withRun = (run, env) => {
    const { ask, gh, upstream, head } = young();
    gh.waiverRun({
      upstream,
      pullRequest: 7,
      commit: head,
      started: at(24, "09:00"),
      ...run(upstream, head),
    });
    return ask(at(24, "10:00"), env).state;
  };

  it("counts only a run that was approved in the waiver environment, that succeeded, on the working branch", () => {
    expect(withRun(() => ({ approvedBy: null }))).toBe("quarantined");
    expect(withRun(() => ({ approval: "rejected" }))).toBe("quarantined");
    expect(withRun(() => ({ environment: "release" }))).toBe("quarantined");
    expect(withRun(() => ({ conclusion: "failure" }))).toBe("quarantined");
    expect(withRun(() => ({ branch: "somewhere-else" }))).toBe("quarantined");
  });

  it("counts only an approval by the repository's owner, or by a login the repository names", () => {
    expect(withRun(() => ({ approvedBy: "someone-else" }))).toBe("quarantined");
    const named = { SYNC_WAIVER_APPROVERS: "A-Maintainer someone-else" };
    expect(withRun(() => ({ approvedBy: "someone-else" }), named)).toBe("waived");
    expect(withRun(() => ({ approvedBy: "a-maintainer" }), named)).toBe("waived");
    // With the variable set, the list is the whole of it.
    expect(withRun(() => ({ approvedBy: "example" }), named)).toBe("quarantined");
    expect(withRun(() => ({ approvedBy: "Example" }))).toBe("waived");
  });

  it("counts only a run whose title is exactly this upstream commit, pull request and head", () => {
    const not = withRun;
    expect(not(() => ({ upstream: "e".repeat(40) }))).toBe("quarantined");
    expect(not(() => ({ pullRequest: 8 }))).toBe("quarantined");
    expect(not(() => ({ pullRequest: "none" }))).toBe("quarantined");
    expect(not(() => ({ commit: "f".repeat(40) }))).toBe("quarantined");
    // A title that only contains the right words is not the waiver's title.
    expect(
      not((upstream, head) => ({
        title: `Waive sync quarantine: upstream ${upstream}, pull request 7, commit ${head}, commit ${"f".repeat(40)}`,
      })),
    ).toBe("quarantined");
    expect(
      not((upstream, head) => ({
        title: `waive sync quarantine: upstream ${upstream}, pull request 7, commit ${head}`,
      })),
    ).toBe("quarantined");
    // The old workflow's title is not this workflow's.
    expect(
      not((upstream, head) => ({
        title: `Waive sync cooldown: upstream ${upstream}, pull request 7, commit ${head}`,
      })),
    ).toBe("quarantined");
    expect(not(() => ({}))).toBe("waived");
  });

  it("is no waiver when the waiver runs can't be read", () => {
    const { ask, gh, upstream, head } = young();
    gh.waiverRun({ upstream, pullRequest: 7, commit: head, started: at(24, "09:00") });
    gh.fail("approvals");
    expect(ask(at(24, "10:00")).state).toBe("quarantined");
    gh.fail("actions/workflows");
    expect(ask(at(24, "10:00")).state).toBe("quarantined");
  });
});

describe("GitHub's lists, read to the end", () => {
  it("finds the approval behind more than a page of other events", () => {
    const { ask, gh } = approvedSync();
    // A sync of 250 commits: the label events are on the third page of the timeline.
    gh.labelEvents(7, [[APPROVED, "labeled", "sync-approved"]], 250);
    expect(ask(at(24)).state).toBe("satisfied");
  });

  it("finds a merged pull request's last push behind more than a page of later ones", () => {
    const { ask, gh, head } = approvedSync();
    gh.pull(7, { head, ref: SYNC, labels: [], merged: at(26) });
    // The branch name was used again afterwards, 150 times.
    const later = Array.from({ length: 150 }, (_, i) => [
      `2026-11-27T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
      "b".repeat(40),
    ]).reverse();
    gh.pushes(SYNC, [...later, [at(23, "14:50"), head, "branch_creation"]]);
    const result = ask(at(28));
    expect(result.code).toBe(0);
    expect(result.state).toBe("satisfied");
  });

  it("reads upstream's record further back for a busy branch, a period at a time", () => {
    const { ask, record, upstream } = approvedSync();
    const newest = Date.parse(at(24, "09:00"));
    const busy = Array.from({ length: 120 }, (_, i) => [
      new Date(newest - i * 60_000).toISOString().replace(".000Z", "Z"),
      (1000 + i).toString(16).padStart(40, "0"),
    ]);
    // The busy updates join up with each other and with the sync's upstream commit.
    record([
      ...busy.map(([time, after], i) => [time, after, "push", busy[i + 1]?.[1] ?? upstream]),
      [at(21), upstream],
    ]);
    expect(ask(at(24, "10:00")).state).toBe("satisfied");
  });

  it("finds a waiver behind more than a page of other runs, and asks for every page", () => {
    const { ask, gh, upstream, head } = approvedSync({ arrived: at(23, "10:00") });
    gh.waiverRun({ upstream, pullRequest: 7, commit: head, started: at(24, "09:00") });
    for (let i = 0; i < 120; i++) {
      gh.waiverRun({
        upstream: "e".repeat(40),
        pullRequest: 7,
        commit: head,
        started: at(24, "09:30"),
      });
    }
    expect(ask(at(24, "10:00")).state).toBe("waived");
    const calls = gh.calls();
    for (const path of [
      `repos/${REPO}/activity`,
      "/actions/workflows/sync-waiver.yml/runs",
      "/timeline",
    ]) {
      expect(calls.find((call) => call.includes(path))).toContain("--paginate");
    }
  });
});

describe("the status on the pull request", () => {
  it("is called Sync quarantine, is written once, and again only when it changes", () => {
    const { report, gh, head, upstream } = approvedSync({ arrived: at(23, "10:00") });
    const first = report(at(24, "10:00"));
    expect(first.code).toBe(1);
    expect(first.state).toBe("quarantined");
    expect(gh.posted()).toEqual([
      {
        sha: head,
        state: "pending",
        context: "Sync quarantine",
        description: `Upstream ${upstream.slice(0, 8)} in quarantine until 2026-11-25 10:00 UTC (approved 2026-11-23 14:55 UTC). Not a CI check.`,
        target_url: "",
      },
    ]);
    // An hour later it says the same: nothing is written.
    expect(report(at(24, "11:00")).state).toBe("quarantined");
    expect(gh.posted()).toHaveLength(1);
    // It turns green by itself once the upstream commit is out of quarantine.
    const green = report(at(25, "10:43"), ["pull-request", "7"], {
      SYNC_COOLDOWN_RUN_URL: "https://github.example/run/1",
    });
    expect(green.code).toBe(0);
    expect(gh.posted()).toHaveLength(2);
    expect(gh.posted()[1]).toMatchObject({
      state: "success",
      target_url: "https://github.example/run/1",
    });
  });

  it("is green as soon as an approved sync's upstream commit is out of quarantine", () => {
    const { report, gh, upstream } = approvedSync();
    expect(report(at(23, "15:00")).code).toBe(0);
    expect(gh.posted()).toMatchObject([
      {
        state: "success",
        context: "Sync quarantine",
        description: `Ready: upstream ${upstream.slice(0, 8)} out of quarantine, approved 2026-11-23 14:55 UTC, nothing pushed since.`,
      },
    ]);
  });

  it("gives a sync branch no status before it is approved, so the review that approves it sees none", () => {
    const { report, gh, head } = approvedSync();
    gh.pull(7, { head, ref: SYNC, labels: [] });
    gh.labelEvents(7, []);
    const open = report(at(23, "15:00"));
    expect(open.state).toBe("not-approved");
    expect(gh.posted()).toEqual([]);
    // Nor on hold, nor while GitHub's push record is behind.
    gh.pull(7, { head, ref: SYNC, labels: ["sync-hold"] });
    expect(report(at(23, "15:00")).state).toBe("held");
    gh.pull(7, { head, ref: SYNC, labels: [] });
    gh.pushes(SYNC, []);
    expect(report(at(23, "15:00")).state).toBe("unsettled");
    expect(gh.posted()).toEqual([]);
  });

  it("gives a moved head no status either, until it is approved again", () => {
    const { report, gh, head } = approvedSync();
    gh.pushes(SYNC, [[at(24, "09:00"), head]]);
    expect(report(at(24, "10:00")).state).toBe("head-moved");
    expect(gh.posted()).toEqual([]);
    gh.labelEvents(7, [
      [APPROVED, "labeled", "sync-approved"],
      [at(24, "11:00"), "unlabeled", "sync-approved"],
      [at(24, "11:01"), "labeled", "sync-approved"],
    ]);
    expect(report(at(24, "11:05")).state).toBe("satisfied");
    expect(gh.posted()).toHaveLength(1);
    expect(gh.posted()[0].description).toContain("approved 2026-11-24 11:01 UTC");
  });

  it("keeps a head that has the status told the truth", () => {
    const { report, gh, head, upstream } = approvedSync();
    report(at(24, "10:00"));
    // A hold.
    gh.pull(7, { head, ref: SYNC, labels: ["sync-approved", "sync-hold"] });
    report(at(24, "11:00"));
    // The approval taken off.
    gh.pull(7, { head, ref: SYNC, labels: [] });
    report(at(24, "12:00"));
    expect(gh.posted().map((status) => [status.state, status.description])).toEqual([
      [
        "success",
        `Ready: upstream ${upstream.slice(0, 8)} out of quarantine, approved 2026-11-23 14:55 UTC, nothing pushed since.`,
      ],
      ["pending", "On hold (label sync-hold). Not a CI check."],
      [
        "pending",
        "Not approved yet: sync-approved is the second review's verdict. Not a CI check.",
      ],
    ]);
  });

  it("tells any other branch that carries upstream commits at once", () => {
    const { repo, gh, env } = approvedSync();
    repo.git("checkout", "--quiet", "-b", "codeden/bring-upstream", "harden");
    repo.git("merge", "--quiet", "--no-ff", "up", "-m", "Merge upstream");
    const head = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "--quiet", "harden");
    gh.pull(9, { head, ref: "codeden/bring-upstream" });
    gh.pushes("codeden/bring-upstream", [[at(23), head]]);
    const result = repo.run(
      "sync-cooldown-report.sh",
      ["pull-request", "9", "--upstream-ref", "up", "--target-ref", "harden"],
      { ...env, SYNC_COOLDOWN_NOW: at(24) },
    );
    expect(result.code).toBe(1);
    expect(gh.posted()).toMatchObject([
      {
        sha: head,
        state: "pending",
        description:
          "Not approved yet: sync-approved is the second review's verdict. Not a CI check.",
      },
    ]);
  });

  it("links a waived one to the approved run", () => {
    const { report, gh, upstream, head } = approvedSync({ arrived: at(23, "10:00") });
    const id = gh.waiverRun({ upstream, pullRequest: 7, commit: head, started: at(24, "09:00") });
    report(at(24, "10:00"), ["pull-request", "7"], {
      SYNC_COOLDOWN_RUN_URL: "https://github.example/run/1",
    });
    expect(gh.posted()[0]).toMatchObject({
      state: "success",
      description: "Quarantine waived by the owner (approved by example, 2026-11-24 09:00 UTC).",
      target_url: `https://github.example/runs/${id}`,
    });
  });

  it("goes over every open pull request, and writes green on one that brings no upstream commits, so the status can be required", () => {
    const { report, gh, repo, head } = approvedSync({ arrived: at(23, "10:00") });
    repo.git("checkout", "--quiet", "-b", "feature/x", "harden");
    const feature = repo.commit("feature.txt", "feat: ours");
    repo.git("checkout", "--quiet", "harden");
    gh.pull(8, { head: feature, ref: "feature/x" });
    gh.openPulls([{ number: 7 }, { number: 8 }]);
    const result = report(at(24, "10:00"), ["all"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`#7 ${SYNC} @ ${head}: quarantined (pending).`);
    expect(result.out).not.toContain("#8 ");
    expect(gh.posted().map((status) => [status.sha, status.state, status.description])).toEqual([
      [head, "pending", expect.stringContaining("in quarantine until 2026-11-25 10:00 UTC")],
      [feature, "success", "No new upstream commits: the quarantine does not apply."],
    ]);
    // A pull request into another branch is left alone.
    gh.pull(8, { head: feature, ref: "feature/x", base: "release-1" });
    report(at(24, "11:00"), ["pull-request", "8"]);
    expect(gh.posted()).toHaveLength(2);
  });

  it("says so when no pull request brings upstream commits", () => {
    const { report, gh } = approvedSync();
    gh.openPulls([]);
    const result = report(at(24), ["all"]);
    expect(result.code).toBe(0);
    expect(result.out).toBe("No open pull request into harden brings upstream commits.");
    expect(gh.posted()).toEqual([]);
  });

  it("warns about a pull request it can't evaluate or report, does the others, and does not fail the hourly run", () => {
    const { report, gh, head } = approvedSync();
    gh.openPulls([{ number: 6 }, { number: 7 }]);
    const result = report(at(24, "10:00"), ["all"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "::warning::The sync rule for pull request #6 could not be evaluated",
    );
    expect(gh.posted().map((status) => status.sha)).toEqual([head]);

    const second = approvedSync();
    second.gh.openPulls([{ number: 7 }]);
    second.gh.fail("POST repos/[^ ]+/statuses/");
    const unwritten = second.report(at(24, "10:00"), ["all"]);
    expect(unwritten.code).toBe(0);
    expect(unwritten.out).toContain('::warning::A "Sync quarantine" status could not be written');
  });

  it("fails the hourly run when the pull requests can't be listed: then the workflow is broken", () => {
    const { report, gh } = approvedSync();
    gh.fail("pulls\\?state=open");
    const result = report(at(24), ["all"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("the open pull requests couldn't be listed");
  });

  it("keeps the verdict for the merge job when only the status can't be written", () => {
    const { report, gh } = approvedSync();
    gh.fail("POST repos/[^ ]+/statuses/");
    const result = report(at(26));
    expect(result.code).toBe(0);
    expect(result.state).toBe("satisfied");
    expect(result.err).toContain("the status of #7 couldn't be written");
    // And is not a yes when the rule itself can't be asked.
    gh.fail("timeline");
    const unknown = report(at(26));
    expect(unknown.code).toBe(2);
    expect(unknown.state).toBe("unknown");
    gh.fail(UPSTREAM_RECORD);
    const untold = report(at(26));
    expect(untold.code).toBe(2);
    expect(untold.state).toBe("unknown");
  });

  it("asks the repository it runs for about pull requests, and the configured upstream about its branch", () => {
    const { report, gh } = approvedSync();
    report(at(24));
    for (const call of gh.calls()) {
      expect(call.includes(`repos/${REPO}/`) || call.includes(`repos/${UPSTREAM}/`)).toBe(true);
    }
    expect(gh.calls().filter((call) => call.includes(`repos/${UPSTREAM}/`))).toHaveLength(2);
  });
});
