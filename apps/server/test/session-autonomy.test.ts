import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InboxItem,
  type ProviderInfo,
  type RunnerCommand,
  type Session,
  StartSessionResponse,
} from "@codeden/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import type { RunnerPort } from "../src/services/runner-port";
import { readOnlyUnsupported } from "../src/services/sessions/permissions";
import { updateSession } from "../src/services/sessions/reconfigure";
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

  it("saves the level with session.updated and asks the runner to apply it", async () => {
    const runner = stubRunner();
    const updated = await updateSession(repo, runner.port, session.id, { autonomy: "full" });
    expect(updated.autonomy).toBe("full");
    expect(repo.get(session.id).autonomy).toBe("full");
    expect(runner.commands).toEqual([
      { name: "session.configure", sessionId: session.id, autonomy: "full" },
    ]);
    expect(pending()).toBeUndefined();
    // Recorded in the event log, so projections rebuilt after a restart keep it.
    const last = store
      .listAfter(0)
      .filter((e) => e.type === "session.updated")
      .at(-1);
    const saved = last?.payload as { session: Session } | undefined;
    expect(saved?.session.autonomy).toBe("full");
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

  it("starts an agent session with read-only permissions and switches it live", async () => {
    const res = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      autonomy: "read_only",
      purpose: `Read-only ${Math.random()}`,
      input: { text: "look [approval]" },
    });
    const started = StartSessionResponse.parse(res.body);
    if (started.status !== "started") throw new Error(started.status);
    const id = started.sessionId;
    await waitUntil(async () => ((await statusOf(id)) === "idle" ? true : undefined));
    expect((await h.detail(id)).session.autonomy).toBe("read_only");
    // Read-only never runs the scripted command, so nothing asks.
    expect(await openApprovals(id)).toEqual([]);
    // CodeDen's own tools never commit or push for it either.
    await expect(
      h.server.services.github.createPullRequest(id, { title: "feat: nope" }),
    ).rejects.toMatchObject({ code: "read_only" });
    const patched = await h.api("PATCH", `/sessions/${id}`, { autonomy: "auto" });
    expect(patched.body).toMatchObject({ autonomy: "auto" });
    expect((await h.api("PATCH", `/sessions/${id}`, { autonomy: "read_only" })).status).toBe(200);
  });
});

describe("readOnlyUnsupported", () => {
  const caps = {
    resume: true,
    steer: true,
    interrupt: true,
    approvals: true,
    userQuestions: true,
    subagents: true,
    rollback: false,
    fork: false,
    images: true,
    planMode: true,
    reasoningEffort: true,
    mcp: true,
    skills: false,
  };
  const provider = (readOnly?: boolean): ProviderInfo => ({
    id: "other",
    displayName: "Other",
    models: [],
    capabilities: { ...caps, ...(readOnly === undefined ? {} : { readOnly }) },
  });

  it("refuses read-only agent sessions on providers that cannot enforce it", () => {
    expect(readOnlyUnsupported("agent", "read_only", provider())).toMatch(/Other cannot/);
    expect(readOnlyUnsupported("agent", "read_only", provider(false))).toMatch(/read-only/);
    expect(readOnlyUnsupported("agent", "read_only", provider(true))).toBeNull();
    expect(readOnlyUnsupported("agent", "auto", provider())).toBeNull();
    // PMs and the orchestrator are read-only on every provider; unknown providers pass.
    expect(readOnlyUnsupported("pm", "read_only", provider())).toBeNull();
    expect(readOnlyUnsupported("agent", "read_only", undefined)).toBeNull();
  });
});
