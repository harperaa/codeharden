import { join } from "node:path";
import {
  defaultSettings,
  type RunnerCommandName,
  type RunnerCommandOf,
  type Session,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALLOCATE_WAIT_MS, hardenAllocateGate } from "../src/harden/allocate-gate";
import { hardenRelaunchInput } from "../src/harden/first-input";
import { McpTokenStore } from "../src/mcp/tokens";
import type { RunnerPort } from "../src/services/runner-port";
import { type LauncherDeps, SessionLauncher } from "../src/services/sessions/launcher";
import { StorageMeter } from "../src/services/sessions/storage-meter";
import { WorktreeCleanup } from "../src/services/sessions/worktree-cleanup";
import { sampleSession } from "./helpers";
import { createGithubEnv, type GithubEnv } from "./support/github-env";
import { cleanWorkspaceAnswer } from "./support/harden-workspace-answers";

/**
 * #224: new sessions sat in `starting` with no worktree, no message and no error, across
 * projects and providers, while a `cleanup_failed` item showed a worktree removal going wrong.
 * The storage check before a new worktree ran the whole cleanup inside the start, with no time
 * limit. A start now waits for it at most `ALLOCATE_WAIT_MS`, then is queued with the reason.
 */
let env: GithubEnv;
/** Runner commands, as `name session-or-path`, in order. */
let commands: string[];
/** Background failures the gate logged. */
let logged: string[];

const OLD = "2026-09-01T10:00:00.000Z";
const OLD_WORKTREE = () => join(env.dir, "wt", "widgets", "old");

beforeEach(() => {
  env = createGithubEnv();
  commands = [];
  logged = [];
});

afterEach(async () => {
  vi.useRealTimers();
  await env.close();
});

/**
 * A runner that answers everything at once, except `workspace.remove` when `hang` (a removal
 * stuck on a git lock or a process that won't end): it never answers.
 */
function runner(hang: boolean): RunnerPort {
  return {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: RunnerCommandOf<RunnerCommandName>) => {
      const target = "sessionId" in command ? command.sessionId : "";
      commands.push(
        `${command.name} ${command.name === "workspace.remove" ? command.path : target}`,
      );
      switch (command.name) {
        case "workspace.remove":
          return hang ? new Promise(() => {}) : { removed: true };
        case "workspace.prepare":
          return { cwd: command.path, branch: command.branch, created: true, setup: [] };
        case "session.start":
          return { resumeToken: "r-1" };
        default:
          return cleanWorkspaceAnswer(command) ?? {};
      }
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;
}

function add(patch: Partial<Session>): Session {
  const session: Session = {
    ...sampleSession,
    projectId: env.githubProject.id,
    scope: { projectId: env.githubProject.id },
    role: "agent",
    createdAt: OLD,
    updatedAt: OLD,
    ...patch,
  } as Session;
  env.repo.create(session, {
    workspaceMode: "worktree",
    workspaceFallback: null,
    forced: null,
    queuedBehind: [],
  });
  return session;
}

/** Let every promise and I/O callback that can run, run (no timers involved). */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/**
 * Wait until `reached`. The cleanup reads the real disk, which takes a busy machine more turns
 * than `settle` gives it. No timers involved, since some tests fake them.
 */
async function until(reached: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!reached() && performance.now() < deadline) await new Promise((r) => setImmediate(r));
}

interface Setup {
  /** The archived session's worktree removal never answers. */
  hang?: boolean;
  /** The home is short of its free-space reserve (default), or has room. */
  short?: boolean;
  /** A meter of the test's own instead of a real one. */
  meter?: StorageMeter;
}

/**
 * Start a new session in a worktree while the cleanup has an archived session's worktree to
 * remove, wired as the server wires it (`container.ts`, `beforeAllocate`). Returns the session
 * once everything that could run without a timer, ran.
 */
