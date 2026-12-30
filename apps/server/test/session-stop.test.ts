import { join } from "node:path";
import type {
  RunnerCommandName,
  RunnerCommandOf,
  RunnerEvent,
  Session,
  SessionStatus,
  UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestRunnerEvents } from "../src/events/ingest-batch";
import { McpTokenStore } from "../src/mcp/tokens";
import { RunnerCommandError } from "../src/runner/client";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { SessionLauncher } from "../src/services/sessions/launcher";
import { SessionLifecycle } from "../src/services/sessions/lifecycle";
import { Outbox } from "../src/services/sessions/outbox";
import { SessionService, type SessionServiceDeps } from "../src/services/sessions/session-service";
import type { UtilityService } from "../src/services/utility";
import type { SettingsStore } from "../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

type Command = RunnerCommandOf<RunnerCommandName>;

let env: GithubEnv;
let calls: Command[];
/** What the runner does about a command; throws to refuse it. */
let answer: () => void;
let tokens: McpTokenStore;
let sessions: SessionService;
let lifecycle: SessionLifecycle;

/**
 * A runner whose `session.stop` changes nothing itself: a session that already finished
 * (completed or failed) has a final status the provider's exit never overwrites.
 */
const runner = {
  isConnected: () => true,
  runnerId: () => "r1",
  providers: () => [],
  mcpProxyUrl: () => null,
  waitForConnection: async () => true,
  request: (async (command: Command) => {
    calls.push(command);
    answer();
    return {};
  }) as RunnerPort["request"],
} as unknown as RunnerPort;

beforeEach(() => {
  env = createGithubEnv();
  calls = [];
  answer = () => {};
  tokens = new McpTokenStore(env.db.db);
  sessions = new SessionService({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    launcher: {},
    outbox: new Outbox(env.db.db, env.store),
    artifacts: {
      externalizeAttachments: (i: UserInput) => i,
      resolveAttachments: (i: UserInput) => i,
    },
    tokens,
  } as unknown as SessionServiceDeps);
  // The real lifecycle: it revokes tokens when a session becomes stopped or completed.
  lifecycle = new SessionLifecycle({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions,
    settings: {} as SettingsStore,
    utility: {} as UtilityService,
    tokens,
  });
  lifecycle.start();
});

afterEach(async () => {
  lifecycle.stop();
  // Let the lifecycle's deferred queue drain run before the database closes.
  await new Promise((resolve) => setImmediate(resolve));
  await env.close();
});

const endedAt = "2026-11-11T09:00:00.000Z";
const finished = (status: SessionStatus): Session => env.addSession({ status, endedAt });
const mint = (session: Session) =>
  tokens.mint({ role: "agent", sessionId: session.id, projectId: session.projectId });

describe("stopping a session that already finished (#116)", () => {
  it.each(["completed", "failed"] as const)(
    "keeps a %s session's status and revokes its MCP token",
    async (status) => {
      const session = finished(status);
      const token = mint(session);
      expect(tokens.verify(token)).toBeDefined();

      const result = await sessions.stop(session.id);
      expect(result.status).toBe(status);
      expect(env.repo.get(session.id)).toMatchObject({ status, endedAt });
      // The provider was stopped, so its tools stop working too.
      expect(calls.map((c) => c.name)).toContain("session.stop");
      expect(tokens.verify(token)).toBeUndefined();
    },
  );

  it("still stops a running session and revokes its token", async () => {
    const session = env.addSession({ status: "running" });
    const token = mint(session);
    const result = await sessions.stop(session.id);
    expect(result.status).toBe("stopped");
    expect(tokens.verify(token)).toBeUndefined();
  });

  it("is only sure of a stop that the runner confirmed", async () => {
    const session = env.addSession({ status: "running" });
    const token = mint(session);
    for (const code of ["runner_unavailable", "timeout", "still_running"]) {
      answer = () => {
        throw Object.assign(new Error(code), { code });
      };
      await expect(sessions.stop(session.id, { sure: true })).rejects.toThrow(code);
      expect(env.repo.get(session.id).status).toBe("running");
    }
    expect(tokens.verify(token)).toBeDefined();
    answer = () => {};
    expect((await sessions.stop(session.id, { sure: true, force: true })).status).toBe("stopped");
    expect(calls.at(-1)).toMatchObject({ name: "session.stop", force: true });
  });

  it("keeps the token of a session whose turn failed but that nobody stopped", () => {
    const session = env.addSession({ status: "running" });
    const token = mint(session);
    // A failed turn leaves the provider process running; its next turn needs the same tools.
    env.repo.update(session.id, (s) => ({ ...s, status: "failed" }));
    expect(env.repo.get(session.id).status).toBe("failed");
    expect(tokens.verify(token)).toBeDefined();
  });
});

