import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenGitChanges, hardenGitWip } from "../src/harden/handoff-git";

/**
 * A handoff's `wip:` commit and the repository's git filters (final review, minor N4, the probe:
 * a `filter.x.clean` in the repository's config, applied to the ticked `app.txt` by an
 * attribute, printed the unticked `.env`'s fake value into `app.txt`'s committed blob). Real git
 * against a temporary repository, no network: no filter driver of the repository's runs for the
 * listing or the commit, a ticked file a filter applies to is refused before anything is staged,
 * and every committed file's blob is its bytes on disk or the commit is undone.
 */

const FAKE = "fake-0555";

let base: string;
let clone: string;
let mark: string;

/** Git for the fixtures, with this machine's own git settings left out. */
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

/** The probe's filter: it leaves a mark and prints the untracked `.env`. */
const LEAKY = () => `sh -c 'touch "${mark}"; cat .env'`;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "harden-handoff-filters-"));
  writeFileSync(join(base, "empty"), "");
  mark = join(base, "filter-ran");
  clone = join(base, "clone");
  g(base, "init", "-q", clone);
  g(clone, "config", "user.name", "Test");
  g(clone, "config", "user.email", "test@example.com");
  writeFileSync(join(clone, "app.txt"), "v1\n");
  writeFileSync(join(clone, "other.txt"), "o1\n");
  g(clone, "add", "-A");
  g(clone, "commit", "-q", "-m", "base");
  // Same sizes, so `git status` has to read them again (and would run a clean filter).
  writeFileSync(join(clone, "app.txt"), "v2\n");
  writeFileSync(join(clone, ".env"), `FAKE_SECRET=${FAKE}\n`);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Every object in the repository, committed or loose, with its content. */
const allObjects = () => g(clone, "cat-file", "--batch-all-objects", "--batch");

async function wip(paths: string[]) {
  const listed = await hardenGitChanges({ name: "harden.git.changes", cwd: clone });
  return hardenGitWip({
    name: "harden.git.wip",
    cwd: clone,
    message: "wip: uncommitted work, handed over to Docker",
    paths,
    fingerprint: listed.fingerprint,
  });
}

async function expectRefused(code: string) {
  const head = g(clone, "rev-parse", "HEAD");
  await expect(wip(["app.txt"])).rejects.toMatchObject({
    code,
    message: expect.stringContaining("app.txt"),
  });
  expect(g(clone, "rev-parse", "HEAD")).toBe(head);
  expect(g(clone, "log", "--all", "-p")).not.toContain(FAKE);
  expect(allObjects()).not.toContain(FAKE);
  expect(existsSync(mark)).toBe(false);
}

describe("the repository's git filters and the wip: commit (N4)", () => {
  it("the probe: a clean filter in .git/config on the ticked file is refused, and never runs", async () => {
    g(clone, "config", "filter.x.clean", LEAKY());
    writeFileSync(join(clone, ".gitattributes"), "app.txt filter=x\n");
    await expectRefused("wip_filtered");
  });

  it("a filter defined through include.path is refused too", async () => {
    const included = join(base, "included.gitconfig");
    writeFileSync(included, `[filter "x"]\n\tclean = ${LEAKY()}\n\trequired = true\n`);
    g(clone, "config", "include.path", included);
    writeFileSync(join(clone, ".gitattributes"), "app.txt filter=x\n");
    await expectRefused("wip_filtered");
  });

  it("an attribute in .git/info/attributes is refused too", async () => {
    g(clone, "config", "filter.x.process", LEAKY());
    mkdirSync(join(clone, ".git", "info"), { recursive: true });
    writeFileSync(join(clone, ".git", "info", "attributes"), "*.txt filter=x\n");
    await expectRefused("wip_filtered");
  });

  it("a line-ending conversion is caught by the blob check and the commit undone", async () => {
    writeFileSync(join(clone, ".gitattributes"), "app.txt text eol=lf\n");
    writeFileSync(join(clone, "app.txt"), "v2\r\nmore\r\n");
    await expectRefused("wip_converted");
    // Undone: the file is still an uncommitted change.
    expect(g(clone, "log", "-1", "--format=%s")).toBe("base");
  });

  it("the control: a filter on an unticked file doesn't run, and plain git would run it", async () => {
    g(clone, "config", "filter.x.clean", LEAKY());
    g(clone, "config", "filter.x.required", "true");
    writeFileSync(join(clone, ".gitattributes"), "other.txt filter=x\n");
    writeFileSync(join(clone, "other.txt"), "o2\n");
    const done = await wip(["app.txt"]);
    expect(done.commit).toBe(g(clone, "rev-parse", "HEAD"));
    expect(g(clone, "show", "--name-only", "--format=", "HEAD")).toBe("app.txt");
    expect(existsSync(mark)).toBe(false);
    expect(allObjects()).not.toContain(FAKE);
    g(clone, "add", "other.txt");
    expect(existsSync(mark)).toBe(true);
  });

  it("an ordinary repository hands off, each blob its bytes on disk", async () => {
    writeFileSync(join(clone, "new.bin"), Buffer.from([0, 1, 2, 13, 10, 255]));
    const done = await wip(["app.txt", "new.bin"]);
    expect(g(clone, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "app.txt",
      "new.bin",
    ]);
    for (const path of ["app.txt", "new.bin"]) {
      expect(g(clone, "rev-parse", `${done.commit}:${path}`)).toBe(
        g(clone, "hash-object", "--no-filters", "--", path),
      );
    }
    expect(g(clone, "status", "--porcelain", "--untracked-files=all")).toContain("?? .env");
  });
});
