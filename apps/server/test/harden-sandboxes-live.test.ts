import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  HardenLiveSandboxes,
  StartSessionRequest,
  WorktreeCleanupOutcome,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installId } from "../src/execution/docker/backend";
import { SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { FakeSandboxDriver, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { fakeSandboxesRoot } from "../src/harden/sandboxes/registry";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { createSandboxesEnv, FAKE, PHONE, type SandboxesEnv } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";

/**
 * Settings › Sandboxes, the live list (cloud sandboxes phase C2, design §7): every sandbox of
 * this install with its session, Stop that keeps the disk, and Delete by upstream's archive
 * rule, on the scripted backend.
 */

let env: SandboxesEnv;
beforeEach(async () => {
  env = await createSandboxesEnv();
  await env.server.services.projects.update(env.projectId, { execution: { backend: FAKE } });
});
afterEach(() => env.close());

const list = async (peer?: string) =>
  HardenLiveSandboxes.parse((await env.call("GET", "/sandboxes", undefined, peer)).body);

async function startSession(text: string): Promise<{ id: string; name: string; cwd: string }> {
  const started = await env.server.services.sessions.start(
    StartSessionRequest.parse({
      projectId: env.projectId,
      provider: "fake",
      input: { text, attachments: [] },
    }),
  );
  if (started.status !== "started") throw new Error("the session didn't start");
  const id = started.sessionId;
  await env.server.services.sessions.launching.get(id);
  await waitUntil(() => env.server.services.sessionRepo.get(id).status === "idle");
  const record = env.server.runners.list().find((r) => r.sessionId === id);
  return {
    id,
    name: record?.sandboxRef as string,
    cwd: env.server.services.sessionRepo.get(id).cwd,
  };
}

const remove = async (name: string, force = false) => {
  const res = await env.call("POST", `/sandboxes/${name}/delete`, { backend: FAKE, force });
  expect(res.status).toBe(200);
  return WorktreeCleanupOutcome.parse(res.body);
};

describe("the live sandboxes", () => {
  it("are empty with nothing running", async () => {
    expect(await list()).toEqual({ remote: false, sandboxes: [], problems: [] });
  });

  it("list a session's sandbox with its session and project, and Stop keeps it", async () => {
    const { id, name } = await startSession("list me");
    const [row] = (await list()).sandboxes;
    expect(row).toMatchObject({
      backend: FAKE,
      backendLabel: "Scripted sandboxes",
      name,
      state: "running",
      sessionId: id,
      projectId: env.projectId,
      projectName: expect.any(String),
      busy: false,
      orphan: false,
    });
    expect(row?.createdAt).not.toBeNull();

    // Another device can stop it; its disk stays.
    const stopped = await env.call("POST", `/sandboxes/${name}/stop`, { backend: FAKE }, PHONE);
    expect(stopped.status).toBe(200);
    expect(HardenLiveSandboxes.parse(stopped.body).sandboxes[0]).toMatchObject({
      name,
      state: "stopped",
    });
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
  });

  it("Delete keeps a sandbox with unpushed work, with upstream's message, unless forced", async () => {
    const { name, cwd } = await startSession("dirty");
    writeFileSync(join(cwd, "draft.md"), "draft\n");
    expect(await remove(name)).toMatchObject({
      status: "kept_changes",
      message:
        "The container's clone has uncommitted changes in 1 file, so the container and its volume were kept",
      unpushed: { uncommitted: 1 },
    });
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);

    expect(await remove(name, true)).toMatchObject({
      status: "removed",
      message: "Deleted with the container: uncommitted changes in 1 file",
    });
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(false);
    expect((await list()).sandboxes).toEqual([]);
  });

  it("Delete removes a clean sandbox at once, archiving its session as upstream's archive does", async () => {
    const { id, name } = await startSession("clean");
    expect(await remove(name)).toMatchObject({ status: "removed", message: null });
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(false);
    const session = env.server.services.sessionRepo.get(id);
    expect(session.archivedAt).not.toBeNull();
    expect(session.status).toBe("stopped");
  });

  it("Delete stops a live session before its clone is checked", async () => {
    const { id, name, cwd } = await startSession("busy");
    const sessions = env.server.services.sessions;
    const stopped: string[] = [];
    const stop = sessions.stop.bind(sessions);
    sessions.stop = async (sessionId, ...rest) => {
      // When the stop comes, the clone hasn't been checked yet: a write now is still seen.
      writeFileSync(join(cwd, "late.md"), "written before the stop finished\n");
      stopped.push(sessionId);
      return stop(sessionId, ...rest);
    };
    expect(await remove(name)).toMatchObject({ status: "kept_changes" });
    expect(stopped).toEqual([id]);
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
  });

  it("mark a sandbox whose session was archived as an orphan, still deleted by the rule", async () => {
    const { id, name, cwd } = await startSession("archive me");
    writeFileSync(join(cwd, "draft.md"), "draft\n");
    const archived = await env.server.services.worktreeCleanup.archive(id);
    expect(archived.worktree.status).toBe("kept_changes");
    expect((await list()).sandboxes[0]).toMatchObject({ name, orphan: true, sessionId: id });
    expect((await remove(name)).status).toBe("kept_changes");
    expect((await remove(name, true)).status).toBe("removed");
  });

  it("mark a sandbox without a runner record as an orphan: kept unless forced", async () => {
    const driver = new FakeSandboxDriver(fakeSandboxesRoot(env.home));
    const { name } = await driver.create({
      recordId: "stray-1",
      sessionId: "gone-session",
      projectId: env.projectId,
      image: "fake-runner:0",
      size: { id: "small", vcpus: 2, memoryMb: 4096, label: "2 vCPU, 4 GB" },
      region: null,
      // This install's label: an unlabelled sandbox is never this install's (review M6).
      labels: { [SANDBOX_LABELS.install]: installId(env.home) },
      fake: true,
    });
    // This install made it (a provision books its name first; review of C7, M7).
    const sandboxes = env.server.services.sandboxes as unknown as HardenSandboxService;
    (await sandboxes.cloud.backend(FAKE))?.created?.add(name);
    expect((await list()).sandboxes[0]).toMatchObject({ name, orphan: true, sessionId: null });
    expect(await remove(name)).toEqual({
      status: "failed",
      message: `${name} has no session to check its clone with. The container and its volume were kept.`,
    });
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
    expect(await remove(name, true)).toEqual({
      status: "removed",
      message:
        "Its clone couldn't be checked first, so anything it hadn't pushed was deleted with the container",
    });
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(false);
  });

  it("can't stop or delete a sandbox that isn't this install's, or on another backend", async () => {
    const { name } = await startSession("mine");
    const elsewhere = await env.call("POST", `/sandboxes/${name}/stop`, { backend: "docker" });
    expect(elsewhere.status).toBe(404);
    const unknown = await env.call("POST", "/sandboxes/not-ours/delete", { backend: FAKE });
    expect(unknown.status).toBe(404);
    expect(fakeSandboxCloud.sandboxes.get(name)?.state).toBe("running");
  });
});
