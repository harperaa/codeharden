import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenFetchPr } from "../src/harden/verify-fetch";

/**
 * `harden.git.fetchPr` against real git and a local bare repository, no network: a fork's pull
 * request head reaches a reviewer's clone only through the base repository's
 * `refs/pull/<n>/head`, and the reviewer's branch moves onto it only when it is the run's head.
 * The clone's own hooks never run.
 */

let base: string;
let bare: string;
let clone: string;
let headSha: string;
let mainSha: string;
const BRANCH = "codeden/verify-7";

function g(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(base, "empty") },
    },
  ).trim();
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "harden-verify-fetch-"));
  writeFileSync(join(base, "empty"), "");
  bare = join(base, "origin.git");
  g(base, "init", "-q", "--bare", "-b", "main", bare);
  const work = join(base, "work");
  g(base, "clone", "-q", bare, work);
  writeFileSync(join(work, "app.txt"), "v1\n");
  g(work, "add", "-A");
  g(work, "commit", "-q", "-m", "base");
  g(work, "push", "-q", "origin", "HEAD:main");
  mainSha = g(work, "rev-parse", "HEAD");
  // The fork's commit exists in the base repository only as the pull request's ref.
  writeFileSync(join(work, "app.txt"), "from the fork\n");
  g(work, "commit", "-q", "-am", "fork change");
  headSha = g(work, "rev-parse", "HEAD");
  g(work, "push", "-q", "origin", "HEAD:refs/pull/7/head");
  clone = join(base, "clone");
  g(base, "clone", "-q", bare, clone);
  g(clone, "checkout", "-q", "-B", BRANCH, "origin/main");
  // A hook in the reviewer's clone leaves a mark if it ever runs.
  mkdirSync(join(clone, ".git", "hooks"), { recursive: true });
  writeFileSync(
    join(clone, ".git", "hooks", "post-checkout"),
    `#!/bin/sh\ntouch "${join(base, "hook-ran")}"\n`,
    { mode: 0o755 },
  );
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

const fetchPr = (sha: string) =>
  hardenFetchPr({
    name: "harden.git.fetchPr",
    cwd: clone,
    url: bare,
    number: 7,
    sha,
    branch: BRANCH,
  });

describe("harden.git.fetchPr", () => {
  it("checks the reviewer's branch out at the pull request's head when it is the run's", async () => {
    expect(g(clone, "branch", "-r")).not.toContain("pull");
    const res = await fetchPr(headSha);
    expect(res).toEqual({ commit: headSha, checkedOut: true, detail: null });
    expect(g(clone, "rev-parse", BRANCH)).toBe(headSha);
    expect(g(clone, "rev-parse", "HEAD")).toBe(headSha);
    expect(existsSync(join(base, "hook-ran"))).toBe(false);
  });

  it("leaves the branch where it was when the ref is another commit", async () => {
    const res = await fetchPr(mainSha);
    expect(res).toMatchObject({ commit: headSha, checkedOut: false });
    expect(g(clone, "rev-parse", BRANCH)).toBe(mainSha);
  });

  it("answers without a commit when the pull request's ref doesn't exist", async () => {
    const res = await hardenFetchPr({
      name: "harden.git.fetchPr",
      cwd: clone,
      url: bare,
      number: 8,
      sha: headSha,
      branch: BRANCH,
    });
    expect(res).toMatchObject({ commit: null, checkedOut: false });
    expect(g(clone, "rev-parse", BRANCH)).toBe(mainSha);
  });
});
