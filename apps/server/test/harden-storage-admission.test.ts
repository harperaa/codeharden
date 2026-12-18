import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  defaultSettings,
  HARDEN_STORAGE_INBOX_ID,
  type Session,
  type Settings,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STORAGE_FIX } from "../src/harden/allocate-gate";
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
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(() => {
  env = createGithubEnv();
  mkdirSync(join(env.dir, "wt", "widgets", "a"), { recursive: true });
  started = [];
  launching = new Map();
  bytes = 5 * GiB;
});

afterEach(async () => {
  await env.close();
});

describe("starts refused for storage (#224)", () => {
  it("only warns over a budget nobody set", async () => {
    settings = withBudget(false);
    const { meter, admission } = make();
    await meter.refresh();
    await expect(admission.gate()).resolves.toBeUndefined();
    await settle();
    expect(item()).toMatchObject({ kind: "storage_blocked", status: "open", priority: "normal" });
    expect((await admission.status()).state).toBe("over_default_budget");
  });

  it("refuses over a budget a person set, with one item that clears once starts work", async () => {
    settings = withBudget(true);
    const { meter, admission } = make();
    await meter.refresh();
    await expect(admission.gate()).rejects.toMatchObject({ code: "workspace_limit" });
    await expect(admission.gate()).rejects.toThrow(STORAGE_FIX);
    await settle();
    const open = env.inbox.list().filter((i) => i.kind === "storage_blocked");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ status: "open", priority: "high" });
    expect(open[0]?.body).toMatch(/Workspaces use \d+\.\d GiB of a 1 GiB budget/);

    settings = withBudget(true, 20);
    await expect(admission.gate()).resolves.toBeUndefined();
    await settle();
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
});
