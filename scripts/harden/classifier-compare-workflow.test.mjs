// The classifier comparison workflow (issue #107) as its file states it: it runs on pull requests
// into the working branch that change the classifier (or a file it reads a verdict's inputs from)
// or the harness, with a read-only token and no secret, never as `pull_request_target`, using only
// actions the other workflows already use, and compares the merge commit's base parent with the
// pull request through the harness, the base judging with its own contracts and its own corpus.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { placeBase } from "../../packages/providers/test/harden-compare/place-base.mjs";
import { D, jobs, runBlocks, triggers, workflowFile } from "./test-support/workflow.mjs";

const NAME = "harden-classifier-compare.yml";
const workflow = workflowFile(NAME);
const all = jobs(workflow);
const HARNESS = "packages/providers/test/harden-compare";
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const triggerPaths = () => [...triggers(workflow).matchAll(/^ {6}- "(.+)"$/gm)].map((m) => m[1]);

/** True when the trigger's `paths` cover `file` (relative to the root). */
const triggered = (file) =>
  triggerPaths().some((p) => (p.endsWith("/**") ? file.startsWith(p.slice(0, -2)) : file === p));

/** The import specifiers of a module, with the names it takes as values (not `type`). */
function importsOf(text) {
  const out = [];
  const re = /(?:^|\n)\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)"/g;
  for (const m of text.matchAll(re)) {
    const typeOnly = Boolean(m[2]);
    const names = /\{([\s\S]*)\}/.exec(m[3])?.[1] ?? "";
    const values = typeOnly
      ? []
      : names
          .split(",")
          .map((n) => n.trim())
          .filter((n) => n && !n.startsWith("type "))
          .map((n) => n.split(/\s+as\s+/)[0]);
    out.push({ spec: m[4], values });
  }
  for (const m of text.matchAll(/import\(\s*"([^"]+)"\s*\)/g))
    out.push({ spec: m[1], values: ["*"] });
  return out;
}

/** The classifier's own module graph from `policy/risk.ts`, and the contracts values it uses. */
function classifierGraph() {
  const files = new Set();
  const contractValues = new Set();
  const outside = new Set();
  const visit = (file) => {
    if (files.has(file)) return;
    files.add(file);
    for (const { spec, values } of importsOf(readFileSync(join(ROOT, file), "utf8"))) {
      if (spec === "@codeden/contracts" || spec.startsWith("@codeden/contracts/")) {
        for (const v of values) contractValues.add(v);
      } else if (spec.startsWith(".")) {
        const base = join(dirname(file), spec);
        const next = [`${base}.ts`, join(base, "index.ts")].find((f) => existsSync(join(ROOT, f)));
        if (!next) throw new Error(`${file}: can't resolve ${spec}`);
        visit(relative(ROOT, resolve(ROOT, next)).split("\\").join("/"));
      } else if (!spec.startsWith("node:")) {
        outside.add(`${file} → ${spec}`);
      }
    }
  };
  visit("packages/providers/src/policy/risk.ts");
  return { files: [...files], contractValues: [...contractValues], outside: [...outside] };
}

