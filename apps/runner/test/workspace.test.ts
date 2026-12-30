import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunnerEvent } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { assertRemovable, removeWorkspace } from "../src/workspace/removal";
import { prepareWorkspace } from "../src/workspace/worktree";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

function setup(files?: Record<string, string>) {
  const repo = makeRepo(files);
  const home = tempDir("codeden-home-");
  dirs.push(repo, home);
  const events: RunnerEvent[] = [];
  const ctx = {
    home,
    supervisor: new ProcessSupervisor(),
    emit: (e: RunnerEvent) => events.push(e),
  };
  return { repo, home, events, ctx };
}

const prepare = (sessionId: string, repoPath: string, extra: Record<string, unknown> = {}) => ({
  name: "workspace.prepare" as const,
  sessionId,
  repoPath,
  strategy: "worktree" as const,
  setupCommands: [],
  ...extra,
});

// Git-heavy (clones, worktrees, fetches): slow on loaded Windows runners.
describe("workspace.prepare", () => {
  it("creates a worktree under <home>/wt/<slug>/<short> on codeden/<short> from the default branch", async () => {
    const { repo, home, ctx } = setup();
    sh(repo, "checkout", "-q", "-b", "other");
    write(repo, "other.txt", "o\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "other");

    const result = await prepareWorkspace(
      prepare("3f2a9c1e-7b4d-4e2a-9c1e-000000000001", repo, { projectSlug: "demo" }),
      ctx,
    );
    expect(result.cwd).toBe(resolve(join(home, "wt", "demo", "3f2a9c1e")));
    expect(result.branch).toBe("codeden/3f2a9c1e");
    expect(result.created).toBe(true);
    expect(sh(result.cwd, "symbolic-ref", "--short", "HEAD")).toBe("codeden/3f2a9c1e");
    // Based on main (the default branch), not the currently checked-out `other`.
    expect(existsSync(join(result.cwd, "other.txt"))).toBe(false);
    expect(sh(repo, "symbolic-ref", "--short", "HEAD")).toBe("other");

    // Idempotent: preparing again reuses the worktree.
    const again = await prepareWorkspace(
      prepare("3f2a9c1e-7b4d-4e2a-9c1e-000000000001", repo, { projectSlug: "demo" }),
      ctx,
    );
    expect(again).toMatchObject({ cwd: result.cwd, created: false, branch: "codeden/3f2a9c1e" });
  });

  it("keeps tags that exist only here when it fetches, whatever git is told to prune", async () => {
    const { repo: upstream, ctx } = setup();
    const clone = tempDir("codeden-clone-");
    dirs.push(clone);
    sh(clone, "clone", "-q", upstream, ".");
    sh(clone, "config", "fetch.pruneTags", "true");
    sh(clone, "tag", "only-here");

    await prepareWorkspace(prepare("sess-tags", clone, { fetch: true }), ctx);
    expect(sh(clone, "tag").trim()).toBe("only-here");
  });

  it("refuses a dirty worktree before touching it, but ignores ignored files", async () => {
    const { repo, home, ctx } = setup();
    write(repo, ".gitignore", "build/\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "ignore build");
    const result = await prepareWorkspace(prepare("sess-dirty", repo), ctx);
    const cmd = { name: "workspace.remove" as const, repoPath: repo, path: result.cwd };
    write(result.cwd, "build/out.js", "ignored\n");
    await expect(assertRemovable(cmd, home)).resolves.toMatchObject({ state: "registered" });
    write(result.cwd, "notes.txt", "uncommitted\n");
    await expect(assertRemovable(cmd, home)).rejects.toMatchObject({ code: "worktree_dirty" });
    await expect(assertRemovable({ ...cmd, force: true }, home)).resolves.toMatchObject({
      state: "registered",
    });
    expect(existsSync(join(result.cwd, "notes.txt"))).toBe(true);
  });

  it("recreates a removed worktree from its branch", async () => {
    const { repo, home, ctx } = setup();
    const first = await prepareWorkspace(prepare("sess-back", repo), ctx);
    write(first.cwd, "work.txt", "committed\n");
    sh(first.cwd, "add", "-A");
    sh(first.cwd, "commit", "-q", "-m", "work");
    await removeWorkspace({ name: "workspace.remove", repoPath: repo, path: first.cwd }, home);
    expect(existsSync(first.cwd)).toBe(false);
    const again = await prepareWorkspace(
      prepare("sess-back", repo, { path: first.cwd, branch: first.branch ?? undefined }),
      ctx,
    );
    expect(again.cwd).toBe(first.cwd);
    expect(again.branch).toBe(first.branch);
    expect(existsSync(join(again.cwd, "work.txt"))).toBe(true);
  });
});
