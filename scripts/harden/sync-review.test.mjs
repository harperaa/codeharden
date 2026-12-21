// The mechanical steps of the sync reviews (sync-review.sh), in scratch git repositories
// against a stub `gh`: no network, and the clock is the test's. It fetches nothing, merges
// nothing, and writes nothing but the labels a review may set.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { at, fork, github, script, verdict } from "./test-support/cooldown.mjs";

const SYNC = "sync/2026-11-23";
const WORKFLOW = readFileSync(
  new URL("../../.github/workflows/upstream-sync-merge.yml", import.meta.url),
  "utf8",
);
// CI as .github/workflows/ci.yml runs it: the tests in three shards (check runs 101 to 103).
const SHARDS = ["Test (1/3)", "Test (2/3)", "Test (3/3)"];
const SHARD_IDS = [101, 102, 103];
const shardRuns = (conclusions) =>
  SHARDS.map((name, i) => {
    const conclusion = Array.isArray(conclusions) ? conclusions[i] : conclusions;
    return [name, conclusion === null ? "in_progress" : "completed", conclusion, SHARD_IDS[i]];
  });
const PASSED = [
  ["Typecheck and lint", "completed", "success", 100],
  ...shardRuns("success"),
  ["Build and install", "completed", "success", 104],
  ["CodeQL", "completed", "skipped", 105],
];
const TEST_STEPS = [
  ["Set up job", "completed", "success"],
  ["Run pnpm test", "completed", "success"],
];

/**
 * A fork with an open sync pull request #7: its head is the merge of the working branch into
 * upstream's commit, which arrived on upstream's branch on the 21st (out of quarantine on the
 * 24th). The first review proposed approval after the last push, and CI passed with the tests
 * run. Options change one thing each.
 */
function syncPullRequest({
  labels = [["sync-first-pass", at(23, "15:00")]],
  shape = "merge",
} = {}) {
  const repo = fork();
  const gh = github();
  mkdirSync(join(repo.dir, ".github", "workflows"), { recursive: true });
  writeFileSync(join(repo.dir, ".github", "workflows", "upstream-sync-merge.yml"), WORKFLOW);
  repo.git("add", ".github");
  repo.git("commit", "--quiet", "-m", "ci: the sync workflow");
  const base = repo.git("rev-parse", "up");
  const upstream = repo.upstreamCommit();
  const working = repo.git("rev-parse", "harden");
  let head = upstream;
  if (shape === "merge" || shape === "foreign-parent") head = repo.syncBranch(SYNC);
  else repo.git("branch", SYNC, upstream);
  let parents = shape === "upstream" ? [base] : [upstream, working];
  if (shape === "foreign-parent") {
    // A second parent that is not on the working branch.
    repo.git("checkout", "--quiet", "-b", "side", "harden");
    parents = [upstream, repo.commit("side.txt", "feat: not on the working branch")];
    repo.git("checkout", "--quiet", "harden");
  }
  gh.commit(head, parents);
  gh.labels("sync-approved", "sync-needs-review", "sync-hold");
  gh.pull(7, { head, ref: SYNC, labels: labels.map(([name]) => name) });
  gh.files(7, [["apps/server/src/feature.ts"], ["upstream-2.txt"]]);
  gh.labelEvents(
    7,
    labels.map(([name, when]) => [when, "labeled", name]),
  );
  gh.pushes(SYNC, [[at(23, "14:50"), head, "branch_creation"]]);
  gh.branch("up", [
    [at(21), upstream],
    [at(19), base, "branch_creation"],
  ]);
  gh.checkRuns(head, PASSED);
  for (const id of SHARD_IDS) gh.job(id, TEST_STEPS);
  gh.openPulls([{ number: 7, head: { sha: head, ref: SYNC }, labels: [] }]);
  const env = {
    ...gh.env,
    UPSTREAM_REPO: "example/upstream",
    UPSTREAM_BRANCH: "up",
    HARDEN_BRANCH: "harden",
    FORK_CONFIG_NO_GH: "1",
    SYNC_COOLDOWN_NOW: at(24, "10:00"),
  };
  const run = (args) => {
    const result = repo.run("sync-review.sh", [...args, "--target-ref", "harden"], env);
    return { ...result, ...verdict(result.out), lines: result.out.split("\n") };
  };
  /** Every line of a key, e.g. all `blocking:` lines. */
  const all = (result, key) =>
    result.lines.filter((l) => l.startsWith(`${key}: `)).map((l) => l.slice(key.length + 2));
  return { repo, gh, head, upstream, working, run, all };
}

