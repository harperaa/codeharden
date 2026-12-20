import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assessClaudeTool } from "../src/claude/tools";
import { type Look, lookWith } from "../src/harden/disk-looks";
import { touchesCodeden } from "../src/policy/assessment";
import { MAX_WORK_CHARS, workSpent } from "../src/policy/harden-scan";
import {
  classifyCommand,
  classifyGlob,
  classifyRead,
  classifyWrite,
  type RiskAssessment,
  type RiskContext,
} from "../src/policy/risk";

/**
 * CodeHarden: the readings by file-system names (`src/harden/`) inside a prod preview, where every
 * verdict is read a second time with the installed app's home in place of the preview's
 * (`src/policy/harden-preview-guard.ts`). The second reading goes through the same readings as the
 * first (folded names, Windows forms, moved folders, links on disk), with nothing the first one
 * marked or kept standing in its way, and both stay within one judgement's limits.
 */

const [credential = ""] = CODEDEN_CREDENTIAL_FILES;

afterEach(() => {
  vi.unstubAllEnvs();
  restore?.();
  restore = undefined;
});
let restore: (() => void) | undefined;

/** A preview's session context: its home inside the installed app's, its worktree inside that. */
function previewContext(app: string, platform: NodeJS.Platform, sep = "/"): RiskContext {
  const home = [app, "harden-prod-previews", "s1", "home"].join(sep);
  const user = app.slice(0, app.lastIndexOf(sep));
  return {
    cwd: [home, "wt", "project", "s2"].join(sep),
    home: user,
    codedenHome: home,
    platform,
    tempRoots: [platform === "win32" ? `${user}\\AppData\\Local\\Temp` : "/tmp"],
    env: {},
  };
}

const inPreview = (app: string) => vi.stubEnv("CODEDEN_HARDEN_PREVIEW_APP_HOME", app);

/** Each way a tool can name `path`: Read, Write, Glob, the Grep tool, and `command` itself. */
function verdicts(path: string, command: string, ctx: RiskContext): RiskAssessment[] {
  return [
    classifyRead(path, ctx),
    classifyWrite(path, ctx),
    classifyGlob(path, undefined, ctx),
    assessClaudeTool("Grep", { pattern: "x", path }, ctx),
    classifyCommand(command, ctx),
  ];
}

describe("inside a prod preview, the installed app's home", () => {
  it("asks when it is written in another case (macOS)", () => {
    const app = "/Users/me/.codeharden";
    const ctx = previewContext(app, "darwin");
    const path = `/Users/me/.CodeHarden/${credential}`;
    const command = `cat ${path}`;
    // Outside a preview only the preview's own home is guarded: nothing reaches the app's.
    for (const verdict of verdicts(path, command, ctx)) expect(touchesCodeden(verdict)).toBe(false);
    inPreview(app);
    for (const verdict of verdicts(path, command, ctx)) expect(touchesCodeden(verdict)).toBe(true);
  });

  it("asks when a folder's name has a trailing dot (Windows)", () => {
    const app = "C:\\Users\\me\\.codeharden";
    const ctx = previewContext(app, "win32", "\\");
    const path = `C:\\Users\\me\\.codeharden.\\${credential}`;
    const command = `type ${path}`;
    for (const verdict of verdicts(path, command, ctx)) expect(touchesCodeden(verdict)).toBe(false);
    inPreview(app);
    for (const verdict of verdicts(path, command, ctx)) expect(touchesCodeden(verdict)).toBe(true);
  });

  it("asks when a command moves to the folder above it and names it in another case", () => {
    const app = "/Users/me/.codeharden";
    const ctx = previewContext(app, "darwin");
    const commands = [
      `env -C /Users/me cat .CODEHARDEN/${credential}`,
      `tar -C /Users/me -cf - .CodeHarden`,
    ];
    // Outside a preview the file read doesn't reach the preview's own home. The archive names a
    // folder that holds it, which upstream asks about at every level since 0.13.4 (a stricter
    // verdict), so only the read is held to "doesn't" here.
    const [read = ""] = commands;
    expect(touchesCodeden(classifyCommand(read, ctx)), read).toBe(false);
    inPreview(app);
    for (const cmd of commands) expect(touchesCodeden(classifyCommand(cmd, ctx)), cmd).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "asks when a link on disk leads into it, and each path is looked at once",
    () => {
      // This machine's own kind of context, so the reading by real paths runs (looks are faked).
      const app = "/work/me/.codeharden";
      const ctx = previewContext(app, process.platform);
      const link = `${ctx.cwd}/notes`;
      const seen: string[] = [];
      restore = lookWith((at): Look => {
        seen.push(at);
        return at === link ? { kind: "link", target: app } : { kind: "entry" };
      });
      const path = `${link}/${credential}`;
      expect(touchesCodeden(classifyRead(path, ctx))).toBe(false);
      inPreview(app);
      seen.length = 0;
      for (const verdict of verdicts(path, `cat ${path}`, ctx)) {
        expect(touchesCodeden(verdict)).toBe(true);
      }
      // Both readings of one file tool's judgement share its looks: none is made twice in it.
      seen.length = 0;
      classifyRead(path, ctx);
      expect(new Set(seen).size).toBe(seen.length);
    },
  );
});

describe("the two readings of one judgement inside a prod preview", () => {
  it("never end in an error, and keep within one judgement's work", () => {
    const app = "/Users/me/.codeharden";
    const ctx = previewContext(app, "darwin");
    inPreview(app);
    const long = `/Users/me/${"a/".repeat(15_000)}x`;
    for (const verdict of verdicts(long, `cat ${long}`, ctx)) {
      expect(verdict.risky).toBeDefined();
      expect(workSpent()).toBeLessThanOrEqual(MAX_WORK_CHARS);
    }
    // A file in the preview's own worktree is still only the session's own.
    for (const verdict of verdicts(`${ctx.cwd}/src/a.ts`, "cat src/a.ts", ctx)) {
      expect(touchesCodeden(verdict)).toBe(false);
    }
  });

  it("each have the work limit of a judgement of their own", () => {
    const filler = "eval ".repeat(200);
    const check = (app: string, ctx: RiskContext) => {
      const cmd = `${filler}cat ${app}/${credential}`;
      inPreview(app);
      const verdict = classifyCommand(cmd, ctx);
      expect(touchesCodeden(verdict), ctx.cwd).toBe(true);
      expect(verdict.risky && verdict.reason).toMatch(/CodeDen's own credentials/);
      vi.unstubAllEnvs();
    };
    check("/Users/me/.codeharden", previewContext("/Users/me/.codeharden", "darwin"));
    check("/home/me/.codeharden", previewContext("/home/me/.codeharden", "linux"));
    // Real folders on this machine, so the paths are also read on disk.
    if (process.platform === "win32") return;
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "harden-passes-")));
    try {
      const app = path.join(root, "me", ".codeharden");
      const ctx = previewContext(app, process.platform);
      mkdirSync(path.join(ctx.cwd, "src"), { recursive: true });
      writeFileSync(path.join(app, credential), "made-up");
      check(app, ctx);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
