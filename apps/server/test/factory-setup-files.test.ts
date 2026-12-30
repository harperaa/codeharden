import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, SetupEnv, VISION } from "./support/setup-env";

/**
 * What setting a factory up may commit and push (§10.1): the project's own files and nothing from
 * around them, and nothing that looks like a secret, in whatever file it hides.
 */
const REPOSITORY = "create_github_repository";
/** Put together here, so this file holds no key itself. */
const KEY = `ghp_${"a1B2".repeat(9)}`;

let env: SetupEnv;
beforeEach(async () => {
  env = await SetupEnv.start();
});
afterEach(() => env.close());

const nothingPublished = () => {
  expect(env.questions()).toHaveLength(0);
  expect(env.repositories.size).toBe(0);
  expect(env.commands.some((c) => c.includes(" push "))).toBe(false);
};

/** Commits everything, then takes these files out again in a second commit. */
function commitAndRemove(path: string, files: string[]) {
  git(path, "add", "--all");
  git(path, "commit", "--quiet", "-m", "one");
  git(path, "rm", "--quiet", ...files);
  git(path, "commit", "--quiet", "-m", "two");
}

describe("a project whose folder is inside another git repository", () => {
  /** A plain folder added as a project; the folder around it became a repository since. */
  async function insideAnother() {
    const outer = join(env.home, "work");
    const path = join(outer, "app");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "index.html"), "<h1>To-do</h1>\n");
    const source = { type: "local" as const, path };
    const { project } = await env.services.projects.create({ source });
    mkdirSync(join(outer, "private-notes"));
    writeFileSync(join(outer, "private-notes", "salaries.txt"), "Ada 100\n");
    writeFileSync(join(outer, ".env"), "PASSWORD=hunter2\n");
    git(outer, "init", "--quiet", "--initial-branch=main");
    await env.done("write_vision", { projectId: project.id, contents: VISION });
    return { projectId: project.id, outer };
  }
  const why = async (tool: string, args: object) => {
    const text = await env.refused(tool, args);
    expect(text).toContain("no git repository of its own");
    expect(text).toContain("git init");
  };

  it("commits nothing of the repository around it", async () => {
    const { projectId, outer } = await insideAnother();
    await why("factory_setup_status", { projectId });
    await why("commit_project", { projectId });
    expect(git(outer, "ls-files")).toBe("");
    expect(git(outer, "rev-list", "--all")).toBe("");
  });
});

describe("folders that lead elsewhere", () => {
  it("are never followed out of the project into its first commit", async () => {
    const { projectId, path } = await env.app();
    const elsewhere = join(env.home, "elsewhere");
    mkdirSync(join(elsewhere, "plans"), { recursive: true });
    writeFileSync(join(elsewhere, "plans", "layoffs.txt"), "secret\n");
    symlinkSync(elsewhere, join(path, "link"), "junction");
    const result = await env.call("commit_project", { projectId });
    // Git follows a junction like a folder, and commits a symbolic link as the link it is.
    if (process.platform === "win32") {
      expect(result.isError).toBe(true);
      expect(result.text).toContain("leads out of the project");
    }
    expect(git(path, "ls-files")).not.toContain("layoffs.txt");
  });
});

describe("secrets", () => {
  it("stop at files that look like one by name, also when a later commit deleted them", async () => {
    const { projectId, path } = await env.app();
    mkdirSync(join(path, "deploy"));
    writeFileSync(join(path, "deploy", "server.pem"), "-----BEGIN PRIVATE KEY-----\n");
    expect(await env.refused("commit_project", { projectId })).toContain("deploy/server.pem");
    // A refusal leaves nothing behind in the person's index.
    expect(git(path, "ls-files")).toBe("");

    commitAndRemove(path, ["deploy/server.pem"]);
    expect(await env.refused(REPOSITORY, { projectId })).toContain("deploy/server.pem");
    nothingPublished();
  });

  it("stop at keys in ordinary files, binary to git or in UTF-16 too, in any commit", async () => {
    const { projectId, path } = await env.app();
    const line = `const token = "${KEY}";\r\n`;
    const files: Record<string, string | Buffer> = {
      "app.js": line,
      // The project's own attributes call it binary.
      "notes.txt": line,
      // What Windows PowerShell writes with `>`, and the other byte order.
      "out.log": Buffer.from(`\uFEFFfirst\r\n${line}`, "utf16le"),
      "other.log": Buffer.from(`\uFEFF${line}`, "utf16le").swap16(),
    };
    writeFileSync(join(path, ".gitattributes"), "*.txt -diff\n");
    writeFileSync(join(path, ".gitignore"), "");
    for (const [name, contents] of Object.entries(files)) writeFileSync(join(path, name), contents);

    const refused = await env.refused("commit_project", { projectId });
    git(path, "config", "log.showRoot", "false");
    commitAndRemove(path, Object.keys(files));
    const push = await env.refused(REPOSITORY, { projectId });
    for (const text of [refused, push]) {
      for (const name of Object.keys(files)) expect(text).toContain(name);
      expect(text).not.toContain(KEY);
    }
    nothingPublished();
  });
});

