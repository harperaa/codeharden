import { delimiter } from "node:path";
import { describe, expect, it } from "vitest";
import {
  gitSupport,
  isSupportedGitVersion,
  parseGitVersion,
} from "../src/harden/prod-preview/git-version";
import type { GroupExec } from "../src/harden/prod-preview/group-exec";

/**
 * Prod preview's checks need git 2.45.1 or newer (`./git-version`): older git ignores
 * `GIT_NO_LAZY_FETCH`, and only 2.45.1 stops an `upload-pack` in the session's repository from
 * fetching a missing object through that repository's own settings.
 */

const supported = (output: string) => {
  const version = parseGitVersion(output);
  return version ? isSupportedGitVersion(version) : null;
};

describe("git's version", () => {
  it("is read from the forms git prints", () => {
    expect(parseGitVersion("git version 2.45.1\n")?.numbers).toEqual([2, 45, 1]);
    expect(parseGitVersion("git version 2.39.5 (Apple Git-154)")?.numbers).toEqual([2, 39, 5]);
    expect(parseGitVersion("git version 2.45.1.windows.1")?.numbers).toEqual([2, 45, 1]);
    expect(parseGitVersion("git version 2.47.0.vfs.0.0")?.numbers).toEqual([2, 47, 0]);
    expect(parseGitVersion("git version 2.46")?.numbers).toEqual([2, 46, 0]);
    expect(parseGitVersion("git version 2.46.0-rc1")?.candidate).toBe(true);
    expect(parseGitVersion("git version 2.46.0.rc1")?.candidate).toBe(true);
    expect(parseGitVersion("git version 2.39.5 (Apple Git-154)")?.text).toBe(
      "2.39.5 (Apple Git-154)",
    );
  });

  it("is unknown when it isn't git's line", () => {
    for (const output of ["", "git: command not found", "version 2.45.1", "git version x.y"]) {
      expect(parseGitVersion(output), output).toBeNull();
    }
  });

  it("must be 2.45.1 or newer; a release candidate counts as before its version", () => {
    expect(supported("git version 2.45.1")).toBe(true);
    expect(supported("git version 2.45.1.windows.1")).toBe(true);
    expect(supported("git version 2.45.2")).toBe(true);
    expect(supported("git version 2.46.0-rc0")).toBe(true);
    expect(supported("git version 2.50.1 (Apple Git-155)")).toBe(true);
    expect(supported("git version 3.0.0")).toBe(true);
    expect(supported("git version 2.45.0")).toBe(false);
    expect(supported("git version 2.45")).toBe(false);
    expect(supported("git version 2.45.1-rc0")).toBe(false);
    expect(supported("git version 2.45.1.rc1")).toBe(false);
    expect(supported("git version 2.39.5 (Apple Git-154)")).toBe(false);
    expect(supported("git version 2.39.4")).toBe(false);
    expect(supported("git version 1.99.99")).toBe(false);
  });
});

describe("the git a check runs with", () => {
  const answering = (stdout: string, code = 0) => {
    let calls = 0;
    const exec: GroupExec = async () => {
      calls++;
      return {
        code,
        stdout,
        stderr: "",
        notFound: false,
        timedOut: false,
        path: "/opt/git/bin/git",
      };
    };
    return { exec, calls: () => calls };
  };

  it("is read once, and its folder makes the check's PATH", async () => {
    const git = answering("git version 2.50.1\n");
    const first = await gitSupport(git.exec, { PATH: "/usr/bin" });
    const again = await gitSupport(git.exec, { PATH: "/usr/bin" });
    expect(first).toEqual({
      path: ["/opt/git/bin", "/usr/bin", "/bin"].join(delimiter),
      refusal: null,
    });
    expect(again).toBe(first);
    expect(git.calls()).toBe(1);
  });

  it("is refused when too old, unreadable or missing, saying what is needed", async () => {
    const old = await gitSupport(answering("git version 2.39.5 (Apple Git-154)").exec, {});
    expect(old.refusal).toMatch(/needs git 2\.45\.1 or newer, and this computer has git 2\.39\.5/);
    const odd = await gitSupport(answering("something else").exec, {});
    expect(odd.refusal).toMatch(/needs git 2\.45\.1 or newer.*couldn't be read/);
    const missing = await gitSupport(answering("", 127).exec, {});
    expect(missing.refusal).toMatch(/needs git 2\.45\.1 or newer, and git couldn't be found/);
    for (const answer of [old, odd, missing]) expect(answer.path).toBeNull();
  });
});
