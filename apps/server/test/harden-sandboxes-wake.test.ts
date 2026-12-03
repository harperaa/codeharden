import type { RunnerRecord, Session } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import type { CloudExecutionBackend } from "../src/harden/sandboxes/backend";
import { SANDBOX_KEPT_CODE } from "../src/harden/sandboxes/lifecycle-messages";
import { type LifecycleDeps, LifecycleState } from "../src/harden/sandboxes/lifecycle-state";
import { SandboxWaker } from "../src/harden/sandboxes/lifecycle-wake";
import { ServiceError } from "../src/services/errors";

/**
 * What may wake a session's cloud sandbox, and what counts as a person's activity
 * (`lifecycle-wake.ts`), over a scripted service: no server, no runner, no timers. The gate
 * (`CloudSandboxes.admit`, here `assertAdmitted`) and the provider are spies.
 */

const BACKEND = "fake-sandbox";
const NAME = "sbx-1";
const KEY = `${BACKEND}/${NAME}`;

interface Script {
  /** The provider's answer for the sandbox's state. */
  state: "running" | "stopped" | null;
  /** The sandbox's runner is linked. */
  linked: boolean;
  /** The spending cap's refusal, or null. */
  capRefusal: string | null;
  /** The gate's refusal (concurrency or spending), or null. */
  gateRefusal: { code: string; reason: string } | null;
  archived: boolean;
}

function setup(over: Partial<Script> = {}) {
  const script: Script = {
    state: "stopped",
    linked: false,
    capRefusal: null,
    gateRefusal: null,
    archived: false,
    ...over,
  };
  const session = {
    id: "ses-1",
    runnerId: "run-1",
    status: "idle",
    get archivedAt() {
      return script.archived ? "2026-12-03T00:00:00.000Z" : null;
    },
  } as unknown as Session;
  const record = {
    id: "run-1",
    backend: BACKEND,
    sandboxRef: NAME,
    sessionId: "ses-1",
    state: "ready",
  } as unknown as RunnerRecord;
  const backend = {
    id: BACKEND,
    driver: { label: "Fake" },
    state: vi.fn(async () => script.state),
  } as unknown as CloudExecutionBackend;

  const admit = vi.fn((_b: CloudExecutionBackend, _key: string) => {
    if (script.gateRefusal) {
      throw new ServiceError(409, script.gateRefusal.code, script.gateRefusal.reason);
    }
  });
  const relink = vi.fn(async () => {
    script.state = "running";
    script.linked = true;
  });
  const marks: { backend: string; sandbox: string; reason: string }[] = [];
  const sandboxes = {
    runnerRecord: (id: string) => (id === record.id ? record : undefined),
    records: () => [record],
    hub: { client: () => (script.linked ? { status: { state: "connected" } } : undefined) },
    caps: { refusal: () => script.capRefusal },
    holds: { refusal: () => null },
    handoffs: { holds: () => undefined },
    capacity: { release: vi.fn(), setRunning: vi.fn(), holding: () => false },
    cloud: {
      all: async () => [backend],
      backend: async () => backend,
      assertAdmitted: admit,
      relink,
    },
    ledger: {
      db: {
        marks: () => marks,
        mark: (m: (typeof marks)[number]) => marks.push(m),
        unmark: (b: string, s: string) => {
          const i = marks.findIndex((m) => m.backend === b && m.sandbox === s);
          if (i >= 0) marks.splice(i, 1);
        },
      },
    },
    config: { settings: () => ({ idleStopMinutes: 10, waitingStopMinutes: 30 }) },
  };
  const deps = {
    sandboxes,
    session: (id: string) => (id === session.id ? session : undefined),
    viewers: () => 0,
    notes: null,
    drain: () => {},
    alerts: () => {},
    sourceOf: () => "user",
    now: () => 1_000,
  } as unknown as LifecycleDeps;
  const state = new LifecycleState(deps);
  state.learn([backend]);
  // The sandbox was seen active before (the idle clock runs for it).
  state.lastActive.set(KEY, 0);
  const waker = new SandboxWaker(state);
  const touches = () => state.touched.get(session.id) ?? 0;
  return { script, state, waker, admit, relink, backend, marks, touches };
}

async function refusal(work: Promise<void> | undefined): Promise<ServiceError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ServiceError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("a message (`turn`)", () => {
  it("is refused at the spending cap even while the sandbox runs, and still counts as activity", async () => {
    const env = setup({ state: "running", linked: true, capRefusal: "Over this month's cap" });
    const error = await refusal(env.waker.wake("ses-1", "turn"));
    expect(error).toMatchObject({ status: 409, code: "spending_cap" });
    expect(error.message).toContain("Over this month's cap");
    expect(env.touches()).toBe(1);
    expect(env.state.lastActive.get(KEY)).toBe(1_000);
    expect(env.relink).not.toHaveBeenCalled();
    expect(env.waker.turnRefusal("ses-1")).toBe("Over this month's cap");
  });

  it("goes straight through to a running, linked sandbox under the cap", () => {
    const env = setup({ state: "running", linked: true });
    expect(env.waker.wake("ses-1", "turn")).toBeUndefined();
    expect(env.admit).not.toHaveBeenCalled();
    expect(env.touches()).toBe(1);
  });

  it("never wakes a kept sandbox (its session archived)", async () => {
    const env = setup({ archived: true });
    const error = await refusal(env.waker.wake("ses-1", "turn"));
    expect(error.code).toBe(SANDBOX_KEPT_CODE);
    expect(env.admit).not.toHaveBeenCalled();
  });
});

