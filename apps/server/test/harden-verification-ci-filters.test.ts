import { describe, expect, it } from "vitest";
import { computeCi, type HeadCheckRun } from "../src/harden/verification/ci";
import {
  type FilterInput,
  notApplicableChecks,
  patternRegExp,
  type WorkflowFile,
} from "../src/harden/verification/ci-filters";

/**
 * Issue #227: a listed CI check whose workflow's path or branch filter keeps it off a pull request
 * doesn't apply to it; one whose filter matches, or whose filter can't be read, still counts as
 * not started when it doesn't report.
 */

const COMPARE = "No looser classifier verdicts";

const classifier = (extra = ""): WorkflowFile => ({
  path: ".github/workflows/harden-classifier-compare.yml",
  text: `name: Classifier comparison
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, edited]
    paths:
      - "packages/providers/src/policy/**"
      - "packages/providers/test/harden-compare/**"
      - ".github/workflows/harden-classifier-compare.yml"
${extra}
jobs:
  compare:
    name: ${COMPARE}
    runs-on: ubuntu-latest
    steps:
      - run: echo
`,
});

const ci: WorkflowFile = {
  path: ".github/workflows/ci.yml",
  text: `on:
  push:
    branches: [harden]
  pull_request:
jobs:
  result:
    name: CI result
    runs-on: ubuntu-latest
    steps: [{ run: echo }]
`,
};

const input = (over: Partial<FilterInput> = {}): FilterInput => {
  const files = over.refs?.[0] ?? [classifier(), ci];
  return {
    names: [COMPARE],
    refs: [files, files],
    paths: ["apps/web/src/a.ts"],
    complete: true,
    baseBranch: "harden",
    headBranch: "codeden/feature",
    ...over,
  };
};

const workflow = (on: string, name = COMPARE): WorkflowFile => ({
  path: ".github/workflows/w.yml",
  text: `on:\n${on}\njobs:\n  j:\n    name: ${name}\n    runs-on: ubuntu-latest\n    steps: [{ run: echo }]\n`,
});

const naFor = (on: string, over: Partial<FilterInput> = {}) => {
  const files = [workflow(on)];
  return notApplicableChecks(input({ refs: [files, files], ...over }));
};

