import type { Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeEntries, changeKey } from "../src/harden/verification/change-key";
import { createVerificationEnv, type VerificationEnv } from "./support/verification-env";

/**
 * Verification phase 2b, preflight (`docs/codeharden-verification-design.md` §3.1, "Preflight"):
 * the `changeKey` read from the runner's patch headers, and stage 0 before the pull request
 * exists, over real SQLite and scripted ports.
 */

const BASE = "c".repeat(40);
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);

const modified = (blob = NEW, path = "src/a.ts") =>
  [
    `diff --git a/${path} b/${path}`,
    `index ${OLD}..${blob} 100644`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    "-x",
    "+y",
    "",
  ].join("\n");
const modeOnly = ["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755", ""].join(
  "\n",
);
const pureRename = [
  "diff --git a/src/a.ts b/src/b.ts",
  "similarity index 100%",
  "rename from src/a.ts",
  "rename to src/b.ts",
  "",
].join("\n");
const deleted = [
  "diff --git a/old.ts b/old.ts",
  "deleted file mode 100644",
  `index ${OLD}..${"0".repeat(40)}`,
  "--- a/old.ts",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-x",
  "",
].join("\n");

const key = (patch: string, baseSha = BASE, hasTestResults = false) =>
  changeKey({ entries: changeEntries(patch), baseSha, hasTestResults });

describe("changeKey", () => {
  it("reads every entry's identity from the patch headers, with git's own blob ids", () => {
    expect(changeEntries(modified() + modeOnly + pureRename + deleted)).toEqual([
      {
        status: "deleted",
        oldPath: "old.ts",
        newPath: null,
        oldMode: "100644",
        newMode: null,
        blob: "deleted",
        header: "a/old.ts b/old.ts",
      },
      {
        status: "modified",
        oldPath: "run.sh",
        newPath: "run.sh",
        oldMode: "100644",
        newMode: "100755",
        blob: "unchanged",
        header: "a/run.sh b/run.sh",
      },
      {
        status: "modified",
        oldPath: "src/a.ts",
        newPath: "src/a.ts",
        oldMode: "100644",
        newMode: "100644",
        blob: NEW,
        header: "a/src/a.ts b/src/a.ts",
      },
      {
        status: "renamed",
        oldPath: "src/a.ts",
        newPath: "src/b.ts",
        oldMode: null,
        newMode: null,
        blob: "unchanged",
        header: "a/src/a.ts b/src/b.ts",
      },
    ]);
  });

  it("never matches a diff made under diff.noprefix with one made with prefixes", () => {
    const modeChange = (header: string) =>
      [`diff --git ${header}`, "old mode 100644", "new mode 100755", ""].join("\n");
    // `x` with prefixes, and `a/x` and `x` under noprefix.
    const keys = [key(modeChange("a/x b/x")), key(modeChange("a/x a/x")), key(modeChange("x x"))];
    expect(new Set(keys).size).toBe(3);
    const edit = (old: string, now: string) =>
      [
        `diff --git ${old} ${now}`,
        `index ${OLD}..${NEW} 100644`,
        `--- ${old}`,
        `+++ ${now}`,
        "",
      ].join("\n");
    expect(key(edit("a/x", "b/x"))).not.toBe(key(edit("a/x", "a/x")));
    expect(key(edit("a/x", "b/x"))).not.toBe(key(edit("x", "x")));
  });

  it("decodes git's quoting in a mode-only change's header, so two such changes never match", () => {
    const quotedModeOnly = (path: string) =>
      [`diff --git "a/${path}" "b/${path}"`, "old mode 100644", "new mode 100755", ""].join("\n");
    expect(changeEntries(quotedModeOnly("my\\tscript.sh"))).toMatchObject([
      { oldPath: "my\tscript.sh", newPath: "my\tscript.sh" },
    ]);
    // An octal-escaped UTF-8 name: "é.sh".
    expect(changeEntries(quotedModeOnly("\\303\\251.sh"))).toMatchObject([
      { oldPath: "é.sh", newPath: "é.sh" },
    ]);
    expect(key(quotedModeOnly("a\\tb.sh"))).not.toBe(key(quotedModeOnly("c\\td.sh")));
    // Characters outside the BMP (git writes them raw with core.quotePath off) decode whole:
    // two different emoji beside a tab are two different paths.
    expect(changeEntries(quotedModeOnly("😀\\t.sh"))).toMatchObject([
      { oldPath: "😀\t.sh", newPath: "😀\t.sh" },
    ]);
    expect(key(quotedModeOnly("😀\\t.sh"))).not.toBe(key(quotedModeOnly("😁\\t.sh")));
    // A quoted rename and a quoted `---`/`+++` pair decode the same way.
    const quotedRename = [
      'diff --git "a/x\\ty" "b/x\\tz"',
      "similarity index 100%",
      'rename from "x\\ty"',
      'rename to "x\\tz"',
      "",
    ].join("\n");
    expect(changeEntries(quotedRename)).toMatchObject([{ oldPath: "x\ty", newPath: "x\tz" }]);
    // A header no rule reads is keyed by itself rather than by no path at all.
    const odd = (h: string) =>
      [`diff --git ${h}`, "old mode 100644", "new mode 100755", ""].join("\n");
    expect(key(odd('"a/x" "b/y" extra'))).not.toBe(key(odd('"a/p" "b/q" extra')));
  });

  it("gives a mode-only change and a pure rename a key of their own, stable on a second read", () => {
    const keys = [key(""), key(modeOnly), key(pureRename)];
    expect(new Set(keys).size).toBe(3);
    expect(key(modeOnly)).toBe(keys[1]);
    expect(key(pureRename)).toBe(keys[2]);
  });

  it("changes with the content, the base and the test-results section", () => {
    expect(key(modified("3".repeat(40)))).not.toBe(key(modified()));
    expect(key(modified(), "d".repeat(40))).not.toBe(key(modified()));
    expect(key(modified(), BASE, true)).not.toBe(key(modified()));
    // The order git lists files in doesn't matter.
    expect(key(modeOnly + pureRename)).toBe(key(pureRename + modeOnly));
  });
});

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
  env.service.setMode("p1", true);
  env.state.diff = {
    diff: modified(),
    files: [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 1, binary: false }],
  };
});
afterEach(() => env.close());

