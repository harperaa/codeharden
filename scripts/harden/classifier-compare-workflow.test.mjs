// The classifier comparison workflow (issue #107) as its file states it: it runs on pull requests
// into the working branch that change the classifier or the harness, with a read-only token and
// no secret, never as `pull_request_target`, using only actions the other workflows already use,
// and compares the merge commit's base parent with the pull request through the harness's entry.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { D, jobs, runBlocks, triggers, workflowFile } from "./test-support/workflow.mjs";

const NAME = "harden-classifier-compare.yml";
const workflow = workflowFile(NAME);
const all = jobs(workflow);
const HARNESS = "packages/providers/test/harden-compare";

describe("the classifier comparison workflow", () => {
  it("runs on pull requests that change the classifier, the harness or itself, and nothing else", () => {
    const on = triggers(workflow);
    expect(on).toMatch(/\non:\n {2}pull_request:\n/);
    expect(on).not.toMatch(/pull_request_target|push:|schedule:|workflow_dispatch:|workflow_run:/);
    const paths = [...on.matchAll(/^ {6}- "(.+)"$/gm)].map((m) => m[1]);
    expect(paths).toEqual([
      "packages/providers/src/policy/**",
      "packages/providers/src/harden/**",
      `${HARNESS}/**`,
      `.github/workflows/${NAME}`,
    ]);
  });

  it("only for pull requests into the working branch", () => {
    expect(all.compare).toContain(
      `if: ${D}{{ github.base_ref == (vars.HARDEN_BRANCH || 'harden') }}`,
    );
  });

  it("has a read-only token, uses no secret and leaves no credentials in the checkout", () => {
    expect(workflow).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    // No job widens it.
    expect(workflow).not.toMatch(/^ +permissions:/m);
    expect(workflow).not.toContain("secrets.");
    expect(workflow).not.toContain("GITHUB_TOKEN");
    expect(workflow).toMatch(
      /actions\/checkout@v7\n {8}with:\n(?: {10}.+\n)* {10}persist-credentials: false\n/,
    );
    // No expression is pasted into a shell.
    expect(runBlocks(workflow)).not.toContain("${{");
  });

  it("uses only actions the repository's other workflows already use", () => {
    const used = [...workflow.matchAll(/^\s*(?:- )?uses: (\S+)$/gm)].map((m) => m[1]);
    expect(new Set(used)).toEqual(
      new Set(["actions/checkout@v7", "pnpm/action-setup@v6", "actions/setup-node@v7"]),
    );
    const ci = workflowFile("ci.yml");
    for (const action of used) expect(ci).toContain(`uses: ${action}`);
  });

  it("compares the base parent of the merge commit with the pull request, through the harness", () => {
    expect(workflow).toContain("fetch-depth: 2");
    expect(runBlocks(workflow)).toContain(
      "git archive --format=tar HEAD^1 packages/providers/src | tar -x -C packages/providers/.classifier-base --strip-components=2",
    );
    expect(workflow).toContain("CLASSIFIER_BASE_DIR: .classifier-base/src");
    expect(runBlocks(workflow)).toContain(
      "pnpm exec vitest run --project @codeden/providers test/harden-compare/run.test.ts",
    );
    for (const file of ["run.test.ts", "allowances.json", "corpus.json"]) {
      expect(existsSync(new URL(`../../${HARNESS}/${file}`, import.meta.url)), file).toBe(true);
    }
  });
});
