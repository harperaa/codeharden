import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InboxItem,
  type RunnerCommand,
  type Session,
  SessionDetail,
  StartSessionResponse,
} from "@codeden/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import type { RunnerPort } from "../src/services/runner-port";
import { applyPendingConfig, updateSession } from "../src/services/sessions/reconfigure";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { type Harness, startHarness, waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";

/** A runner stand-in that records commands and fails with `failWith` when set. */
function stubRunner() {
  const commands: RunnerCommand[] = [];
  const state: { failWith?: string } = {};
  const port: RunnerPort = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: RunnerCommand) => {
      commands.push(command);
      if (state.failWith) throw Object.assign(new Error(state.failWith), { code: state.failWith });
      return {};
    }) as RunnerPort["request"],
  };
  return { port, commands, state };
}

describe("updateSession with autonomy", () => {
  let dir: string;
  let database: Database;
  let store: EventStore;
  let repo: SessionRepo;
  const session: Session = { ...sampleSession, id: "s-auto", status: "running" };
  const pending = () =>
    (repo.find(session.id)?.startMeta as { pendingConfig?: Record<string, unknown> } | null)
      ?.pendingConfig;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-autonomy-"));
    database = openDatabase(join(dir, "codeden.db"));
    store = new EventStore(database.db);
    repo = new SessionRepo(database.db, store);
    repo.create(session, {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    });
  });
  afterEach(async () => {
    database.close();
    await removeTree(dir);
  });

  it("keeps model, effort and speed for the next turn while autonomy goes out at once", async () => {
    const runner = stubRunner();
    await updateSession(repo, runner.port, session.id, {
      autonomy: "supervised",
      effort: "high",
      speed: "fast",
    });
    expect(runner.commands).toEqual([
      { name: "session.configure", sessionId: session.id, autonomy: "supervised" },
    ]);
    expect(pending()).toEqual({ effort: "high", speed: "fast" });
    expect(repo.get(session.id).speed).toBe("fast");
    await applyPendingConfig(repo, runner.port, repo.get(session.id));
    expect(runner.commands.at(-1)).toEqual({
      name: "session.configure",
      sessionId: session.id,
      effort: "high",
      speed: "fast",
    });
    expect(pending()).toBeUndefined();
  });

  it("retries before the next turn when the runner cannot take it now", async () => {
    const runner = stubRunner();
    runner.state.failWith = "runner_unavailable";
    const updated = await updateSession(repo, runner.port, session.id, { autonomy: "full" });
    expect(updated.autonomy).toBe("full");
    expect(pending()).toEqual({ autonomy: "full" });

    runner.state.failWith = undefined;
    await applyPendingConfig(repo, runner.port, repo.get(session.id));
    expect(runner.commands.at(-1)).toEqual({
      name: "session.configure",
      sessionId: session.id,
      autonomy: "full",
    });
    expect(pending()).toBeUndefined();
  });

  it("drops the retry once a later change reaches the runner", async () => {
    const runner = stubRunner();
    runner.state.failWith = "timeout";
    await updateSession(repo, runner.port, session.id, { autonomy: "full", model: "m" });
    expect(pending()).toEqual({ model: "m", autonomy: "full" });
    runner.state.failWith = undefined;
    await updateSession(repo, runner.port, session.id, { autonomy: "auto" });
    expect(pending()).toEqual({ model: "m" });
  });
});

describe("PATCH /api/sessions/:id with autonomy, through a real runner", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  const openApprovals = async (id: string) =>
    ((await h.api("GET", `/inbox?sessionId=${id}`)).body as unknown[])
      .map((i) => InboxItem.parse(i))
      .filter((i) => i.kind === "approval" && i.status === "open");
  const statusOf = async (id: string) => (await h.detail(id)).session.status;

  it("applies the level to the live session from its next tool call", async () => {
    const id = await h.startFakeSession("first");
    expect((await h.detail(id)).session.autonomy).toBe("auto");

    const full = await h.api("PATCH", `/sessions/${id}`, { autonomy: "full" });
    expect(full.status).toBe(200);
    expect(full.body).toMatchObject({ autonomy: "full" });
    // The runner took it, so nothing is left to retry.
    const meta = () =>
      h.server.services.sessionRepo.find(id)?.startMeta as { pendingConfig?: unknown };
    expect(meta().pendingConfig).toBeUndefined();

    // The Fake's scripted command approval is skipped on full: the turn just finishes.
    await h.api("POST", `/sessions/${id}/messages`, { input: { text: "go [approval]" } });
    await waitUntil(async () => ((await statusOf(id)) === "idle" ? true : undefined));
    expect(await openApprovals(id)).toEqual([]);

    // Back to auto: the same request asks again.
    await h.api("PATCH", `/sessions/${id}`, { autonomy: "auto" });
    await h.api("POST", `/sessions/${id}/messages`, { input: { text: "again [approval]" } });
    await waitUntil(async () => ((await statusOf(id)) === "waiting" ? true : undefined));
    expect(await openApprovals(id)).toHaveLength(1);
    expect(SessionDetail.parse((await h.api("GET", `/sessions/${id}`)).body).session.autonomy).toBe(
      "auto",
    );
  });

  it("saves the level for a session that is not running and rejects bad values", async () => {
    const res = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      purpose: `Stopped ${Math.random()}`,
      input: { text: "hi" },
    });
    const started = StartSessionResponse.parse(res.body);
    if (started.status !== "started") throw new Error(started.status);
    await waitUntil(async () =>
      (await statusOf(started.sessionId)) === "idle" ? true : undefined,
    );
    await h.api("POST", `/sessions/${started.sessionId}/stop`);
    const patched = await h.api("PATCH", `/sessions/${started.sessionId}`, {
      autonomy: "supervised",
    });
    expect(patched.status).toBe(200);
    expect((await h.detail(started.sessionId)).session.autonomy).toBe("supervised");
    expect(
      (await h.api("PATCH", `/sessions/${started.sessionId}`, { autonomy: "max" })).status,
    ).toBe(400);
  });
});
