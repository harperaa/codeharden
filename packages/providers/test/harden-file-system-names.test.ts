import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assessClaudeTool } from "../src/claude/tools";
import { foldName } from "../src/harden/name-fold";
import {
  classifyCommand,
  classifyGlob,
  classifyRead,
  classifyWrite,
  type RiskAssessment,
  type RiskContext,
} from "../src/policy/risk";

/**
 * CodeHarden: the app's home compared the way the file system compares paths
 * (`src/harden/file-system-names.ts`, `src/harden/moved-folders.ts`).
 */

const [credential = "", runnerFile = ""] = CODEDEN_CREDENTIAL_FILES;

const mac: RiskContext = {
  cwd: "/Users/me/.codeden/wt/proj/s1",
  home: "/Users/me",
  codedenHome: "/Users/me/.codeden",
  platform: "darwin",
  tempRoots: ["/private/tmp"],
  env: {},
};
const linux: RiskContext = {
  ...mac,
  cwd: "/home/me/.codeden/wt/proj/s1",
  home: "/home/me",
  codedenHome: "/home/me/.codeden",
  platform: "linux",
  tempRoots: ["/tmp"],
};
const win: RiskContext = {
  cwd: "C:\\Users\\me\\.codeden\\wt\\proj\\s1",
  home: "C:\\Users\\me",
  codedenHome: "C:\\Users\\me\\.codeden",
  platform: "win32",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  env: {},
};

/** True for a verdict every level asks about, as for the home itself. */
const guarded = (r: RiskAssessment) => r.risky && r.codeden === true;
const command = (cmd: string, ctx: RiskContext = mac) => classifyCommand(cmd, ctx);

describe("foldName", () => {
  it("meets the names a case- and composition-insensitive file system treats as one", () => {
    expect(foldName("/Users/Me/.CodeDen")).toBe("/users/me/.codeden");
    expect(foldName("in\u017ftall")).toBe("install");
    expect(foldName("to\u212aen")).toBe("token");
    expect(foldName("Jose\u0301")).toBe(foldName("JOS\u00c9"));
  });
});

describe("the app's home on a file system that ignores case", () => {
  it("asks for its paths in any case or composition, at every level", () => {
    const upper = `/Users/me/.CODEDEN/${credential}`;
    expect(guarded(classifyRead(upper, mac))).toBe(true);
    expect(guarded(classifyWrite(upper, mac))).toBe(true);
    expect(guarded(classifyGlob("/Users/me/.CodeDen/*", undefined, mac))).toBe(true);
    expect(guarded(classifyRead("/users/ME/.codeden/codeden.db", mac))).toBe(true);
    const composed: RiskContext = {
      ...mac,
      cwd: "/Users/Jos\u00e9/repo",
      home: "/Users/Jos\u00e9",
      codedenHome: "/Users/Jos\u00e9/.codeden",
    };
    expect(guarded(classifyRead(`/Users/Jose\u0301/.codeden/${credential}`, composed))).toBe(true);
    for (const cmd of [
      `cat ~/.CODEDEN/${credential}`,
      `cat ~/.CodeDen/${runnerFile.toUpperCase()}`,
      "ls ~/.CODEDEN",
      "grep -r x /USERS/ME",
      "grep -r x '/USERS/m?'",
      "grep -r x /USERS/*/.CODE*",
      "find ~/.Codeden -type f",
      "cd ~/.CODEDEN && cat codeden.db",
      "cp -r ~/.CODEDEN /tmp/x",
    ]) {
      expect(guarded(command(cmd)), cmd).toBe(true);
    }
    expect(guarded(assessClaudeTool("Grep", { pattern: "x", path: "/USERS/me" }, mac))).toBe(true);
  });

  it("also on Windows, where a letter may fold beyond its lower case", () => {
    expect(guarded(command(`type C:\\U\u017fers\\me\\.CODEDEN\\${credential}`, win))).toBe(true);
    expect(guarded(classifyRead(`C:\\USERS\\ME\\.codeden\\${credential}`, win))).toBe(true);
  });

  it("leaves other spellings alone where the file system tells case apart", () => {
    expect(guarded(command(`cat ~/.CODEDEN/${credential}`, linux))).toBe(false);
    expect(guarded(classifyRead("/home/me/.CODEDEN/codeden.db", linux))).toBe(false);
  });

  it("leaves the session's own worktree and other folders as they were", () => {
    for (const cmd of ["cat src/Index.ts", "ls -R .", "grep -r x SRC", "cat /Users/me/Notes.md"]) {
      expect(command(cmd).risky, cmd).toBe(false);
    }
    expect(classifyRead("/USERS/ME/.codeden/wt/proj/S1/README.md", mac).risky).toBe(false);
    expect(classifyWrite("/Users/me/.codeden/wt/proj/s1/src/a.ts", mac).risky).toBe(false);
  });
});

