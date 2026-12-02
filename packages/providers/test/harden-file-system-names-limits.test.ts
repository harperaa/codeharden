import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type Look, lookHere, lookInWorker, lookWith } from "../src/harden/disk-looks";
import { MAX_STEPS } from "../src/harden/file-system-names";
import { MAX_MOVED } from "../src/harden/moved-folders";
import { asksAtEveryLevel, SAFE, touchesCodeden } from "../src/policy/assessment";
import {
  bounded,
  extraReading,
  extraReadingGaveUp,
  extraReadingMatched,
  extraWorkLimit,
  extraWorkSpent,
  MAX_WORK_CHARS,
  plainReading,
  spend,
  TOO_INVOLVED,
  TOO_INVOLVED_HOME,
  workSpent,
} from "../src/policy/harden-scan";
import {
  classifyCommand,
  classifyRead,
  classifyWrite,
  type RiskAssessment,
  type RiskContext,
} from "../src/policy/risk";

/**
 * CodeHarden: what the readings of `src/harden/file-system-names.ts` and `moved-folders.ts` cost,
 * how long what they find on disk is kept, and the tools that work in a folder an option names.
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

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

/** Looks answered by `answer` instead of the disk, counted. */
function fakeDisk(answer: (at: string) => Look) {
  const seen: string[] = [];
  restore = lookWith((at) => {
    seen.push(at);
    return answer(at);
  });
  return seen;
}