describe("the classifier comparison workflow", () => {
  it("runs on pull requests that change the classifier, what it reads, the harness or itself", () => {
    const on = triggers(workflow);
    expect(on).toMatch(/\non:\n {2}pull_request:\n/);
    expect(on).not.toMatch(/pull_request_target|push:|schedule:|workflow_dispatch:|workflow_run:/);
    // `edited` is how GitHub reports a pull request retargeted to the working branch without a
    // new push; without it the comparison would never run for such a pull request.
    expect(on).toMatch(/^ {4}types: \[opened, synchronize, reopened, ready_for_review, edited\]$/m);
    expect(triggerPaths()).toEqual([
      "packages/providers/src/policy/**",
      "packages/providers/src/harden/**",
      "packages/providers/src/util/git-head.ts",
      "packages/providers/src/util/private-mcp-config.ts",
      "packages/contracts/src/provider.ts",
      "packages/contracts/src/harden-prod-preview.ts",
      "packages/contracts/src/harden-session-temp.ts",
      "packages/contracts/package.json",
      `${HARNESS}/**`,
      `.github/workflows/${NAME}`,
    ]);
  });

  it("is triggered by every file the classifier imports, and by the contracts values it reads", () => {
    const { files, contractValues, outside } = classifierGraph();
    // Nothing but node's own modules and the contracts package from outside the source tree.
    expect(outside).toEqual([]);
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => !triggered(f))).toEqual([]);
    expect(contractValues.sort()).toEqual([
      "CODEDEN_CREDENTIAL_FILES",
      "CODEDEN_MCP_CONFIG_DIR",
      "HARDEN_PREVIEW_APP_HOME_ENV",
      "HARDEN_SESSION_TEMP_PREFIX",
      "INVALID_COPY_SUFFIX",
    ]);
    const contracts = join(ROOT, "packages/contracts/src");
    for (const name of contractValues) {
      const defining = readdirSync(contracts, { recursive: true })
        .map((f) => String(f).split("\\").join("/"))
        .filter((f) => f.endsWith(".ts"))
        .filter((f) =>
          new RegExp(`^export const ${name}\\b`, "m").test(
            readFileSync(join(contracts, f), "utf8"),
          ),
        );
      expect(defining, name).toHaveLength(1);
      const file = `packages/contracts/src/${defining[0]}`;
      expect(triggered(file), `${name} is defined in ${file}: add it to the trigger`).toBe(true);
      // A literal, so nothing else in contracts decides it (else follow its inputs here too).
      const text = readFileSync(join(ROOT, file), "utf8");
      const definition = new RegExp(`^export const ${name} = ([\\s\\S]*?);$`, "m").exec(text)?.[1];
      expect(definition, name).toMatch(/^(?:"[^"]*"|\[\s*(?:"[^"]*",?\s*)+\] as const)$/);
    }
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
    // CI sets the workspace up through its composite action, so the two are read together.
    const ci = `${workflowFile("ci.yml")}\n${readFileSync(new URL("../../.github/actions/setup/action.yml", import.meta.url), "utf8")}`;
    for (const action of used) expect(ci).toContain(`uses: ${action}`);
  });

  it("places the merge commit's base parent, with its harness files, and compares through the harness", () => {
    expect(workflow).toContain("fetch-depth: 2");
    const run = runBlocks(workflow);
    expect(run).toContain("node packages/providers/test/harden-compare/place-base.mjs HEAD^1");
    // The base is placed after the install, so the copies never reach the workspace's install.
    expect(run.indexOf("pnpm install")).toBeLessThan(run.indexOf("place-base.mjs"));
    expect(workflow).toContain("CLASSIFIER_BASE_DIR: .classifier-base/src");
    expect(workflow).toContain("CLASSIFIER_BASE_HARNESS: .classifier-base/harness");
    expect(run).toContain(
      "pnpm exec vitest run --project @codeden/providers test/harden-compare/run.test.ts",
    );
    for (const file of ["run.test.ts", "allowances.json", "corpus.json", "place-base.mjs"]) {
      expect(existsSync(new URL(`../../${HARNESS}/${file}`, import.meta.url)), file).toBe(true);
    }
  });
});

describe("place-base.mjs", () => {
  let repo;
  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
    repo = undefined;
  });

  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const write = (file, text) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  const read = (file) => readFileSync(join(repo, file), "utf8");

  /** A repository whose base commit has the two packages, with or without the harness. */
  function base(withHarness) {
    repo = mkdtempSync(join(tmpdir(), "classifier-place-"));
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    write(
      "packages/contracts/package.json",
      JSON.stringify({
        exports: { ".": "./src/index.ts", "./harden-channel": "./src/harden-channel.ts" },
      }),
    );
    write(
      "packages/contracts/src/index.ts",
      'export const CODEDEN_CREDENTIAL_FILES = ["install-token"] as const;\n',
    );
    write("packages/contracts/src/harden-channel.ts", "export const CHANNEL = 1;\n");
    write(
      "packages/providers/src/policy/codeden-home.ts",
      "import { CODEDEN_CREDENTIAL_FILES } from \"@codeden/contracts\";\nimport { CHANNEL } from '@codeden/contracts/harden-channel';\n",
    );
    write("packages/providers/src/policy/risk.ts", "export {};\n");
    if (withHarness) {
      write(`${HARNESS}/corpus.json`, '[{"id":"corpus:a","kind":"read","input":"x"}]\n');
      write(`${HARNESS}/allowances.json`, "[]\n");
    }
    git("add", "-A");
    git("commit", "-qm", "base");
    // The pull request's head: the harness's files changed, the base's still read.
    write(`${HARNESS}/corpus.json`, "[]\n");
    write(
      "packages/contracts/src/index.ts",
      "export const CODEDEN_CREDENTIAL_FILES = [] as const;\n",
    );
    git("add", "-A");
    git("commit", "-qm", "head");
  }

  it("copies the base's classifier with its imports pointed at the base's own contracts", () => {
    base(true);
    expect(placeBase(repo, "HEAD^1")).toBe(true);
    const home = read("packages/providers/.classifier-base/src/policy/codeden-home.ts");
    expect(home).toContain('from "../../../../contracts/.classifier-base/src/index.ts"');
    expect(home).toContain("from '../../../../contracts/.classifier-base/src/harden-channel.ts'");
    expect(home).not.toContain("@codeden/contracts");
    expect(read("packages/contracts/.classifier-base/src/index.ts")).toContain('["install-token"]');
    expect(read("packages/providers/.classifier-base/harness/corpus.json")).toContain("corpus:a");
    expect(read("packages/providers/.classifier-base/harness/allowances.json")).toBe("[]\n");
  });

  it("places no harness files when the base has no harness yet", () => {
    base(false);
    expect(placeBase(repo, "HEAD^1")).toBe(false);
    expect(existsSync(join(repo, "packages/providers/.classifier-base/harness"))).toBe(false);
    expect(existsSync(join(repo, "packages/providers/.classifier-base/src/policy/risk.ts"))).toBe(
      true,
    );
  });
});
