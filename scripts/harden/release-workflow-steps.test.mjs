// The steps of the Release CodeHarden workflow (.github/workflows/harden-release.yml), run as
// they are written there, with `gh` and `npm` replaced by functions that answer from fixtures:
// what `check` refuses, and the release code. Publishing is in
// release-workflow-publish.test.mjs, the workflow's structure in release-workflow.test.mjs.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stepScript, workflowFile } from "./test-support/workflow.mjs";

const workflow = workflowFile("harden-release.yml");
const TAG_SHA = "a".repeat(40);
const HEAD_SHA = "b".repeat(40);

/**
 * Runs the step called `name` as written, with `gh` replaced by a function that answers from
 * `fixtures` (`test-support/stub-gh-installers.sh`: GitHub's answers as JSON, filtered by the
 * step's own `--jq` with the real `jq`).
 */
function runStep(name, env, fixtures = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codeharden-release-step-"));
  try {
    const result = spawnSync("bash", ["-c", `. "$STUB_GH"\n${stepScript(workflow, name)}`], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        STUB_GH: STUB_GH_INSTALLERS,
        GITHUB_OUTPUT: join(dir, "github-output"),
        RUNNER_TEMP: dir,
        GITHUB_REPOSITORY: "example/example-harden",
        GITHUB_REPOSITORY_OWNER: "Example",
        GITHUB_REF: "refs/heads/harden",
        DEFAULT_BRANCH: "harden",
        CODEHARDEN_REPO: "harperaa/codeharden",
        ...fixtures,
        ...env,
      },
    });
    let output = "";
    try {
      output = readFileSync(join(dir, "github-output"), "utf8");
    } catch {
      // nothing set
    }
    return {
      status: result.status,
      log: result.stdout + result.stderr,
      outputs: Object.fromEntries(
        output
          .split("\n")
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
      ),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasJq = spawnSync("jq", ["--version"]).status === 0;
const STUB_GH_INSTALLERS = fileURLToPath(
  new URL("./test-support/stub-gh-installers.sh", import.meta.url),
);

/** An environment as GitHub's "Get an environment" returns it. */
const environment = ({
  reviewers = 1,
  branches = "selected",
  bypass = false,
  ownerListed = true,
} = {}) =>
  JSON.stringify({
    name: "release",
    can_admins_bypass: bypass,
    protection_rules: [
      ...(branches !== "any" ? [{ id: 1, type: "branch_policy" }] : []),
      ...(reviewers
        ? [
            {
              id: 2,
              type: "required_reviewers",
              prevent_self_review: false,
              reviewers: Array.from({ length: reviewers }, (_, i) => ({
                type: "User",
                reviewer: { id: i + 1, login: i === 0 && ownerListed ? "example" : `person-${i}` },
              })),
            },
          ]
        : []),
    ],
    deployment_branch_policy:
      branches === "any"
        ? null
        : {
            protected_branches: branches === "protected",
            custom_branch_policies: branches === "selected",
          },
  });

/** The environment's own branch and tag rules, as "List deployment branch policies" returns them. */
const policies = (...rules) =>
  JSON.stringify({
    total_count: rules.length,
    branch_policies: rules.map(([type, name], i) => ({ id: i + 1, name, type })),
  });
const ONLY_HARDEN = policies(["branch", "harden"]);

// CI's runners have `jq`; a computer without it skips these (they need GitHub's own filter).
describe.skipIf(!hasJq)("the check job's steps, run as written", () => {
  const tag = (fixtures, env = {}) =>
    runStep(
      "Check the tag's shape and that it exists",
      { TAG: "v2026.0105.0518", PACKAGE_NAME: "example-harden", ...env },
      {
        FIXTURE_TAG_SHA: TAG_SHA,
        FIXTURE_HEAD_SHA: HEAD_SHA,
        FIXTURE_AHEAD_BY: "0",
        FIXTURE_VERSION: "2026.0105.0518",
        ...fixtures,
      },
    );

  it("passes a release tag of the default branch on, with the commit it names", () => {
    const run = tag({});
    expect(run.status).toBe(0);
    expect(run.outputs).toEqual({
      tag: "v2026.0105.0518",
      commit: TAG_SHA,
      version: "2026.0105.0518",
      npm_version: "2026.105.518",
      package: "example-harden",
    });
  });

  it("refuses a tag whose commit the default branch does not contain", () => {
    const run = tag({ FIXTURE_AHEAD_BY: "3" });
    expect(run.status).toBe(1);
    expect(run.log).toContain("v2026.0105.0518 is not a commit of harden");
    expect(run.outputs).toEqual({});
  });

  it("refuses a tag that does not exist, has another VERSION or the wrong shape", () => {
    expect(tag({ FIXTURE_TAG_SHA: "" })).toMatchObject({ status: 1, outputs: {} });
    expect(tag({ FIXTURE_VERSION: "2026.0105.0001" })).toMatchObject({ status: 1, outputs: {} });
    const shaped = tag({}, { TAG: "v1.2.3; echo pwned" });
    expect(shaped.status).toBe(1);
    expect(shaped.log).not.toMatch(/^pwned$/m);
  });

  const signing = (value) =>
    runStep("Read whether a real run must sign the macOS app", { SIGNED_INSTALLERS: value });

  it("requires a signed macOS app unless the repository says otherwise", () => {
    expect(signing("")).toMatchObject({ status: 0, outputs: { must_sign: "macos" } });
    expect(signing("macos")).toMatchObject({ status: 0, outputs: { must_sign: "macos" } });
    expect(signing("none")).toMatchObject({ status: 0, outputs: { must_sign: "" } });
  });

  it("stops on a SIGNED_INSTALLERS value it does not know", () => {
    for (const value of ["windows", "macos windows", "linux", "all", "macos; echo pwned"]) {
      const run = signing(value);
      expect(run.status).toBe(1);
      expect(run.outputs).toEqual({});
      expect(run.log).toContain("SIGNED_INSTALLERS must be");
      expect(run.log).not.toMatch(/^pwned$/m);
    }
  });

  const gate = (env, fixture, rules = ONLY_HARDEN) =>
    runStep(
      "Check the environment's rules",
      { DRY_RUN: "false", RELEASE_APPROVAL: "", ...env },
      fixture === undefined ? {} : { FIXTURE_ENVIRONMENT: fixture, FIXTURE_BRANCH_POLICIES: rules },
    );

  it("lets a real run start when the environment requires a review and restricts branches", () => {
    const run = gate({}, environment());
    expect(run.status).toBe(0);
    expect(run.log).toContain("A real run asks for an approval twice");
    expect(run.log).not.toContain("::error::");
    expect(run.log).not.toContain("::warning::");
  });

  it("refuses a real run when the environment is missing: GitHub would create it unprotected", () => {
    const run = gate({});
    expect(run.status).toBe(1);
    expect(run.log).toContain('::error::The environment "release" does not exist');
  });

  it("refuses a real run without required reviewers or without a branch rule", () => {
    const open = gate({}, environment({ reviewers: 0 }));
    expect(open.status).toBe(1);
    expect(open.log).toContain("has no required reviewers");
    const anyBranch = gate({}, environment({ branches: "any" }));
    expect(anyBranch.status).toBe(1);
    expect(anyBranch.log).toContain("lets every branch use it");
    // The environment as GitHub creates it by itself: no rules at all.
    const bare = gate(
      {},
      JSON.stringify({ name: "release", protection_rules: [], deployment_branch_policy: null }),
    );
    expect(bare.status).toBe(1);
    expect(bare.log).toContain("has no required reviewers");
    expect(bare.log).toContain("lets every branch use it");
  });

  it("refuses a real run unless the default branch alone may use the environment", () => {
    // "Protected branches only" admits every protected branch, and every branch when none is.
    const protectedOnly = gate({}, environment({ branches: "protected" }));
    expect(protectedOnly.status).toBe(1);
    expect(protectedOnly.log).toContain("lets every protected branch use it");
    // Its own rules, but more than the one that names the default branch.
    for (const [rules, named] of [
      [policies(["branch", "harden"], ["branch", "someone/patch"]), "branch someone/patch"],
      [policies(["branch", "*"]), "branch *"],
      [policies(["branch", "harden*"]), "branch harden*"],
      [policies(["tag", "harden"]), "tag harden"],
      [policies(["branch", "harden"], ["tag", "v*"]), "tag v*"],
      [policies(["branch", "main"]), "branch main"],
      [policies(), "no branch at all"],
    ]) {
      const run = gate({}, environment(), rules);
      expect(run.status).toBe(1);
      expect(run.log).toContain('::error::The environment "release" may be used by:');
      expect(run.log).toContain(named);
      expect(run.log).not.toContain("asks for an approval twice");
    }
    // Rules that can't be read are not a pass.
    const unread = gate({}, environment(), "");
    expect(unread.status).toBe(1);
    expect(unread.log).toContain("can't be read");
    // Another default branch: its own name is the one rule.
    const other = gate(
      { DEFAULT_BRANCH: "trunk", GITHUB_REF: "refs/heads/trunk" },
      environment(),
      policies(["branch", "trunk"]),
    );
    expect(other.status).toBe(0);
    expect(
      gate({ DEFAULT_BRANCH: "trunk", GITHUB_REF: "refs/heads/trunk" }, environment()).status,
    ).toBe(1);
  });

  it("refuses a real run started on another branch than the default one", () => {
    const run = gate({ GITHUB_REF: "refs/heads/someone/patch" }, environment());
    expect(run.status).toBe(1);
    expect(run.log).toContain("::error::A real run must be started on harden");
    expect(gate({ GITHUB_REF: "refs/tags/harden" }, environment()).status).toBe(1);
  });

  it("warns when the owner is no reviewer, whose approval alone counts", () => {
    const other = gate({}, environment({ ownerListed: false }));
    expect(other.status).toBe(0);
    expect(other.log).toContain(
      '::warning::The environment "release" does not list Example as a required reviewer',
    );
    // Logins are compared without regard to case ("Example" is listed as "example").
    expect(gate({}, environment()).log).not.toContain("does not list");
  });

  it("only warns about administrators' bypass", () => {
    const run = gate({}, environment({ bypass: true }));
    expect(run.status).toBe(0);
    expect(run.log).toContain("::warning::");
    expect(run.log).toContain("lets administrators start its jobs without a review");
  });

  it("never stops a dry run: it reports what a real run would stop on", () => {
    for (const [env, fixture] of [
      [{}, undefined],
      [{}, environment({ reviewers: 0, branches: "any" })],
      [{ GITHUB_REF: "refs/heads/someone/patch" }, environment()],
    ]) {
      const run = gate({ DRY_RUN: "true", ...env }, fixture);
      expect(run.status).toBe(0);
      expect(run.log).toContain("::warning::A real run would stop here.");
      expect(run.log).not.toContain("::error::");
    }
    expect(gate({ DRY_RUN: "true" }, environment()).log).not.toContain("::warning::");
  });

  it("without a person's approval, asks for the environment and its branch rule all the same", () => {
    const none = gate({ RELEASE_APPROVAL: "none" }, environment({ reviewers: 0 }));
    expect(none.status).toBe(0);
    expect(none.log).toContain("::notice::RELEASE_APPROVAL is none");
    expect(none.log).not.toContain("::warning::");
    expect(gate({ RELEASE_APPROVAL: "none" }).status).toBe(1);
    const open = { reviewers: 0, branches: "any" };
    expect(gate({ RELEASE_APPROVAL: "none" }, environment(open)).status).toBe(1);
    const more = policies(["branch", "harden"], ["tag", "v*"]);
    expect(gate({ RELEASE_APPROVAL: "none" }, environment({ reviewers: 0 }), more).status).toBe(1);
    // Reviewers that are still there still stop the run at its first job in the environment.
    const both = gate({ RELEASE_APPROVAL: "none" }, environment());
    expect(both.status).toBe(0);
    expect(both.log).toContain('::warning::The environment "release" still has 1 required');
    expect(gate({ RELEASE_APPROVAL: "required" }).status).toBe(1);
    // Still on the default branch only, and no other spelling switches the check off.
    expect(
      gate({ RELEASE_APPROVAL: "none", GITHUB_REF: "refs/heads/x" }, environment({ reviewers: 0 }))
        .status,
    ).toBe(1);
    for (const value of ["off", "false", "None", "no"]) {
      const run = gate({ RELEASE_APPROVAL: value }, environment());
      expect(run.status).toBe(1);
      expect(run.log).toContain("RELEASE_APPROVAL must be");
    }
    for (const dryRun of ["true", "false"]) {
      expect(gate({ RELEASE_APPROVAL: "off", DRY_RUN: dryRun }, environment()).status).toBe(1);
    }
  });
});

// The step's paths that don't depend on the time; the codes themselves are in
// release-code.test.mjs, with the time passed in.
describe.skipIf(!hasJq)("the release code step, run as written", () => {
  const CHECKER = fileURLToPath(new URL("./release-code.mjs", import.meta.url));
  const KEY = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
  const review = (login, comment) => ({
    state: "approved",
    comment,
    user: { login },
    environments: [{ name: "release" }, { name: "release" }],
  });
  const codeStep = (env, fixtures) =>
    runStep(
      "Check the release code in the approval",
      {
        RELEASE_TOTP_SECRET: KEY,
        RELEASE_APPROVAL: "",
        GITHUB_SHA: HEAD_SHA,
        GITHUB_RUN_ID: "42",
        ...env,
      },
      {
        FIXTURE_CHECKER: CHECKER,
        FIXTURE_APPROVALS: JSON.stringify([review("example", "123456")]),
        ...fixtures,
      },
    );

  it("stops when the checker or the approvals can't be read", () => {
    const noChecker = codeStep({}, { FIXTURE_CHECKER: "" });
    expect(noChecker.status).toBe(1);
    expect(noChecker.log).toContain("Could not read scripts/harden/release-code.mjs");
    const noApprovals = codeStep({}, { FIXTURE_APPROVALS: "" });
    expect(noApprovals.status).toBe(1);
    expect(noApprovals.log).toContain("Could not read this run's approvals");
  });

  it("stops a real run without the key", () => {
    const run = codeStep({ RELEASE_TOTP_SECRET: "" });
    expect(run.status).toBe(1);
    expect(run.log).toContain("has no secret RELEASE_TOTP_SECRET");
  });

  it("stops on someone else's approval, and on a comment that is not the code", () => {
    const other = codeStep({}, { FIXTURE_APPROVALS: JSON.stringify([review("someone", "1")]) });
    expect(other.status).toBe(1);
    expect(other.log).toContain("approved by someone, not by the repository's owner Example");
    const note = "looks good, ship it";
    const wrong = codeStep({}, { FIXTURE_APPROVALS: JSON.stringify([review("Example", note)]) });
    expect(wrong.status).toBe(1);
    expect(wrong.log).toContain("::error::The approval comment is not a valid code");
    expect(wrong.log).not.toContain(note);
    expect(wrong.log).not.toContain(KEY);
  });

  it("lets a repository that publishes without an approval through when nobody approved", () => {
    const run = codeStep(
      { RELEASE_APPROVAL: "none", RELEASE_TOTP_SECRET: "" },
      { FIXTURE_APPROVALS: "[]" },
    );
    expect(run.status).toBe(0);
    expect(run.log).toContain("RELEASE_APPROVAL is none");
  });
});