describe("stopping a session that is still being started", () => {
  /** Starts it, with a stop that arrives while the runner does `during`. */
  async function startAndStop(during: "workspace.prepare" | "session.start") {
    const session = env.addSession({ status: "starting" });
    const asked: string[] = [];
    const request = async (command: Command) => {
      asked.push(command.name);
      if (command.name === during) await sessions.stop(session.id);
      if (command.name === "session.start") throw new RunnerCommandError("stopped", "stopped");
      return { cwd: join(env.dir, "wt"), branch: "codeden/x", baseBranch: "main" };
    };
    const launcher = new SessionLauncher({
      repo: env.repo,
      projects: { get: () => env.githubProject } as unknown as ProjectService,
      runner: { ...runner, request: request as RunnerPort["request"] },
      inbox: env.inbox,
      home: env.dir,
      worktreesDir: join(env.dir, "wt"),
      orchestratorDir: join(env.dir, "orchestrator"),
      tokens,
    });
    await launcher.launch(session.id, { workspace: { mode: "worktree" } as never });
    expect(env.repo.get(session.id).status).toBe("stopped");
    // Nobody hears of a failure: it was stopped.
    expect(env.inbox.list({ sessionId: session.id })).toEqual([]);
    return asked;
  }

  it("starts no agent once its worktree is ready", async () => {
    expect(await startAndStop("workspace.prepare")).toEqual(["workspace.prepare"]);
  });

  it("is no failed start when the runner stops it as it opens", async () => {
    expect(await startAndStop("session.start")).toContain("session.start");
  });
});

