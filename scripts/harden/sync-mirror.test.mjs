// The mirror branch kept 48 hours behind upstream (sync-mirror.sh), with real git repositories
// in scratch folders and a stub `gh` for GitHub's record of upstream's branch: no network, and
// the clock is the test's. Upstream is a local repository that serves commits by id, as GitHub
// does; the fork is a bare repository the script pushes to.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { at, github, script, verdict } from "./test-support/cooldown.mjs";
import { repository, sh } from "./test-support/scratch.mjs";

const UPSTREAM = "example/upstream";
/** 48 hours before this is the 23rd at 12:00. */
const NOW = at(25, "12:00");

function setup() {
  // Upstream, on its branch `main`: base, then `old` (out of quarantine), then `young`.
  const up = repository("codeharden-mirror-upstream-", ["--initial-branch=main"]);
  up.git("config", "uploadpack.allowReachableSHA1InWant", "true");
  const base = up.commit("one.txt", "feat: upstream one");
  const old = up.commit("two.txt", "fix: upstream two");
  const young = up.commit("three.txt", "feat: upstream three");
  // The fork on GitHub: the mirror at base, the working branch with a commit of its own.
  const remote = mkdtempSync(join(tmpdir(), "codeharden-mirror-fork-"));
  sh(remote, "git", ["init", "--quiet", "--bare"]);
  up.git("push", "--quiet", remote, `${base}:refs/heads/main`, `${base}:refs/heads/harden`);
  const gh = github();
  gh.branch("main", [
    [at(24, "18:00"), young],
    [at(22, "09:00"), old],
    [at(20), base, "branch_creation"],
  ]);
  const env = {
    ...gh.env,
    UPSTREAM_REPO: UPSTREAM,
    UPSTREAM_BRANCH: "main",
    HARDEN_BRANCH: "harden",
    MIRROR_BRANCH: "main",
    FORK_CONFIG_NO_GH: "1",
    UPSTREAM_URL: up.dir,
    SYNC_COOLDOWN_NOW: NOW,
  };
  /** The job's clone, as the workflow makes it, and one run of the script in it. */
  const run = (extra = {}) => {
    const clone = mkdtempSync(join(tmpdir(), "codeharden-mirror-runner-"));
    sh(clone, "git", ["init", "--quiet", "--bare"]);
    sh(clone, "git", [
      "fetch",
      "--quiet",
      "--no-tags",
      remote,
      "refs/heads/harden:refs/sync/target",
    ]);
    sh(clone, "git", ["fetch", "--quiet", "--no-tags", remote, "refs/heads/main:refs/sync/mirror"]);
    const result = sh(
      clone,
      "bash",
      [script("sync-mirror.sh"), "--mirror-ref", "refs/sync/mirror", "--push", remote],
      { ...env, ...extra },
    );
    const has = (sha) => sh(clone, "git", ["cat-file", "-e", `${sha}^{commit}`]).code === 0;
    return { ...result, ...verdict(result.out), has };
  };
  const mirror = () => sh(remote, "git", ["rev-parse", "refs/heads/main"]).out;
  const setMirror = (sha) => up.git("push", "--quiet", "--force", remote, `${sha}:refs/heads/main`);
  return { up, remote, gh, base, old, young, run, mirror, setMirror };
}

describe("the mirror branch, 48 hours behind upstream", () => {
  it("fast-forwards to the newest commit out of quarantine, and takes nothing newer", () => {
    const { run, mirror, old, young } = setup();
    const result = run();
    expect(result.err).not.toContain("fatal");
    expect(result.code).toBe(0);
    expect(result.state).toBe("advanced");
    expect(result.commit).toBe(old);
    expect(mirror()).toBe(old);
    // The commit still in quarantine never reached the job's clone, nor the fork.
    expect(result.has(old)).toBe(true);
    expect(result.has(young)).toBe(false);
  });

  it("moves again once the next commit is out of quarantine", () => {
    const { run, mirror, young } = setup();
    run();
    const later = run({ SYNC_COOLDOWN_NOW: at(26, "18:00") });
    expect(later.state).toBe("advanced");
    expect(mirror()).toBe(young);
  });

  it("leaves the mirror alone when nothing it lacks is out of quarantine, also when it is ahead", () => {
    const { run, mirror, setMirror, old, young } = setup();
    setMirror(old);
    const current = run();
    expect(current.code).toBe(0);
    expect(current.state).toBe("current");
    expect(current.commit).toBe("");
    expect(mirror()).toBe(old);
    // A mirror that was moved to upstream's tip before this rule is never moved back.
    setMirror(young);
    const ahead = run();
    expect(ahead.code).toBe(0);
    expect(ahead.state).toBe("current");
    expect(mirror()).toBe(young);
  });

  it("refuses a mirror that has commits of its own, and pushes nothing", () => {
    const { up, run, mirror, setMirror, base } = setup();
    up.git("checkout", "--quiet", "-b", "stray", base);
    const stray = up.commit("stray.txt", "chore: not upstream's");
    setMirror(stray);
    const result = run();
    expect(result.code).toBe(1);
    expect(result.state).toBe("diverged");
    expect(result.detail).toContain("must stay a pure mirror; nothing was changed");
    expect(mirror()).toBe(stray);
  });

  it("takes nothing when upstream's history was rewritten inside the quarantine, and says so", () => {
    const { gh, run, mirror, base, old, young } = setup();
    gh.branch("main", [
      [at(24, "18:00"), young],
      [at(24, "10:00"), old, "force_push", "f".repeat(40)],
      [at(22, "09:00"), "f".repeat(40)],
      [at(20), base, "branch_creation"],
    ]);
    const result = run();
    expect(result.code).toBe(1);
    expect(result.state).toBe("rewritten");
    expect(result.detail).toContain("Tell the owner");
    expect(mirror()).toBe(base);
    expect(result.has(old)).toBe(false);
  });

  it("takes nothing when GitHub can't say, and never asks git for an empty commit", () => {
    for (const pattern of ["activity", "git/ref"]) {
      const { gh, run, mirror, base, old } = setup();
      gh.fail(pattern);
      const result = run();
      expect(result.code).toBe(2);
      expect(result.state).toBe("unknown");
      expect(result.commit).toBe("");
      expect(mirror()).toBe(base);
      expect(result.has(old)).toBe(false);
    }
  });

  it("fetches by commit id only: its git commands name no branch of upstream's", () => {
    const code = readFileSync(script("sync-mirror.sh"), "utf8")
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    // The fetch it runs, and the one it tells a person to run by hand: both by the commit id.
    const fetches = code.match(/git fetch [^\n]*/g) ?? [];
    expect(fetches).toEqual([
      'git fetch --quiet --no-tags "$upstream_url" "$commit" 2> /dev/null; then',
      expect.stringMatching(
        /^git fetch \$\{upstream_url\} \$\{commit\} && git push \$\{push_url\} \$\{commit\}:refs\/heads\//,
      ),
    ]);
    // The commit is used only after the helper's clear yes and a full id.
    const guard = code.indexOf('[ "$state" != "eligible" ] || ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(code.indexOf("git fetch"));
    expect(code).not.toMatch(/--force|\+refs|push -f/);
  });
});