/** What this clone holds: every ref and the object count. Nothing may be added to it. */
const holdings = (repo) => [repo.git("for-each-ref"), repo.git("count-objects", "-v")].join("\n");

describe("pending: which sync pull requests need a review", () => {
  it("finds nothing to do with one call and exits at once", () => {
    const { gh, run } = syncPullRequest();
    gh.openPulls([]);
    const result = run(["pending"]);
    expect(result.code).toBe(0);
    expect(result.state).toBe("nothing");
    expect(result.short).toBe("No open sync pull request into harden.");
    expect(gh.calls()).toHaveLength(1);
  });

  it("says which review each one needs, and why", () => {
    const { gh, head, run, all } = syncPullRequest();
    const pr = (number, ref, labels) => ({
      number,
      head: { sha: head, ref },
      labels: labels.map((name) => ({ name })),
    });
    gh.openPulls([
      pr(1, "sync/a", []),
      pr(2, "sync/b", ["sync-first-pass"]),
      pr(3, "sync/c", ["sync-first-pass", "sync-needs-review"]),
      pr(4, "sync/d", ["sync-first-pass", "sync-approved"]),
      pr(5, "sync/e", ["sync-first-pass", "sync-approved"]),
      pr(6, "feature/x", []),
    ]);
    // #3: the verdict, then a push; #4: a push, then the approval; #5: the approval, then a push.
    gh.labelEvents(3, [[at(23, "12:00"), "labeled", "sync-needs-review"]]);
    gh.pushes("sync/c", [[at(23, "13:00"), head]]);
    gh.labelEvents(4, [[at(23, "16:00"), "labeled", "sync-approved"]]);
    gh.pushes("sync/d", [[at(23, "13:00"), head]]);
    gh.labelEvents(5, [[at(23, "12:00"), "labeled", "sync-approved"]]);
    gh.pushes("sync/e", [[at(23, "12:00"), head]]);
    const result = run(["pending"]);
    expect(result.code).toBe(0);
    expect(result.state).toBe("review");
    expect(all(result, "pr")).toEqual([
      `1 ${head} first no-label`,
      `2 ${head} second no-verdict`,
      `3 ${head} second pushed-since-verdict`,
      `4 ${head} none approved-unchanged`,
      // In the same second counts as after.
      `5 ${head} hold approved-then-pushed`,
    ]);
  });

  it("waits for the first review when that is all there is", () => {
    const { gh, head, run } = syncPullRequest();
    gh.openPulls([{ number: 1, head: { sha: head, ref: "sync/a" }, labels: [] }]);
    const result = run(["pending"]);
    expect(result.state).toBe("waiting");
    expect(gh.calls()).toHaveLength(1);
  });

  it("says it can't tell when GitHub doesn't answer", () => {
    const { gh, run } = syncPullRequest();
    gh.fail("GET .*pulls\\?state=open");
    const result = run(["pending"]);
    expect(result.code).toBe(2);
    expect(result.state).toBe("unknown");
  });
});

