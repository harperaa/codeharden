import { join } from "node:path";
import type { InboxItem, Project, Session } from "@codeden/contracts";
import { type NoticeInbox, RefNotices } from "../../src/harden/sandboxes/injection/ref-notices";
import { type RefsApi, RefWatch } from "../../src/harden/sandboxes/injection/ref-watch";
import { SecurityHolds } from "../../src/harden/sandboxes/security-holds";
import { type ManualTimer, manualTimer } from "./manual-timer";

/**
 * The ref watch and the security holds over a repository's refs in memory (the fixes' review, F1
 * and F2): the test, as the agent or as another session, changes the refs mid-push; deadlines and
 * the late re-check fire when the test says (`timer`), on a clock it moves (`clock`). The holds
 * live in `<dir>/security-holds.json` and the watch's owed checks in `<dir>/ref-watch.json`.
 */

/** An inbox in memory: what the notices put. */
export function memoryInbox(): NoticeInbox & { items: InboxItem[] } {
  const items: InboxItem[] = [];
  return {
    items,
    put(item) {
      const at = items.findIndex((i) => i.id === item.id);
      if (at >= 0) items[at] = item;
      else items.push(item);
      return item;
    },
  };
}

/** A repository's refs on "GitHub". `hang` makes the next readings never answer. */
export function repoRefs() {
  const refs = new Map([
    ["refs/heads/main", "a".repeat(40)],
    ["refs/heads/codeden/feature", "b".repeat(40)],
    ["refs/heads/release", "c".repeat(40)],
    ["refs/tags/v1.0.0", "d".repeat(40)],
  ]);
  let failing = false;
  let hanging = false;
  let reads = 0;
  const api: RefsApi = {
    refs: async () => {
      reads += 1;
      if (hanging) return new Promise<never>(() => undefined);
      if (failing) throw new Error("GitHub answered 502");
      return new Map(refs);
    },
  };
  return {
    refs,
    api,
    fail: (on: boolean) => {
      failing = on;
    },
    hang: (on: boolean) => {
      hanging = on;
    },
    reads: () => reads,
  };
}

export interface WatchEnv {
  inbox: ReturnType<typeof memoryInbox>;
  notes: string[];
  holds: SecurityHolds;
  notices: RefNotices;
  refs: RefWatch;
  timer: ManualTimer;
  /** The test's clock: `clock.now` is what every part reads. */
  clock: { now: number };
  contained: string[];
  /** A new watch over the same files (a restart). */
  restart(): RefWatch;
}

export const T0 = Date.parse("2026-11-29T10:00:00Z");

export function watched(
  repo: ReturnType<typeof repoRefs>,
  dir: string,
  opts: {
    sessions?: Record<string, Session>;
    projects?: Record<string, Project>;
    inSandbox?: (id: string) => boolean;
  } = {},
): WatchEnv {
  const inbox = memoryInbox();
  const notes: string[] = [];
  const contained: string[] = [];
  const clock = { now: T0 };
  const timer = manualTimer();
  const holds = new SecurityHolds({
    file: join(dir, "security-holds.json"),
    inSandbox: opts.inSandbox ?? (() => true),
    contain: async (id) => {
      contained.push(id);
      return ["its running turn was interrupted"];
    },
    now: () => clock.now,
  });
  const notices = new RefNotices({
    inbox,
    holds,
    note: (_id, message) => notes.push(message),
    now: () => clock.now,
  });
  const make = () =>
    new RefWatch({
      api: () => repo.api,
      notices,
      session: (id) => opts.sessions?.[id],
      project: (id) => opts.projects?.[id],
      now: () => clock.now,
      timer,
      file: join(dir, "ref-watch.json"),
    });
  return { inbox, notes, holds, notices, refs: make(), timer, clock, contained, restart: make };
}

/** A session and its project, as the watch and the notices read them. */
export function sessionOf(id: string, branch: string): Session {
  return {
    id,
    projectId: "proj-1",
    branch,
    rootThreadId: `thread-${id}`,
    issue: null,
    pr: null,
    automationRunId: null,
    status: "running",
  } as unknown as Session;
}

export const PROJECT = {
  id: "proj-1",
  kind: "github",
  github: { owner: "acme", repo: "app", defaultBranch: "main" },
} as unknown as Project;

/** Let promises that are already resolved run on (a few turns of the microtask queue). */
export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
}