describe("a message to a session that is being stopped", () => {
  /** The runner, with an agent that takes its time to end, as one that saves something does. */
  function slowRunner(session: Session) {
    const asked: string[] = [];
    let state: "open" | "closing" | "gone" = "open";
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    let seq = 0;
    const tell = (event: RunnerEvent) =>
      ingestRunnerEvents(env.db.db, env.store, "r1", [
        { type: "event", seq: ++seq, ts: new Date().toISOString(), event },
      ]);
    const about = { kind: "session.process", sessionId: session.id } as const;
    const request = async (command: Command) => {
      asked.push(command.name);
      if (command.name === "session.stop" && state !== "gone") {
        state = "closing";
        await ended;
        // The old end is told before the answer, and stored by then.
        state = "gone";
        tell({ ...about, state: "exited", exitCode: 0, reason: "stopped" });
        return {};
      }
      // Every other answer takes a moment.
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (command.name === "session.start") {
        while (state === "closing") await new Promise((resolve) => setImmediate(resolve));
        state = "open";
        tell({ ...about, state: "starting" });
        return { resumeToken: "again" };
      }
      if (state !== "open") throw new RunnerCommandError("unknown_session", "not running");
      return {};
    };
    const provider = { id: session.provider, capabilities: { compact: true } };
    const port = {
      ...runner,
      ...{ mcpProxyUrl: () => "http://127.0.0.1:1", providers: () => [provider], request },
    } as unknown as RunnerPort;
    const launcher = new SessionLauncher({
      repo: env.repo,
      projects: { get: () => env.githubProject } as unknown as ProjectService,
      runner: port,
      inbox: env.inbox,
      home: env.dir,
      worktreesDir: join(env.dir, "wt"),
      orchestratorDir: join(env.dir, "orchestrator"),
      tokens,
    });
    const slow = new SessionService({
      ...(sessions as unknown as { deps: SessionServiceDeps }).deps,
      ...{ runner: port, launcher },
    });
    return { asked, slow, end: () => end() };
  }

  it("goes to a new agent once the old one is gone, and the session runs", async () => {
    const session = env.addSession({ status: "idle", cwd: env.dir });
    const old = mint(session);
    const { asked, slow, end } = slowRunner(session);
    const stopping = slow.stop(session.id);
    const sending = slow.send(session.id, { input: { text: "go on", attachments: [] } } as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toEqual(["session.stop"]);
    end();
    await Promise.all([stopping, sending]);
    expect(asked).toEqual(["session.stop", "session.send", "session.start"]);
    expect(env.repo.get(session.id)).toMatchObject({ status: "running", endedAt: null });
    // The new agent has its tools, and the old one's token is worth nothing.
    expect(tokens.verify(old)).toBeUndefined();
    expect(tokens.liveSessionIds().has(session.id)).toBe(true);
  });

  it("starts no agent when it is told to stop again while the message waits", async () => {
    const session = env.addSession({ status: "idle", cwd: env.dir });
    const { asked, slow, end } = slowRunner(session);
    const first = slow.stop(session.id);
    const sending = slow.send(session.id, { input: { text: "go on", attachments: [] } } as never);
    sending.catch(() => {});
    const second = slow.stop(session.id);
    end();
    await Promise.all([first, second]);
    await expect(sending).rejects.toMatchObject({ code: "stopped" });
    expect(asked).not.toContain("session.start");
    expect(env.repo.get(session.id).status).toBe("stopped");
  });

  it("starts no agent to compact it either", async () => {
    const session = env.addSession({ status: "idle", cwd: env.dir, resumeToken: "before" });
    const { asked, slow, end } = slowRunner(session);
    const first = slow.stop(session.id);
    const compacting = slow.compact(session.id);
    compacting.catch(() => {});
    const second = slow.stop(session.id);
    end();
    await Promise.all([first, second]);
    await expect(compacting).rejects.toMatchObject({ code: "stopped" });
    expect(asked).toEqual(["session.stop", "session.stop"]);
    expect(env.repo.get(session.id).status).toBe("stopped");
  });

  it("drops a queued message that was on its way when the stop came", async () => {
    const session = env.addSession({ status: "idle", cwd: env.dir });
    const { asked, slow, end } = slowRunner(session);
    end();
    slow.adoptQueued(session.id, [
      { input: { text: "go on", attachments: [] }, from: "user" },
    ] as never);
    while (!asked.includes("session.send")) await new Promise((resolve) => setImmediate(resolve));
    await slow.stop(session.id);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(asked).not.toContain("session.start");
    expect(slow.hasOutbox(session.id)).toBe(false);
    expect(env.repo.get(session.id).status).toBe("stopped");
  });

  it("starts no agent when the stop comes after it", async () => {
    const session = env.addSession({ status: "stopped", cwd: env.dir });
    const { asked, slow, end } = slowRunner(session);
    end();
    await slow.stop(session.id);
    const sending = slow.send(session.id, { input: { text: "go on", attachments: [] } } as never);
    sending.catch(() => {});
    while (!asked.includes("session.send")) await new Promise((resolve) => setImmediate(resolve));
    await slow.stop(session.id);
    await expect(sending).rejects.toMatchObject({ code: "stopped" });
    expect(asked).not.toContain("session.start");
    expect(env.repo.get(session.id).status).toBe("stopped");
  });
});
