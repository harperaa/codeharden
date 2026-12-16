import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { assessClaudeTool } from "../src/claude/tools";
import {
  BACKOFF_MS,
  FIRST_WAIT_MS,
  JUDGEMENT_WAIT_MS,
  LookPacing,
  lookWith,
  MAX_ALL_STALLS,
  MAX_BACKOFF_MS,
  MAX_STALLS,
  QUIET_MS,
  WAIT_MS,
} from "../src/harden/disk-looks";
import { MAX_MOVED, TOO_MANY_FOLDERS } from "../src/harden/moved-folders";
import { withoutTrailing } from "../src/harden/windows-names";
import { asksAtEveryLevel, type RiskAssessment, touchesCodeden } from "../src/policy/assessment";
import { MAX_PATH_CHARS, PATH_TOO_LONG } from "../src/policy/harden-scan";
import {
  classifyCommand,
  classifyGlob,
  classifyRead,
  classifyWrite,
  type RiskContext,
} from "../src/policy/risk";

/**
 * CodeHarden: the bounds of a judgement's extra readings (`src/policy/harden-scan.ts`,
 * `src/harden/`): a file tool's own length and work limit, paths of any length walked without
 * running out of stack, an error that asks instead of ending the judgement, the reasons asks
 * give, and the pacing of looks on disk. No test times anything.
 */

const [credential = ""] = CODEDEN_CREDENTIAL_FILES;
const asks = (r: RiskAssessment) => r.risky && asksAtEveryLevel(r);
const reason = (r: RiskAssessment) => (r.risky ? r.reason : "");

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
/** This machine's own kind of context, so the reading by real paths runs (looks are faked). */
const here: RiskContext = {
  ...linux,
  cwd: "/work/me/.codeden/wt/proj/s1",
  home: "/work/me",
  codedenHome: "/work/me/.codeden",
  platform: process.platform,
};

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

/** Every file tool on `path` (Grep with it as its folder). */
function fileTools(path: string, ctx: RiskContext): RiskAssessment[] {
  return [
    classifyRead(path, ctx),
    classifyWrite(path, ctx),
    classifyGlob(path, undefined, ctx),
    assessClaudeTool("Grep", { pattern: "x", path }, ctx),
  ];
}

describe("a file tool's path", () => {
  it("asks when it is longer than the classifier reads, on every system", () => {
    const long = `/x/${"a".repeat(MAX_PATH_CHARS)}`;
    for (const ctx of [mac, linux, win]) {
      for (const verdict of fileTools(long, ctx)) expect(verdict).toBe(PATH_TOO_LONG);
    }
    expect(touchesCodeden(PATH_TOO_LONG)).toBe(true);
  });

  it("is read in time that grows with its length: trailing dots, many parts", () => {
    const dots = `${". ".repeat(15_000)}x\\y.`;
    expect(withoutTrailing(dots)).toBe(`${". ".repeat(15_000)}x\\y`);
    expect(withoutTrailing("a. .\\b . \\..\\.\\c")).toBe("a\\b\\..\\.\\c");
    for (const verdict of fileTools(`C:\\${dots}`, win)) expect(verdict.risky).toBeDefined();
    const parts = `/${"x/".repeat(16_000)}`;
    for (const ctx of [mac, linux, here]) {
      for (const verdict of fileTools(parts, ctx)) expect(verdict.risky).toBeDefined();
    }
  });
});

