// The nightly end-to-end workflow's shape, read from the file as written: it runs only on its
// schedule and when a person starts it, reads the repository and nothing more except one job
// that may write issues, uses no secret and only the actions the other workflows already use,
// runs both suites, keeps Playwright's report and traces of a failure, and keeps one issue for
// failures: updated, never duplicated, closed by a green run, and only for the working branch.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = new URL("../../.github/workflows/", import.meta.url);
const read = (name) => readFileSync(new URL(name, DIR), "utf8");
const workflow = read("harden-e2e.yml");

/** The text of each top-level job, by name. */
function jobs(text) {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length);
  const out = {};
  let name = null;
  for (const line of body.split("\n")) {
    const start = /^ {2}([a-z][a-z0-9_-]*):\s*$/.exec(line);
    if (start) {
      name = start[1];
      out[name] = "";
    } else if (name) out[name] += `${line}\n`;
  }
  return out;
}

/** The top-level block of `key` (its indented lines), without comments. */
function topLevel(text, key) {
  const lines = text.split("\n");
  const start = lines.indexOf(`${key}:`);
  if (start < 0) return null;
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    if (line.trim() && !line.trim().startsWith("#")) out.push(line.trim());
  }
  return out;
}

const uses = (text) => [...text.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((m) => m[1]);
const byJob = jobs(workflow);

describe("harden-e2e.yml", () => {
  it("runs only nightly and when a person starts it", () => {
    const on = topLevel(workflow, "on");
    const triggers = on.filter((line) => /^[a-z_]+:/.test(line)).map((l) => l.split(":")[0]);
    expect(triggers).toEqual(["schedule", "workflow_dispatch"]);
    expect(on.some((line) => /^- cron: "[0-9]+ [0-9]+ \* \* \*"$/.test(line))).toBe(true);
    expect(workflow).not.toMatch(/^\s+(push|pull_request|pull_request_target|workflow_run):/m);
  });

  it("reads the repository, and only the report job may write issues", () => {
    expect(topLevel(workflow, "permissions")).toEqual(["contents: read"]);
    expect(Object.keys(byJob).sort()).toEqual(["e2e", "report", "slow"]);
    expect(byJob.slow).not.toMatch(/permissions:/);
    expect(byJob.e2e).not.toMatch(/permissions:/);
    const perms = /\n {4}permissions:\n((?: {6}.*\n)+)/.exec(byJob.report)[1];
    expect(perms.trim().split(/\n\s*/)).toEqual(["contents: read", "issues: write"]);
    expect(workflow.match(/: write\b/g)).toEqual([": write"]);
  });

  it("uses no secret and only actions the other workflows already use", () => {
    expect(workflow).not.toMatch(/secrets\./);
    const others = readdirSync(DIR)
      .filter((f) => /\.ya?ml$/.test(f) && f !== "harden-e2e.yml")
      .flatMap((f) => uses(read(f)));
    for (const action of uses(workflow)) expect(others).toContain(action);
    expect(byJob.report).not.toMatch(/uses:/);
  });

  it("runs both suites with Chromium installed", () => {
    for (const job of ["slow", "e2e"]) {
      expect(byJob[job]).toContain("pnpm install --frozen-lockfile");
      expect(byJob[job]).toContain("playwright install --with-deps chromium");
      expect(byJob[job]).toMatch(/timeout-minutes: \d+/);
    }
    expect(byJob.slow).toMatch(
      /timeout --kill-after=30s \d+m pnpm test:slow > "\$RUNNER_TEMP\/slow\.log" 2>&1 \|\| status=\$\?/,
    );
    expect(byJob.e2e).toMatch(
      /timeout --kill-after=30s \d+m pnpm e2e > "\$RUNNER_TEMP\/e2e\.log" 2>&1 \|\| status=\$\?/,
    );
    expect(byJob.e2e).toMatch(/CI: "true"/);
  });

  it("writes the suites' output to a file, never through a pipe a detached runner holds open", () => {
    // The first runs on GitHub: the slow suites printed their summary after about two
    // minutes and then did not exit until the job was cancelled. `timeout` ends such a hang
    // inside the step (124), so the log is still printed and the failures still listed;
    // the step's own limit is longer than the command's.
    expect(workflow).not.toMatch(/\|\s*tee\b/);
    for (const job of ["slow", "e2e"]) {
      const step = byJob[job].slice(byJob[job].indexOf("id: tests"));
      const stepLimit = Number(/^\s+timeout-minutes: (\d+)$/m.exec(step)[1]);
      const commandLimit = Number(/timeout --kill-after=30s (\d+)m /.exec(step)[1]);
      expect(stepLimit).toBeGreaterThan(commandLimit);
      expect(step).toContain('if [ "$status" = 124 ]');
      expect(step).toContain('exit "$status"');
    }
  });

  it("keeps Playwright's report and traces of a failed run", () => {
    const upload = byJob.e2e.slice(byJob.e2e.indexOf("Upload the Playwright report"));
    expect(upload).toMatch(/if: failure\(\)/);
    expect(upload).toContain("uses: actions/upload-artifact@");
    expect(upload).toContain("apps/web/playwright-report/");
    expect(upload).toContain("apps/web/test-results/");
  });

  it("reports every run of the working branch, and no other branch's", () => {
    expect(byJob.report).toMatch(/needs: \[slow, e2e\]/);
    const expr = "always() && github.ref_name == (vars.HARDEN_BRANCH || 'harden')";
    expect(byJob.report).toContain(`if: \${{ ${expr} }}`);
  });

  it("keeps one issue: found by its exact title, commented on, never duplicated", () => {
    const script = byJob.report;
    expect(script).toContain("TITLE: Nightly end-to-end run failed");
    const find = script.indexOf("gh issue list --state open");
    const create = script.indexOf('gh issue create --title "$TITLE"');
    expect(find).toBeGreaterThan(0);
    expect(script).toContain("select(.title == env.TITLE)");
    // The only `create` is the else of "an open one exists", which comments instead.
    expect(script.match(/gh issue create/g)).toHaveLength(1);
    const branch = script.slice(script.lastIndexOf('if [ -n "$existing" ]'));
    expect(branch).toMatch(
      /if \[ -n "\$existing" \]; then\n\s+gh issue comment "\$existing" --body-file "\$body"\n\s+else\n\s+gh issue create/,
    );
    expect(create).toBeGreaterThan(find);
    // The failing suites and specs and the run's link go into the comment.
    expect(script).toContain("$RUN_URL");
    expect(script).toContain("$SLOW_FAILURES");
    expect(script).toContain("$E2E_FAILURES");
  });

  it("owns its issue by a label: lists by the label and the title, creates with the label", () => {
    // Anyone can open an issue with the title on a public repository; only people with triage
    // access can set a label, so the label is what makes an issue the workflow's own.
    const script = byJob.report;
    expect(script).toContain("LABEL: nightly-e2e");
    // The label exists before it is used, and creating it again does not fail.
    const label = script.indexOf('gh label create "$LABEL" --force');
    expect(label).toBeGreaterThan(0);
    const lists = [...script.matchAll(/gh issue list\b[^\n]*/g)].map((m) => m[0]);
    expect(lists).toHaveLength(1);
    expect(lists[0]).toContain('--label "$LABEL"');
    expect(lists[0]).toContain("--state open");
    expect(label).toBeLessThan(script.indexOf("gh issue list"));
    // And the title filter is applied to what that labelled list returned.
    expect(script).toMatch(
      /--label "\$LABEL"[^\n]*\\\n\s+--jq '\[\.\[\] \| select\(\.title == env\.TITLE\)\]/,
    );
    expect(script).toContain(
      'gh issue create --title "$TITLE" --label "$LABEL" --body-file "$body"',
    );
    // No other way to find an issue: no search, no lookup by number or title elsewhere.
    expect(script).not.toMatch(/gh issue (view|edit|reopen)\b|gh search|--search/);
    for (const m of script.matchAll(/gh issue (comment|close) (\S+)/g))
      expect(m[2]).toBe('"$existing"');
  });

  it("closes the issue with a comment when a run is green", () => {
    const green = byJob.report.slice(byJob.report.indexOf('[ "$SLOW_RESULT" = "success" ]'));
    expect(green).toMatch(/&& \[ "\$E2E_RESULT" = "success" \]/);
    expect(green).toMatch(
      /if \[ -n "\$existing" \]; then\n\s+gh issue comment "\$existing" --body "[^"]*\$RUN_URL"\n\s+gh issue close "\$existing"/,
    );
  });

  it("passes the jobs' results to the script through the environment only", () => {
    const run = byJob.report.slice(byJob.report.indexOf("run: |"));
    expect(run).not.toMatch(/\$\{\{/);
  });
});
