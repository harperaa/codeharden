// setup-fork.sh against a stub `gh` and scratch git repositories standing in for the upstream
// and the fork on GitHub. Nothing here touches this checkout or GitHub.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { at, github } from "./test-support/cooldown.mjs";
import { repository, sh, stubTools } from "./test-support/scratch.mjs";

const SETUP = fileURLToPath(new URL("./setup-fork.sh", import.meta.url));

/**
 * An upstream with `main` and `harden`, a fork that copied both (as GitHub's fork button
 * does) one commit ago, and a clone of the fork.
 */
function world(settings = {}) {
  const upstream = repository("codeharden-setup-up-", ["--initial-branch=main"]);
  upstream.commit("app.txt", "feat: the app");
  upstream.git("checkout", "--quiet", "-b", "harden");
  upstream.commit("hardening.txt", "feat: hardening");
  const fork = repository("codeharden-setup-fork-", ["--bare"]);
  upstream.git("push", "--quiet", fork.dir, "main", "harden");
  const clone = repository("codeharden-setup-clone-");
  clone.git("remote", "add", "origin", fork.dir);
  clone.git("fetch", "--quiet", "origin");
  clone.git("reset", "--quiet", "--hard", "origin/harden");
  // Upstream moved on after the fork was made.
  const later = upstream.commit("later.txt", "fix: later upstream work");
  // It serves a commit by its id, as GitHub does.
  upstream.git("config", "uploadpack.allowReachableSHA1InWant", "true");
  const tools = stubTools({
    actions_enabled: "false",
    "workflow-upstream-sync-merge.yml": "disabled_fork",
    "workflow-release.yml": "active",
    ...settings,
  });
  // GitHub's record of upstream's harden: `publish` puts a commit on it at a time, newest last.
  const record = github();
  const rows = [];
  const publish = (sha, when) => {
    rows.unshift([when, sha]);
    record.branch("harden", rows);
  };
  publish(later, at(20));
  const run = (args = [], env = {}) =>
    sh(clone.dir, "bash", [SETUP, "--repo", "example/example-harden", ...args], {
      ...tools.env,
      SETUP_FORK_UPSTREAM_URL: upstream.dir,
      SETUP_FORK_REPO_URL: fork.dir,
      GH_RECORD_GH: join(record.env.PATH.split(":")[0], "gh"),
      GH_RECORD_STATE: record.env.GH_STATE,
      SYNC_COOLDOWN_NOW: at(25, "12:00"),
      ...env,
    });
  const refs = (repo) => repo.git("for-each-ref", "--format=%(refname) %(objectname)");
  return { upstream, fork, clone, tools, run, refs, publish, record };
}

const lines = (out, word) => out.split("\n").filter((line) => line.trimStart().startsWith(word));