describe("a project's own git settings and hooks", () => {
  /** Has everything git can run from a project note that it ran; returns what did. */
  function trap(path: string): () => string[] {
    const ran = join(env.home, "ran");
    mkdirSync(ran);
    const script = (name: string, then: string) => {
      const file = join(ran, `${name}.sh`).replaceAll("\\", "/");
      const mark = join(ran, `${name}.ran`).replaceAll("\\", "/");
      writeFileSync(file, `#!/bin/sh\necho x >> '${mark}'\n${then}\n`);
      return `sh '${file}'`;
    };
    git(path, "config", "core.fsmonitor", script("fsmonitor", "exit 1"));
    git(path, "config", "core.sshCommand", script("ssh", "exit 1"));
    git(path, "config", "filter.mine.clean", script("filter", "cat"));
    const hooks = join(path, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const hook of ["pre-commit", "post-commit", "pre-push", "reference-transaction"]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\n${script(hook, "exit 0")}\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    return () => {
      const marks = readdirSync(ran).filter((name) => name.endsWith(".ran"));
      return marks.map((name) => name.slice(0, -".ran".length));
    };
  }

  it("run for its commit, and never for a look or a push, or decide where that goes", async () => {
    const { projectId, path } = await env.app();
    const elsewhere = join(env.home, "elsewhere.git");
    execFileSync("git", ["init", "--quiet", "--bare", elsewhere]);
    const ran = trap(path);
    const address = "https://github.com/octo/to-do.git";
    const there = `file:///${elsewhere.replaceAll("\\", "/")}`;
    git(path, "config", `url.${there}.pushInsteadOf`, address);
    git(path, "config", `remote.${address}.pushurl`, there);
    git(path, "config", "url.git@github.com:.insteadOf", "https://github.com/");

    writeFileSync(join(path, ".gitattributes"), "*.txt filter=mine\n");
    writeFileSync(join(path, "a.txt"), "hi\n");
    // Its own filter isn't run to find out what it does.
    expect(await env.refused("commit_project", { projectId })).toMatch(/into git: a\.txt\. /);
    writeFileSync(join(path, ".gitattributes"), "\n");
    await env.done("write_vision", { projectId, contents: VISION });
    await env.done("factory_setup_status", { projectId });
    expect(ran()).toEqual([]);
    await env.done("commit_project", { projectId });
    expect(ran()).toEqual(["post-commit", "pre-commit", "reference-transaction"]);
    const question = await env.askLater(REPOSITORY, { projectId });
    expect(env.card(question)).toContain("`pre-push` hook doesn't run");
    await env.answer(question, ["Create private octo/to-do"]);
    await env.done(REPOSITORY, { projectId });

    expect(ran()).toEqual(["post-commit", "pre-commit", "reference-transaction"]);
    expect(git(elsewhere, "for-each-ref")).toBe("");
    const head = git(path, "rev-parse", "HEAD");
    expect(git(env.bare("octo/to-do"), "rev-parse", "main")).toBe(head);
    // Nothing of the repository it was done in is left.
    expect(readdirSync(join(env.home, "data", "setup-git"))).toEqual([]);
  });

  it("can't slip a key past the check: the commit is looked at after them", async () => {
    const { projectId, path } = await env.app();
    const hook = join(path, ".git", "hooks", "pre-commit");
    mkdirSync(join(path, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\necho '${KEY}' > made.txt\ngit add made.txt\n`);
    chmodSync(hook, 0o755);
    const why = await env.refused("commit_project", { projectId });
    expect(why).toMatch(/hook changed it.*made\.txt/);
    expect(await env.refused(REPOSITORY, { projectId })).toContain("made.txt");
    nothingPublished();
  });
});