describe("the tools that work in a folder an option names", () => {
  it("read their paths from that folder", () => {
    for (const cmd of [
      `git -C ~ diff --no-index .codeden/${credential} /dev/null`,
      "git -C ~ grep --no-index x .codeden",
      "git -c core.pager=cat -C ~ show HEAD:x .codeden",
      `uv run --directory ~ cat .codeden/${credential}`,
      `uv --directory=$HOME run cat .codeden/${credential}`,
      `pnpm -C ~ exec cat .codeden/${credential}`,
      `pnpm --dir=$HOME exec cat .codeden/${credential}`,
      `npm --prefix ~ exec cat .codeden/${credential}`,
      `yarn --cwd ~ exec cat .codeden/${credential}`,
      `make -C ~ -f .codeden/${credential}`,
      `make -sC ~ -f .codeden/${credential}`,
      `make -j4 --directory=$HOME -f .codeden/${credential}`,
      `go -C ~ run .codeden/${credential}`,
      "jar cf /tmp/x.jar -C ~ .codeden",
    ]) {
      expect(asks(classifyCommand(cmd, linux)), cmd).toBe(true);
    }
  });

  it("leave a move within the worktree, and the same letters elsewhere, as they were", () => {
    for (const cmd of [
      "git -C packages/x status",
      "git commit -C HEAD",
      "uv run --directory api pytest",
      "pnpm -C apps/web build",
      "npm --prefix apps/web test",
      "yarn --cwd web lint",
      "make -C docs html",
      "go -C tools build ./cmd/x",
      "jar cf /tmp/x.jar -C build .",
    ]) {
      expect(
        asks(classifyCommand(cmd, linux)),
        `${cmd} ${JSON.stringify(classifyCommand(cmd, linux))}`,
      ).toBe(false);
    }
  });

  it("read the folder an option names from where the tool starts, never from that folder", () => {
    const here: RiskContext = { ...linux, platform: process.platform };
    fakeDisk(() => ({ kind: "missing" }));
    // From a folder of the worktree, back up to its top: as on `harden`, allowed at every level.
    for (const cmd of [
      "cd src && git -C .. status",
      "cd src && make -C .. build",
      "cd src && pnpm -C .. test",
      "cd src && pnpm --dir=.. test",
      "cd src && npm --prefix .. test",
      "cd src && just -d .. build",
      "cd src && tar -C .. -cf /tmp/x.tar src",
      "cd src && env -C .. ls",
    ]) {
      for (const ctx of [linux, here]) expect(classifyCommand(cmd, ctx).risky, cmd).toBe(false);
    }
    // A folder that really is the app's home still asks, and so does a path read from there.
    for (const cmd of [
      "cd src && git -C ../../../.. status",
      `cd src && git -C ../../../.. diff --no-index ${credential} /dev/null`,
      `cd src && tar -C ../../../.. -cf - ${credential}`,
      `cd src && make -C ../../../.. -f ${credential}`,
    ]) {
      for (const ctx of [linux, here])
        expect(touchesCodeden(classifyCommand(cmd, ctx)), cmd).toBe(true);
    }
  });

  it(`asks when a command moves to more than ${MAX_MOVED} folders, and stops reading`, () => {
    // This machine's own kind of context too, so paths are also read on disk (looks are faked).
    const here: RiskContext = { ...linux, platform: process.platform };
    fakeDisk(() => ({ kind: "missing" }));
    for (const cmd of [
      `${"tar -C a ".repeat(100)}x`,
      `tar ${"-C a ".repeat(200)}-cf - x`,
      `git ${"-C a ".repeat(MAX_MOVED + 1)}status`,
    ]) {
      const folders = cmd.split("-C ").length - 1;
      for (const ctx of [linux, here]) {
        const verdict = classifyCommand(cmd, ctx);
        expect(asks(verdict), cmd).toBe(true);
        // One reading of the command, not one per folder: a few times its own length, plus,
        // where paths are read on disk, a walk of each folder it runs in (`a/a/…`), as written
        // and folded, and the looks that start them.
        const walks = 2 * (folders + 1) * (ctx.cwd.length + 2 * folders + 2) + 1024;
        expect(workSpent(), cmd).toBeLessThan(4 * cmd.length + walks);
      }
    }
    expect(asks(classifyCommand(`git ${"-C a ".repeat(MAX_MOVED)}status`, linux))).toBe(false);
  });

  it("keeps what the command reads where it is when there are too many folders", () => {
    for (const cmd of [
      `git ${"-C a ".repeat(MAX_MOVED + 1)}status > ~/.codeden/${credential}`,
      `tar ${"-C a ".repeat(MAX_MOVED + 1)}-cf - ~/.codeden`,
    ]) {
      expect(touchesCodeden(classifyCommand(cmd, linux)), cmd).toBe(true);
    }
  });

  it("keeps the verdict of the reading without the extra ones when they use up the work", () => {
    const home: RiskAssessment = {
      risky: true,
      action: "outside_worktree",
      reason: "home",
      codeden: true,
    };
    // The work runs out in an extra reading.
    const spendAll = () =>
      extraReading(
        () => spend(MAX_WORK_CHARS + 1),
        () => undefined,
        undefined,
      );
    const verdict = (found: RiskAssessment) => () => {
      if (!plainReading()) spendAll();
      return found;
    };
    expect(bounded(verdict(home), TOO_INVOLVED)).toBe(home);
    expect(bounded(verdict(SAFE), TOO_INVOLVED)).toBe(TOO_INVOLVED);
    // A reading that gives up adds `TOO_INVOLVED`, after what the others found.
    const gaveUp = (found: RiskAssessment) => () => {
      extraReadingGaveUp();
      return found;
    };
    expect(bounded(gaveUp(home), TOO_INVOLVED)).toBe(home);
    expect(bounded(gaveUp(SAFE), TOO_INVOLVED)).toBe(TOO_INVOLVED);
    // What an extra reading found before the work ran out keeps the home's weight.
    expect(
      bounded(() => {
        if (plainReading()) return SAFE;
        extraReadingMatched();
        return spendAll();
      }, TOO_INVOLVED),
    ).toBe(TOO_INVOLVED_HOME);
    expect(touchesCodeden(TOO_INVOLVED_HOME)).toBe(true);
    // Work that runs out outside the extra readings is not read again: the plain reading does it too.
    let plainRuns = 0;
    expect(
      bounded(() => {
        if (plainReading()) plainRuns += 1;
        spend(MAX_WORK_CHARS + 1);
        return SAFE;
      }, TOO_INVOLVED),
    ).toBe(TOO_INVOLVED);
    expect(plainRuns).toBe(0);
    // Other judgements keep their own fallback, read once.
    let runs = 0;
    expect(
      bounded(() => {
        runs += 1;
        spendAll();
        return true;
      }, false),
    ).toBe(false);
    expect(runs).toBe(1);
  });

  it("reads a tool's name only where it is the program, so many of them cost nothing more", () => {
    const cmd = "tar x ".repeat(2_000);
    classifyCommand(cmd, linux);
    expect(workSpent()).toBeLessThan(4 * cmd.length);
    expect(extraWorkSpent()).toBeLessThan(extraWorkLimit(cmd) / 4);
    expect(
      asks(classifyCommand("apt-get install git make tar go uv npm yarn pnpm jar", linux)),
    ).toBe(false);
  });
});

