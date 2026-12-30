import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCheckpoint,
  deleteCheckpoints,
  diffCheckpoints,
  listCheckpoints,
  nextCheckpointIndex,
  refComponent,
  restoreFiles,
} from "../src/git/checkpoints";
import { diff as gitDiff, status as gitStatus } from "../src/git/ops";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

const repos: string[] = [];
function repo(files?: Record<string, string>): string {
  const dir = makeRepo(files);
  repos.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of repos.splice(0)) removeDir(dir);
});

// Each test runs several git commands; on loaded Windows runners that alone can take over 5 s.
describe("turn checkpoints", () => {
  it("records file deletions in the working tree and chains checkpoints", async () => {
    const dir = repo({ "a.txt": "a\n", "b.txt": "b\n" });
    await createCheckpoint(dir, "s1", 0);
    await import("node:fs/promises").then((fs) => fs.rm(join(dir, "b.txt")));
    const cp1 = await createCheckpoint(dir, "s1", 1, "t1");
    const { files } = await diffCheckpoints(dir, "s1", 0, 1);
    expect(files).toEqual([
      { path: "b.txt", status: "deleted", additions: 0, deletions: 1, binary: false },
    ]);
    expect(sh(dir, "rev-parse", `${cp1.commit}^`)).toBe(
      sh(dir, "rev-parse", "refs/codeden/checkpoints/s1/0"),
    );
    expect(sh(dir, "log", "-1", "--format=%B", cp1.commit)).toContain("Turn: t1");
    const list = await listCheckpoints(dir, "s1");
    expect(list.map((c) => c.index)).toEqual([0, 1]);
    expect(await nextCheckpointIndex(dir, "s1")).toBe(2);
    expect(await nextCheckpointIndex(dir, "other")).toBe(0);
  });

  it("diffs a checkpoint against the live working tree", async () => {
    const dir = repo();
    await createCheckpoint(dir, "s1", 0);
    write(dir, "later.txt", "x\n");
    const { files } = await diffCheckpoints(dir, "s1", 0);
    expect(files.map((f) => f.path)).toEqual(["later.txt"]);
    await expect(diffCheckpoints(dir, "s1", 7)).rejects.toMatchObject({
      code: "unknown_checkpoint",
    });
  });

  it("works in a fresh repo without commits and in linked worktrees", async () => {
    const dir = repo();
    const fresh = join(dir, "..", `${refComponent("fresh")}-${Date.now()}`);
    repos.push(fresh);
    sh(dir, "init", "-q", fresh);
    write(fresh, "x.txt", "x\n");
    const cp = await createCheckpoint(fresh, "s1", 0);
    expect(sh(fresh, "ls-tree", "--name-only", cp.commit)).toBe("x.txt");

    const wt = `${dir}-wt`;
    repos.push(wt);
    sh(dir, "worktree", "add", "-q", "-b", "feature", wt);
    write(wt, "feature.txt", "f\n");
    await createCheckpoint(wt, "s2", 0);
    // Checkpoint refs are shared by all worktrees of the repo.
    expect(sh(dir, "for-each-ref", "--format=%(refname)", "refs/codeden/")).toContain("s2/0");
    expect(sh(wt, "status", "--porcelain")).toBe("?? feature.txt");
  });

  it("sanitizes session ids in ref names and deletes a session's refs", async () => {
    const dir = repo();
    const cp = await createCheckpoint(dir, "weird id/../x", 0);
    expect(cp.ref).toBe("refs/codeden/checkpoints/weird_id____x/0");
    await deleteCheckpoints(dir, "weird id/../x");
    expect(await listCheckpoints(dir, "weird id/../x")).toEqual([]);
  });

  it("keeps file modes (executable bit) through snapshot and restore", async () => {
    if (process.platform === "win32") return; // no exec bit on NTFS
    const dir = repo({ "run.sh": "#!/bin/sh\n" });
    await import("node:fs/promises").then((fs) => fs.chmod(join(dir, "run.sh"), 0o755));
    await createCheckpoint(dir, "s1", 0);
    await import("node:fs/promises").then((fs) => fs.rm(join(dir, "run.sh")));
    await restoreFiles(dir, "s1", 0);
    expect(statSync(join(dir, "run.sh")).mode & 0o111).not.toBe(0);
  });
});

describe("git.diff and git.status", () => {
  it("diffs HEAD against the working tree including untracked files", async () => {
    const dir = repo({ "a.txt": "a\n" });
    write(dir, "a.txt", "b\n");
    write(dir, "new.txt", "n\n");
    const result = await gitDiff({ name: "git.diff", cwd: dir, fromRef: "HEAD" });
    expect(result.files?.map((f) => `${f.status}:${f.path}`).sort()).toEqual([
      "added:new.txt",
      "modified:a.txt",
    ]);
    const st = await gitStatus(dir);
    expect(st.branch).toBe("main");
    expect(st.files).toEqual(
      expect.arrayContaining([
        { path: "a.txt", status: " M" },
        { path: "new.txt", status: "??" },
      ]),
    );
  });

  it("fail with not_a_repo in a folder that isn't a git repository (#409)", async () => {
    // A session running in place in a project folder without git: the Diff tab says why.
    const dir = tempDir("codeden-no-git-");
    repos.push(dir);
    // Git stops looking for a repository at the folder's parent, wherever the temp folder is.
    vi.stubEnv("GIT_CEILING_DIRECTORIES", dirname(dir));
    try {
      const notARepo = { code: "not_a_repo", message: `${dir} is not a git repository` };
      await expect(gitStatus(dir)).rejects.toMatchObject(notARepo);
      await expect(gitDiff({ name: "git.diff", cwd: dir, fromRef: "HEAD" })).rejects.toMatchObject(
        notARepo,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
