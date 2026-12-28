import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareSessionTemp } from "../src/harden/session-temp";
import { ProcessSupervisor } from "../src/process/supervisor";
import { inspectWorkspace } from "../src/workspace/recovery";
import { prepareWorkspace } from "../src/workspace/worktree";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

/**
 * CodeHarden: the session's own temp folder in the worktree (#235) doesn't keep the worktree from
 * being cleaned up, and nothing else ignored gets past the check because of it
 * (`withoutSessionTemp`, `src/harden/session-temp.ts`). The length limit is lifted here, so the
 * folder is in the worktree however long this machine's temp path is.
 */

const KEPT = "Ignored files outside known build directories";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

async function worktree(files: Record<string, string> = {}) {
  const repo = makeRepo({ "README.md": "# demo\n", ".gitignore": "*.local\n.tmp/\n", ...files });
  const home = tempDir("codeden-home-");
  dirs.push(repo, home);
  const wt = await prepareWorkspace(
    {
      name: "workspace.prepare",
      sessionId: "sess-temp",
      repoPath: repo,
      strategy: "worktree",
      projectSlug: "demo",
      setupCommands: [],
    },
    { home, supervisor: new ProcessSupervisor(), emit: () => undefined },
  );
  const blocker = async () =>
    (
      await inspectWorkspace(
        {
          name: "workspace.inspect",
          sessionId: "sess-temp",
          repoPath: repo,
          path: wt.cwd,
          branch: wt.branch ?? null,
          users: ["sess-temp"],
        },
        home,
      )
    ).blocker;
  return { cwd: wt.cwd, blocker };
}

const giveTemp = (cwd: string) => {
  const temp = prepareSessionTemp(cwd, { maxBytes: 4096, platform: "linux" });
  expect(temp).toEqual({ dir: path.join(cwd, ".tmp"), own: false });
};

describe("cleaning up a worktree that holds the session's temp folder", () => {
  it("lets the worktree go with whatever the session left in its temp folder", async () => {
    const { cwd, blocker } = await worktree();
    giveTemp(cwd);
    expect(await blocker()).toBeNull();
    write(cwd, ".tmp/clone/deep/scratch.log", "x\n");
    expect(await blocker()).toBeNull();
  });

  it("still keeps it for any other ignored file, and for a .tmp anywhere else", async () => {
    const { cwd, blocker } = await worktree();
    giveTemp(cwd);
    write(cwd, "notes.local", "mine\n");
    expect(await blocker()).toBe(KEPT);
    rmSync(path.join(cwd, "notes.local"));
    write(cwd, "packages/a/.tmp/notes.txt", "mine\n");
    expect(await blocker()).toBe(KEPT);
  });

  it("keeps it, and the files in it, for a .tmp that was there before the session", async () => {
    const { cwd, blocker } = await worktree();
    write(cwd, ".tmp/notes.txt", "mine\n");
    const fallbackRoot = tempDir("codeden-own-");
    dirs.push(fallbackRoot);
    // The session gets a folder elsewhere, and the person's own isn't marked as the runner's.
    const temp = prepareSessionTemp(cwd, { maxBytes: 4096, fallbackRoot, platform: "linux" });
    expect(temp?.own).toBe(true);
    expect(readdirSync(path.join(cwd, ".tmp"))).toEqual(["notes.txt"]);
    expect(await blocker()).toBe(KEPT);
    expect(readFileSync(path.join(cwd, ".tmp", "notes.txt"), "utf8")).toBe("mine\n");
  });

  it("keeps it when git tracks files in .tmp", async () => {
    const { cwd, blocker } = await worktree();
    giveTemp(cwd);
    write(cwd, ".tmp/tracked.txt", "tracked\n");
    sh(cwd, "add", "-f", ".tmp/tracked.txt");
    write(cwd, ".tmp/notes.txt", "mine\n");
    expect(await blocker()).toBe(KEPT);
  });
});