describe("facts: GitHub's records about one sync pull request at one head", () => {
  it("reports a merge head with nothing against it, and fetches nothing", () => {
    const sync = syncPullRequest();
    const before = holdings(sync.repo);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.state).toBe("clear");
    expect(result.eligibility).toBe(`eligible ${sync.upstream}`);
    expect(result.shape).toBe("merge");
    expect(result.protected).toBe("none");
    expect(result.workflows).toBe("none");
    expect(sync.all(result, "check")).toEqual([
      "completed success Typecheck and lint",
      "completed success Test (1/3)",
      "completed success Test (2/3)",
      "completed success Test (3/3)",
      "completed success Build and install",
      "completed skipped CodeQL",
    ]);
    expect(result.tests).toBe("passed");
    expect(sync.all(result, "label")).toEqual(["sync-first-pass 2026-11-23T15:00:00Z"]);
    expect(result.pushed).toBe(`2026-11-23T14:50:00Z ${sync.head}`);
    expect(sync.all(result, "pushed-since")).toEqual(["none"]);
    expect(sync.all(result, "blocking")).toEqual([]);
    expect(holdings(sync.repo)).toBe(before);
    expect(sync.gh.calls().join("\n")).not.toMatch(
      /--method (POST|PATCH|PUT|DELETE)|pr merge|pr edit|label create/,
    );
  });

  it("reports the upstream commit itself as a head of the right shape", () => {
    const sync = syncPullRequest({ shape: "upstream" });
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.state).toBe("clear");
    expect(result.eligibility).toBe(`eligible ${sync.upstream}`);
    expect(result.shape).toBe("upstream");
  });

  it("blocks a merge whose second parent is not on the working branch", () => {
    const sync = syncPullRequest({ shape: "foreign-parent" });
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.state).toBe("blocked");
    expect(result.shape).toMatch(/^wrong its second parent [0-9a-f]{8} is not on harden$/);
  });

  it("lists every reason against approval: paths, workflows, checks, tests, labels, pushes", () => {
    const sync = syncPullRequest({
      labels: [
        ["sync-first-pass", at(23, "12:00")],
        ["sync-needs-review", at(23, "15:00")],
      ],
    });
    sync.gh.files(7, [
      ["scripts/harden/theirs.sh"],
      ["VERSION"],
      [".github/workflows/new.yml"],
      ["apps/web/x.ts", "state/upstream-base"],
    ]);
    // A test job skipped by CI (a draft, say): its one check run, the matrix never expanded.
    sync.gh.checkRuns(sync.head, [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression text
      ["Test (${{ matrix.shard }}/${{ strategy.job-total }})", "completed", "skipped", 101],
      ["CodeQL", "completed", "failure", 105],
      ["Lint", "in_progress", null, 106],
    ]);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.code).toBe(0);
    expect(result.state).toBe("blocked");
    expect(result.protected).toBe("scripts/harden/theirs.sh VERSION state/upstream-base");
    expect(result.workflows).toBe(".github/workflows/new.yml");
    expect(result.tests).toBe("skipped");
    expect(sync.all(result, "pushed-since")).toEqual(["sync-first-pass"]);
    expect(sync.all(result, "blocking")).toEqual([
      "it changes protected paths: scripts/harden/theirs.sh VERSION state/upstream-base",
      "it changes workflow files: .github/workflows/new.yml",
      "check failed: completed failure CodeQL",
      "check not finished: in_progress none Lint",
      "the tests did not run and pass on every shard of this head (skipped)",
      "sync-first-pass was added before the last push",
      "sync-needs-review is on",
    ]);
  });

  it("leaves the reviews' own labels out of the blockers for the first review", () => {
    const sync = syncPullRequest({ labels: [] });
    expect(sync.run(["facts", "7", "--head", sync.head]).state).toBe("blocked");
    expect(sync.run(["facts", "7", "--head", sync.head, "--review", "first"]).state).toBe("clear");
  });

  it("counts a test job without the test step, or none at all, as tests not run", () => {
    const sync = syncPullRequest();
    sync.gh.job(102, [["Set up job", "completed", "success"]]);
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("missing");
    sync.gh.checkRuns(sync.head, [["CodeQL", "completed", "success"]]);
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("missing");
    sync.gh.checkRuns(sync.head, []);
    const none = sync.run(["facts", "7", "--head", sync.head]);
    expect(sync.all(none, "blocking")).toContain("the head has no checks");
  });

  it.each([
    ["every shard passed", "success", "passed"],
    [
      "one shard failed and the others were cancelled",
      ["success", "failure", "cancelled"],
      "failed",
    ],
    ["one shard is still running", ["success", null, "success"], "running"],
    ["a failed shard beside a running one", ["failure", null, "success"], "failed"],
    ["every shard was skipped", "skipped", "skipped"],
    ["only some shards ran", ["success", "skipped", "success"], "missing"],
  ])("reads the test shards: %s", (_name, conclusions, tests) => {
    const sync = syncPullRequest();
    sync.gh.checkRuns(sync.head, [
      ...shardRuns(conclusions),
      ["CodeQL", "completed", "skipped", 105],
    ]);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.tests).toBe(tests);
    if (tests === "passed") expect(sync.all(result, "blocking")).toEqual([]);
    else
      expect(sync.all(result, "blocking")).toContain(
        `the tests did not run and pass on every shard of this head (${tests})`,
      );
  });

  // A draft's skipped test job (the matrix never expanded) left beside the shards of the run
  // after the pull request was marked ready, on the same head.
  const TEMPLATE = [
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression text
    "Test (${{ matrix.shard }}/${{ strategy.job-total }})",
    "completed",
    "skipped",
    99,
  ];

  it("sets a draft's skipped template job aside when every shard ran and passed", () => {
    const sync = syncPullRequest();
    sync.gh.checkRuns(sync.head, [TEMPLATE, ...shardRuns("success")]);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.tests).toBe("passed");
    expect(sync.all(result, "blocking")).toEqual([]);
  });

  it.each([
    ["a shard missing", shardRuns("success").slice(0, 2), "missing"],
    ["a shard failed", shardRuns(["success", "failure", "cancelled"]), "failed"],
    ["a shard skipped", shardRuns(["success", "skipped", "success"]), "missing"],
    ["no shard ran", [], "skipped"],
  ])("never counts the template job toward a pass: %s", (_name, shards, tests) => {
    const sync = syncPullRequest();
    sync.gh.checkRuns(sync.head, [TEMPLATE, ...shards]);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.tests).toBe(tests);
    expect(sync.all(result, "blocking")).toContain(
      `the tests did not run and pass on every shard of this head (${tests})`,
    );
  });

  it("passes the tests only when every shard of the matrix ran, each once", () => {
    const sync = syncPullRequest();
    const other = (runs) => [...runs, ["CodeQL", "completed", "skipped", 105]];
    // A shard missing from the head's checks.
    sync.gh.checkRuns(sync.head, other(shardRuns("success").slice(0, 2)));
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("missing");
    // The same shard twice, standing in for the third.
    sync.gh.checkRuns(
      sync.head,
      other([...shardRuns("success").slice(0, 2), ["Test (2/3)", "completed", "success", 103]]),
    );
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("missing");
    // Shards of different totals.
    sync.gh.checkRuns(
      sync.head,
      other([...shardRuns("success").slice(0, 2), ["Test (3/4)", "completed", "success", 103]]),
    );
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("missing");
    // A test job whose name is not a shard's.
    sync.gh.checkRuns(sync.head, other([["Test (all)", "completed", "success", 101]]));
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("missing");
  });

  it("reads each passed shard's test step: skipped or failed there is not a pass", () => {
    const sync = syncPullRequest();
    sync.gh.job(103, [["Run pnpm test", "completed", "skipped"]]);
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("missing");
    sync.gh.job(103, [["Run pnpm test", "completed", "failure"]]);
    expect(sync.run(["facts", "7", "--head", sync.head]).tests).toBe("failed");
  });

  it("says unknown, never a pass, when a shard's steps can't be read", () => {
    const sync = syncPullRequest();
    sync.gh.checkRuns(sync.head, [
      ...shardRuns("success").slice(0, 2),
      ["Test (3/3)", "completed", "success", 109],
    ]);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.tests).toBe("unknown");
    expect(result.code).toBe(2);
  });

  it("refuses a head that moved, and a pull request that is not a sync", () => {
    const sync = syncPullRequest();
    const moved = sync.run(["facts", "7", "--head", "a".repeat(40)]);
    expect(moved.code).toBe(1);
    expect(moved.state).toBe("head-moved");
    sync.gh.pull(7, { head: sync.head, ref: "feature/x" });
    const other = sync.run(["facts", "7", "--head", sync.head]);
    expect(other.code).toBe(1);
    expect(other.state).toBe("not-a-sync");
  });

  it("names the commit to fetch when the newest commit out of quarantine is not in this clone", () => {
    const sync = syncPullRequest();
    const newest = "e".repeat(40);
    sync.gh.branch("up", [
      [at(21), newest],
      [at(19), sync.repo.git("rev-parse", "up~1"), "branch_creation"],
    ]);
    const before = holdings(sync.repo);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.code).toBe(2);
    expect(result.state).toBe("unknown");
    expect(result.eligibility).toBe(`unknown ${newest}`);
    expect(result.shape).toBe("unknown");
    expect(holdings(sync.repo)).toBe(before);
  });

  it("blocks an upstream commit still in quarantine", () => {
    const sync = syncPullRequest();
    sync.gh.branch("up", [
      [at(23), sync.upstream],
      [at(19), sync.repo.git("rev-parse", "up~1"), "branch_creation"],
    ]);
    const result = sync.run(["facts", "7", "--head", sync.head]);
    expect(result.state).toBe("blocked");
    expect(result.eligibility).toBe("not-eligible");
    expect(result.shape).toMatch(/^wrong /);
  });
});