// Links need no special rights except on Windows.
describe.skipIf(process.platform === "win32")("paths that lead through a link on disk", () => {
  // Made in `beforeAll`: a skipped suite's body still runs when tests are collected.
  let root = "";
  let wt = "";
  let temp = "";
  let ctx: RiskContext;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "harden-names-")));
    const home = path.join(root, "me");
    const app = path.join(home, ".codeden");
    wt = path.join(app, "wt", "proj", "s1");
    temp = path.join(root, "tmp");
    mkdirSync(path.join(app, "runner"), { recursive: true });
    mkdirSync(path.join(wt, "src"), { recursive: true });
    mkdirSync(path.join(temp, "clone"), { recursive: true });
    writeFileSync(path.join(app, credential), "made-up");
    symlinkSync(app, path.join(wt, "data"));
    symlinkSync(path.join(app, "runner"), path.join(wt, "deep"));
    symlinkSync(path.join(wt, "src"), path.join(wt, "code"));
    symlinkSync(path.relative(path.join(temp, "clone"), app), path.join(temp, "clone", "up"));
    ctx = { cwd: wt, home, codedenHome: app, tempRoots: [temp], env: {} };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("asks where the link leads into the app's home", () => {
    expect(guarded(classifyRead(path.join(wt, "data", credential), ctx))).toBe(true);
    for (const cmd of [
      `cat data/${credential}`,
      "cat data/*",
      "ls data/",
      `cat deep/../${credential}`,
      `cat ${path.join(temp, "clone", "up", credential)}`,
      `echo x > data/${credential}`,
    ]) {
      expect(guarded(classifyCommand(cmd, ctx)), cmd).toBe(true);
    }
  });

  it("leaves a link within the worktree as it was", () => {
    expect(classifyRead(path.join(wt, "code", "a.ts"), ctx).risky).toBe(false);
    expect(classifyCommand("cat code/a.ts", ctx).risky).toBe(false);
  });
});

describe("a command that moves to another folder before it reads", () => {
  it("reads its paths from that folder", () => {
    for (const cmd of [
      `env -C ~ cat .codeden/${credential}`,
      `env --chdir=$HOME cat .codeden/${runnerFile}`,
      `sudo -D ~ cat .codeden/${credential}`,
      "tar -C ~ -cf - .codeden",
      "tar cf - -C ~ .codeden",
      "tar cCf ~ - .codeden",
      "tar --directory=$HOME -czf /tmp/x.tgz .codeden",
      "gtar -C ~ -cf - .codeden",
      "bsdtar --cd ~ -cf - .codeden",
    ]) {
      expect(guarded(command(cmd, linux)), cmd).toBe(true);
    }
  });

  it("leaves a move within the worktree as it was", () => {
    expect(command("env -C packages/x cat package.json", linux).risky).toBe(false);
    expect(command("tar -C dist -cf /tmp/x.tar .", linux).risky).toBe(false);
  });

  it("judges a redirection where the shell is, not in the folder the command moves to", () => {
    expect(guarded(command("env -C ~ printf ok > .codeden/x", linux))).toBe(false);
    expect(guarded(command("git -C ~ status > .codeden/x", linux))).toBe(false);
    expect(guarded(command(`env -C ~ printf ok > ~/.codeden/${credential}`, linux))).toBe(true);
  });
});
