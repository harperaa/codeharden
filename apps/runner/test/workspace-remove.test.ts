import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { removeWorkspace, worktreeState } from "../src/workspace/removal";
import { emptyTrash, trashDir } from "../src/workspace/trash";
import { prepareWorkspace } from "../src/workspace/worktree";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

const homes: string[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => emptyTrash(home)));
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

function setup() {
  const repo = makeRepo({ "README.md": "# demo\n", ".gitignore": "node_modules/\n" });
  const home = tempDir("codeden-home-");
  dirs.push(repo, home);
  homes.push(home);
  const ctx = { home, supervisor: new ProcessSupervisor(), emit: () => undefined };
  return { repo, home, ctx };
}

const prepare = (sessionId: string, repoPath: string, extra: Record<string, unknown> = {}) => ({
  name: "workspace.prepare" as const,
  sessionId,
  repoPath,
  strategy: "worktree" as const,
  projectSlug: "demo",
  setupCommands: [],
  ...extra,
});

const remove = (repoPath: string, path: string, extra: Record<string, unknown> = {}) => ({
  name: "workspace.remove" as const,
  repoPath,
  path,
  ...extra,
});

const listed = (repo: string) => sh(repo, "worktree", "list", "--porcelain");
const trashEntries = (home: string) =>
  existsSync(trashDir(home)) ? readdirSync(trashDir(home)) : [];
const outsideDir = (contents: Record<string, string>) => {
  const dir = tempDir("codeden-outside-");
  dirs.push(dir);
  for (const [path, text] of Object.entries(contents)) write(dir, path, text);
  return dir;
};

// Git-heavy (worktrees, removals): slow on loaded Windows runners.
describe("workspace.remove", () => {
  it("removes a pnpm-style node_modules without following links out of the worktree", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-links", repo), ctx);
    const outside = outsideDir({ "keep.txt": "precious\n", "deep/keep.txt": "precious\n" });
    const store = join(wt.cwd, "node_modules", ".pnpm");
    write(store, "a@1/node_modules/a/index.js", "a\n");
    write(store, "b@1/node_modules/b/index.js", "b\n");
    // A package linked to its store folder, a dependency link inside the store, a link out of
    // the worktree, and a link whose target is already gone.
    symlinkSync(join(store, "a@1/node_modules/a"), join(wt.cwd, "node_modules/a"), "junction");
    symlinkSync(join(store, "a@1/node_modules/a"), join(store, "b@1/node_modules/a"), "junction");
    symlinkSync(outside, join(wt.cwd, "node_modules/linked"), "junction");
    symlinkSync(join(store, "gone@1"), join(store, "b@1/node_modules/gone"), "junction");

    const result = await removeWorkspace(remove(repo, wt.cwd), home);
    expect(result).toEqual({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
    expect(listed(repo)).not.toContain("sess");
    expect(sh(repo, "branch", "--list", wt.branch ?? "")).toContain(wt.branch);

    // The folder went to the trash and is deleted in the background.
    await emptyTrash(home);
    expect(trashEntries(home)).toEqual([]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("precious\n");
    expect(readFileSync(join(outside, "deep/keep.txt"), "utf8")).toBe("precious\n");
  });

  it("never follows a trashed link into the worktree now living at the old path", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-again", repo), ctx);
    const pkg = join(wt.cwd, "node_modules/.pnpm/a@1/node_modules/a");
    write(pkg, "index.js", "live\n");
    // Links keep their absolute targets, so a trashed install points back at the old path,
    // where the session's recreated worktree lives now.
    const trashed = join(trashDir(home), "demo-sess-old");
    mkdirSync(join(trashed, "node_modules"), { recursive: true });
    symlinkSync(pkg, join(trashed, "node_modules/a"), "junction");
    symlinkSync(wt.cwd, join(trashed, "worktree"), "junction");

    await emptyTrash(home);
    expect(trashEntries(home)).toEqual([]);
    expect(readFileSync(join(pkg, "index.js"), "utf8")).toBe("live\n");
    expect(await worktreeState(repo, wt.cwd)).toMatchObject({ state: "registered" });
  });

  it("never deletes a folder outside <home>/wt/<project>/<session> that isn't a worktree", async () => {
    const { repo, home } = setup();
    const stray = outsideDir({ "important.txt": "keep\n" });
    for (const force of [false, true]) {
      await expect(removeWorkspace(remove(repo, stray, { force }), home)).rejects.toMatchObject({
        code: "not_a_worktree",
      });
    }
    expect(readFileSync(join(stray, "important.txt"), "utf8")).toBe("keep\n");

    // A whole project's folder inside <home>/wt is not a session folder either.
    const project = join(home, "wt", "demo");
    write(project, "other-session/keep.txt", "keep\n");
    await expect(
      removeWorkspace(remove(repo, project, { force: true }), home),
    ).rejects.toMatchObject({ code: "not_a_worktree" });
    expect(existsSync(join(project, "other-session/keep.txt"))).toBe(true);
  });

  it("leaves the repository, another clone and a folder holding a worktree alone", async () => {
    const { repo, home, ctx } = setup();
    await expect(removeWorkspace(remove(repo, repo, { force: true }), home)).rejects.toMatchObject({
      code: "not_a_worktree",
    });
    expect(existsSync(join(repo, ".git"))).toBe(true);

    const clone = join(home, "wt", "demo", "clone");
    mkdirSync(dirname(clone), { recursive: true });
    sh(home, "clone", "-q", repo, clone);
    await expect(removeWorkspace(remove(repo, clone, { force: true }), home)).rejects.toMatchObject(
      { code: "not_a_worktree" },
    );
    expect(existsSync(join(clone, ".git"))).toBe(true);

    // An orphan session folder that a live worktree sits inside.
    const holder = join(home, "wt", "demo", "holder");
    const nested = await prepareWorkspace(
      prepare("sess-nested", repo, { path: join(holder, "inner") }),
      ctx,
    );
    await expect(
      removeWorkspace(remove(repo, holder, { force: true }), home),
    ).rejects.toMatchObject({ code: "not_a_worktree" });
    expect(existsSync(join(nested.cwd, ".git"))).toBe(true);
  });
});
