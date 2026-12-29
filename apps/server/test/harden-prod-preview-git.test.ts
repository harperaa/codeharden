import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commitRefusal,
  exportCommit,
  MAX_MIGRATIONS,
  migrationHash,
  migrationsAtCommit,
  parseBatch,
  readBlobs,
  readFilesAtCommit,
  symlinkRefusal,
} from "../src/harden/prod-preview/commit-facts";
import { cloneProject } from "../src/harden/prod-preview/copy-home";
import { gitFacts } from "../src/harden/prod-preview/git-facts";
import { type GroupExec, groupExec } from "../src/harden/prod-preview/group-exec";
import {
  CHECKS_DIR,
  type GitRun,
  type IsolatedGit,
  openIsolatedGit,
} from "../src/harden/prod-preview/isolated-git";

/** The app's own exec for the previews' git (process groups, standard input). */
const runTool = groupExec;

/**
 * Prod preview's git against real repositories in temp folders (`./isolated-git`): every check
 * runs in a repository the server made, with an environment of its own, so nothing an agent sets
 * in the session's repository (an `insteadOf`, a replace ref, `core.sshCommand`, a credential
 * helper, an `include.path`, a moved remote-tracking ref) changes the base, what changed or what
 * is built, or runs anything. Each case shows first that plain git in that repository is fooled.
 */

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "prod-preview-git-"));
  dirs.push(dir);
  return dir;
}
const open: IsolatedGit[] = [];
afterEach(() => {
  for (const g of open.splice(0)) g.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();

async function isolated(appHome = temp()): Promise<IsolatedGit> {
  const g = await openIsolatedGit({ exec: runTool, appHome, token: null });
  open.push(g);
  return g;
}

function marker(): string {
  return join(temp(), "ran");
}

/**
 * The project's repository (a bare one standing in for the recorded GitHub repository) with
 * `main` at two commits, the second changing a guard file, and a session's clone of it whose
 * branch, made from the second, puts the guard file back and changes `package.json`.
 */
function branches() {
  const work = temp();
  git(work, "init", "-q", "-b", "main");
  writeFileSync(join(work, "README.md"), "# app\n");
  mkdirSync(join(work, "apps", "server", "drizzle", "0001_first"), { recursive: true });
  writeFileSync(
    join(work, "apps", "server", "drizzle", "0001_first", "migration.sql"),
    "CREATE x;\n",
  );
  writeFileSync(join(work, "guard.ts"), "export const guard = 1;\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "guard");
  const first = git(work, "rev-parse", "HEAD");
  writeFileSync(join(work, "guard.ts"), "export const guard = 2;\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "stricter guard");
  const tip = git(work, "rev-parse", "HEAD");
  const upstream = join(temp(), "upstream.git");
  git(work, "clone", "-q", "--bare", work, upstream);
  const dir = join(temp(), "session");
  git(work, "clone", "-q", upstream, dir);
  git(dir, "checkout", "-q", "-b", "feature", tip);
  writeFileSync(join(dir, "guard.ts"), "export const guard = 1;\n");
  writeFileSync(join(dir, "package.json"), "{}\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feature");
  const head = git(dir, "rev-parse", "HEAD");
  const recorded = { repository: "o/r", url: upstream, defaultBranch: "main" };
  return { dir, work, first, tip, head, upstream, recorded };
}

/** An agent's own repository whose `main` is the session's head: a base that hides everything. */
function agentsRepository(dir: string, head: string): string {
  const own = join(temp(), "agents-own.git");
  git(dir, "init", "-q", "--bare", own);
  git(dir, "push", "-q", own, `${head}:refs/heads/main`);
  return own;
}

describe("the head, the base and what changed", () => {
  it("are read in the check's own repository, from the recorded repository", async () => {
    const { dir, tip, head, recorded } = branches();
    const facts = await gitFacts(await isolated(), dir, recorded);
    expect(facts).toMatchObject({
      head,
      branch: "feature",
      defaultBranch: "main",
      baseCommit: tip,
      baseFrom: "remote",
      originMismatch: false,
    });
    expect(facts.changed).toEqual(["guard.ts", "package.json"]);
  });

  it("aren't moved by an insteadOf in the session's repository", async () => {
    const { dir, tip, head, upstream, recorded } = branches();
    const own = agentsRepository(dir, head);
    git(dir, "config", `url.${own}.insteadOf`, upstream);
    // Plain git in the session's repository is sent to the agent's repository.
    expect(git(dir, "ls-remote", upstream, "refs/heads/main").split("\t")[0]).toBe(head);
    const facts = await gitFacts(await isolated(), dir, recorded);
    expect(facts.baseCommit).toBe(tip);
    expect(facts.changed).toEqual(["guard.ts", "package.json"]);
  });

  it("aren't changed by a replace ref", async () => {
    const { dir, tip, head, recorded } = branches();
    // A commit with the head's tree, standing in for the base's tip.
    const tree = git(dir, "rev-parse", `${head}^{tree}`);
    const fake = git(dir, "commit-tree", tree, "-p", `${tip}^`, "-m", "same as head");
    git(dir, "replace", tip, fake);
    expect(git(dir, "diff", "--name-only", `${tip}...${head}`)).toBe("");
    const facts = await gitFacts(await isolated(), dir, recorded);
    expect(facts.changed).toEqual(["guard.ts", "package.json"]);
  });

  it("aren't moved by a remote-tracking ref or a local branch the agent moved", async () => {
    const { dir, tip, head, recorded } = branches();
    git(dir, "update-ref", "refs/remotes/origin/main", head);
    git(dir, "update-ref", "refs/remotes/origin/HEAD", head);
    git(dir, "branch", "-f", "main", head);
    const facts = await gitFacts(await isolated(), dir, recorded);
    expect(facts.baseCommit).toBe(tip);
    expect(facts.changed).toEqual(["guard.ts", "package.json"]);
  });

  it("run no command the session's repository names: core.sshCommand", async () => {
    const { dir, upstream, recorded } = branches();
    const ran = marker();
    git(dir, "config", "core.sshCommand", `touch ${ran}; false`);
    git(dir, "config", `url.ssh://git@localhost/r.git.insteadOf`, upstream);
    // Plain git in the session's repository runs it.
    try {
      git(dir, "ls-remote", upstream);
    } catch {
      // ssh "fails"; it ran first.
    }
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);
    const g = await isolated();
    await gitFacts(g, dir, recorded);
    const build = join(temp(), "build");
    const head = git(dir, "rev-parse", "HEAD");
    await exportCommit(g.in(build), dir, head, build, null);
    expect(existsSync(ran)).toBe(false);
  });

  it("run no command the session's repository names: a credential helper, fsmonitor, hooks", async () => {
    const { dir, recorded } = branches();
    const ran = marker();
    git(dir, "config", "credential.helper", `!touch ${ran}`);
    git(dir, "config", "core.fsmonitor", `touch ${ran}`);
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    for (const hook of ["post-checkout", "reference-transaction", "pre-upload"]) {
      writeFileSync(join(dir, ".git", "hooks", hook), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
    }
    const g = await isolated();
    const facts = await gitFacts(g, dir, recorded);
    const build = join(temp(), "build");
    await exportCommit(g.in(build), dir, facts.head ?? "", build, null);
    expect(facts.changed).toEqual(["guard.ts", "package.json"]);
    expect(existsSync(ran)).toBe(false);
  });

  it("aren't moved by settings an include.path brings in, or by the app's own git settings", async () => {
    const { dir, tip, head, upstream, recorded } = branches();
    const own = agentsRepository(dir, head);
    const ran = marker();
    const included = join(temp(), "included.gitconfig");
    writeFileSync(
      included,
      `[url "${own}"]\n\tinsteadOf = ${upstream}\n[core]\n\tsshCommand = touch ${ran}\n`,
    );
    git(dir, "config", "include.path", included);
    // A global configuration of the app's own process doesn't reach the checks either.
    const global = join(temp(), "global.gitconfig");
    writeFileSync(
      global,
      `[url "${own}"]\n\tinsteadOf = ${upstream}\n[credential]\n\thelper = !touch ${ran}\n`,
    );
    const g = await openIsolatedGit({
      exec: runTool,
      appHome: temp(),
      token: null,
      env: { ...process.env, GIT_CONFIG_GLOBAL: global, GIT_DIR: dir },
    });
    open.push(g);
    const facts = await gitFacts(g, dir, recorded);
    expect(facts.baseCommit).toBe(tip);
    expect(facts.changed).toEqual(["guard.ts", "package.json"]);
    expect(existsSync(ran)).toBe(false);
  });

  it("can't be told when the recorded repository can't be read", async () => {
    const { dir, recorded } = branches();
    const facts = await gitFacts(await isolated(), dir, {
      ...recorded,
      url: join(temp(), "missing.git"),
    });
    expect(facts).toMatchObject({ baseCommit: null, changed: null });
  });

  it("can't be told when origin was pointed elsewhere", async () => {
    const { dir, head, recorded } = branches();
    git(dir, "remote", "set-url", "origin", agentsRepository(dir, head));
    expect(await gitFacts(await isolated(), dir, recorded)).toMatchObject({
      originMismatch: true,
      changed: null,
      baseCommit: null,
    });
  });

  it("counts from both the dialog's base and the current one when the base moved on", async () => {
    const { dir, first, tip, recorded } = branches();
    const older = await gitFacts(await isolated(), dir, recorded, first);
    expect(older).toMatchObject({ baseRefused: false, baseCommit: first, baseMoved: true });
    expect(older.changed).toEqual(["guard.ts", "package.json"]);
    const now = await gitFacts(await isolated(), dir, recorded, tip);
    expect(now).toMatchObject({ baseCommit: tip, baseMoved: false });
  });

  it("refuses the head itself, or any other commit, as the dialog's base", async () => {
    const { dir, head, recorded } = branches();
    for (const pinned of [head, "0".repeat(40), "not-a-commit"]) {
      expect((await gitFacts(await isolated(), dir, recorded, pinned)).baseRefused).toBe(true);
    }
  });

  it("keeps each check in a folder of the app's own, mode 0700, and removes it", async () => {
    const appHome = temp();
    const g = await isolated(appHome);
    const root = join(appHome, CHECKS_DIR);
    expect(lstatSync(root).mode & 0o777).toBe(0o700);
    expect(g.dir.startsWith(root)).toBe(true);
    g.dispose();
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("a commit that changes very many files", () => {
  /** The session's branch adds `count` junk files sorting before `apps/` and changes one there. */
  function junk(count: number) {
    const b = branches();
    mkdirSync(join(b.dir, "aaa"), { recursive: true });
    for (let i = 0; i < count; i++) {
      writeFileSync(join(b.dir, "aaa", `${"j".repeat(60)}-${i}.txt`), "x");
    }
    mkdirSync(join(b.dir, "apps", "server", "src"), { recursive: true });
    writeFileSync(join(b.dir, "apps", "server", "src", "guard.ts"), "export const off = true;\n");
    git(b.dir, "add", "-A");
    git(b.dir, "commit", "-q", "-m", "junk");
    return { ...b, head: git(b.dir, "rev-parse", "HEAD") };
  }

  it("still names the protected change among 6,000 others", async () => {
    const { dir, recorded } = junk(6000);
    const facts = await gitFacts(await isolated(), dir, recorded);
    expect(facts.changed).toContain("apps/server/src/guard.ts");
    expect(facts.changed?.length).toBeGreaterThan(6000);
    expect(facts.sensitiveChanged).toBe(true);
  });

  it("can't tell what changed when the listing is cut off, and git still finds the protected change", async () => {
    const { dir, recorded } = junk(200);
    const g = await openIsolatedGit({
      exec: runTool,
      appHome: temp(),
      token: null,
      outputCap: 4096,
    });
    open.push(g);
    const facts = await gitFacts(g, dir, recorded);
    expect(facts.changed).toBeNull();
    expect(facts.sensitiveChanged).toBe(true);
  });

  it("refuses a commit whose files can't all be listed, however its link is hidden", async () => {
    const { dir } = junk(200);
    symlinkSync(temp(), join(dir, "zzz-link"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "link last");
    const sha = git(dir, "rev-parse", "HEAD");
    const g = await openIsolatedGit({
      exec: runTool,
      appHome: temp(),
      token: null,
      outputCap: 4096,
    });
    open.push(g);
    await gitFacts(g, dir, null);
    expect(await symlinkRefusal(g.scratch, sha)).toMatch(/couldn't be listed/);
  });
});

describe("the checks' own folder", () => {
  it("isn't made through a link planted where it goes", async () => {
    const appHome = temp();
    const elsewhere = temp();
    symlinkSync(elsewhere, join(appHome, CHECKS_DIR));
    await expect(openIsolatedGit({ exec: runTool, appHome, token: null })).rejects.toThrow(
      /isn't a folder the app made/,
    );
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});

describe("a copy's clone of a project", () => {
  it("pushes where the project's origin is written, not where an insteadOf sends it", async () => {
    const { dir, head, upstream } = branches();
    const own = agentsRepository(dir, head);
    const ran = marker();
    git(dir, "config", `url.${own}.insteadOf`, upstream);
    git(dir, "config", "core.fsmonitor", `touch ${ran}`);
    git(dir, "replace", head, git(dir, "rev-parse", "HEAD~1"));
    const g = await isolated();
    const dest = join(temp(), "clone");
    expect(await cloneProject(g.exec, dir, dest)).toBeNull();
    expect(git(dest, "config", "--get", "remote.origin.url")).toBe(upstream);
    expect(git(dest, "for-each-ref", "refs/replace")).toBe("");
    expect(git(dest, "rev-parse", "feature")).toBe(head);
    expect(existsSync(join(dest, ".git", "objects", "info", "alternates"))).toBe(false);
    expect(existsSync(ran)).toBe(false);
  });
});

describe("the commit that is built", () => {
  it("is refused when it holds a symbolic link, wherever it points", async () => {
    const { dir } = branches();
    symlinkSync(temp(), join(dir, "dist"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "link");
    const sha = git(dir, "rev-parse", "HEAD");
    const g = await isolated();
    await gitFacts(g, dir, null);
    expect(await symlinkRefusal(g.scratch, sha)).toMatch(/symbolic links \(dist\)/);
    const build = join(temp(), "build");
    await expect(exportCommit(g.in(build), dir, sha, build, null)).rejects.toThrow(
      /symbolic links/,
    );
    expect(existsSync(join(build, "dist"))).toBe(false);
  });

  it("is exactly that commit, fetched into a repository of its own, whatever replace refs say", async () => {
    const { dir, head, tip } = branches();
    git(dir, "replace", head, tip);
    const g = await isolated();
    const build = join(temp(), "build");
    await exportCommit(g.in(build), dir, head, build, "https://github.com/o/r.git");
    expect(git(build, "--no-replace-objects", "rev-parse", "HEAD")).toBe(head);
    // The head's own files, not the replacement's.
    expect(readFileSync(join(build, "package.json"), "utf8")).toBe("{}\n");
    expect(existsSync(join(build, ".git", "objects", "info", "alternates"))).toBe(false);
    expect(git(build, "remote")).toBe("origin");
    expect(git(build, "remote", "get-url", "origin")).toBe("https://github.com/o/r.git");
  });

  it("reads a file the check's repository lacks by its id, and fails on one the source lacks too", async () => {
    const { dir } = branches();
    writeFileSync(join(dir, "late.txt"), "only in this commit\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "late");
    const g = await isolated();
    const facts = await gitFacts(g, dir, null);
    const head = facts.head ?? "";
    const files = await readFilesAtCommit(g.scratch, head, ["package.json", "missing.txt"]);
    expect(files?.get("package.json")).toBe("{}\n");
    expect(files?.get("missing.txt")).toBeNull();
    // The source loses the file's object: it can't be read, and git doesn't go looking for it.
    const blob = git(dir, "rev-parse", `${head}:late.txt`);
    rmSync(join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    expect(await readFilesAtCommit(g.scratch, head, ["late.txt"])).toBeNull();
  });

  it("names each migration with the hash of its text, read in the check's repository", async () => {
    const { dir } = branches();
    const g = await isolated();
    const facts = await gitFacts(g, dir, null);
    expect(await migrationsAtCommit(g.scratch, facts.head ?? "")).toEqual([
      { name: "0001_first", hash: migrationHash("CREATE x;\n") },
    ]);
    expect(await commitRefusal(g.scratch, facts.head ?? "")).toMatch(
      /isn't a checkout of this app/,
    );
  });
});

/**
 * Every git process a check starts, counted by git itself: the exec seam adds `GIT_TRACE2_EVENT`
 * to each call's environment, and every git process, those a call starts included, writes one
 * `start` event there.
 */
function traced() {
  const trace = join(temp(), "trace2.json");
  let calls = 0;
  const exec: GroupExec = (command, args, opts = {}) => {
    calls++;
    return groupExec(command, args, { ...opts, env: { ...opts.env, GIT_TRACE2_EVENT: trace } });
  };
  const started = () =>
    existsSync(trace)
      ? readFileSync(trace, "utf8")
          .split("\n")
          .filter((line) => line.includes('"event":"start"')).length
      : 0;
  return { exec, calls: () => calls, started };
}

describe("a session whose repository is shallow", () => {
  /** The session's worktree is a one-commit-deep clone of the project, with a commit on top. */
  function shallow() {
    const b = branches();
    const dir = join(temp(), "shallow");
    git(b.work, "clone", "-q", "--depth=1", `file://${b.upstream}`, dir);
    git(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "package.json"), "{}\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feature");
    expect(git(dir, "rev-parse", "--is-shallow-repository")).toBe("true");
    return { ...b, dir, head: git(dir, "rev-parse", "HEAD") };
  }

  it("is checked with a bounded number of git processes, and git never fetches by itself", async () => {
    const { dir, recorded } = shallow();
    const t = traced();
    const g = await openIsolatedGit({ exec: t.exec, appHome: temp(), token: null });
    open.push(g);
    const facts = await gitFacts(g, dir, recorded);
    const head = facts.head ?? "";
    await commitRefusal(g.scratch, head);
    await migrationsAtCommit(g.scratch, head);
    const build = join(temp(), "build");
    await exportCommit(g.in(build), dir, head, build, null).catch(() => undefined);
    // A few processes per call (a fetch starts `upload-pack` and the like), never a fetch that
    // starts another: before, one dialog started thousands.
    expect(t.calls()).toBeLessThan(40);
    expect(t.started()).toBeGreaterThan(0);
    expect(t.started()).toBeLessThanOrEqual(t.calls() * 6);
  });
});

describe("reading many files of a commit", () => {
  const ok = (stdout = "") => ({
    code: 0,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: "/usr/bin/git",
  });

  it("fetches and reads each object once, the ids on standard input", async () => {
    const calls: Array<{ args: string[]; input?: string }> = [];
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    const run: GitRun = async (args, _timeout, input) => {
      calls.push({ args, input });
      if (args.includes("--batch")) return ok(`${a} blob 2\nhi\n${b} blob 3\nyo!\n`);
      return ok();
    };
    const texts = await readBlobs(run, [a, b, a, b, a]);
    expect(texts?.get(a)).toBe("hi");
    expect(texts?.get(b)).toBe("yo!");
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.input).toBe(`${a}\n${b}\n`);
      expect(call.args.join(" ")).not.toContain(a);
    }
  });

  it("can't be told when a batch answer doesn't fit what was asked", () => {
    const a = "a".repeat(40);
    expect(parseBatch(`${a} blob 2\nhi\n`, [a])?.get(a)).toBe("hi");
    expect(parseBatch(`${a} missing\n`, [a])).toBeNull();
    expect(parseBatch(`${a} blob 5\nhi\n`, [a])).toBeNull();
    expect(parseBatch(`${a} blob 2\nhi\nextra`, [a])).toBeNull();
    expect(parseBatch(`${"b".repeat(40)} blob 2\nhi\n`, [a])).toBeNull();
  });

  it("counts sizes in bytes, and reads a file that isn't valid UTF-8 as the migrator would", () => {
    const a = "a".repeat(40);
    const bytes = Buffer.from([0xff, 0x41, 0xc3, 0xa9]); // an invalid byte, "A", "é"
    const out = Buffer.concat([Buffer.from(`${a} blob 4\n`), bytes, Buffer.from("\n")]);
    expect(parseBatch(out.toString("latin1"), [a])?.get(a)).toBe(bytes.toString("utf8"));
  });

  it("hashes a real migration that isn't valid UTF-8 the way the migrator does", async () => {
    const { dir } = branches();
    const bytes = Buffer.from([0x2d, 0x2d, 0x20, 0xff, 0xfe, 0x0a]);
    mkdirSync(join(dir, "apps", "server", "drizzle", "0002_bytes"), { recursive: true });
    writeFileSync(join(dir, "apps", "server", "drizzle", "0002_bytes", "migration.sql"), bytes);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "bytes");
    const g = await isolated();
    const facts = await gitFacts(g, dir, null);
    expect(await migrationsAtCommit(g.scratch, facts.head ?? "")).toEqual([
      { name: "0001_first", hash: migrationHash("CREATE x;\n") },
      { name: "0002_bytes", hash: migrationHash(bytes.toString()) },
    ]);
  });

  it("gives up on more migrations than the cap, before fetching any", async () => {
    const calls: string[][] = [];
    const entries = Array.from(
      { length: MAX_MIGRATIONS + 1 },
      (_, i) =>
        `100644 blob ${i.toString(16).padStart(40, "0")}\tapps/server/drizzle/${String(i).padStart(6, "0")}_m/migration.sql\0`,
    ).join("");
    const run: GitRun = async (args) => {
      calls.push(args);
      return ok(args.includes("ls-tree") ? entries : "");
    };
    expect(await migrationsAtCommit(run, "c".repeat(40))).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe("a command line too long to start", () => {
  it("is a failed call, not an exception", async () => {
    const args = Array.from({ length: 60_000 }, (_, i) => `${"x".repeat(60)}-${i}`);
    const res = await groupExec("git", ["--version", ...args], { timeoutMs: 60_000 });
    expect(res.code).toBeNull();
  });
});

describe("a worktree whose HEAD is a tag", () => {
  it("is refused in the dialog: the tag names a commit, but isn't one", async () => {
    const { dir } = branches();
    git(dir, "tag", "-a", "-m", "tag", "t1");
    const tag = git(dir, "rev-parse", "t1");
    // Git won't do it, but anything that writes the file can.
    writeFileSync(join(dir, ".git", "HEAD"), `${tag}\n`);
    const facts = await gitFacts(await isolated(), dir, null);
    expect(facts.head).toBeNull();
    expect(facts.headNotCommit).toBe(true);
  });
});

describe("a git call that is ended", () => {
  /** True once no process has the id `pid` (an ended one may linger briefly before it is reaped). */
  const gone = (pid: number) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  };

  /** A call that starts a child of its own and prints its id, then waits for it. */
  const LINGER = ["-c", "sleep 30 & echo $!; wait"];

  it("leaves no process behind when it times out", async () => {
    const res = await groupExec("sh", LINGER, { timeoutMs: 500 });
    expect(res.timedOut).toBe(true);
    const child = Number(res.stdout.trim());
    expect(child).toBeGreaterThan(1);
    await vi.waitFor(() => expect(gone(child)).toBe(true), { timeout: 10_000 });
  });

  it("leaves no process behind when it is cancelled", async () => {
    const cancel = new AbortController();
    const running = groupExec("sh", LINGER, { timeoutMs: 60_000, signal: cancel.signal });
    // Cancelled once its child is there (it has printed its id).
    await new Promise((resolve) => setImmediate(resolve));
    cancel.abort();
    const res = await running;
    expect(res.code).toBeNull();
    const child = Number(res.stdout.trim());
    if (child > 1) await vi.waitFor(() => expect(gone(child)).toBe(true), { timeout: 10_000 });
  });

  it("ends what a call left running when the call itself exited", async () => {
    const res = await groupExec("sh", ["-c", "sleep 30 & echo $!"], { timeoutMs: 60_000 });
    expect(res.code).toBe(0);
    const child = Number(res.stdout.trim());
    expect(child).toBeGreaterThan(1);
    await vi.waitFor(() => expect(gone(child)).toBe(true), { timeout: 10_000 });
  });
});