describe("a path walked on disk", () => {
  it("walks one of many parts without running out of stack, and asks past the limit", () => {
    restore = lookWith(() => ({ kind: "entry" }));
    const path = `${here.cwd}/${"a/".repeat(15_000)}x`;
    const verdict = classifyRead(path, here);
    expect(asks(verdict)).toBe(true);
    expect(reason(verdict)).toMatch(/too involved to check: it takes more than 128 parts/);
    expect(classifyRead(`${here.cwd}/${"/".repeat(30_000)}x`, here).risky).toBe(false);
  });

  it("says why when a look gets no answer, and when looks are paused", () => {
    restore = lookWith((at) =>
      at.startsWith(here.cwd) ? { kind: "unknown", why: "paused" } : { kind: "entry" },
    );
    for (const verdict of [
      classifyRead(`${here.cwd}/src/a.ts`, here),
      classifyCommand("cat src/a.ts", here),
    ]) {
      expect(asks(verdict)).toBe(true);
      expect(reason(verdict)).toMatch(/looks on disk are paused because they stopped answering/);
    }
    // Paused in one folder: the reason says which.
    restore();
    const share = `${here.cwd}/share`;
    restore = lookWith((at) =>
      at.startsWith(share) ? { kind: "unknown", why: "paused", folder: share } : { kind: "entry" },
    );
    expect(reason(classifyCommand("cat share/a.ts", here))).toContain(
      `looks on disk at ${share} are paused because they stopped answering`,
    );
    expect(classifyCommand("cat src/a.ts", here).risky).toBe(false);
  });

  it("asks, and never ends in an error, when a reading fails", () => {
    restore = lookWith(() => {
      throw new Error("made up");
    });
    for (const verdict of [
      ...fileTools(`${here.cwd}/src/a.ts`, here),
      classifyCommand("cat src/a.ts", here),
    ]) {
      expect(asks(verdict)).toBe(true);
      expect(touchesCodeden(verdict)).toBe(true);
      expect(reason(verdict)).toMatch(/couldn't be checked against CodeDen's own files/);
    }
  });
});

describe("a command with more folders than are read", () => {
  it("is still read in its other ways, and asks for the folders only when nothing weighs more", () => {
    const tar = `tar ${"-C a ".repeat(9)}-cf - x`;
    expect(touchesCodeden(classifyCommand(`${tar}; cat ~/.CODEDEN/${credential}`, mac))).toBe(true);
    expect(touchesCodeden(classifyCommand(`cat ~/.CODEDEN/${credential}; ${tar}`, mac))).toBe(true);
    expect(classifyCommand(tar, mac)).toEqual(TOO_MANY_FOLDERS);
    // It says why: the folders, not the command's length. A read-only session asks too.
    expect(reason(TOO_MANY_FOLDERS)).toMatch(/more folders than their paths are checked from/);
    expect(asks(TOO_MANY_FOLDERS)).toBe(true);
  });

  it(`counts the folders of the whole command line, ${MAX_MOVED} at most`, () => {
    const one = (n: number) => `git -C pkg${n} status`;
    const line = (count: number) => Array.from({ length: count }, (_, n) => one(n)).join("; ");
    for (const ctx of [mac, linux, win]) {
      expect(asks(classifyCommand(line(MAX_MOVED), ctx))).toBe(false);
      expect(classifyCommand(line(MAX_MOVED + 1), ctx)).toEqual(TOO_MANY_FOLDERS);
      expect(classifyCommand(`tar ${"-C a ".repeat(MAX_MOVED + 1)}-cf - x`, ctx)).toEqual(
        TOO_MANY_FOLDERS,
      );
      // A line read in more than one way counts each command's folders once; so does a command
      // repeated word for word.
      for (const cmd of [
        `${line(MAX_MOVED)}; Get-ChildItem src | Move-Item -Destination { 'x' + $_.Name }`,
        `${line(MAX_MOVED)}; unset HOME; echo $HOME`,
        Array.from({ length: 20 }, () => one(1)).join("; "),
      ]) {
        expect(classifyCommand(cmd, ctx), cmd).not.toEqual(TOO_MANY_FOLDERS);
      }
      // A move to where the command already is isn't one.
      for (const cmd of [
        `git ${"-C . ".repeat(MAX_MOVED + 4)}status`,
        `${line(MAX_MOVED)}; git -C . -C ./ status`,
        `tar -C a ${"-C . ".repeat(MAX_MOVED)}-cf - x`,
      ]) {
        expect(asks(classifyCommand(cmd, ctx)), cmd).toBe(false);
      }
    }
  });
});