describe("notApplicableChecks", () => {
  it("path-filtered and not matched: not applicable", () => {
    expect(notApplicableChecks(input())).toEqual([COMPARE]);
  });

  it("path-filtered and matched: still expected", () => {
    const paths = ["apps/web/src/a.ts", "packages/providers/src/policy/rules.ts"];
    expect(notApplicableChecks(input({ paths }))).toEqual([]);
    // A renamed file's old path counts as changed too.
    const renamed = ["docs/x.md", "packages/providers/test/harden-compare/run.test.ts"];
    expect(notApplicableChecks(input({ paths: renamed }))).toEqual([]);
  });

  it("never judges a workflow without filters, or one with a push the branch reaches", () => {
    expect(notApplicableChecks(input({ names: ["CI result"] }))).toEqual([]);
    expect(naFor("  push:\n  pull_request:\n    paths: ['src/**']")).toEqual([]);
    expect(
      naFor("  push:\n    branches: ['codeden/**']\n  pull_request:\n    paths: ['src/**']"),
    ).toEqual([]);
    // A push only on another branch, or only on tags, can't report on this head.
    expect(
      naFor("  push:\n    branches: [harden]\n  pull_request:\n    paths: ['src/**']"),
    ).toEqual([COMPARE]);
    expect(naFor("  push:\n    tags: ['v*']\n  pull_request:\n    paths: ['src/**']")).toEqual([
      COMPARE,
    ]);
  });

  it("reads paths-ignore: not applicable only when every changed file is ignored", () => {
    const on = "  pull_request:\n    paths-ignore: ['docs/**', '**.md']";
    expect(naFor(on, { paths: ["docs/a.txt", "README.md"] })).toEqual([COMPARE]);
    expect(naFor(on, { paths: ["docs/a.txt", "src/a.ts"] })).toEqual([]);
  });

  it("reads the base branch filters", () => {
    expect(naFor("  pull_request:\n    branches: [main]")).toEqual([COMPARE]);
    expect(naFor("  pull_request:\n    branches: [harden]")).toEqual([]);
    expect(naFor("  pull_request:\n    branches: ['release/**']")).toEqual([COMPARE]);
    expect(naFor("  pull_request:\n    branches-ignore: [harden]")).toEqual([COMPARE]);
    expect(naFor("  pull_request:\n    branches-ignore: [main]")).toEqual([]);
  });

  it("reads negations in order: a later pattern overrides an earlier one", () => {
    const on = "  pull_request:\n    paths: ['src/**', '!src/docs/**']";
    expect(naFor(on, { paths: ["src/docs/a.md"] })).toEqual([COMPARE]);
    expect(naFor(on, { paths: ["src/docs/a.md", "src/b.ts"] })).toEqual([]);
  });

  it("keeps the check required whenever anything can't be read", () => {
    // A file list GitHub may have cut short.
    expect(notApplicableChecks(input({ complete: false }))).toEqual([]);
    // A workflow file that doesn't parse might report any name.
    const broken = { path: ".github/workflows/x.yml", text: "on: [push\njobs: {" };
    expect(notApplicableChecks(input({ refs: [[classifier(), broken]] }))).toEqual([]);
    // A filter key, a trigger or a pattern it doesn't know.
    expect(naFor("  pull_request:\n    paths: ['src/**']\n    unknown: 1")).toEqual([]);
    expect(naFor("  pull_request_target:\n    paths: ['src/**']")).toEqual([]);
    expect(naFor("  pull_request:\n    paths: ['src/[^a]/**']")).toEqual([]);
    expect(naFor("  pull_request:\n    paths: ['src/']")).toEqual([]);
    expect(naFor("  pull_request:\n    paths: []")).toEqual([]);
    expect(naFor("  pull_request:\n    paths-ignore: ['!src/**']")).toEqual([]);
    // Both a list and its ignore list: GitHub refuses the workflow; the check stays required.
    expect(naFor("  pull_request:\n    paths: ['src/**']\n    paths-ignore: ['x/**']")).toEqual([]);
    // No workflow files read at all.
    expect(notApplicableChecks(input({ refs: [] }))).toEqual([]);
  });

  it("keeps a name no workflow gives literally, or one an expression may build, required", () => {
    expect(notApplicableChecks(input({ names: ["Test (1/3)"] }))).toEqual([]);
    // A job name built from an expression (`${{ matrix.n }}`): it may be any name.
    const expression = `${"$"}{{ matrix.n }}`;
    const matrix = {
      path: ".github/workflows/m.yml",
      text: `on: pull_request\njobs:\n  t:\n    name: Test ${expression}\n    runs-on: x\n    steps: [{ run: echo }]\n`,
    };
    expect(notApplicableChecks(input({ refs: [[classifier(), ci, matrix]] }))).toEqual([]);
  });

  it("needs every ref to agree: a filter the base branch dropped keeps the check expected", () => {
    const head = [classifier(), ci];
    const base = [
      { ...classifier(), text: classifier().text.replace(/ {4}paths:[\s\S]*?yml"\n/, "") },
      ci,
    ];
    expect(notApplicableChecks(input({ refs: [head, base] }))).toEqual([]);
    expect(notApplicableChecks(input({ refs: [head, head] }))).toEqual([COMPARE]);
  });

  it("reads `**/` both as no folder and as some, so neither reading makes it not applicable", () => {
    // `**/a/**`: GitHub may or may not match a top-level `a/`; for an ignore list that matters.
    const on = "  pull_request:\n    paths-ignore: ['**/generated/**']";
    expect(naFor(on, { paths: ["x/generated/a.ts"] })).toEqual([COMPARE]);
    expect(naFor(on, { paths: ["generated/a.ts"] })).toEqual([]);
  });
});

describe("patternRegExp", () => {
  it("translates GitHub's filter patterns", () => {
    const re = (p: string) => patternRegExp(p, "narrow");
    expect(re("*.md").test("README.md")).toBe(true);
    expect(re("*.md").test("docs/a.md")).toBe(false);
    expect(re("**.md").test("docs/a.md")).toBe(true);
    expect(re("docs/**").test("docs/a/b.txt")).toBe(true);
    expect(re("v[12].x").test("v2.x")).toBe(true);
    expect(re("ab?c").test("ac")).toBe(true);
    expect(re("ab+c").test("abbc")).toBe(true);
    expect(re("a\\*b").test("a*b")).toBe(true);
    expect(re("a.b").test("axb")).toBe(false);
  });
});

describe("computeCi with checks that don't apply", () => {
  const run = (name: string, conclusion: string | null, status = "completed"): HeadCheckRun => ({
    name,
    status,
    conclusion,
    app: "github-actions",
  });
  const base = {
    listed: ["CI result", COMPARE],
    statuses: [],
    firstSeenMs: 0,
    nowMs: 400_000,
    graceMs: 300_000,
    pendingMinutes: 30,
  };

  it("passes without waiting for a check that doesn't apply", () => {
    const runs = [run("CI result", "success")];
    expect(computeCi({ ...base, runs, notApplicable: [COMPARE] })).toMatchObject({
      state: "success",
      person: null,
    });
    // Without it, the same head asks a person after the grace.
    expect(computeCi({ ...base, runs }).person).toMatchObject({ cause: "ci_not_started" });
  });

  it("still counts a report from a check marked not applicable", () => {
    const runs = [run("CI result", "success"), run(COMPARE, "failure")];
    expect(computeCi({ ...base, runs, notApplicable: [COMPARE] }).state).toBe("failure");
  });
});
