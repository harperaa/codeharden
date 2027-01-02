import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CreateProjectResponse, type Role } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sameRealPath } from "../src/services/projects/detect";
import { type Harness, startHarness, waitUntil } from "./support/harness";

/**
 * The PM's `start_session` keeps a new worktree unless the request names the project checkout
 * (`workspace: "repo_root"`). A worktree request is never replaced by the checkout.
 */
describe("PM start_session workspace", () => {
  let h: Harness;
  const PM = "pm-workspace";

  const call = (args: unknown) =>
    h.server.services.tools.call("start_session", args, {
      role: "pm" as Role,
      sessionId: PM,
      projectId: h.projectId,
      caller: "mcp",
      signal: new AbortController().signal,
    });

  const startedId = async (args: unknown): Promise<string> => {
    const res = await call(args);
    expect(res.isError, res.text).toBe(false);
    const body = JSON.parse(res.text) as { status: string; sessionId?: string };
    expect(body.status).toBe("started");
    if (!body.sessionId) throw new Error(res.text);
    await waitUntil(async () =>
      (await h.detail(body.sessionId as string)).session.status === "idle" ? true : undefined,
    );
    return body.sessionId;
  };

  beforeAll(async () => {
    h = await startHarness();
  });

  afterAll(async () => {
    await h?.close();
  });

  it("starts a new worktree when workspace is left out, and the checkout only when asked", async () => {
    const worktreeId = await startedId({
      prompt: "Fix the typo",
      purpose: "Fix typo",
      workKey: "issue:295",
      provider: "fake",
    });
    const worktree = await h.detail(worktreeId);
    expect(worktree.startMeta?.workspaceMode).toBe("worktree");
    expect(worktree.session.worktreePath).not.toBeNull();
    expect(sameRealPath(worktree.session.cwd, h.repo)).toBe(false);

    const checkoutId = await startedId({
      prompt: "Bring local main up to date",
      purpose: "Update local main",
      workKey: "request:update-main",
      provider: "fake",
      workspace: "repo_root",
    });
    const checkout = await h.detail(checkoutId);
    expect(checkout.startMeta?.workspaceMode).toBe("repo_root");
    expect(checkout.session.worktreePath).toBeNull();
    expect(sameRealPath(checkout.session.cwd, h.repo)).toBe(true);
  });

  it("keeps an explicit worktree request as a worktree, never the project folder", async () => {
    const id = await startedId({
      prompt: "Fix the other typo",
      purpose: "Fix other typo",
      workKey: "issue:296",
      provider: "fake",
      workspace: "worktree",
    });
    const session = await h.detail(id);
    expect(session.startMeta?.workspaceMode).toBe("worktree");
    expect(session.session.worktreePath).not.toBeNull();
    expect(sameRealPath(session.session.cwd, h.repo)).toBe(false);
  });

  it("refuses a worktree when one cannot be made, and does not run in the project folder", async () => {
    const folder = join(h.home, "not-a-repo");
    mkdirSync(folder);
    writeFileSync(join(folder, "notes.txt"), "lyrics\n");
    const created = CreateProjectResponse.parse(
      (await h.api("POST", "/projects", { source: { type: "local", path: folder } })).body,
    );
    expect(created.detected.isGitRepo).toBe(false);
    const res = await h.server.services.tools.call(
      "start_session",
      {
        prompt: "Fix the typo",
        purpose: "Fix typo",
        workKey: "issue:297",
        provider: "fake",
        workspace: "worktree",
      },
      {
        role: "pm" as Role,
        sessionId: PM,
        projectId: created.project.id,
        caller: "mcp",
        signal: new AbortController().signal,
      },
    );
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(/not a git repository/i);
    const sessions = h.server.services.sessionRepo.list({
      projectId: created.project.id,
      role: "agent",
    });
    expect(sessions).toEqual([]);
  });
});