async function startBesideRemoval(setup: Setup = {}) {
  const port = runner(setup.hang ?? false);
  const settings = defaultSettings();
  settings.worktrees.reserveGiB = (setup.short ?? true) ? 100_000 : 0;
  settings.worktrees.budgetGiB = 100_000;
  const meter = setup.meter ?? new StorageMeter(env.dir);
  const cleanup = new WorktreeCleanup({
    repo: env.repo,
    projects: { get: () => env.githubProject } as never,
    runner: port,
    store: env.store,
    settings: () => settings,
    stopSession: async () => undefined,
    inbox: env.inbox,
    sleep: async () => undefined,
    home: env.dir,
    meter,
  });
  // An archived session of another task whose worktree the sweep removes (session 375e520c).
  add({
    id: "old-archived",
    status: "stopped",
    archivedAt: OLD,
    cwd: OLD_WORKTREE(),
    worktreePath: OLD_WORKTREE(),
    branch: "codeden/old",
  });
  const fresh = add({
    id: "new-session",
    status: "starting",
    cwd: env.dir,
    worktreePath: null,
    branch: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const launcher = new SessionLauncher({
    repo: env.repo,
    projects: { get: () => env.githubProject } as never,
    runner: port,
    inbox: env.inbox,
    home: env.dir,
    artifacts: env.artifacts,
    worktreesDir: join(env.dir, "wt"),
    orchestratorDir: join(env.dir, "orchestrator"),
    tokens: new McpTokenStore(env.db.db),
    allocated: (path: string) => meter.invalidate(path),
    beforeAllocate: hardenAllocateGate({
      meter,
      sweep: () => cleanup.sweep(),
      policy: () => settings.worktrees,
      log: (message) => logged.push(message),
    }),
  } as unknown as LauncherDeps);

  const launched = launcher.launch(fresh.id, {
    workspace: { mode: "worktree" },
    input: { text: "hello", attachments: [] },
  });
  await settle();
  return { id: fresh.id, launched };
}

const prepared = (id: string) => commands.includes(`workspace.prepare ${id}`);
const removalAsked = () => commands.includes(`workspace.remove ${OLD_WORKTREE()}`);

describe("a new session's start and an unrelated worktree removal (#224)", () => {
  it("stops waiting on another session's removal that hangs, and queues the start with the reason", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { id, launched } = await startBesideRemoval({ hang: true });
    // The cleanup reached the unrelated removal, which hangs.
    await until(removalAsked);
    expect(removalAsked()).toBe(true);
    expect(env.repo.get(id).status).toBe("starting");
    // A server that restarted now would launch it again with its first message.
    expect(hardenRelaunchInput(env.repo, id)).toEqual({ text: "hello", attachments: [] });
    await vi.advanceTimersByTimeAsync(ALLOCATE_WAIT_MS);
    await launched;
    // The start is not left in `starting` with nothing to show: it is queued and says why.
    const session = env.repo.get(id);
    expect(session.status).toBe("queued");
    expect(session.workspace?.waiting?.reason).toMatch(/Removing finished.*taking longer/);
    expect(prepared(id)).toBe(false);
  });

  it("is queued with the reason when the cleanup is done but the home is still short", async () => {
    const { id, launched } = await startBesideRemoval({ hang: false });
    await launched;
    expect(removalAsked()).toBe(true);
    const session = env.repo.get(id);
    expect(session.status).toBe("queued");
    expect(session.workspace?.waiting?.reason).toMatch(/^Free disk space is below/);
  });

  it("goes ahead once a cleanup that finishes in time made room, as upstream's did", async () => {
    const meter = new StorageMeter(env.dir);
    let short = true;
    meter.blocked = async () => (short ? "Free disk space is below the workspace reserve" : null);
    meter.refresh = async () => {
      short = false;
      return 0;
    };
    const { id } = await startBesideRemoval({ meter });
    await until(() => prepared(id));
    expect(removalAsked()).toBe(true);
    expect(prepared(id)).toBe(true);
  });

  it("prepares the worktree at once when the home has room, without any cleanup", async () => {
    const { id, launched } = await startBesideRemoval({ short: false });
    await launched;
    expect(prepared(id)).toBe(true);
    expect(removalAsked()).toBe(false);
    // The runner took the first message: it is never handed over again.
    expect(commands).toContain(`session.start ${id}`);
    expect(hardenRelaunchInput(env.repo, id)).toBeUndefined();
  });

  it("runs one cleanup for starts that arrive together, and logs one that fails", async () => {
    let sweeps = 0;
    let fail: (error: Error) => void = () => {};
    const gate = hardenAllocateGate({
      meter: {
        blocked: async () => "Free disk space is below the workspace reserve",
        refresh: async () => 0,
      },
      // The first cleanup fails (once the test says so); later ones finish at once.
      sweep: () => {
        sweeps += 1;
        return sweeps === 1 ? new Promise((_, reject) => (fail = reject)) : Promise.resolve();
      },
      policy: () => defaultSettings().worktrees,
      log: (message) => logged.push(message),
    });
    const first = gate();
    const second = gate();
    await settle();
    expect(sweeps).toBe(1);
    fail(new Error("git is locked"));
    await expect(first).rejects.toMatchObject({ code: "workspace_limit", status: 503 });
    await expect(second).rejects.toMatchObject({ code: "workspace_limit" });
    expect(logged).toEqual(["workspace storage cleanup failed: git is locked"]);
    // The next start that finds the home short starts a new cleanup.
    await expect(gate()).rejects.toMatchObject({ code: "workspace_limit" });
    expect(sweeps).toBe(2);
  });

  it("stops waiting for a storage check that takes too long, and queues the start", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const meter = new StorageMeter(env.dir);
    // Measuring every worktree folder of a large home: no answer within the wait.
    type Reason = Awaited<ReturnType<StorageMeter["blocked"]>>;
    let answer: (reason: Reason) => void = () => {};
    meter.blocked = () => new Promise<Reason>((resolve) => (answer = resolve));
    const { id, launched } = await startBesideRemoval({ meter });
    expect(env.repo.get(id).status).toBe("starting");
    await vi.advanceTimersByTimeAsync(ALLOCATE_WAIT_MS);
    await launched;
    const session = env.repo.get(id);
    expect(session.status).toBe("queued");
    expect(session.workspace?.waiting?.reason).toMatch(/taking longer than usual/);
    expect(prepared(id)).toBe(false);
    // The check finishes later in the background, unobserved by the start.
    answer(null);
    await settle();
    expect(logged).toEqual([]);
  });

  it("lists the storage page's rows without waiting for a size", async () => {
    // A walk that never ends (millions of files): the report still comes back, sizes pending.
    let walks = 0;
    const meter = new StorageMeter(env.dir, () => {
      walks++;
      return new Promise(() => {});
    });
    const cleanup = new WorktreeCleanup({
      repo: env.repo,
      projects: { get: () => env.githubProject, list: () => [] } as never,
      runner: runner(false),
      store: env.store,
      settings: () => defaultSettings(),
      stopSession: async () => undefined,
      inbox: env.inbox,
      sleep: async () => undefined,
      home: env.dir,
      meter,
    });
    add({
      id: "listed",
      status: "stopped",
      cwd: OLD_WORKTREE(),
      worktreePath: OLD_WORKTREE(),
      branch: "codeden/old",
    });
    const report = await cleanup.storage.report();
    expect(report.rows.find((r) => r.sessionId === "listed")).toMatchObject({ sized: false });
    expect(report.totalBytes).toBeUndefined();
    // A second report (the page's refresh) queues no second walk of the same folder.
    await cleanup.storage.report();
    await settle();
    expect(walks).toBe(1);
  });
});
