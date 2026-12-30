import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  defaultSettings,
  HARDEN_STORAGE_INBOX_ID,
  type Session,
  type Settings,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_FIX } from "../src/harden/allocate-gate";
import { hardenKeepFirstInput, hardenRelaunchInput } from "../src/harden/first-input";
import { HardenStorageAdmission, hardenNoteBudgetSet } from "../src/harden/storage-admission";
import { GiB, StorageMeter } from "../src/services/sessions/storage-meter";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/**
 * #224: a start refused for storage is told once in the inbox, starts again from Settings, and a
 * start a restart left in `starting` is launched again. A budget nobody set only warns.
 */
let env: GithubEnv;
let settings: Settings;
let started: string[];
let launching: Map<string, Promise<void>>;
let bytes: number;

const make = () => {
  const meter = new StorageMeter(env.dir, async () => ({ bytes, singleLinkBytes: bytes }));
  return {
    meter,
    admission: new HardenStorageAdmission({
      meter,
      sweep: async () => [],
      settings: () => settings,
      repo: env.repo,
      store: env.store,
      inbox: env.inbox,
      sessions: () => ({
        launching,
        startQueued: (s: Session) => {
          started.push(s.id);
          // As the service's own: the start is in flight from here on.
          launching.set(s.id, new Promise(() => {}));
          env.repo.update(s.id, (x) => ({ ...x, status: "starting" }));
        },
      }),
      launcher: { launch: async () => {} },
    }),
  };
};

const withBudget = (set: boolean, budgetGiB = 1): Settings => {
  const base = defaultSettings();
  return {
    ...base,
    worktrees: { ...base.worktrees, budgetGiB, reserveGiB: 0 },
    harden: { ...base.harden, storageBudgetSet: set },
  };
};

const item = () => env.inbox.find(HARDEN_STORAGE_INBOX_ID);

/**
 * Wait until `reached`. The gate doesn't wait for its report to the inbox, which first reads the
 * real disk's free space: that has no fixed number of turns on a busy machine.
 */
async function until(reached: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!reached() && performance.now() < deadline) await new Promise((r) => setImmediate(r));
}

beforeEach(() => {
  env = createGithubEnv();
  mkdirSync(join(env.dir, "wt", "widgets", "a"), { recursive: true });
  started = [];
  launching = new Map();
  bytes = 5 * GiB;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await env.close();
});

describe("starts refused for storage (#224)", () => {
  it("only warns over a budget nobody set", async () => {
    settings = withBudget(false);
    const { meter, admission } = make();
    await meter.refresh();
    await expect(admission.gate()).resolves.toBeUndefined();
    await until(() => item() !== undefined);
    expect(item()).toMatchObject({ kind: "storage_blocked", status: "open", priority: "normal" });
    expect((await admission.status()).state).toBe("over_default_budget");
  });

  it("refuses over a budget a person set, with one item that clears once starts work", async () => {
    settings = withBudget(true);
    const { meter, admission } = make();
    // Each refusal's report reads the status once, then writes the item in the same turn.
    const status = vi.spyOn(admission, "status");
    const reported = () => status.mock.settledResults.filter((r) => r.type === "fulfilled").length;
    await meter.refresh();
    await expect(admission.gate()).rejects.toMatchObject({ code: "workspace_limit" });
    await expect(admission.gate()).rejects.toThrow(STORAGE_FIX);
    // Both reports are in, so the second one had its chance to add an item of its own.
    await until(() => reported() === 2);
    expect(reported()).toBe(2);
    const open = env.inbox.list().filter((i) => i.kind === "storage_blocked");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ status: "open", priority: "high" });
    expect(open[0]?.body).toMatch(/Workspaces use \d+\.\d GiB of a 1 GiB budget/);

    settings = withBudget(true, 20);
    await expect(admission.gate()).resolves.toBeUndefined();
    await until(() => item()?.status === "resolved");
    expect(item()?.status).toBe("resolved");
  });

  it("notes a budget set by a person", () => {
    expect(hardenNoteBudgetSet({ worktrees: { budgetGiB: 40 } })).toMatchObject({
      harden: { storageBudgetSet: true },
    });
    expect(hardenNoteBudgetSet({ worktrees: { reserveGiB: 5 } })).toEqual({
      worktrees: { reserveGiB: 5 },
    });
  });
});

describe("Retry waiting sessions (#224)", () => {
  it("starts waiting sessions, relaunches orphans, and leaves a start in flight alone", async () => {
    settings = withBudget(false);
    const { admission } = make();
    const waiting = env.addSession({
      status: "queued",
      workspace: {
        waiting: { reason: `Workspace storage budget reached. ${STORAGE_FIX}`, retryAt: "x" },
      },
    } as Partial<Session>);
    const signIn = env.addSession({
      status: "queued",
      workspace: {
        waiting: {
          reason: "Sign in",
          retryAt: "x",
          login: { name: "claude", command: "claude login" },
        },
      },
    } as Partial<Session>);
    const orphan = env.addSession({ status: "starting" });
    const inFlight = env.addSession({ status: "starting" });
    launching.set(inFlight.id, new Promise(() => {}));

    expect((await admission.status()).orphaned).toBe(1);
    expect(admission.retryWaiting()).toEqual({ retried: 1, relaunched: 1 });
    expect(started.sort()).toEqual([orphan.id, waiting.id].sort());
    expect(started).not.toContain(signIn.id);
    expect(started).not.toContain(inFlight.id);
    expect(env.repo.find(orphan.id)?.startMeta?.pending?.workspace).toMatchObject({
      mode: "worktree",
    });
  });

  it("relaunches orphans once at server start", async () => {
    settings = withBudget(false);
    const { admission } = make();
    const orphan = env.addSession({ status: "starting" });
    await expect(admission.relaunchOrphans()).resolves.toBe(1);
    expect(started).toEqual([orphan.id]);
    // Now in `starting` with a start recorded by the queue: not relaunched twice.
    await expect(admission.relaunchOrphans()).resolves.toBe(0);
  });

  it("gives an orphan its first message, unless a turn already had it", async () => {
    settings = withBudget(false);
    const { admission } = make();
    const brief = { text: "Fix the flaky checkout test", attachments: [] };
    // Both restarted in the middle of a first start that was never refused: only the start kept
    // the message (`first-input.ts`), no `pending`.
    const fresh = env.addSession({ status: "starting" });
    const answered = env.addSession({ status: "starting" });
    for (const s of [fresh, answered]) hardenKeepFirstInput(env.repo, s.id, brief);
    // The runner took the second one's message, and its turn began, before the restart.
    vi.spyOn(env.repo, "turnCount").mockImplementation((id) => (id === answered.id ? 1 : 0));

    await expect(admission.relaunchOrphans()).resolves.toBe(2);
    const pending = (id: string) => env.repo.find(id)?.startMeta?.pending;
    expect(pending(fresh.id)?.input).toEqual(brief);
    expect(pending(answered.id)).toMatchObject({ workspace: { mode: "worktree" } });
    expect(pending(answered.id)?.input).toBeUndefined();
    // Dropped for good: a later relaunch doesn't bring it back.
    expect(hardenRelaunchInput(env.repo, answered.id)).toBeUndefined();
  });
});
