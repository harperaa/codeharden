import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { assessClaudeTool } from "../src/claude/tools";
import {
  BACKOFF_MS,
  FIRST_WAIT_MS,
  JUDGEMENT_WAIT_MS,
  LookPacing,
  lookWith,
  MAX_BACKOFF_MS,
  MAX_STALLS,
  QUIET_MS,
  WAIT_MS,
} from "../src/harden/disk-looks";
import { withoutTrailing } from "../src/harden/windows-names";
import { asksAtEveryLevel, type RiskAssessment, touchesCodeden } from "../src/policy/assessment";
import { MAX_PATH_CHARS, PATH_TOO_LONG, TOO_INVOLVED } from "../src/policy/harden-scan";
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
  it("is still read in its other ways, and asks as too involved only when nothing weighs more", () => {
    const tar = `tar ${"-C a ".repeat(9)}-cf - x`;
    expect(touchesCodeden(classifyCommand(`${tar}; cat ~/.CODEDEN/${credential}`, mac))).toBe(true);
    expect(touchesCodeden(classifyCommand(`cat ~/.CODEDEN/${credential}; ${tar}`, mac))).toBe(true);
    expect(classifyCommand(tar, mac)).toEqual(TOO_INVOLVED);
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

  it("backs off after a stall, pauses after repeated ones, and recovers after a quiet time", () => {
    const { time, pacing } = clock();
    let judgement = 0;
    const next = () => {
      judgement += 1;
      return pacing.allow(judgement);
    };
    for (let i = 0; i < MAX_STALLS; i += 1) {
      // A replacement worker never gets the long first wait again.
      expect(next()).toEqual({ wait: i === 0 ? FIRST_WAIT_MS : WAIT_MS });
      pacing.done(WAIT_MS, false);
      expect(next()).toEqual(i + 1 < MAX_STALLS ? { why: "slow" } : { why: "paused" });
      time.now += 60_000;
    }
    expect(next()).toEqual({ why: "paused" });
    time.now += QUIET_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
    // One more stall right after the pause pauses again at once.
    pacing.done(WAIT_MS, false);
    time.now += MAX_BACKOFF_MS;
    expect(next()).toEqual({ why: "paused" });
    // Looks that answer for a quiet time clear the record.
    time.now += QUIET_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
    pacing.done(1, true);
    time.now += QUIET_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
    pacing.done(WAIT_MS, false);
    time.now += BACKOFF_MS;
    expect(next()).toEqual({ wait: WAIT_MS });
  });

  it("backs off longer after each stall", () => {
    const { time, pacing } = clock();
    pacing.allow(1);
    pacing.done(WAIT_MS, false);
    time.now += BACKOFF_MS;
    expect(pacing.allow(2)).toEqual({ wait: WAIT_MS });
    pacing.done(WAIT_MS, false);
    time.now += BACKOFF_MS;
    expect(pacing.allow(3)).toEqual({ why: "slow" });
    time.now += BACKOFF_MS;
    expect(pacing.allow(4)).toEqual({ wait: WAIT_MS });
  });
});
