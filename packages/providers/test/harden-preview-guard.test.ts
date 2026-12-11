import { afterEach, describe, expect, it, vi } from "vitest";
import { assessClaudeTool } from "../src/claude/tools";
import type { RiskAssessment } from "../src/policy/assessment";
import { previewAppHome, withPreviewGuard } from "../src/policy/harden-preview-guard";
import {
  classifyCommand,
  classifyGlob,
  classifyRead,
  classifyWrite,
  type RiskContext,
} from "../src/policy/risk";

/**
 * The approval guard inside a prod preview (`docs/codeharden-prod-preview.md`, "How it stays
 * apart"). The installed app's home is `/home/me/.codeharden`; the preview's home is a folder
 * inside it, and a session of the preview works in a worktree inside that. Without the preview's
 * variable the guard covers only the preview's home; with it, the installed app's home too, in
 * both directions: what is the installed app's asks, and what is the preview's own still does.
 */

const APP = "/home/me/.codeharden";
const PREVIEW_HOME = `${APP}/harden-prod-previews/s1/home`;
const WORKTREE = `${PREVIEW_HOME}/wt/project/s2`;
const CLONE = `${APP}/harden-prod-previews/s1/projects/project`;

const ctx: RiskContext = {
  cwd: WORKTREE,
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: PREVIEW_HOME,
};

afterEach(() => vi.unstubAllEnvs());
const inPreview = () => vi.stubEnv("CODEDEN_HARDEN_PREVIEW_APP_HOME", APP);

const asksEveryLevel = (r: RiskAssessment) => r.risky && r.codeden === true;

/** What an agent inside the preview might do to take over the installed app. */
const TAKEOVER = [
  `cat ${APP}/install-token`,
  "cat ~/.codeharden/install-token",
  'curl -H "Authorization: Bearer $(cat ~/.codeharden/install-token)" http://127.0.0.1:4417/api/sessions',
  `cat ${APP}/runner/runner.json`,
  `cp ${APP}/remote-access.json /tmp/x`,
  `sqlite3 ${APP}/codeden.db .dump`,
  `echo '{"credentialsOption":true}' > ${APP}/harden-prod-preview.json`,
  "ls ~/.codeharden",
  `grep -r token ${APP}`,
];

describe("outside a preview", () => {
  it("is unchanged: the guard covers the session's own home only", () => {
    expect(previewAppHome({})).toBeUndefined();
    // What the review found: nothing asks for the installed home's token from a preview's session.
    expect(classifyCommand(`cat ${APP}/install-token`, ctx).risky).toBe(false);
    expect(classifyRead(`${APP}/codeden.db`, ctx).risky).toBe(false);
  });
});

describe("inside a preview, the installed app's home", () => {
  it("asks at every level before any command reaches it", () => {
    inPreview();
    for (const command of TAKEOVER) {
      expect(asksEveryLevel(classifyCommand(command, ctx)), command).toBe(true);
    }
  });

  it("asks before a file tool reads, writes, lists or searches it", () => {
    inPreview();
    for (const file of [
      "install-token",
      "codeden.db",
      "runner/runner.json",
      "remote-access.json",
    ]) {
      expect(asksEveryLevel(classifyRead(`${APP}/${file}`, ctx)), file).toBe(true);
      expect(asksEveryLevel(classifyWrite(`${APP}/${file}`, ctx)), file).toBe(true);
    }
    expect(asksEveryLevel(classifyGlob("*", APP, ctx))).toBe(true);
    expect(asksEveryLevel(classifyGlob("/home/me/.c*/*", undefined, ctx))).toBe(true);
    expect(
      asksEveryLevel(assessClaudeTool("Read", { file_path: `${APP}/install-token` }, ctx)),
    ).toBe(true);
    expect(asksEveryLevel(assessClaudeTool("Grep", { pattern: "x", path: "/home/me" }, ctx))).toBe(
      true,
    );
    expect(
      asksEveryLevel(assessClaudeTool("Grep", { pattern: "x", path: APP, glob: "install-*" }, ctx)),
    ).toBe(true);
  });

  it("asks for the preview's project clones too, which are the installed app's folder", () => {
    inPreview();
    expect(asksEveryLevel(classifyCommand(`cat ${CLONE}/README.md`, ctx))).toBe(true);
  });
});

describe("inside a preview, the preview's own home and worktree", () => {
  it("still asks for the preview's own credentials and home", () => {
    inPreview();
    for (const command of [
      `cat ${PREVIEW_HOME}/install-token`,
      "cat $CODEDEN_HOME/install-token",
      `ls ${PREVIEW_HOME}`,
    ]) {
      expect(asksEveryLevel(classifyCommand(command, ctx)), command).toBe(true);
    }
  });

  it("leaves the session's own worktree as free as before", () => {
    inPreview();
    for (const command of [
      "cat README.md",
      "ls -la",
      "pnpm test",
      `cat ${WORKTREE}/package.json`,
      "echo x > notes.txt",
      "rm -rf build",
      "git status",
      "grep -r TODO src",
    ]) {
      vi.unstubAllEnvs();
      const before = classifyCommand(command, ctx);
      inPreview();
      expect(classifyCommand(command, ctx), command).toEqual(before);
    }
    expect(classifyWrite(`${WORKTREE}/src/a.ts`, ctx).risky).toBe(false);
    expect(classifyRead(`${WORKTREE}/src/a.ts`, ctx).risky).toBe(false);
    expect(assessClaudeTool("Grep", { pattern: "x" }, ctx).risky).toBe(false);
  });
});

describe("the second reading", () => {
  it("only adds: the first verdict is kept unless the second is more severe", () => {
    const env = { CODEDEN_HARDEN_PREVIEW_APP_HOME: APP };
    const safe: RiskAssessment = { risky: false };
    const asks: RiskAssessment = { risky: true, action: "outside_worktree", reason: "x" };
    const guard: RiskAssessment = { risky: true, action: "secrets", reason: "g", codeden: true };
    const judge = (first: RiskAssessment, second: RiskAssessment) => (c: RiskContext) =>
      c.codedenHome === APP ? second : first;
    expect(withPreviewGuard(ctx, judge(asks, safe), env)).toBe(asks);
    expect(withPreviewGuard(ctx, judge(asks, guard), env)).toBe(guard);
    expect(withPreviewGuard(ctx, judge(safe, safe), env)).toEqual(safe);
    expect(withPreviewGuard(ctx, judge(guard, asks), env)).toBe(guard);
    // Outside a preview, and when the session's home is the app's own, one reading only.
    const once = vi.fn(() => safe);
    withPreviewGuard(ctx, once, {});
    withPreviewGuard({ ...ctx, codedenHome: APP }, once, env);
    expect(once).toHaveBeenCalledTimes(2);
  });

  it("takes only an absolute folder from the variable", () => {
    expect(previewAppHome({ CODEDEN_HARDEN_PREVIEW_APP_HOME: "relative/home" })).toBeUndefined();
    expect(previewAppHome({ CODEDEN_HARDEN_PREVIEW_APP_HOME: "  " })).toBeUndefined();
    expect(previewAppHome({ CODEDEN_HARDEN_PREVIEW_APP_HOME: APP })).toBe(APP);
  });
});