const NO_TESTS = { title: "Add a feature", body: "Does it." };
const WITH_TESTS = { title: "Add a feature", body: "Does it.\n\n## Test results\n\nall pass" };
const preflight = (input: object = NO_TESTS) => env.service.preflight("owner", input);
const recorded = () => env.service.db.preflights({ sessionId: "owner" });

describe("preflight", () => {
  it("opens with one line when stage 0 passes, recorded without a pull request, status or round", async () => {
    expect(await preflight(WITH_TESTS)).toEqual({ line: "preflight: stage 0 passed" });
    expect(recorded()).toMatchObject([
      {
        trigger: "preflight",
        prNumber: null,
        headSha: null,
        state: "passed",
        requestedBy: { kind: "session", sessionId: "owner" },
      },
    ]);
    expect(recorded()[0]?.changeKey).toBe(key(modified(), BASE, true));
    // The diff is to the working tree from the base the call would use.
    expect(env.state.diffs).toEqual(["origin/main"]);
    expect(env.state.posted).toEqual([]);
    // Not a pull request's run: not in `runs`, `checks` or the measures' first runs.
    expect(env.service.db.runs()).toEqual([]);
    expect(env.service.db.checks()).toEqual([]);
    expect(env.service.db.records({ kinds: ["fix.started"] })).toEqual([]);
  });

  it("is recorded as a run: run.started, stage 0's check.finished, run.finished", async () => {
    await preflight();
    const records = env.service.db.records().filter((r) => r.kind !== "mode.changed");
    expect(records.map((r) => r.kind)).toEqual([
      "run.started",
      "check.finished",
      "check.finished",
      "check.finished",
      "run.finished",
    ]);
    const [started, ...rest] = records;
    const finished = rest.at(-1);
    const runId = started?.kind === "run.started" ? started.payload.id : "";
    expect(started?.payload).toMatchObject({
      trigger: "preflight",
      prNumber: null,
      headSha: null,
      state: "running",
      changeKey: key(modified()),
    });
    for (const r of rest.slice(0, -1)) {
      expect(r.payload).toMatchObject({ runId, prNumber: null, headSha: null, stage: 0 });
    }
    expect(rest.slice(0, -1).map((r) => "check" in r.payload && r.payload.check)).toEqual([
      "protected_paths",
      "size",
      "test_results",
    ]);
    expect(finished?.payload).toMatchObject({ id: runId, state: "failed", trigger: "preflight" });
    const checks = env.service.db.preflightChecks(runId);
    expect(checks.find((c) => c.check === "test_results")).toMatchObject({
      state: "fail",
      cause: "missing_test_results",
    });
    // The projection is rebuilt from those records alone.
    const before = env.service.db.projectionRows();
    env.service.db.rebuild();
    expect(env.service.db.projectionRows()).toEqual(before);
  });

  it("refuses the first call with a failure, opens the second for the same change", async () => {
    const first = await preflight();
    expect("answer" in first && first.answer).toMatch(/Nothing was committed, pushed or opened/);
    expect("answer" in first && first.answer).toMatch(/test_results: No test results/);
    expect("answer" in first && first.answer).toMatch(/same change and the same problems opens/);
    const second = await preflight();
    expect(second).toEqual({
      line: expect.stringMatching(/^preflight: opened with stage 0 failures \(test_results\)/),
    });
    expect(recorded().map((p) => p.state)).toEqual(["failed", "failed"]);
    expect(recorded()[0]?.changeKey).toBe(recorded()[1]?.changeKey);
  });

  it("refuses again when a file changed, or the base moved on, with the same failure", async () => {
    await preflight();
    env.state.diff.diff = modified("3".repeat(40));
    expect(await preflight()).toHaveProperty("answer");
    env.state.baseSha = "d".repeat(40);
    expect(await preflight()).toHaveProperty("answer");
    expect(new Set(recorded().map((p) => p.changeKey)).size).toBe(3);
  });

  it("reads the title the call sends for protected topics", async () => {
    env.state.topics = ["payments"];
    const answer = await preflight({ ...WITH_TESTS, title: "Rework payments retries" });
    expect("answer" in answer && answer.answer).toMatch(/protected_paths: .*topics: payments/);
    expect(await preflight({ ...WITH_TESTS, title: "Rework retries" })).toEqual({
      line: "preflight: stage 0 passed",
    });
  });

  it("names a protected path as needing a person", async () => {
    env.state.project = {
      ...env.state.project,
      factoryLimits: { ...env.state.project.factoryLimits, protectedPaths: ["src/**"] },
    };
    const answer = await preflight(WITH_TESTS);
    expect("answer" in answer && answer.answer).toMatch(/protected_paths: .*needs a person/);
  });

  it("keys uncommitted changes with commitMessage as the committed tree", async () => {
    await preflight(WITH_TESTS);
    env.state.uncommitted = 2;
    await preflight({ ...WITH_TESTS, commitMessage: "feat: add it" });
    const [committed, uncommitted] = recorded();
    expect(uncommitted?.changeKey).toBe(committed?.changeKey);
    expect(env.state.diffs).toEqual(["origin/main", "origin/main"]);
  });

  it("does nothing for uncommitted changes without commitMessage, an open pull request, a draft, a factory session or the mode off", async () => {
    env.state.uncommitted = 1;
    expect(await preflight()).toEqual({ line: null });
    env.state.uncommitted = 0;
    env.state.openPr = true;
    expect(await preflight()).toEqual({ line: null });
    expect(await preflight({ ...NO_TESTS, body: undefined })).toEqual({ line: null });
    env.state.openPr = false;
    expect(await preflight({ ...NO_TESTS, draft: true })).toEqual({ line: null });
    env.state.sessions.set("owner", { ...env.owner, workKey: "factory:item-1" } as Session);
    expect(await preflight()).toEqual({ line: null });
    env.state.sessions.set("owner", env.owner);
    env.service.setMode("p1", false);
    expect(await preflight()).toEqual({ line: null });
    expect(recorded()).toEqual([]);
    expect(env.state.diffs).toEqual([]);
  });

  it("writes nothing into a new record started while the runner made the diff", async () => {
    let release = () => {};
    env.state.diffHold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = preflight();
    for (let i = 0; i < 50 && env.state.diffs.length === 0; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(env.state.diffs).toHaveLength(1);
    await env.service.startNew();
    release();
    // Opened as usual, and the retired call is neither looked up nor recorded.
    expect(await pending).toEqual({ line: null });
    expect(recorded()).toEqual([]);
    expect(env.service.db.records().filter((r) => r.kind === "run.started")).toEqual([]);
  });

  it("opens on its own error and records the cause", async () => {
    env.state.failRunner = true;
    expect(await preflight()).toEqual({ line: expect.stringMatching(/^preflight: not run/) });
    env.state.failRunner = false;
    env.state.baseSha = null;
    expect(await preflight()).toHaveProperty("line");
    env.state.failOpenPr = true;
    expect(await preflight()).toHaveProperty("line");
    expect(recorded().map((p) => [p.state, p.cause, p.trigger])).toEqual([
      ["error", "provider_unavailable", "preflight"],
      ["error", "github_error", "preflight"],
      ["error", "github_error", "preflight"],
    ]);
  });
});