// The reading by real paths runs only for this machine's own paths; these are POSIX ones.
describe.skipIf(process.platform === "win32")("the cost of a reading on disk", () => {
  const here: RiskContext = {
    ...linux,
    cwd: "/work/me/.codeden/wt/proj/s1",
    home: "/work/me",
    codedenHome: "/work/me/.codeden",
    platform: process.platform,
  };

  it(`walks at most ${MAX_STEPS} parts of a path, and asks past that`, () => {
    const seen = fakeDisk(() => ({ kind: "entry" }));
    const word = `${"a/".repeat(800)}${"../".repeat(800)}x`;
    expect(asks(classifyCommand(`cat ${word}`, here))).toBe(true);
    expect(seen.length).toBeLessThan(2 * MAX_STEPS);
    seen.length = 0;
    expect(asks(classifyRead(`${here.cwd}/${word}`, here))).toBe(true);
    // A read is judged several times over (credentials, home), each from the start.
    expect(seen.length).toBeLessThan(8 * MAX_STEPS);
  });

  it("looks once for a long word whose first part isn't there", () => {
    const seen = fakeDisk((at) =>
      at.startsWith(here.cwd) && at !== here.cwd ? { kind: "missing" } : { kind: "entry" },
    );
    const message = `fix: ${"word / ".repeat(2_000)}`;
    expect(asks(classifyCommand(`git commit -m "${message}"`, here))).toBe(false);
    expect(seen.filter((at) => at.startsWith(`${here.cwd}/`)).length).toBeLessThan(8);
  });

  it("looks at no part of a name too long for one", () => {
    const seen = fakeDisk(() => ({ kind: "entry" }));
    expect(classifyCommand(`git commit -m "${"x".repeat(300)}/y"`, here).risky).toBe(false);
    expect(seen.some((at) => at.includes("x".repeat(300)))).toBe(false);
  });

  it("asks when a look gets no answer", () => {
    fakeDisk((at) =>
      at.startsWith(here.cwd) ? { kind: "unknown", why: "slow" } : { kind: "entry" },
    );
    expect(asks(classifyRead(path.join(here.cwd, "src", "a.ts"), here))).toBe(true);
  });

  it("never looks at a network location a link leads to", () => {
    const seen = fakeDisk((at) =>
      at === path.join(here.cwd, "share")
        ? { kind: "link", target: "/net/host/x" }
        : { kind: "entry" },
    );
    classifyCommand("cat share/a/b", here);
    expect(seen.some((at) => at.startsWith("/net"))).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("links made between two judgements", () => {
  // Made in `beforeAll`: a skipped suite's body still runs when tests are collected.
  let root = "";
  let app = "";
  let wt = "";
  // One context for the whole session, as some providers keep it.
  let session: RiskContext;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "harden-later-")));
    const home = path.join(root, "me");
    app = path.join(home, ".codeden");
    wt = path.join(app, "wt", "proj", "s1");
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(app, credential), "made-up");
    symlinkSync("loop-b", path.join(wt, "loop-a"));
    symlinkSync("loop-a", path.join(wt, "loop-b"));
    session = { cwd: wt, home, codedenHome: app, tempRoots: [], env: {} };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("are seen by the next judgement", () => {
    const later = path.join(wt, "later", credential);
    expect(classifyRead(later, session).risky).toBe(false);
    expect(classifyCommand(`cat later/${credential}`, session).risky).toBe(false);
    symlinkSync(app, path.join(wt, "later"));
    expect(asks(classifyRead(later, session))).toBe(true);
    expect(asks(classifyWrite(later, session))).toBe(true);
    expect(asks(classifyCommand(`cat later/${credential}`, session))).toBe(true);
  });

  it("ask when they go round in a loop", () => {
    expect(asks(classifyRead(path.join(wt, "loop-a", "x"), session))).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("a look made by the helper thread", () => {
  it("answers as a look made here", () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "harden-look-")));
    symlinkSync("elsewhere", path.join(root, "link"));
    try {
      for (const at of [root, path.join(root, "link"), path.join(root, "none")]) {
        expect(lookInWorker(at)).toEqual(lookHere(at));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