describe("label: the review's verdict, and only an allowed one", () => {
  /** Refused, and no label written. */
  const refused = (sync, args) => {
    const result = sync.run(["label", "7", "--head", sync.head, ...args]);
    expect(result.code).toBe(1);
    expect(result.state).toBe("refused");
    expect(sync.gh.edits()).toEqual([]);
    return result;
  };

  it("approves for the second review when the facts are clear, and keeps the first review's label", () => {
    const sync = syncPullRequest();
    const result = sync.run([
      "label",
      "7",
      "--head",
      sync.head,
      "--review",
      "second",
      "--verdict",
      "approved",
    ]);
    expect(result.code).toBe(0);
    expect(result.state).toBe("labelled");
    expect(sync.gh.edits()).toEqual(["7 add=sync-approved remove="]);
    expect(sync.gh.labelsOf(7)).toEqual(["sync-first-pass", "sync-approved"]);
    // Again: nothing to change.
    const again = sync.run([
      "label",
      "7",
      "--head",
      sync.head,
      "--review",
      "second",
      "--verdict",
      "approved",
    ]);
    expect(again.state).toBe("unchanged");
    expect(sync.gh.edits()).toHaveLength(1);
  });

  it("refuses a head that moved", () => {
    const sync = syncPullRequest();
    const result = sync.run([
      "label",
      "7",
      "--head",
      "a".repeat(40),
      "--review",
      "second",
      "--verdict",
      "hold",
    ]);
    expect(result.code).toBe(1);
    expect(result.short).toContain("something was pushed");
    expect(sync.gh.edits()).toEqual([]);
  });

  it("refuses a verdict that is not the calling review's", () => {
    const sync = syncPullRequest();
    refused(sync, ["--review", "first", "--verdict", "approved"]);
    refused(sync, ["--review", "second", "--verdict", "first-pass"]);
  });

  it("refuses approval while a fact stands against it, and says which", () => {
    const sync = syncPullRequest();
    sync.gh.checkRuns(sync.head, shardRuns(["success", "failure", "cancelled"]));
    const result = refused(sync, ["--review", "second", "--verdict", "approved"]);
    expect(result.short).toContain("check failed: completed failure Test (2/3)");
  });

  it("refuses approval without the first review's proposal, or next to needs-review or hold", () => {
    expect(
      refused(syncPullRequest({ labels: [] }), ["--review", "second", "--verdict", "approved"])
        .short,
    ).toContain("the first review did not propose approval");
    for (const label of ["sync-needs-review", "sync-hold"]) {
      const sync = syncPullRequest({
        labels: [
          ["sync-first-pass", at(23, "15:00")],
          [label, at(23, "15:30")],
        ],
      });
      refused(sync, ["--review", "second", "--verdict", "approved"]);
    }
  });

  it("refuses the first review's proposal after a verdict: labels only go up", () => {
    const sync = syncPullRequest({ labels: [["sync-needs-review", at(23, "15:00")]] });
    refused(sync, ["--review", "first", "--verdict", "first-pass"]);
  });

  it("proposes approval for the first review only when its facts are clear", () => {
    const blocked = syncPullRequest({ labels: [] });
    blocked.gh.checkRuns(blocked.head, shardRuns("failure"));
    const result = refused(blocked, ["--review", "first", "--verdict", "first-pass"]);
    expect(result.short).toMatch(/^Not proposed: .*check failed: completed failure/);
    expect(blocked.gh.labelsCreated()).toEqual([]);
    // The same pull request, clear: labelled (the label is made too: see below).
    const clear = syncPullRequest({ labels: [] });
    const done = clear.run([
      "label",
      "7",
      "--head",
      clear.head,
      "--review",
      "first",
      "--verdict",
      "first-pass",
    ]);
    expect(done.state).toBe("labelled");
  });

  it("refuses when another review adds hold or needs-review after the facts were read", () => {
    for (const label of ["sync-hold", "sync-needs-review"]) {
      const sync = syncPullRequest();
      // Reads of #7: the label's own, the one in `facts`, and the last one before the write.
      sync.gh.pull(7, { head: sync.head, ref: SYNC, labels: ["sync-first-pass", label] }, 3);
      const result = refused(sync, ["--review", "second", "--verdict", "approved"]);
      expect(result.short).toContain("is never put next to");
      expect(sync.gh.labelsOf(7)).toEqual(["sync-first-pass", label]);
    }
  });

  describe("a push between the last read and the write", () => {
    const MOVED = "b".repeat(40);
    // Reads of #7 for first-pass and approved: the label's own, the one in `facts`, the last one
    // before the write, and the one after it.
    const cases = [
      [
        "approved",
        "second",
        { labels: [["sync-first-pass", at(23, "15:00")]] },
        ["sync-first-pass"],
      ],
      ["first-pass", "first", { labels: [] }, []],
    ];
    for (const [verdict, review, setup, before] of cases) {
      it(`takes ${verdict} off again and refuses, naming the new head`, () => {
        const sync = syncPullRequest(setup);
        const label = `sync-${verdict}`;
        sync.gh.pull(7, { head: MOVED, ref: SYNC, labels: [...before, label] }, 4);
        const result = sync.run([
          "label",
          "7",
          "--head",
          sync.head,
          "--review",
          review,
          "--verdict",
          verdict,
        ]);
        expect(result.code).toBe(1);
        expect(result.state).toBe("refused");
        expect(result.short).toContain(`moved to ${MOVED} while the label was written`);
        expect(sync.gh.edits()).toEqual([`7 add=${label} remove=`, `7 add= remove=${label}`]);
        expect(sync.gh.labelsOf(7)).toEqual(before);
      });
    }

    it("says it can't tell, and to take the label off by hand, when taking it off fails", () => {
      const sync = syncPullRequest();
      sync.gh.pull(7, { head: MOVED, ref: SYNC, labels: ["sync-first-pass", "sync-approved"] }, 4);
      sync.gh.fail("EDIT-REMOVE");
      const result = sync.run([
        "label",
        "7",
        "--head",
        sync.head,
        "--review",
        "second",
        "--verdict",
        "approved",
      ]);
      expect(result.code).toBe(2);
      expect(result.state).toBe("unknown");
      expect(result.short).toContain(
        "may be on a head nobody reviewed. Take sync-approved off by hand.",
      );
    });

    // Only the label the call added is taken off again; a label already on stays.
    for (const [verdict, review, setup, before] of cases) {
      it(`takes ${verdict} off again when the pull request can't be read after the write`, () => {
        const sync = syncPullRequest(setup);
        const label = `sync-${verdict}`;
        sync.gh.failRead(7, 4);
        const result = sync.run([
          "label",
          "7",
          "--head",
          sync.head,
          "--review",
          review,
          "--verdict",
          verdict,
        ]);
        expect(result.code).toBe(2);
        expect(result.state).toBe("unknown");
        expect(result.short).toContain(
          `${label} was taken off again. Set it again once the pull request can be read.`,
        );
        expect(sync.gh.edits()).toEqual([`7 add=${label} remove=`, `7 add= remove=${label}`]);
        expect(sync.gh.labelsOf(7)).toEqual(before);
      });
    }

    it("says to take the label off by hand when neither the read nor the removal works", () => {
      const sync = syncPullRequest();
      sync.gh.failRead(7, 4);
      sync.gh.fail("EDIT-REMOVE");
      const result = sync.run([
        "label",
        "7",
        "--head",
        sync.head,
        "--review",
        "second",
        "--verdict",
        "approved",
      ]);
      expect(result.code).toBe(2);
      expect(result.state).toBe("unknown");
      expect(result.short).toContain(
        "may be on a head nobody reviewed. Take sync-approved off by hand.",
      );
    });

    it("keeps hold on when the pull request can't be read after the write", () => {
      const sync = syncPullRequest();
      sync.gh.failRead(7, 2);
      const result = sync.run([
        "label",
        "7",
        "--head",
        sync.head,
        "--review",
        "second",
        "--verdict",
        "hold",
      ]);
      expect(result.code).toBe(2);
      expect(result.state).toBe("unknown");
      expect(result.short).toContain("it stays on");
      expect(sync.gh.edits()).toEqual(["7 add=sync-hold remove="]);
      expect(sync.gh.labelsOf(7)).toEqual(["sync-first-pass", "sync-hold"]);
    });

    it("leaves hold on the new head and says the head moved", () => {
      const sync = syncPullRequest();
      // Reads for hold: the label's own and the one after the write.
      sync.gh.pull(7, { head: MOVED, ref: SYNC, labels: ["sync-first-pass", "sync-hold"] }, 2);
      const result = sync.run([
        "label",
        "7",
        "--head",
        sync.head,
        "--review",
        "second",
        "--verdict",
        "hold",
      ]);
      expect(result.code).toBe(0);
      expect(result.state).toBe("labelled");
      expect(result.short).toBe(`#7 at ${MOVED.slice(0, 8)}: sync-hold.`);
      expect(result.moved).toContain(`from ${sync.head} to ${MOVED}`);
      expect(sync.gh.edits()).toEqual(["7 add=sync-hold remove="]);
      expect(sync.gh.labelsOf(7)).toEqual(["sync-first-pass", "sync-hold"]);
    });
  });

  it("refuses the first review's proposal when a verdict arrives after the facts were read", () => {
    const sync = syncPullRequest({ labels: [] });
    sync.gh.pull(7, { head: sync.head, ref: SYNC, labels: ["sync-hold"] }, 3);
    const result = refused(sync, ["--review", "first", "--verdict", "first-pass"]);
    expect(result.short).toContain("already has a verdict");
  });

  it("takes sync-approved off for hold or needs-review, and never takes off needs-review or hold", () => {
    const sync = syncPullRequest({
      labels: [
        ["sync-first-pass", at(23, "15:00")],
        ["sync-approved", at(23, "16:00")],
      ],
    });
    sync.run([
      "label",
      "7",
      "--head",
      sync.head,
      "--review",
      "second",
      "--verdict",
      "needs-review",
    ]);
    expect(sync.gh.labelsOf(7)).toEqual(["sync-first-pass", "sync-needs-review"]);
    sync.run(["label", "7", "--head", sync.head, "--review", "second", "--verdict", "hold"]);
    expect(sync.gh.labelsOf(7)).toEqual(["sync-first-pass", "sync-needs-review", "sync-hold"]);
    expect(sync.gh.edits()).toEqual([
      "7 add=sync-needs-review remove=sync-approved",
      "7 add=sync-hold remove=",
    ]);
  });

  it("makes the first review's label when the repository lacks it", () => {
    const sync = syncPullRequest({ labels: [] });
    const result = sync.run([
      "label",
      "7",
      "--head",
      sync.head,
      "--review",
      "first",
      "--verdict",
      "first-pass",
    ]);
    expect(result.state).toBe("labelled");
    expect(sync.gh.labelsCreated()).toEqual(["sync-first-pass"]);
    expect(sync.gh.labelsOf(7)).toEqual(["sync-first-pass"]);
  });

  it("says it can't tell when the label could not be written", () => {
    const sync = syncPullRequest();
    sync.gh.fail("EDIT");
    const result = sync.run([
      "label",
      "7",
      "--head",
      sync.head,
      "--review",
      "second",
      "--verdict",
      "hold",
    ]);
    expect(result.code).toBe(2);
    expect(result.state).toBe("unknown");
  });
});

describe("what the script may do", () => {
  const code = readFileSync(script("sync-review.sh"), "utf8")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

  it("reads GitHub only, writes nothing but labels, fetches nothing and never merges", () => {
    // Every direct `gh` call: the label edit and the label creation.
    const direct = [...code.matchAll(/(?:^|[\s;(])gh (\w+ \w+)/g)].map((m) => m[1]);
    expect(new Set(direct)).toEqual(new Set(["pr edit", "label create"]));
    // Every API call is a GET.
    expect(code).not.toMatch(/--method|-X |--input/);
    expect(code).not.toMatch(/git (fetch|push|pull|merge |checkout|reset)/);
    expect(code).not.toMatch(/pr merge|--admin/);
  });
});
