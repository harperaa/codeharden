import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_MOVED, TOO_MANY_FOLDERS } from "../src/harden/moved-folders";
import { asksAtEveryLevel, type RiskAssessment, touchesCodeden } from "../src/policy/assessment";
import {
  EXTRA_WORK_PER_CHAR,
  extraWorkLimit,
  extraWorkSpent,
  MAX_WORK_CHARS,
  workSpent,
} from "../src/policy/harden-scan";
import { classifyCommand, classifyRead, type RiskContext } from "../src/policy/risk";

/**
 * CodeHarden: the work one judgement's extra readings take (`spendExtra` in
 * `src/policy/harden-scan.ts`), counted rather than timed: a command with many words run in many
 * folders, in each kind of context (a made-up Linux or macOS one, real folders on this machine,
 * and a prod preview, read twice), stays within its limit and asks; ordinary commands stay
 * allowed within it; and what the cheaper readings skip still asks where it reaches the home.
 */

const [credential = ""] = CODEDEN_CREDENTIAL_FILES;
const asks = (r: RiskAssessment) => r.risky && asksAtEveryLevel(r);

const linux: RiskContext = {
  cwd: "/home/me/.codeden/wt/proj/s1",
  home: "/home/me",
  codedenHome: "/home/me/.codeden",
  platform: "linux",
  tempRoots: ["/tmp"],
  env: {},
};
const mac: RiskContext = {
  cwd: "/Users/me/.codeden/wt/proj/s1",
  home: "/Users/me",
  codedenHome: "/Users/me/.codeden",
  platform: "darwin",
  tempRoots: ["/private/tmp"],
  env: {},
};
const PREVIEW_APP = "/Users/me/.codeharden";
const preview: RiskContext = {
  cwd: `${PREVIEW_APP}/harden-prod-previews/s1/home/wt/proj/s2`,
  home: "/Users/me",
  codedenHome: `${PREVIEW_APP}/harden-prod-previews/s1/home`,
  platform: "darwin",
  tempRoots: ["/private/tmp"],
  env: {},
};

/** `count` commands, each run in `folders` folders, each naming `words` paths. */
function manyFolders(count: number, folders: number, words: number): string {
  return Array.from({ length: count }, (_, c) => {
    const paths = Array.from({ length: words }, (_, w) => `a/a/x${c * 1000 + w}`);
    return `tar ${"-C a ".repeat(folders)}-cf - ${paths.join(" ")}`;
  }).join("; ");
}

/** The longest single charge of `spendExtra` (re-reading the command from one more folder). */
const oneCharge = (cmd: string) => EXTRA_WORK_PER_CHAR * cmd.length;

