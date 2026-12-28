import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { HARDEN_SESSION_TEMP_MARKER } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { BOX_BACKUP_LIMIT } from "../src/execution/box-backups";
import { exportGit } from "../src/execution/box-git";
import { removeTree } from "./support/remove-tree";

/**
 * CodeHarden: the temp folder the runner made in a Box checkout (#235) doesn't block its backup and
 * is never in it; every other ignored file still refuses it (`src/harden/box-session-temp.ts`).
 * Runs the export script a Box would run, here, on a small repository: no Box and no network.
 */

const IGNORED = 43;
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTree(dir);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: "pipe" });

function put(root: string, path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function checkout() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "box-temp-")));
  dirs.push(root);
  const cwd = join(root, "ws");
  mkdirSync(cwd);
  git(cwd, "init", "-q", "-b", "codeden/task");
  put(cwd, "README.md", "# demo\n");
  put(cwd, ".gitignore", ".env\n.tmp/\n");
  git(cwd, "add", ".");
  git(cwd, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  writeFileSync(join(cwd, ".git", "codeden-clone-ready"), "codeden/task\n");
  put(cwd, "draft.txt", "not committed\n");
  // A Box is Linux: on macOS, `stat` takes other options and `mktemp` answers with a linked path.
  const bin = join(root, "bin");
  mkdirSync(bin);
  if (process.platform === "darwin") {
    const tool = (name: string, run: string) =>
      writeFileSync(join(bin, name), `#!/bin/sh\nexec ${run}\n`, { mode: 0o755 });
    tool("stat", '/usr/bin/stat -f %z "$3"');
    tool("mktemp", '/usr/bin/mktemp -d "$TMPDIR/tmp.XXXXXX"');
  }
  const scratch = join(root, "scratch");
  mkdirSync(scratch);
  // The script is a file of its own, so the checkout's path is only ever an argument to it.
  const script = join(root, "export.sh");
  writeFileSync(script, exportGit);
  const save = () =>
    spawnSync("bash", [script, cwd, "codeden/task", String(BOX_BACKUP_LIMIT), "explicit"], {
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, TMPDIR: scratch },
      maxBuffer: 1 << 27,
    });
  return { root, cwd, save };
}

/** The runner's folder with a scratch file and a clone in it. */
function runnerTemp(cwd: string, marker = HARDEN_SESSION_TEMP_MARKER) {
  put(cwd, ".tmp/.gitignore", marker);
  put(cwd, ".tmp/package.json", "{}\n");
  put(cwd, ".tmp/scratch.log", "scratch\n");
  put(cwd, ".tmp/clone/a.txt", "a\n");
  git(join(cwd, ".tmp", "clone"), "init", "-q");
}

describe.skipIf(process.platform === "win32")("a Box backup and the session's temp folder", () => {
  it("backs up the checkout without the runner's folder", () => {
    const { root, cwd, save } = checkout();
    runnerTemp(cwd);
    const out = save();
    expect(out.status, out.stderr.toString()).toBe(0);

    const bundle = join(root, "out.bundle");
    writeFileSync(bundle, out.stdout.subarray(out.stdout.indexOf(10) + 1));
    const mirror = join(root, "mirror");
    git(root, "clone", "-q", "--mirror", bundle, mirror);
    const names = git(mirror, "ls-tree", "-r", "--name-only", "refs/codeden/working");
    expect(names.trim().split("\n")).toEqual([".gitignore", "README.md", "draft.txt"]);
    expect(git(mirror, "rev-list", "--objects", "--all")).not.toContain(".tmp");
  });

  it.each<[string, (cwd: string) => void]>([
    ["another ignored file beside it", (cwd) => put(cwd, ".env", "KEY=1\n")],
    ["a .tmp elsewhere", (cwd) => put(cwd, "packages/a/.tmp/notes.txt", "mine\n")],
    ["a folder whose name only looks like it", (cwd) => put(cwd, "xtmp/.env", "KEY=1\n")],
    ["a name with a line break before .tmp/", (cwd) => put(cwd, "a\n.tmp/.env", "KEY=1\n")],
    ["a tracked file in it", (cwd) => git(cwd, "add", "-f", ".tmp/scratch.log")],
  ])("still refuses %s", (_what, change) => {
    const { cwd, save } = checkout();
    runnerTemp(cwd);
    change(cwd);
    expect(save().status).toBe(IGNORED);
  });

  it("still refuses a .tmp the runner didn't make", () => {
    const { cwd, save } = checkout();
    runnerTemp(cwd, "*\n");
    expect(save().status).toBe(IGNORED);
  });
});
