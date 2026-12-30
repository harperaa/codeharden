import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

/** Settings that change what git prints, which an agent can write in the project. */
const garble = (path: string) => {
  for (const setting of ["color.ui", "color.grep", "color.diff"])
    git(path, "config", setting, "always");
  for (const setting of ["grep.lineNumber", "grep.column", "diff.relative"])
    git(path, "config", setting, "true");
  git(path, "config", "log.diffMerges", "off");
};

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

  it("publishes nothing of it, and leaves it without a remote", async () => {
    const { projectId, outer } = await insideAnother();
    git(outer, "add", "private-notes", "app/index.html");
    git(outer, "commit", "--quiet", "-m", "Mine");
    const head = git(outer, "rev-parse", "HEAD");
    // Its vision is not committed, which must not land there either.
    await why("commit_project", { projectId });
    await why(REPOSITORY, { projectId, visibility: "public" });
    nothingPublished();
    expect(git(outer, "remote")).toBe("");
    expect(git(outer, "rev-parse", "HEAD")).toBe(head);

    // One of the ways on: a repository of its own.
    git(join(outer, "app"), "init", "--quiet", "--initial-branch=main");
    expect((await env.done("commit_project", { projectId })).files).toEqual(
      expect.arrayContaining(["index.html"]),
    );
    expect(env.card(await env.askLater(REPOSITORY, { projectId }))).toContain(
      "1 commit on the branch “main”",
    );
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

  it("with a repository of their own are named, not committed as an empty reference", async () => {
    const { projectId, path } = await env.app();
    mkdirSync(join(path, "vendor"));
    git(join(path, "vendor"), "init", "--quiet");
    writeFileSync(join(path, "vendor", "a.txt"), "a\n");
    git(join(path, "vendor"), "add", "a.txt");
    git(join(path, "vendor"), "commit", "--quiet", "-m", "theirs");
    expect(await env.refused("commit_project", { projectId })).toContain(
      "holds other git repositories: vendor/",
    );
    expect(git(path, "ls-files")).toBe("");
  });

  it("don't give a linked worktree's repository a remote", async () => {
    const { path } = await env.committedApp();
    const linked = join(env.home, "second");
    git(path, "worktree", "add", "--quiet", "-b", "second", linked);
    const source = { type: "local" as const, path: linked };
    const { project } = await env.services.projects.create({ source });
    expect(await env.refused(REPOSITORY, { projectId: project.id })).toContain("linked worktree");
    nothingPublished();
    expect(git(path, "remote")).toBe("");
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

  it("stop at a key and name its file, whatever git's settings print or leave out", async () => {
    const { projectId, path } = await env.app();
    garble(path);
    writeFileSync(join(path, "keys.txt"), KEY);
    expect(await env.refused("commit_project", { projectId })).toMatch(/: keys\.txt\. /);
    writeFileSync(join(path, "keys.txt"), "none\n");
    await env.done("commit_project", { projectId });
    // One that only a merge itself added.
    git(path, "checkout", "--quiet", "-b", "side");
    git(path, "commit", "--quiet", "--allow-empty", "-m", "side");
    git(path, "checkout", "--quiet", "main");
    git(path, "merge", "--quiet", "--no-ff", "--no-commit", "side");
    writeFileSync(join(path, "keys.txt"), KEY);
    git(path, "add", "--all");
    git(path, "commit", "--quiet", "-m", "merge");
    expect(await env.refused(REPOSITORY, { projectId })).toMatch(/: keys\.txt\. /);
    nothingPublished();
  });

  it("stop at a key that only a checkout shows", async () => {
    const { projectId, path } = await env.app();
    const line = "notes#1.txt working-tree-encoding=UTF-16LE\n";
    writeFileSync(join(path, ".gitattributes"), line);
    writeFileSync(join(path, "notes#1.txt"), `my key: ${KEY}\n`.padEnd(64));
    expect(await env.refused("commit_project", { projectId })).toMatch(
      /checked out: notes#1\.txt\. /,
    );
    commitAndRemove(path, ["notes#1.txt"]);
    expect(await env.refused(REPOSITORY, { projectId })).toMatch(/checked out: notes#1\.txt\. /);
    nothingPublished();
    // One that really is what it says it is goes in.
    const other = await env.done("create_app_project", { name: "Other" });
    writeFileSync(join(String(other.path), ".gitattributes"), line);
    writeFileSync(join(String(other.path), "notes#1.txt"), "nothing to see\n", "utf16le");
    await env.done("commit_project", { projectId: other.projectId });
  });

  it("stop at a key in a commit's message, whatever encoding is claimed for it", async () => {
    const { projectId, path } = await env.committedApp();
    git(path, "config", "i18n.logOutputEncoding", "UTF-16");
    // Git takes the message for UTF-16 when its length allows it, and shows something else.
    const claimed = ["-c", "i18n.commitEncoding=UTF-16LE"];
    for (const how of [[], claimed]) {
      git(path, ...how, "commit", "--quiet", "--allow-empty", "-m", `Try: ${KEY}`);
      expect(await env.refused(REPOSITORY, { projectId })).toContain("messages of these commits");
      git(path, "reset", "--quiet", "--soft", "HEAD~1");
    }
    nothingPublished();
  });

  it("aren't seen in names that only look a little like one", async () => {
    const { projectId, path } = await env.app();
    const names = "task-list-item-with-a-really-long-name-for-the-board npm_config_registry AKIA";
    writeFileSync(join(path, "notes.md"), `${names}\n`);
    writeFileSync(join(path, "wide.md"), Buffer.from(`\uFEFF${names}\n`, "utf16le"));
    await env.done("commit_project", { projectId });
  });
});

describe("what only the person can commit and push", () => {
  const POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 9\n`;
  it("is a project with Git LFS, which goes on once they pushed it themselves", async () => {
    const { projectId, path } = await env.app();
    await env.done("write_vision", { projectId, contents: VISION });
    garble(path);
    writeFileSync(join(path, ".gitattributes"), "*.dump filter=lfs -text\n");
    writeFileSync(join(path, "db.dump"), `token ${KEY}\n`);
    expect(await env.refused("commit_project", { projectId })).toContain("Git LFS: db.dump");

    git(path, "add", "--all");
    git(path, "commit", "--quiet", "-m", "one");
    expect(await env.refused(REPOSITORY, { projectId })).toContain("Git LFS: db.dump");
    nothingPublished();
    // What their own push leaves.
    git(path, "remote", "add", "origin", "https://github.com/octo/to-do.git");
    git(path, "update-ref", "refs/remotes/origin/main", "HEAD");
    expect(await env.done("factory_setup_status", { projectId })).toMatchObject({
      github: { repository: "octo/to-do" },
      missing: ["mode"],
    });
  });

  it("is a pointer nobody declares, also one a later commit deleted", async () => {
    const { projectId, path } = await env.app();
    garble(path);
    writeFileSync(join(path, "db.dump"), POINTER);
    // About one, which is no pointer.
    writeFileSync(join(path, "notes.md"), `Our files look like this:\n\n${POINTER}`);
    expect(await env.refused("commit_project", { projectId })).toMatch(/Git LFS: db\.dump\. /);
    commitAndRemove(path, ["db.dump"]);
    expect(await env.refused(REPOSITORY, { projectId })).toMatch(/Git LFS: db\.dump\. /);
    nothingPublished();
  });

  it("is a file a filter changes, and no file it leaves alone", async () => {
    const { projectId, path } = await env.app();
    // The person's own, for all their projects.
    appendFileSync(join(env.home, "gitconfig"), '[filter "shout"]\n\tclean = tr a-z A-Z\n');
    writeFileSync(join(path, ".gitattributes"), "*.txt filter=shout\n*.md filter=unknown\n");
    writeFileSync(join(path, "same.txt"), "1 2 3\n");
    writeFileSync(join(path, "loud.txt"), "hello\n");
    expect(await env.refused("commit_project", { projectId })).toMatch(/into git: loud\.txt\. /);
    writeFileSync(join(path, "loud.txt"), "HELLO\n");
    await env.done("commit_project", { projectId });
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

  it("aren't believed about a push: GitHub is asked whether it has the commits", async () => {
    const { projectId, path } = await env.committedApp();
    const question = await env.askLater(REPOSITORY, { projectId });
    await env.answer(question, ["Create private octo/to-do"]);
    const done = { code: 0, stdout: "", stderr: "", notFound: false, timedOut: false, path: "" };
    env.intercept = (_, args) => (args.includes("push") ? done : undefined);
    expect(await env.refused(REPOSITORY, { projectId })).toContain("GitHub doesn't have");
    expect(git(path, "remote")).toBe("");
  });
});

describe("a repository git can't answer for", () => {
  /** Commits by the person, and work of theirs that isn't finished. */
  async function unfinished() {
    const app = await env.committedApp();
    writeFileSync(join(app.path, "unfinished.js"), "half\n");
    return app;
  }
  const history = (path: string) => git(path, "log", "--format=%s");

  it("isn't taken for a new one when git takes too long", async () => {
    const { projectId, path } = await unfinished();
    const late = { code: null, stdout: "", stderr: "", notFound: false, timedOut: true, path: "" };
    for (const question of ["--verify", "symbolic-ref", "rev-list", "config", "status"]) {
      env.intercept = (command, args) =>
        command === "git" && args.includes(question) ? late : undefined;
      await env.refused("commit_project", { projectId });
      env.intercept = undefined;
      expect(history(path), question).toBe("Initial commit");
    }
  });

  it("isn't taken for a new one when a crash left its branch unreadable", async () => {
    const { projectId, path } = await unfinished();
    const branch = join(path, ".git", "refs", "heads", "main");
    const commit = git(path, "rev-parse", "HEAD");
    for (const left of ["", "garbage\n"]) {
      writeFileSync(branch, left);
      expect(await env.refused("commit_project", { projectId })).toContain("Git can't read");
    }
    writeFileSync(branch, `${commit}\n`);
    expect(history(path)).toBe("Initial commit");
  });
});
