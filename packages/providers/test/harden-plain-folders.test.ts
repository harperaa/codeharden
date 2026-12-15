import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { foldName } from "../src/harden/name-fold";
import { plainPath, underFolder, wordClimbs } from "../src/harden/plain-folders";
import type { PathContext } from "../src/policy/paths";

/**
 * The name-only shortcuts of the classifier's extra readings (`plain-folders.ts`): which words
 * climb out of a folder, which paths are under a folder, and which paths are plain enough that no
 * check of CodeDen's home can find them. Each context is a new object: the module keeps what it
 * prepared for one by the object.
 */

const posix = (over: Partial<PathContext> = {}): PathContext => ({
  cwd: "/work/me/.codeden/wt/proj/s1",
  home: "/work/me",
  codedenHome: "/work/me/.codeden",
  tempRoots: [],
  env: {},
  platform: "linux",
  ...over,
});

const windows = (over: Partial<PathContext> = {}): PathContext => ({
  cwd: "C:\\Users\\me\\.codeden\\wt\\proj\\s1",
  home: "C:\\Users\\me",
  codedenHome: "C:\\Users\\me\\.codeden",
  tempRoots: [],
  env: {},
  platform: "win32",
  ...over,
});

describe("wordClimbs", () => {
  it("is true for `..` anywhere in a word", () => {
    for (const word of ["..", "../x", "a/../b", "a/..", "--file=../x", "x..y"]) {
      expect(wordClimbs(word, posix()), word).toBe(true);
    }
  });

  it("is true for a wildcard part a shell may match `..` with", () => {
    for (const word of [".*", "a/.*", ".?", "a/.[.]", "--x=.*", "k:.?"]) {
      expect(wordClimbs(word, posix()), word).toBe(true);
    }
  });

  it("is false for plain words, `.`, dot files and trailing slashes", () => {
    for (const word of ["src", "src/", "./src/", ".", "./", ".env", "a/.git/", "a.b/c", "*.ts"]) {
      expect(wordClimbs(word, posix()), word).toBe(false);
    }
  });

  it("on Windows also climbs with a part of dots and spaces, which Windows trims", () => {
    for (const word of ["...", "a\\... \\b", ". .", "x\\ ..\\y", "a/.../"]) {
      expect(wordClimbs(word, windows()), word).toBe(true);
    }
    // A part of a dot and a space climbs only on Windows.
    expect(wordClimbs("a/. /b", windows())).toBe(true);
    expect(wordClimbs("a/. /b", posix())).toBe(false);
    expect(wordClimbs(".\\src", windows())).toBe(false);
  });
});

describe("underFolder", () => {
  it("is true for the folder itself and what is under it, by whole parts", () => {
    const ctx = posix();
    expect(underFolder("/work/a", "/work/a", ctx)).toBe(true);
    expect(underFolder("/work/a/b", "/work/a", ctx)).toBe(true);
    expect(underFolder("/work/a/b", "/work/a/", ctx)).toBe(true);
    expect(underFolder("/work/ab", "/work/a", ctx)).toBe(false);
    expect(underFolder("/work", "/work/a", ctx)).toBe(false);
  });

  it("compares names as given: it doesn't resolve `..` (its callers pass resolved paths)", () => {
    expect(underFolder("/work/a/../b", "/work/a", posix())).toBe(true);
    expect(underFolder(path.posix.resolve("/work/a/../b"), "/work/a", posix())).toBe(false);
  });

  it("tells case apart on POSIX and not on Windows", () => {
    expect(underFolder("/Work/A/b", "/work/a", posix())).toBe(false);
    expect(underFolder("C:\\USERS\\ME\\x", "c:\\users\\me", windows())).toBe(true);
    expect(underFolder("C:\\Users\\mex", "C:\\Users\\me", windows())).toBe(false);
  });

  describe.skipIf(process.platform === "win32")("with a linked parent on disk", () => {
    let root = "";
    beforeAll(() => {
      root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "harden-plain-")));
      mkdirSync(path.join(root, "real", "inside"), { recursive: true });
      symlinkSync(path.join(root, "real"), path.join(root, "link"));
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("is a comparison of names: a path through a link is under the link, not its target", () => {
      const ctx = posix({ cwd: root });
      const through = path.join(root, "link", "inside");
      expect(underFolder(through, path.join(root, "link"), ctx)).toBe(true);
      expect(underFolder(through, path.join(root, "real"), ctx)).toBe(false);
      // Where it leads on disk is the walk's to tell (`disk-walk.ts`).
      expect(underFolder(realpathSync(through), path.join(root, "real"), ctx)).toBe(true);
    });
  });
});

