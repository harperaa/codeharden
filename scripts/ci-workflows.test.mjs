import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * `curl` piped into another command, e.g. `curl -sf URL | grep -q x`: quoted strings are skipped,
 * and `||`, `&&` and `;` end the curl command first. A reader that stops early (`grep -q` after
 * its match, `head`) closes the pipe while curl may still be writing, so curl exits 23 and the
 * step fails under `-eo pipefail` although the check passed (#539). Write the response to a file
 * and read the file.
 */
const CURL_PIPED = /\bcurl\b(?:"[^"]*"|'[^']*'|[^"'|;&\n]|&(?!&))*\|(?!\|)/;

/** The lines of a workflow (continuations joined, comments dropped) where curl is piped. */
function curlPipes(text) {
  return text
    .replace(/\\\r?\n\s*/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#") && CURL_PIPED.test(line));
}

const WORKFLOWS = fileURLToPath(new URL("../.github/workflows/", import.meta.url));

describe("CI workflows", () => {
  it.each([
    'curl -sf -H "cookie: a=$T" http://127.0.0.1:4791/ | grep -q "<title>CodeDen"',
    'curl -sf "http://x/?a=1&b=2" | head -n1',
    "X=$(curl -s http://x | jq .ok)",
    "curl -s http://x 2>&1 | tee out.txt",
    "curl -s http://x \\\n  -H 'a: b' | grep -q ok",
  ])("finds curl piped into a reader: %s", (line) => {
    expect(curlPipes(line)).toHaveLength(1);
  });

  it.each([
    "curl -sf http://127.0.0.1:4791/ > index.html",
    "curl -sf http://127.0.0.1:4791/api/health > health.json && break",
    "curl -sf http://x || true",
    'curl -sf "http://x/?a=1&b=2" > a.json; grep -q ok a.json | cat',
    "grep -q ok doctor.txt | head -n1",
    "# curl -sf http://x | grep -q ok",
  ])("leaves other commands alone: %s", (line) => {
    expect(curlPipes(line)).toEqual([]);
  });

  it("never pipe curl's output into another command", () => {
    const found = readdirSync(WORKFLOWS)
      .filter((name) => /\.ya?ml$/.test(name))
      .flatMap((name) =>
        curlPipes(readFileSync(join(WORKFLOWS, name), "utf8")).map((line) => `${name}: ${line}`),
      );
    expect(found, "write the response to a file and grep the file").toEqual([]);
  });
});

const CI = readFileSync(join(WORKFLOWS, "ci.yml"), "utf8");
/** The text of a `${{ ... }}` expression that follows `key` in ci.yml. */
function expression(key) {
  const found = new RegExp(`^ *${key}: \\$\\{\\{ (.+) \\}\\}$`, "m").exec(CI);
  if (!found) throw new Error(`ci.yml has no "${key}: \${{ ... }}"`);
  return found[1];
}
/** The text of one job of ci.yml, up to the next job. */
function job(id) {
  const found = new RegExp(`\\n {2}${id}:\\n([\\s\\S]*?)(?=\\n {2}[a-z]+:\\n|$)`).exec(CI);
  if (!found) throw new Error(`ci.yml has no job "${id}"`);
  return found[1];
}
const TEST_JOB = job("test");
/** The test shards' job: its `if`. */
const TESTS_IF = /^ {4}if: \$\{\{ (.+) \}\}$/m.exec(TEST_JOB)?.[1] ?? "";
const CODE_CHANGED = "needs.changes.outputs.code == 'true'";

/**
 * A workflow expression made of `==`, `&&`, `||`, `!` and quoted strings reads the same in
 * JavaScript, so it is evaluated as written against a `github`, `vars` and `needs` context.
 */
function evaluate(text, { github, vars = {}, code = "true" }) {
  const needs = { changes: { outputs: { code } } };
  return Boolean(new Function("github", "vars", "needs", `return (${text});`)(github, vars, needs));
}
const pullRequest = (base, draft = false, head = "codeden/some-work") => ({
  event_name: "pull_request",
  base_ref: base,
  head_ref: head,
  event: { pull_request: { draft } },
});
const push = (branch) => ({
  event_name: "push",
  ref: `refs/heads/${branch}`,
  base_ref: "",
  event: {},
});

describe("when CI runs the tests", () => {
  it.each([
    ["a pull request into harden", { github: pullRequest("harden") }, true],
    [
      "a sync pull request into harden",
      { github: pullRequest("harden", false, "sync/2026-11-23") },
      true,
    ],
    ["a draft pull request into harden", { github: pullRequest("harden", true) }, false],
    ["a pull request into another branch", { github: pullRequest("main") }, false],
    ["a push to harden", { github: push("harden") }, false],
    ["a push to main", { github: push("main") }, false],
    ["a run started by hand", { github: { event_name: "workflow_dispatch", event: {} } }, false],
    [
      "a pull request into a fork's own working branch",
      { github: pullRequest("work"), vars: { HARDEN_BRANCH: "work" } },
      true,
    ],
    [
      "a pull request into harden where the working branch has another name",
      { github: pullRequest("harden"), vars: { HARDEN_BRANCH: "work" } },
      false,
    ],
    [
      "a documentation-only pull request into harden",
      { github: pullRequest("harden"), code: "false" },
      false,
    ],
  ])("%s", (_name, context, expected) => {
    expect(TESTS_IF).not.toBe("");
    expect(evaluate(TESTS_IF, context)).toBe(expected);
  });

  it("the result job expects the tests exactly when the test shards run for code", () => {
    expect(TESTS_IF).toBe(`${CODE_CHANGED} && ${expression("TESTS_EXPECTED")}`);
    expect(expression("TEST")).toBe("needs.test.result");
  });

  it("runs every shard of pnpm test, in the step the sync reviews read", () => {
    expect(TEST_JOB).toMatch(
      /^ {4}name: Test \(\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}\)$/m,
    );
    expect(TEST_JOB).toMatch(/^ {8}shard: \[1, 2, 3\]$/m);
    expect(TEST_JOB).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression text
      "      - name: Run pnpm test\n        run: pnpm test --shard=${{ matrix.shard }}/${{ strategy.job-total }}\n",
    );
    // The step always runs when its job does: no condition of its own.
    expect(TEST_JOB).not.toMatch(/^ {8}if:/m);
    const review = readFileSync(join(WORKFLOWS, "../../scripts/harden/sync-review.sh"), "utf8");
    expect(review).toContain('TEST_JOB_PREFIX="Test ("');
    expect(review).toContain('TEST_STEP="Run pnpm test"');
  });

  it("a draft marked ready for review starts a run, and no switch turns the tests off", () => {
    const types = /^ {2}pull_request:\n(?: +#.*\n)* +types: \[(.+)\]$/m.exec(CI)?.[1].split(", ");
    expect(types).toEqual(["opened", "synchronize", "reopened", "ready_for_review"]);
    expect(CI).not.toContain("CI_TESTS");
    expect(CI.match(/run: pnpm test\b/g)).toHaveLength(1);
  });

  it("gives the jobs read access to the repository and nothing else", () => {
    expect(CI).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(CI.match(/permissions:/g)).toHaveLength(1);
  });

  it("a newer push to a pull request cancels its older run", () => {
    expect(/^ {2}group: ci-\$\{\{ (.+) \}\}$/m.exec(CI)?.[1]).toBe(
      "github.event_name == 'pull_request' && github.ref || github.run_id",
    );
    expect(expression("cancel-in-progress")).toBe("github.event_name == 'pull_request'");
  });
});

describe("the CI result job", () => {
  const script = (/name: The checks passed[\s\S]*?\n {8}run: \|\n([\s\S]*)$/.exec(CI)?.[1] ?? "")
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");
  const result = (env) =>
    spawnSync("bash", ["-eo", "pipefail", "-c", script], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        CHANGES: "success",
        CODE: "true",
        STATIC: "success",
        PACKAGE: "success",
        ...env,
      },
    });
  const expected = { TESTS_EXPECTED: "true" };
  const notExpected = { TESTS_EXPECTED: "false" };

  it.each([
    ["every shard ran and passed", { TEST: "success", ...expected }, 0],
    [
      "a draft: the checks passed, the tests were not expected",
      { TEST: "skipped", ...notExpected },
      0,
    ],
    [
      "a push: the checks passed, the tests were not expected",
      { TEST: "skipped", ...notExpected },
      0,
    ],
    [
      "documentation only: every check was skipped",
      { CODE: "false", STATIC: "skipped", TEST: "skipped", PACKAGE: "skipped", ...expected },
      0,
    ],
    [
      "documentation only, but a check ran",
      { CODE: "false", STATIC: "success", TEST: "skipped", PACKAGE: "skipped", ...expected },
      1,
    ],
    ["the tests were expected but skipped", { TEST: "skipped", ...expected }, 1],
    ["the tests were expected but nothing reported them", { TEST: "", ...expected }, 1],
    ["a shard failed", { TEST: "failure", ...expected }, 1],
    ["a shard was cancelled", { TEST: "cancelled", ...expected }, 1],
    ["the tests ran where they were not expected", { TEST: "success", ...notExpected }, 1],
    ["typecheck or lint failed", { STATIC: "failure", TEST: "success", ...expected }, 1],
    ["the build and install failed", { PACKAGE: "failure", TEST: "success", ...expected }, 1],
    [
      "the build was skipped although code changed",
      { PACKAGE: "skipped", TEST: "skipped", ...notExpected },
      1,
    ],
    [
      "change detection failed",
      {
        CHANGES: "failure",
        CODE: "",
        STATIC: "skipped",
        TEST: "skipped",
        PACKAGE: "skipped",
        ...expected,
      },
      1,
    ],
  ])("%s", (_name, env, status) => {
    expect(script).toContain("TESTS_EXPECTED");
    expect(result(env).status).toBe(status);
  });

  it("reads every job's result", () => {
    expect(expression("STATIC")).toBe("needs.static.result");
    expect(expression("PACKAGE")).toBe("needs.package.result");
    expect(expression("CHANGES")).toBe("needs.changes.result");
  });

  it("always runs, so a pull request never waits for a result", () => {
    expect(CI).toMatch(
      /\n {2}result:\n {4}name: CI result\n {4}needs: \[changes, static, test, package\]\n {4}if: always\(\)\n/,
    );
  });
});