/** Judges `cmd` in `ctx`, and checks that its work stayed within the judgement's limits. */
function judged(cmd: string, ctx: RiskContext): RiskAssessment {
  const verdict = classifyCommand(cmd, ctx);
  expect(extraWorkSpent(), cmd.slice(0, 60)).toBeLessThanOrEqual(
    extraWorkLimit(cmd) + oneCharge(cmd),
  );
  expect(workSpent()).toBeLessThanOrEqual(MAX_WORK_CHARS);
  return verdict;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

// Real folders on this machine: the reading by real paths runs for POSIX ones here.
describe.skipIf(process.platform === "win32")("the work of a judgement", () => {
  let root = "";
  let real: RiskContext;
  const files = Array.from({ length: 600 }, (_, i) => `f${i}.ts`);
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "harden-work-")));
    const home = path.join(root, "me");
    const app = path.join(home, ".codeden");
    const wt = path.join(app, "wt", "proj", "s1");
    mkdirSync(path.join(wt, ..."a/a/a/a/a/a/a/a/a/a".split("/")), { recursive: true });
    mkdirSync(path.join(wt, "src"), { recursive: true });
    mkdirSync(path.join(wt, "sub"), { recursive: true });
    for (const file of files) writeFileSync(path.join(wt, "src", file), "");
    writeFileSync(path.join(app, credential), "made-up");
    symlinkSync(app, path.join(wt, "sub", "link"));
    symlinkSync(home, path.join(wt, "up"));
    real = { cwd: wt, home, codedenHome: app, platform: process.platform, tempRoots: [], env: {} };
    // A project folder outside the app's home, where `..` from it reaches nothing of the home.
    const project = path.join(home, "project");
    mkdirSync(path.join(project, "sub", "deep"), { recursive: true });
    symlinkSync(app, path.join(project, "sub", "link"));
    own = { ...real, cwd: project };
  });
  let own: RiskContext;
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** Each kind of context, by name; inside a prod preview its variable is set. */
  function contextOf(name: string): RiskContext {
    if (name === "prod preview") vi.stubEnv("CODEDEN_HARDEN_PREVIEW_APP_HOME", PREVIEW_APP);
    return ({ linux, darwin: mac, "real folders": real, "prod preview": preview } as const)[
      name as "linux"
    ];
  }
  const CONTEXTS = ["linux", "darwin", "real folders", "prod preview"];

  describe.each(CONTEXTS)("in a %s context", (name) => {
    it(`stays within its limit for many words in more than ${MAX_MOVED} folders, and asks`, () => {
      // Ten commands of 260 words each, each run in eight folders.
      expect(judged(manyFolders(10, MAX_MOVED, 260), contextOf(name))).toEqual(TOO_MANY_FOLDERS);
    });

    it(`stays within its limit for many words in ${MAX_MOVED} folders`, () => {
      const ctx = contextOf(name);
      for (const cmd of [manyFolders(1, MAX_MOVED, 1_500), manyFolders(2, MAX_MOVED / 2, 600)]) {
        // Allowed when its folders were read to the end; asked when the work ran out first.
        expect(touchesCodeden(judged(cmd, ctx))).toBe(false);
      }
    });

    it(`stays within its limit for a word that climbs, in ${MAX_MOVED} folders`, () => {
      const ctx = contextOf(name);
      // The words that climb are read again in full from each folder; the others as the folder
      // needs. `../x` is in the app's home here (the worktree is inside it), as on `harden`.
      const words = Array.from({ length: 1_500 }, (_, j) => `a/a/y${j}`).join(" ");
      const cmd = `tar ${"-C a ".repeat(MAX_MOVED)}-cf - ../x ${words}`;
      expect(touchesCodeden(judged(cmd, ctx))).toBe(true);
      // Only the climbing part is read in full: well under one full reading per folder.
      expect(extraWorkSpent()).toBeLessThan(extraWorkLimit(cmd));
    });

    // The larger sizes of these are judged in `harden-judgement-bounds` and `-limits`.
    it("stays within its limit for the inputs of earlier bounds", () => {
      const ctx = contextOf(name);
      for (const cmd of [
        "make -C ".repeat(300),
        "tar x ".repeat(300),
        `cat ${"a/".repeat(15_000)}x`,
        `cat ${Array.from({ length: 1_000 }, (_, j) => `w${j.toString(36)}`).join(" ")}`,
        `git ${"-C a ".repeat(200)}status`,
      ]) {
        judged(cmd, ctx);
      }
    });

    it("leaves ordinary commands allowed, within their limit", () => {
      const ctx = contextOf(name);
      for (const cmd of [
        "git status",
        `cat ${files.map((file) => `src/${file}`).join(" ")}`,
        `tar -C src -czf /tmp/out.tgz ${files.join(" ")}`,
        Array.from(
          { length: 4 },
          (_, n) => `tar -C src -czf /tmp/${n}.tgz ${files.slice(0, 150).join(" ")}`,
        ).join("; "),
        `git ${Array.from({ length: MAX_MOVED }, (_, n) => `-C a${"/a".repeat(n)}`).join(" ")} status`,
      ]) {
        expect(asks(judged(cmd, ctx)), cmd.slice(0, 60)).toBe(false);
      }
      // A file tool's judgement has a limit of its own.
      const file = path.join(ctx.cwd, "src", "f1.ts");
      expect(classifyRead(file, ctx).risky).toBe(false);
      expect(extraWorkSpent()).toBeLessThanOrEqual(extraWorkLimit(file));
    });
  });

  it("still asks where a folder it skips or reads on disk only reaches the home", () => {
    for (const cmd of [
      // A link inside a folder of the worktree that leads into the app's home.
      `tar -C sub -cf - link/${credential}`,
      `tar -C src -cf - ../sub/link/${credential}`,
      // A link in the worktree to the folder above the app's home, as a folder to run in.
      `tar -C up -cf - .codeden/${credential}`,
      `git -C up diff --no-index .codeden/${credential} /dev/null`,
    ]) {
      expect(touchesCodeden(judged(cmd, real)), cmd).toBe(true);
    }
    // A word that climbs out of the folder it is read from, to a link there into the home.
    for (const cmd of [
      `tar -C sub/deep -cf - ../link/${credential}`,
      `git -C sub/deep diff --no-index x/../../link/${credential} /dev/null`,
    ]) {
      expect(touchesCodeden(judged(cmd, own)), cmd).toBe(true);
    }
    expect(touchesCodeden(judged(`tar -C sub/deep -cf - ../x ./y`, own))).toBe(false);
    // The home written in another case, from a folder above it.
    for (const cmd of [
      `tar -C ~ -cf - .CODEDEN/${credential}`,
      `git -C .. -C ../../.. diff --no-index .CodeDen/${credential} /dev/null`,
    ]) {
      expect(touchesCodeden(judged(cmd, mac)), cmd).toBe(true);
    }
    vi.stubEnv("CODEDEN_HARDEN_PREVIEW_APP_HOME", PREVIEW_APP);
    expect(touchesCodeden(judged(`tar -C ~ -cf - .CodeHarden/${credential}`, preview))).toBe(true);
  });
});
