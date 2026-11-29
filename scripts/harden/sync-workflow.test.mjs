// The sync workflows as their files state them. They can't be run before they are merged, so
// these tests hold them to their rules: the daily workflow merges no sync and cuts no release
// (the owner decides in CodeHarden, and scripts/harden/sync-merge.sh carries out their yes),
// its mirror moves only as far as the quarantine allows, and the report workflow shows the
// rule without being able to change anything but a status.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { script } from "./test-support/cooldown.mjs";
import {
  D,
  expression,
  jobs,
  permissions,
  runBlocks,
  SCRIPT,
  triggers,
  workflowFile,
} from "./test-support/workflow.mjs";

const workflow = workflowFile("upstream-sync-merge.yml");
const protectedPaths = /^ {2}PROTECTED_PATHS: (.+)$/m.exec(workflow)?.[1] ?? "";
const ENV = { PATH: process.env.PATH, HOME: tmpdir() };

/** A constant of the rule, as scripts/harden/sync-cooldown.sh sets it. */
const constant = (name) =>
  spawnSync("bash", ["-c", `. "${script("sync-cooldown.sh")}"; printf '%s' "$${name}"`], {
    encoding: "utf8",
    env: ENV,
  }).stdout;
const env = (name) => new RegExp(`^ {2}${name}: (.+)$`, "m").exec(workflow)?.[1] ?? "";