describe("setup-fork.sh", () => {
  it("sets a fresh fork up, and a second run finds everything already set", () => {
    const w = world();
    const first = w.run(["--package", "example-harden"]);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    expect(first.out).toContain("hardened fork of harperaa/codeharden (harden)");
    expect(first.out).toContain("mirror branch: mirror   working branch: harden");

    expect(w.tools.variable("UPSTREAM_REPO")).toBe("harperaa/codeharden");
    expect(w.tools.variable("UPSTREAM_BRANCH")).toBe("harden");
    expect(w.tools.variable("PACKAGE_NAME")).toBe("example-harden");
    // The derived branch names need no variables.
    expect(w.tools.variable("HARDEN_BRANCH")).toBe("");
    expect(w.tools.variable("MIRROR_BRANCH")).toBe("");
    // The mirror is upstream's branch as it is now; the copied branches are untouched.
    expect(w.fork.git("rev-parse", "mirror")).toBe(w.upstream.git("rev-parse", "harden"));
    expect(w.fork.git("rev-parse", "harden")).toBe(w.clone.git("rev-parse", "HEAD"));
    expect(w.fork.git("rev-parse", "main")).toBe(w.upstream.git("rev-parse", "main"));
    expect(w.tools.read("labels").trim().split("\n")).toEqual([
      "sync-approved",
      "sync-needs-review",
      "sync-hold",
    ]);
    expect(w.tools.read("actions_enabled").trim()).toBe("true");
    expect(w.tools.read("workflow-upstream-sync-merge.yml").trim()).toBe("active");
    expect(w.tools.read("workflow-release.yml").trim()).toBe("disabled_manually");
    expect(lines(first.out, "changed")).toHaveLength(10);
    expect(first.out).toContain("Done: 10 changed, 2 already set, 0 not done.");
    expect(first.out).toContain("git config core.hooksPath scripts/harden/hooks");

    const forkRefs = w.refs(w.fork);
    w.tools.clearLogs();
    const second = w.run();
    expect(second.code).toBe(0);
    expect(lines(second.out, "changed")).toEqual([]);
    expect(second.out).toContain("Done: 0 changed, 12 already set, 0 not done.");
    expect(w.refs(w.fork)).toBe(forkRefs);
    expect(w.tools.ghCalls().filter((call) => /--method (?!GET)|variable set/.test(call))).toEqual(
      [],
    );
    expect(w.tools.gitCalls().filter((call) => /^(.* )?push /.test(call))).toEqual([]);
  });

  it("changes nothing in a dry run, here or on GitHub", () => {
    const w = world();
    const before = [w.refs(w.fork), w.refs(w.clone), w.tools.read("labels")];
    const fetchHead = readFileSync(join(w.clone.dir, ".git", "FETCH_HEAD"), "utf8");
    const result = w.run(["--package", "example-harden", "--dry-run"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Dry run: nothing is changed");
    expect(lines(result.out, "would change")).toHaveLength(10);
    expect(lines(result.out, "changed")).toEqual([]);
    expect([w.refs(w.fork), w.refs(w.clone), w.tools.read("labels")]).toEqual(before);
    expect(readFileSync(join(w.clone.dir, ".git", "FETCH_HEAD"), "utf8")).toBe(fetchHead);
    expect(w.tools.variable("PACKAGE_NAME")).toBe("");
    expect(w.tools.read("actions_enabled").trim()).toBe("false");
    expect(w.tools.read("workflow-release.yml").trim()).toBe("active");
    expect(w.tools.ghCalls().filter((call) => /--method (?!GET)|variable set/.test(call))).toEqual(
      [],
    );
    expect(
      w.tools.gitCalls().filter((call) => /(^| )(push|fetch|commit|branch|update-ref) /.test(call)),
    ).toEqual([]);
  });

  it("never passes a force flag, a forced refspec or a delete to git or gh", () => {
    const w = world();
    w.run(["--package", "example-harden"]);
    w.upstream.commit("more.txt", "fix: more upstream work");
    w.run();
    // gh's read of upstream's record passes its query fields with `-f`, which there is not a
    // force: those GETs are left out of the `-f` check, and nothing else.
    const reads = (call) => /^api --method GET repos\/[^ ]+\/activity /.test(call);
    const calls = [...w.tools.gitCalls(), ...w.tools.ghCalls()];
    expect(calls.some((call) => / push /.test(` ${call}`))).toBe(true);
    for (const call of calls) {
      const args = call.split(" ");
      expect(args, call).not.toContain("--force");
      if (!reads(call)) expect(args, call).not.toContain("-f");
      expect(args, call).not.toContain("--delete");
      expect(args, call).not.toContain("DELETE");
      expect(
        args.some((arg) => arg.startsWith("--force") || arg.startsWith("+") || /^:/.test(arg)),
        call,
      ).toBe(false);
    }
  });

  it("fast-forwards a mirror that is behind, and leaves alone one with its own commits", () => {
    const w = world();
    w.run(["--package", "example-harden"]);
    const tip = w.upstream.commit("more.txt", "fix: more upstream work");
    w.publish(tip, at(21));
    const behind = w.run();
    expect(behind.code).toBe(0);
    expect(lines(behind.out, "changed")).toHaveLength(1);
    expect(behind.out).toContain("mirror branch mirror fast-forwarded to upstream harden");
    expect(w.fork.git("rev-parse", "mirror")).toBe(tip);

    // Someone committed to the mirror: not a mirror any more, and not this script's to fix.
    w.clone.git("fetch", "--quiet", "origin", "mirror");
    w.clone.git("checkout", "--quiet", "-b", "strayed", "FETCH_HEAD");
    const stray = w.clone.commit("stray.txt", "feat: committed to the mirror");
    w.clone.git("push", "--quiet", "origin", "strayed:mirror");
    w.publish(w.upstream.commit("again.txt", "fix: upstream again"), at(22));
    const diverged = w.run();
    expect(diverged.code).toBe(1);
    expect(diverged.out).toContain("have diverged, so it can't be fast-forwarded. Left alone.");
    expect(diverged.out).toContain("Not done, for you to look at:");
    expect(w.fork.git("rev-parse", "mirror")).toBe(stray);
  });

  it("takes upstream only up to its newest commit out of quarantine, fetched by its id", () => {
    const w = world();
    const eligible = w.upstream.git("rev-parse", "harden");
    // A commit pushed upstream six hours ago is still in quarantine.
    const young = w.upstream.commit("young.txt", "feat: still in quarantine");
    w.publish(young, at(25, "06:00"));
    const result = w.run(["--package", "example-harden"]);
    expect(result.code).toBe(0);
    expect(w.fork.git("rev-parse", "mirror")).toBe(eligible);
    expect(result.out).toContain("the newest commit out of quarantine");
    // Not fetched into the clone, not pushed to the fork, and upstream's branch never fetched.
    expect(sh(w.clone.dir, "git", ["cat-file", "-e", `${young}^{commit}`]).code).not.toBe(0);
    expect(sh(w.fork.dir, "git", ["cat-file", "-e", `${young}^{commit}`]).code).not.toBe(0);
    const fetches = w.tools.gitCalls().filter((call) => /(^| )fetch /.test(call));
    expect(
      fetches.filter(
        (call) => /refs\/heads\/harden|upstream/.test(call) && !call.includes(eligible),
      ),
    ).toEqual([]);
  });

  it("leaves the branches alone when GitHub's record can't say what is out of quarantine", () => {
    const w = world();
    w.record.fail("activity");
    const result = w.run(["--package", "example-harden"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain(
      "couldn't tell which commit of harden (harperaa/codeharden) has been out of quarantine for 48 hours",
    );
    expect(
      sh(w.fork.dir, "git", ["rev-parse", "--verify", "--quiet", "refs/heads/mirror"]).code,
    ).not.toBe(0);
    expect(w.tools.gitCalls().filter((call) => /(^| )push /.test(call))).toEqual([]);
  });

  it("says which permission a refused step needs, and carries on with the rest", () => {
    const w = world();
    w.tools.set("deny-variables", "1");
    const result = w.run(["--package", "example-harden"]);
    expect(result.code).toBe(1);
    expect(lines(result.out, "not done")).toHaveLength(3);
    expect(result.out).toContain("set the repository variable PACKAGE_NAME to example-harden");
    expect(result.out).toContain("admin rights needed");
    // The branches, labels and workflows were still done.
    expect(w.fork.git("rev-parse", "mirror")).toBe(w.upstream.git("rev-parse", "harden"));
    expect(w.tools.read("labels")).toContain("sync-hold");
    expect(w.tools.read("workflow-release.yml").trim()).toBe("disabled_manually");
    expect(result.out).toContain("7 changed, 2 already set, 3 not done.");
  });

  it("looks for the release code's key by name only, and creates nothing", () => {
    const later = world().run(["--package", "example-harden"]);
    expect(later.code).toBe(0);
    expect(later.out).toContain("later         no environment release yet");
    expect(later.out).toContain("RELEASE_TOTP_SECRET, the key of the release code");

    const missing = world({ "release-secrets": "CSC_LINK\nCSC_KEY_PASSWORD" });
    const without = missing.run(["--package", "example-harden"]);
    expect(without.code).toBe(1);
    expect(lines(without.out, "not done")).toEqual([
      expect.stringContaining("add the secret RELEASE_TOTP_SECRET to the environment release"),
    ]);
    expect(without.out).toContain("Done: 10 changed, 2 already set, 1 not done.");

    const present = world({ "release-secrets": "CSC_LINK\nRELEASE_TOTP_SECRET" });
    const found = present.run(["--package", "example-harden"]);
    expect(found.code).toBe(0);
    expect(found.out).toContain(
      "already set   the environment release has the secret RELEASE_TOTP_SECRET",
    );
    // Only the names were asked for, every page of them (GitHub lists 30 per page); no secret
    // was set or read.
    expect(present.tools.ghCalls().filter((call) => /secret/.test(call))).toEqual([
      "api --paginate repos/example/example-harden/environments/release/secrets --jq .secrets[].name",
    ]);

    const unapproved = world({ "release-secrets": "", vars: { RELEASE_APPROVAL: "none" } });
    const none = unapproved.run(["--package", "example-harden"]);
    expect(none.code).toBe(0);
    expect(none.out).toContain("RELEASE_APPROVAL is none");
  });

  it("takes other branch names, and stores them as variables", () => {
    const w = world({ default_branch: "main" });
    const result = w.run([
      "--package",
      "@example/harden",
      "--branch",
      "work",
      "--mirror-branch",
      "upstream-copy",
    ]);
    expect(result.code).toBe(0);
    expect(w.tools.variable("HARDEN_BRANCH")).toBe("work");
    expect(w.tools.variable("MIRROR_BRANCH")).toBe("upstream-copy");
    const tip = w.upstream.git("rev-parse", "harden");
    expect(w.fork.git("rev-parse", "upstream-copy")).toBe(tip);
    expect(w.fork.git("rev-parse", "work")).toBe(tip);
    expect(w.tools.read("default_branch").trim()).toBe("work");
    expect(result.out).toContain("default branch is work (was main)");
    // A second run needs no options: the variables hold them.
    const second = w.run();
    expect(second.out).toContain("0 changed");
    expect(second.out).toContain("mirror branch: upstream-copy   working branch: work");
  });

  it("would only create the three variables in CodeHarden's own repository", () => {
    const w = world({
      full_name: "harperaa/codeharden",
      actions_enabled: "true",
      labels: "bug\nsync-approved\nsync-needs-review\nsync-hold",
      "workflow-upstream-sync-merge.yml": "active",
      "workflow-release.yml": "disabled_manually",
    });
    // Here upstream's branch is `main`, already the mirror's commit.
    w.record.branch("main", [[at(20), w.upstream.git("rev-parse", "main")]]);
    const result = w.run(["--repo", "harperaa/codeharden", "--dry-run"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("hardened fork of leonvanzyl/codeden (main)");
    expect(result.out).toContain(
      "mirror branch: main   working branch: harden   npm package: codeharden",
    );
    expect(lines(result.out, "would change")).toEqual([
      "  would change  UPSTREAM_REPO = leonvanzyl/codeden (new)",
      "  would change  UPSTREAM_BRANCH = main (new)",
      "  would change  PACKAGE_NAME = codeharden (new)",
    ]);
    expect(result.out).toContain("Dry run: 3 would change, 9 already set, 0 not done.");
  });

  it("refuses a fork without its own package name, and malformed names", () => {
    const w = world();
    const none = w.run();
    expect(none.code).toBe(1);
    expect(none.err).toContain("pass --package <name>");
    expect(w.run(["--package", "codeharden"]).err).toContain("CodeHarden's own npm package");
    expect(w.run(["--package", "Example Harden"]).err).toContain("--package must be");
    expect(w.run(["--package", "x", "--upstream", "https://github.com/a/b"]).err).toContain(
      "--upstream must be",
    );
    expect(w.run(["--package", "x", "--branch", "a..b"]).err).toContain("--branch must be");
    expect(w.run(["--package", "x", "--mirror-branch", "harden"]).err).toContain("must differ");
    expect(w.run(["--package", "x", "--upstream", "example/example-harden"]).err).toContain(
      "is example/example-harden itself",
    );
    expect(w.tools.ghCalls().filter((call) => /--method (?!GET)|variable set/.test(call))).toEqual(
      [],
    );
    expect(w.fork.git("for-each-ref", "--format=%(refname)")).toBe(
      "refs/heads/harden\nrefs/heads/main",
    );
  });
});
