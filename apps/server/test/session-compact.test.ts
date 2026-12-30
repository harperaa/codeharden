import type { ProviderInfo, Session, Turn } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  type CompactBusy,
  type CompactContext,
  compactionRunning,
  compactRefusal,
  lastCompaction,
  startCompaction,
} from "../src/services/sessions/compact";
import { sampleSession } from "./helpers";

/**
 * "Compact now" (`services/sessions/compact.ts`): when a compaction may start, which turn counts
 * as the session's compaction, and what a failed start leaves behind.
 */

const started: Session = { ...sampleSession, status: "idle", resumeToken: "r1" };
const compacting = { id: "claude", displayName: "Claude Code", capabilities: { compact: true } };
const provider = compacting as unknown as ProviderInfo;
const cannot = {
  ...compacting,
  capabilities: { compact: false },
} as unknown as ProviderInfo;
const clear: CompactBusy = { delivering: false, queued: 0 };

const codeOf = (s: Session, p: ProviderInfo | undefined = provider, busy = clear) =>
  compactRefusal(s, p, busy)?.code ?? null;

describe("compactRefusal", () => {
  it("is null when nothing stands in the way", () => {
    expect(compactRefusal(started, provider, clear)).toBeNull();
    expect(codeOf(started, provider, { delivering: false, queued: 0, checking: false })).toBeNull();
  });

  it("refuses an archived session before anything else", () => {
    const archived = { ...started, archivedAt: "2026-01-01T00:00:00.000Z", status: "created" };
    expect(codeOf(archived as Session, undefined, { delivering: true, queued: 3 })).toBe(
      "archived",
    );
  });

  it("refuses a session that has no conversation yet", () => {
    for (const status of ["created", "queued", "starting"] as const) {
      expect(codeOf({ ...started, status }, undefined)).toBe("not_started");
    }
    expect(codeOf({ ...started, resumeToken: null }, undefined)).toBe("not_started");
  });

  it("refuses a provider that can't compact, and an unknown one (runner away)", () => {
    const busy = { delivering: true, queued: 2, checking: true };
    const refused = compactRefusal(started, cannot, busy);
    expect(refused?.code).toBe("unsupported");
    expect(refused?.message).toContain("Claude Code");
    const unknown = compactRefusal({ ...started, provider: "codex" }, undefined, busy);
    expect(unknown?.code).toBe("unsupported");
    expect(unknown?.message).toContain("codex");
  });

  it("refuses while a turn runs or is on its way, then while checks run, then for queued messages", () => {
    const all = { delivering: false, queued: 1, checking: true };
    expect(codeOf({ ...started, status: "running" }, provider, all)).toBe("turn_running");
    expect(codeOf({ ...started, status: "waiting" }, provider, all)).toBe("turn_running");
    expect(codeOf(started, provider, { ...all, delivering: true })).toBe("turn_running");
    expect(codeOf(started, provider, all)).toBe("checks_running");
    const queued = compactRefusal(started, provider, { ...all, checking: false });
    expect(queued?.code).toBe("turn_running");
    expect(queued?.message).toMatch(/Messages are waiting/);
  });
});

/** A repo of one session's root turns, as `rootTurnIds` and `turn` read them. */
function turns(list: Array<Pick<Turn, "id" | "kind" | "status">>) {
  return {
    rootTurnIds: () => list.map((t) => t.id),
    turn: (_sessionId: string, id: string) =>
      (list.find((t) => t.id === id) ?? null) as Turn | null,
  };
}

describe("lastCompaction and compactionRunning", () => {
  it("only the latest root turn counts", () => {
    const earlier = turns([
      { id: "u1", kind: "compact", status: "running" },
      { id: "u2", kind: "work", status: "completed" },
    ] as Turn[]);
    expect(lastCompaction(earlier, started)).toBeNull();
    expect(compactionRunning(earlier, started)).toBe(false);
  });

  it("a running compaction is running; a finished one is not", () => {
    const running = turns([{ id: "u1", kind: "compact", status: "running" }] as Turn[]);
    expect(lastCompaction(running, started)?.id).toBe("u1");
    expect(compactionRunning(running, started)).toBe(true);
    const done = turns([{ id: "u1", kind: "compact", status: "completed" }] as Turn[]);
    expect(lastCompaction(done, started)?.id).toBe("u1");
    expect(compactionRunning(done, started)).toBe(false);
  });

  it("no turns: none", () => {
    expect(lastCompaction(turns([]), started)).toBeNull();
  });
});

/** A runner error with a code, as the runner port throws it. */
const runnerError = (code: string, message = code) => Object.assign(new Error(message), { code });

/** One session in memory, a scripted runner and a launcher that counts resumes. */
function compactEnv(answers: Array<Error | null>) {
  let session: Session = { ...started };
  const requests: string[] = [];
  const resumed: string[] = [];
  const ctx = {
    repo: {
      get: () => session,
      update: (_id: string, fn: (s: Session) => Session) => {
        session = fn(session);
        return session;
      },
    },
    launcher: {
      resume: async (s: Session) => {
        resumed.push(s.id);
        return s;
      },
    },
    runnerOf: () => ({
      request: async (command: { name: string }) => {
        requests.push(command.name);
        const answer = answers.shift();
        if (answer) throw answer;
        return {};
      },
    }),
    isStopped: () => false,
  } as unknown as CompactContext;
  return { ctx, requests, resumed, session: () => session };
}

describe("startCompaction", () => {
  it("marks the session running and asks the runner once", async () => {
    const env = compactEnv([null]);
    await startCompaction(env.ctx, env.session());
    expect(env.requests).toEqual(["session.compact"]);
    expect(env.resumed).toEqual([]);
    expect(env.session().status).toBe("running");
  });

  it("resumes a session the runner no longer hosts, then asks once more", async () => {
    const env = compactEnv([runnerError("unknown_session"), null]);
    await startCompaction(env.ctx, env.session());
    expect(env.resumed).toEqual(["s1"]);
    expect(env.requests).toEqual(["session.compact", "session.compact"]);
    expect(env.session().status).toBe("running");
  });

  it("puts the previous status back when the compaction can't start", async () => {
    const env = compactEnv([runnerError("unsupported", "can't compact")]);
    await expect(startCompaction(env.ctx, env.session())).rejects.toMatchObject({
      code: "unsupported",
    });
    expect(env.session().status).toBe("idle");
    expect(env.resumed).toEqual([]);
  });

  it("puts the status back when the retry after a resume fails too", async () => {
    const env = compactEnv([runnerError("unknown_session"), runnerError("unknown_session")]);
    await expect(startCompaction(env.ctx, env.session())).rejects.toMatchObject({
      code: "unknown_session",
    });
    expect(env.requests).toHaveLength(2);
    expect(env.session().status).toBe("idle");
  });

  it("leaves the session running when the provider is running a turn", async () => {
    const env = compactEnv([runnerError("turn_running", "a turn is running")]);
    await expect(startCompaction(env.ctx, env.session())).rejects.toBeTruthy();
    expect(env.session().status).toBe("running");
  });
});