describe("plainPath", () => {
  it("is true for a plain path outside CodeDen's home, or in the session's own worktree", () => {
    const ctx = posix();
    for (const folded of [false, true]) {
      expect(plainPath("/work/me/project/src/a.ts", ctx, folded)).toBe(true);
      expect(plainPath("/tmp/x", ctx, folded)).toBe(true);
      expect(plainPath("/work/me/.codeden/wt/proj/s1/src/a.ts", ctx, folded)).toBe(true);
    }
  });

  it("is false for a wildcard, a variable or a quote", () => {
    for (const abs of [
      "/work/*.ts",
      "/work/a?",
      "/work/[ab]",
      "/work/{a,b}",
      "/work/$HOME",
      "/work/%X%",
      "/work/~x",
      "/work/'a'",
    ]) {
      for (const folded of [false, true]) {
        expect(plainPath(abs, posix(), folded), abs).toBe(false);
      }
    }
  });

  it("is false for a backslash on POSIX, and for Windows' other forms on Windows", () => {
    expect(plainPath("/work/a\\b", posix(), false)).toBe(false);
    for (const abs of [
      "\\\\?\\C:\\work\\a",
      "\\\\host\\share\\a",
      "C:\\work\\a.\\b",
      "C:\\work\\a \\b",
      "C:\\work\\a.txt:stream",
    ]) {
      for (const folded of [false, true]) {
        expect(plainPath(abs, windows(), folded), abs).toBe(false);
      }
    }
    expect(plainPath("C:\\work\\a\\b.txt", windows(), false)).toBe(true);
  });

  it("is false in CodeDen's home outside the session's own folders", () => {
    const ctx = posix();
    for (const abs of [
      "/work/me/.codeden/install-token",
      "/work/me/.codeden/runner/runner.json",
      "/work/me/.codeden/wt/proj/s2/x",
      "/work/me/.codeden/wt",
      "/work/me/.codeden/anything",
    ]) {
      expect(plainPath(abs, ctx, false), abs).toBe(false);
      expect(plainPath(foldName(abs), ctx, true), abs).toBe(false);
    }
  });

  it("is false for the home itself and every folder above it", () => {
    const ctx = posix();
    for (const abs of ["/work/me/.codeden", "/work/me", "/work", "/"]) {
      expect(plainPath(abs, ctx, false), abs).toBe(false);
      expect(plainPath(abs, ctx, true), abs).toBe(false);
    }
  });

  it("catches a case-only difference in the folded form, which the form as written can't", () => {
    const ctx = posix({ platform: "darwin" });
    const upper = "/work/me/.CODEDEN/install-token";
    // As written, on names that tell case apart, it isn't the home.
    expect(plainPath(upper, ctx, false)).toBe(true);
    // Folded, as a case-insensitive disk compares it, it is.
    expect(plainPath(foldName(upper), ctx, true)).toBe(false);
    // A home whose own name has capitals is found in the folded form too.
    const capital = posix({
      platform: "darwin",
      codedenHome: "/work/me/CodeDen",
      cwd: "/work/me/CodeDen/wt/p/s1",
    });
    expect(plainPath(foldName("/work/me/codeden/install-token"), capital, true)).toBe(false);
    expect(plainPath(foldName("/work/me/CODEDEN/wt/p/s1/a"), capital, true)).toBe(true);
  });

  it("on Windows compares without regard to case in both forms", () => {
    const ctx = windows();
    const token = "c:\\users\\ME\\.CodeDen\\install-token";
    expect(plainPath(token, ctx, false)).toBe(false);
    expect(plainPath(foldName(token), ctx, true)).toBe(false);
    expect(plainPath("C:\\USERS\\ME\\.CODEDEN\\WT\\PROJ\\S1\\a.ts", ctx, false)).toBe(true);
  });

  it("gives a worktree that holds a credential folder no own folders", () => {
    // A worktree at the home's top level is the folder of its credential files: nothing in it is
    // plain, since a copy of a credential file there would be in it.
    const ctx = posix({ cwd: "/work/me/.codeden/runner" });
    expect(plainPath("/work/me/.codeden/runner/a.ts", ctx, false)).toBe(false);
    const top = posix({ cwd: "/work/me/.codeden/s1" });
    expect(plainPath("/work/me/.codeden/s1/a.ts", top, false)).toBe(false);
  });
});