describe("the daily sync workflow", () => {
  const all = jobs(workflow);

  it("merges no pull request and cuts no release: the owner decides in CodeHarden", () => {
    expect(Object.keys(all)).toEqual(["config", "mirror", "check"]);
    // Not by `gh`, not through the API, not by a push to the working branch, not by a release.
    expect(runBlocks(workflow)).not.toMatch(
      /gh pr merge|pulls\/[^\s"]*\/merge|--admin|release\.sh|RELEASE_SCRIPT|git tag/,
    );
    expect(workflow).not.toMatch(/gh pr merge|--admin|RELEASE_SCRIPT/);
    expect(runBlocks(workflow)).not.toMatch(/push [^\n]*TARGET_BRANCH|HEAD:refs\/heads/);
    // No input asks for a release, and only the mirror may write contents.
    expect(triggers(workflow)).not.toContain("inputs:");
    for (const [name, job] of Object.entries(all)) {
      if (name !== "mirror") expect(permissions(job) ?? []).not.toContain("contents: write");
      expect(permissions(job) ?? []).not.toContain("pull-requests: write");
    }
  });

  it("only says which sync is ready for the owner's decision, by the working branch's own script", () => {
    const check = all.check;
    expect(permissions(check)).toEqual([
      "contents: read",
      "pull-requests: read",
      "checks: read",
      "actions: read",
      "statuses: write",
    ]);
    expect(check).toContain(
      "for script in $FORK_CONFIG_SCRIPT $SYNC_RULE_SCRIPTS $CHECK_SCRIPTS; do",
    );
    expect(check).toContain(
      `git show "refs/sync/target:${SCRIPT}" > "$RUNNER_TEMP/harden/${D}{script##*/}"`,
    );
    const calls = check.match(/sync-merge\.sh"? [a-z-]+/g) ?? [];
    expect(calls).toEqual(['sync-merge.sh" check-all']);
    expect(check).toContain(expression("GH_TOKEN", "github.token"));
  });

  it("keeps the hours, the labels and the protected paths in one place each", () => {
    expect(workflow).not.toMatch(/DELAY_HOURS|COOLDOWN_HOURS|QUARANTINE_HOURS/);
    expect(runBlocks(workflow)).not.toMatch(/timeline|labeled_at|date -u -d|activity/);
    expect(constant("QUARANTINE_HOURS")).toBe("48");
    expect(constant("COOLDOWN_HOURS")).toBe("");
    const scripts = env("SYNC_RULE_SCRIPTS").split(" ");
    expect(scripts).toEqual([
      "scripts/harden/sync-cooldown.sh",
      "scripts/harden/upstream-quarantine.sh",
      "scripts/harden/sync-cooldown-report.sh",
      "scripts/harden/sync-cooldown-release.sh",
    ]);
    const mirror = env("MIRROR_SCRIPTS").split(" ");
    expect(mirror).toEqual([
      "scripts/harden/upstream-eligible.sh",
      "scripts/harden/sync-mirror.sh",
    ]);
    expect(env("CHECK_SCRIPTS").split(" ")).toEqual(["scripts/harden/sync-merge.sh"]);
    for (const file of [...scripts, ...mirror, "scripts/harden/sync-merge.sh"])
      expect(existsSync(new URL(`../../${file}`, import.meta.url))).toBe(true);
    // The merge script reads the protected paths from this very line.
    const merge = readFileSync(script("sync-merge.sh"), "utf8");
    expect(merge).toContain(".github/workflows/upstream-sync-merge.yml");
    expect(merge).toContain("sed -n 's/^  PROTECTED_PATHS: //p'");
  });

  it("never lets a sync change this fork's scripts, quarantine workflows, or what a release writes, without the owner", () => {
    const paths = protectedPaths.split(" ");
    expect(paths).toContain("scripts/harden/");
    expect(paths).toContain(".github/workflows/sync-cooldown.yml");
    expect(paths).toContain(".github/workflows/sync-waiver.yml");
    expect(paths).toContain(".github/workflows/harden-desktop.yml");
    // Where the last release was and what it contained are read from these.
    expect(paths).toContain("VERSION");
    expect(paths).toContain("CODEHARDEN-CHANGELOG.md");
    expect(paths).toContain("state/");
  });

  it("moves the mirror only as far as the quarantine allows, by the working branch's own script", () => {
    const mirror = all.mirror;
    // Nothing of upstream's is fetched by the job itself: no upstream URL, no upstream branch.
    expect(mirror).not.toMatch(/UPSTREAM_URL|refs\/heads\/\$\{UPSTREAM_BRANCH\}/);
    const fetches = mirror.match(/git fetch [^\n]*/g) ?? [];
    expect(fetches).toEqual([
      `git fetch --quiet --no-tags "$fork_url" "refs/heads/${D}{HARDEN_BRANCH}:refs/sync/target"`,
      `git fetch --quiet --no-tags "$fork_url" "refs/heads/${D}{MIRROR_BRANCH}:refs/sync/mirror"`,
    ]);
    // The scripts come from the working branch, and the push is the script's, never forced.
    expect(mirror).toContain(
      "for script in $FORK_CONFIG_SCRIPT $SYNC_RULE_SCRIPTS $MIRROR_SCRIPTS; do",
    );
    expect(mirror).toContain(
      `git show "refs/sync/target:${SCRIPT}" > "$RUNNER_TEMP/harden/${D}{script##*/}"`,
    );
    expect(mirror).toContain(
      'bash "$RUNNER_TEMP/harden/sync-mirror.sh" --mirror-ref refs/sync/mirror --push "$fork_url"',
    );
    expect(mirror).not.toMatch(/git (-c [^\n]* )?push|--force|\+refs/);
    // The token goes to this repository's URL only.
    expect(mirror).toContain(
      `git config "http.${D}{fork_url}.extraheader" "AUTHORIZATION: basic $auth"`,
    );
    expect(mirror).toContain(expression("HARDEN_BRANCH", "needs.config.outputs.target_branch"));
    // Only a clear answer passes; a rewrite is a warning, anything else fails the job.
    expect(mirror).toContain('if [ "$code" = 0 ]; then');
    expect(mirror).toContain('elif [ "$code" = 1 ] && [ "$state" = "rewritten" ]; then');
  });

  it("gives each job only what it needs, and uses no action", () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    expect(permissions(all.config)).toBeNull();
    expect(permissions(all.mirror)).toEqual(["contents: write"]);
    expect(workflow).not.toMatch(/^\s*(- )?uses:/m);
  });

  it("waits up to five minutes, in the merge script, for the checks the label started and for GitHub to count the status", () => {
    const merge = readFileSync(script("sync-merge.sh"), "utf8");
    expect(merge).toMatch(/^CHECKS_WAIT_SECONDS=300$/m);
    expect(merge).toMatch(/^CHECKS_POLL_SECONDS=15$/m);
    // One wait: no second loop of its own for mergeability.
    expect(merge).not.toContain("for attempt in");
    // Every round asks the rule, which writes the status, before it reads the checks.
    expect(merge.indexOf("sync-cooldown-report.sh")).toBeLessThan(merge.indexOf("check-runs?"));
  });
});

describe("the quarantine report workflow", () => {
  const report = workflowFile("sync-cooldown.yml");
  const all = jobs(report);

  it("runs every hour, on pull request events, after a waiver and by hand, from the default branch's file", () => {
    const on = triggers(report);
    expect(on).toMatch(
      /pull_request_target:\n {4}types: \[opened, synchronize, reopened, labeled, unlabeled\]/,
    );
    expect(on).toMatch(/schedule:\n {4}- cron: "\d+ \* \* \* \*"/);
    expect(on).toMatch(
      /workflow_run:\n {4}workflows: \["Waive sync quarantine"\]\n {4}types: \[completed\]/,
    );
    expect(on).toContain("workflow_dispatch:");
    // `pull_request` would run a pull request's own copy of this file.
    expect(on).not.toMatch(/^\s+(pull_request|push):/m);
  });

  it("can write a status and nothing else, and runs no pull request's code", () => {
    expect(report).toMatch(/^permissions: \{\}$/m);
    expect(Object.keys(all)).toEqual(["report"]);
    expect(permissions(all.report)).toEqual([
      "contents: read",
      "pull-requests: read",
      "actions: read",
      "statuses: write",
    ]);
    expect(report).not.toMatch(/^\s*(- )?uses:/m);
    expect(report).not.toContain("secrets.");
    expect(runBlocks(report)).not.toContain("${{");
    expect(all.report).toContain(expression("PR_NUMBER", "github.event.pull_request.number"));
    expect(all.report).toContain('if [[ ! "$PR_NUMBER" =~ ^[0-9]+$ ]]; then');
  });

  it("names its job differently from the status, so a green job is never read as the status", () => {
    const context = constant("STATUS_CONTEXT");
    expect(context).toBe("Sync quarantine");
    const names = [...report.matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1]);
    expect(names).toEqual(["Evaluate"]);
    expect(/^name: (.+)$/m.exec(report)?.[1]).not.toBe(context);
    for (const name of [
      "upstream-sync-merge.yml",
      "sync-waiver.yml",
      "ci.yml",
      "harden-desktop.yml",
    ]) {
      expect(workflowFile(name)).not.toMatch(new RegExp(`^\\s+name: ${context}$`, "m"));
    }
  });

  it("never fails the job on a pull request event, whatever its step does", () => {
    expect(all.report).toContain(
      `continue-on-error: ${D}{{ github.event_name == 'pull_request_target' }}`,
    );
    // One step, so that this covers all of it.
    expect(all.report.match(/^ {6}- name:/gm)).toHaveLength(1);
  });

  it("answers a pull request event without failing when GitHub can't be asked, and looks at all on the hourly run", () => {
    const run = runBlocks(report);
    expect(run).toContain('bash "$RUNNER_TEMP/harden/sync-cooldown-report.sh" all\n');
    expect(run).toContain(
      'bash "$RUNNER_TEMP/harden/sync-cooldown-report.sh" pull-request "$PR_NUMBER" || code=$?',
    );
    expect(run).toContain('if [ "$code" != 0 ] && [ "$code" != 1 ]; then');
    expect(run).toContain("::warning::");
  });
});