describe("an answer or a new terminal", () => {
  for (const mode of ["answer", "terminal"] as const) {
    it(`(${mode}) wakes a stopped sandbox through the gate and counts as activity`, async () => {
      const env = setup();
      await env.waker.wake("ses-1", mode);
      expect(env.admit).toHaveBeenCalledWith(env.backend, "ses-1");
      expect(env.relink).toHaveBeenCalledWith(env.backend, expect.anything(), { resume: true });
      expect(env.touches()).toBe(1);
      expect(env.state.lastActive.get(KEY)).toBe(1_000);
    });

    it(`(${mode}) is refused by the gate, and nothing is resumed`, async () => {
      const env = setup({ gateRefusal: { code: "cap_reached", reason: "All 2 slots are busy" } });
      const error = await refusal(env.waker.wake("ses-1", mode));
      expect(error).toMatchObject({ status: 409, code: "cap_reached" });
      expect(env.relink).not.toHaveBeenCalled();
    });
  }

  it("is woken for a terminal opened through this server, and its keystrokes are activity", async () => {
    const env = setup();
    await env.waker.terminalOpened("ses-1", "pty-1");
    expect(env.admit).toHaveBeenCalledTimes(1);
    expect(env.touches()).toBe(1);
    env.waker.terminalInput("pty-1");
    env.waker.terminalInput("pty-1");
    expect(env.touches()).toBe(3);
    // A terminal this server didn't open is nobody's activity.
    env.waker.terminalInput("pty-other");
    expect(env.touches()).toBe(3);
  });
});

describe("the files panel (`view`)", () => {
  it("wakes a stopped sandbox through the gate but isn't activity", async () => {
    const env = setup();
    await env.waker.wake("ses-1", "view");
    expect(env.admit).toHaveBeenCalledTimes(1);
    expect(env.relink).toHaveBeenCalledTimes(1);
    expect(env.touches()).toBe(0);
    // The idle clock isn't moved by the view (the wake's own link sets it once it runs).
    expect(env.state.touched.has("ses-1")).toBe(false);
  });

  it("is the default mode", async () => {
    const env = setup();
    await env.waker.wake("ses-1");
    expect(env.touches()).toBe(0);
    expect(env.admit).toHaveBeenCalledTimes(1);
  });

  it("resumes nothing when the provider says the sandbox is gone", async () => {
    const env = setup({ state: null });
    await env.waker.wake("ses-1", "view");
    expect(env.relink).not.toHaveBeenCalled();
  });
});

describe("a wake during a stop", () => {
  it("waits for the stop to finish, then resumes through the gate", async () => {
    const env = setup({ state: "running", linked: true });
    let finishStop!: () => void;
    const stop = new Promise<void>((resolve) => {
      finishStop = () => {
        env.script.state = "stopped";
        env.script.linked = false;
        resolve();
      };
    });
    env.state.stopping.set(KEY, stop);

    const wake = env.waker.wake("ses-1", "answer");
    expect(wake).toBeDefined();
    // A second wake meanwhile joins the first.
    expect(env.waker.wake("ses-1", "view")).toBe(wake);
    await Promise.resolve();
    expect(env.backend.state).not.toHaveBeenCalled();
    expect(env.relink).not.toHaveBeenCalled();

    finishStop();
    await wake;
    expect(env.admit).toHaveBeenCalledTimes(1);
    expect(env.relink).toHaveBeenCalledWith(env.backend, expect.anything(), { resume: true });
    expect(env.state.waking.has("ses-1")).toBe(false);
  });

  it("says a stop that failed when the wake fails too", async () => {
    const env = setup();
    env.state.stopping.set(KEY, Promise.reject(new Error("stop timed out")));
    env.relink.mockRejectedValueOnce(new Error("provider down"));
    const error = await refusal(env.waker.wake("ses-1", "answer"));
    expect(error).toMatchObject({ status: 503, code: "sandbox_unavailable" });
    expect(error.message).toContain("provider down");
    expect(error.message).toContain("stop timed out");
  });
});

describe("a person's message, answer or keystroke", () => {
  it("bumps the session's touch, which calls off an idle stop decided before it", async () => {
    // The lifecycle's tick reads `touched` when it decides a stop and stops only when it is
    // unchanged (`stopUnlessTouched`); each of these must change it, and a view must not.
    const env = setup({ state: "running", linked: true });
    const decided = env.touches();
    await env.waker.wake("ses-1", "turn");
    expect(env.touches()).not.toBe(decided);

    const before = env.touches();
    await env.waker.wake("ses-1", "answer");
    expect(env.touches()).toBe(before + 1);

    env.state.ptys.set("pty-1", "ses-1");
    env.waker.terminalInput("pty-1");
    expect(env.touches()).toBe(before + 2);

    await env.waker.wake("ses-1", "view");
    expect(env.touches()).toBe(before + 2);
  });

  it("moves the idle clock only for a sandbox the lifecycle already watches", async () => {
    const env = setup({ state: "running", linked: true });
    env.state.lastActive.delete(KEY);
    await env.waker.wake("ses-1", "answer");
    expect(env.touches()).toBe(1);
    expect(env.state.lastActive.has(KEY)).toBe(false);
  });
});