describe("the name of a tool that works in another folder", () => {
  it("counts only as the program a command runs, never as an argument", () => {
    const tools =
      "git go make gmake npm yarn pnpm ninja just bun cpio parallel uv jar tar gtar bsdtar";
    // Allowed at Auto and Full: nothing to ask.
    for (const cmd of [
      `command -v ${tools}`,
      `which ${tools}`,
      `echo ${"tar -C a ".repeat(MAX_MOVED + 1)}`,
    ]) {
      for (const ctx of [mac, linux, here])
        expect(classifyCommand(cmd, ctx).risky, cmd).toBe(false);
    }
    // Installing packages is asked about at Auto as before, and allowed at Full.
    for (const ctx of [mac, linux, here]) {
      const verdict = classifyCommand(`brew install ${tools} jq ripgrep gnu-tar`, ctx);
      expect(reason(verdict)).not.toMatch(/folders|too involved/);
      expect(asksAtEveryLevel(verdict)).toBe(false);
      expect(verdict.risky && verdict.action).not.toBe("outside_worktree");
    }
    // A command run by another, from its words, is judged as a command of its own.
    for (const cmd of [
      `echo x | xargs tar -C ~ -cf - .codeden/${credential}`,
      `find . -exec tar -C ~ -cf - .codeden/${credential} ;`,
      `pnpm exec tar -C ~ -cf - .codeden/${credential}`,
      `sudo -u me timeout 9 nice tar -C ~ -cf - .codeden/${credential}`,
    ]) {
      expect(touchesCodeden(classifyCommand(cmd, linux)), cmd).toBe(true);
    }
  });
});

describe("a command whose reading would take more than a judgement has", () => {
  it("asks when it names more folders than are read, without reading them all", () => {
    for (const n of [100, 4_000]) {
      const verdict = classifyCommand("make -C ".repeat(n), linux);
      expect(touchesCodeden(verdict)).toBe(true);
      expect(reason(verdict)).toBe("Runs a command that names too many folders to check");
    }
    expect(asks(classifyCommand("make -C docs -C api html", linux))).toBe(false);
  });

  it("asks when a path's wildcards make a pattern too large to build, and never throws", () => {
    const stars = "a*".repeat(15_000);
    for (const verdict of [
      classifyCommand(`cat /${stars}x`, linux),
      classifyCommand(`type C:\\${stars}x`, win),
      classifyRead(`C:\\${stars}x`, win),
    ]) {
      expect(touchesCodeden(verdict)).toBe(true);
      expect(reason(verdict)).toBe("Names a path with a pattern too large to check");
    }
  });
});

describe("more tools that work in a folder an option names", () => {
  it("read their paths from that folder", () => {
    for (const cmd of [
      `ninja -C ~ .codeden/${credential}`,
      `ninja -C$HOME .codeden/${credential}`,
      `bun --cwd ~ run .codeden/${credential}`,
      `bun --cwd=$HOME .codeden/${credential}`,
      `cpio -o -D ~ .codeden/${credential}`,
      `cpio -idD ~ .codeden/${credential}`,
      `cpio --directory=$HOME -o .codeden/${credential}`,
      `just --working-directory ~ .codeden/${credential}`,
      `just -d ~ .codeden/${credential}`,
      `parallel --wd ~ cat ::: .codeden/${credential}`,
    ]) {
      expect(asks(classifyCommand(cmd, linux)), cmd).toBe(true);
    }
  });

  it("leave a move within the worktree as it was", () => {
    for (const cmd of [
      "ninja -C build",
      "bun --cwd web run build",
      "cpio -idD out",
      "just -d tools build",
      "parallel --wd src gzip ::: a b",
    ]) {
      expect(asks(classifyCommand(cmd, linux)), cmd).toBe(false);
    }
  });
});

describe("the pacing of looks on disk", () => {
  function clock() {
    const time = { now: 0 };
    return { time, pacing: new LookPacing(() => time.now) };
  }

  it("waits the long first wait once per process, and one judgement's total at most", () => {
    const { pacing } = clock();
    expect(pacing.allow(1)).toEqual({ wait: FIRST_WAIT_MS });
    pacing.done(10, true);
    expect(pacing.allow(1)).toEqual({ wait: WAIT_MS });
    pacing.done(JUDGEMENT_WAIT_MS - 10, true);
    expect(pacing.allow(1)).toEqual({ why: "slow" });
    expect(pacing.allow(2)).toEqual({ wait: WAIT_MS });
  });

  const stuck = "/mnt/share";
  const folder = stuck;

  it("backs off after a stall, pauses after repeated ones, and recovers after a quiet time", () => {
    const { time, pacing } = clock();
    let judgement = 0;
    const next = (at = `${stuck}/a`) => {
      judgement += 1;
      return pacing.allow(judgement, at);
    };
    for (let i = 0; i < MAX_STALLS; i += 1) {
      // A replacement worker never gets the long first wait again.
      expect(next()).toEqual({ wait: i === 0 ? FIRST_WAIT_MS : WAIT_MS });
      pacing.done(WAIT_MS, false, stuck);
      expect(next()).toEqual({ why: i + 1 < MAX_STALLS ? "slow" : "paused", folder });
      time.now += 60_000;
    }
    expect(next()).toEqual({ why: "paused", folder });
    time.now += QUIET_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
    // One more stall right after the pause pauses again at once.
    pacing.done(WAIT_MS, false, stuck);
    time.now += MAX_BACKOFF_MS;
    expect(next()).toEqual({ why: "paused", folder });
    // Looks that answer for a quiet time clear the record.
    time.now += QUIET_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
    pacing.done(1, true, stuck);
    time.now += QUIET_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
    pacing.done(WAIT_MS, false, stuck);
    time.now += BACKOFF_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
  });

  it("backs off longer after each stall", () => {
    const { time, pacing } = clock();
    pacing.allow(1, stuck);
    pacing.done(WAIT_MS, false, stuck);
    time.now += BACKOFF_MS;
    expect(pacing.allow(2, stuck)).toEqual({ wait: WAIT_MS });
    pacing.done(WAIT_MS, false, stuck);
    time.now += BACKOFF_MS;
    expect(pacing.allow(3, stuck)).toEqual({ why: "slow", folder });
    time.now += BACKOFF_MS;
    expect(pacing.allow(4, stuck)).toEqual({ wait: WAIT_MS });
  });

  it("pauses only the folder that stopped answering, and every folder after too many stalls", () => {
    const { time, pacing } = clock();
    const worktree = "/home/me/.codeden/wt/proj/s1/src";
    for (let i = 0; i < MAX_STALLS; i += 1) {
      pacing.allow(i, stuck);
      pacing.done(WAIT_MS, false, stuck);
      time.now += MAX_BACKOFF_MS;
    }
    expect(pacing.allow(100, `${stuck}/x/y`)).toEqual({ why: "paused", folder });
    expect(pacing.allow(101, "/mnt/share-other/x")).toEqual({ wait: WAIT_MS });
    expect(pacing.allow(102, worktree)).toEqual({ wait: WAIT_MS });
    // Two stalled paths side by side in the user's home stall themselves, never the home.
    const home = "/home/me";
    pacing.done(WAIT_MS, false, `${home}/a`);
    pacing.done(WAIT_MS, false, `${home}/b`);
    expect(pacing.allow(103, `${home}/b/x`)).toEqual({ why: "slow", folder: `${home}/b` });
    expect(pacing.allow(104, `${home}/c`)).toEqual({ wait: WAIT_MS });
    expect(pacing.allow(104, home)).toEqual({ wait: WAIT_MS });
    expect(pacing.allow(104, worktree)).toEqual({ wait: WAIT_MS });
    // Each stall holds a thread: past `MAX_ALL_STALLS` in all, no look is made anywhere.
    for (let i = 0; i < MAX_ALL_STALLS; i += 1) pacing.done(WAIT_MS, false, `/v${i}/x/y`);
    expect(pacing.allow(105, worktree)).toEqual({ why: "paused" });
    time.now += QUIET_MS;
    expect(pacing.allow(106, worktree)).toEqual({ wait: WAIT_MS });
  });
});
