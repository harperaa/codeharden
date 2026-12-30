import path from "node:path";
import type {
  CanUseTool,
  HookCallback,
  Options,
  PermissionMode,
  PermissionResult,
  Query,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { KEEP_PLANNING } from "../src/claude/plan-review";
import { ClaudeSession } from "../src/claude/session";

/**
 * A stand-in for the SDK's `query()`: records options and the permission modes the CLI took,
 * refuses the modes in `refuse`, and lets a test deliver SDK messages (`deliver`) as if the CLI
 * sent them.
 */
function stubSdk() {
  const launches: Options[] = [];
  const modes: PermissionMode[] = [];
  const refuse = new Set<PermissionMode>();
  let deliver: (message: unknown) => void = () => {};
  let exit = () => {};
  const query = ((params: { options: Options }) => {
    launches.push(params.options);
    const inbox: unknown[] = [];
    let wake = () => {};
    let ended = false;
    deliver = (message) => {
      inbox.push(message);
      wake();
    };
    exit = () => {
      ended = true;
      wake();
    };
    const q = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          while (inbox.length === 0 && !ended) await new Promise<void>((r) => (wake = r));
          const value = inbox.shift();
          return value === undefined ? { done: true as const, value } : { done: false, value };
        },
      }),
      setPermissionMode: async (mode: PermissionMode) => {
        if (refuse.has(mode)) throw new Error(`Cannot set permission mode to ${mode}`);
        modes.push(mode);
      },
      interrupt: async () => undefined,
      supportedModels: async () => [],
      supportedCommands: async () => [],
      close: () => exit(),
    };
    return q as unknown as Query;
  }) as unknown as ConstructorParameters<typeof ClaudeSession>[1]["query"];
  return {
    query,
    launches,
    modes,
    refuse,
    deliver: (m: unknown) => deliver(m),
    exit: () => exit(),
  };
}

// A worktree outside the OS temp directory, and Claude's plans folder outside both.
const cwd = path.resolve(import.meta.dirname, "..");
const plans = path.join(path.parse(cwd).root, "claude-home", ".claude", "plans");

const base: SessionOptions = {
  sessionId: "s1",
  role: "agent",
  cwd,
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: true,
};

const sessions: ClaudeSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
});

const settle = () => new Promise((r) => setTimeout(r, 20));

function open(sdk: ReturnType<typeof stubSdk>, opts: Partial<SessionOptions> = {}) {
  const events: AgentEvent[] = [];
  const session = new ClaudeSession(
    { ...base, ...opts },
    {
      executable: { kind: "native", path: "/bin/claude" } as never,
      query: sdk.query,
      notesRoots: [plans],
    },
  );
  sessions.push(session);
  void (async () => {
    for await (const e of session.events) events.push(e);
  })();
  const options = sdk.launches[0] as Options;
  const hook = options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  const canUseTool = options.canUseTool as CanUseTool;
  const preToolUse = async (tool: string, input: Record<string, unknown>) => {
    const out = (await hook(
      { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, cwd } as never,
      "t",
      { signal: new AbortController().signal },
    )) as { hookSpecificOutput?: { permissionDecision?: string } };
    return out.hookSpecificOutput?.permissionDecision ?? "none";
  };
  const permission = (tool: string, input: Record<string, unknown>, id: string) =>
    canUseTool(tool, input, {
      signal: new AbortController().signal,
      toolUseID: id,
      requestId: `r-${id}`,
    } as never) as Promise<PermissionResult>;
  const items = (kind: string) =>
    events.flatMap((e) =>
      (e.type === "item.started" || e.type === "item.completed") && e.item.kind === kind
        ? [e.item]
        : [],
    );
  const planUpdates = () =>
    events.filter((e) => e.type === "session.updated" && e.planMode !== undefined);
  return { session, events, preToolUse, permission, items, planUpdates };
}

const inWorktree = { file_path: path.join(cwd, "src", "x.ts"), content: "x" };
const planFile = { file_path: path.join(plans, "quiet-river.md"), content: "# Plan" };

describe("Claude plan mode", () => {
  it("starts in plan mode and stays there while the level changes", async () => {
    const sdk = stubSdk();
    const { session } = open(sdk, { autonomy: "full" });
    expect(sdk.launches[0]).toMatchObject({
      permissionMode: "plan",
      // So the session can switch to bypassPermissions once the plan is approved.
      allowDangerouslySkipPermissions: true,
    });
    await session.setAutonomy("supervised");
    expect(sdk.modes).toEqual([]);
  });

  it("lets a planning agent write its plan file at every level", async () => {
    for (const autonomy of ["read_only", "auto", "full"] as const) {
      const { preToolUse, permission } = open(stubSdk(), { autonomy });
      expect(await preToolUse("Write", planFile), autonomy).toBe("none");
      expect(await permission("Write", planFile, `p-${autonomy}`)).toMatchObject({
        behavior: "allow",
      });
    }
    // Supervised asks for every edit, the plan file too, but never refuses it.
    const supervised = open(stubSdk(), { autonomy: "supervised" });
    expect(await supervised.preToolUse("Write", planFile)).toBe("ask");
  });

  it("keeps the plan file writable when the level drops to read-only while planning", async () => {
    const { session, preToolUse } = open(stubSdk(), { autonomy: "auto" });
    await session.setAutonomy("read_only");
    expect(await preToolUse("Write", planFile)).toBe("none");
    expect(await preToolUse("Write", inWorktree)).toBe("deny");
    expect(await preToolUse("Bash", { command: "sort -o src/x.txt README.md" })).toBe("deny");
    // Out of plan mode the read_only level refuses every edit again, notes included.
    await session.setPlanMode(false);
    expect(await preToolUse("Write", planFile)).toBe("deny");
    // Read-only roles (orchestrator, PMs) never get the notes exception.
    const role = open(stubSdk(), { autonomy: "auto", readOnly: true, role: "pm" });
    expect(await role.preToolUse("Write", planFile)).toBe("deny");
  });

  it("rejects a mode change the CLI refuses, and sends it again when retried", async () => {
    const sdk = stubSdk();
    const { session, preToolUse } = open(sdk, { planMode: false });
    sdk.refuse.add("plan");
    await expect(session.setPlanMode(true)).rejects.toThrow(/plan/);
    expect(sdk.modes).toEqual([]);
    // CodeDen's own policy plans already, so nothing is edited meanwhile.
    expect(await preToolUse("Write", inWorktree)).toBe("deny");
    // The retry (CodeDen kept the change pending) reaches the CLI again.
    sdk.refuse.delete("plan");
    await session.setPlanMode(true);
    expect(sdk.modes).toEqual(["plan"]);
  });

  it("falls back to acceptEdits for Full, and rejects when the fallback is refused too", async () => {
    const sdk = stubSdk();
    const { session } = open(sdk, { autonomy: "full" });
    sdk.refuse.add("bypassPermissions");
    await session.setPlanMode(false);
    expect(sdk.modes).toEqual(["acceptEdits"]);
    sdk.refuse.add("acceptEdits");
    await expect(session.setAutonomy("full")).rejects.toThrow(/acceptEdits/);
  });

  it("declining keeps it planning, with the user's feedback", async () => {
    const sdk = stubSdk();
    const { session, preToolUse, permission, items, planUpdates } = open(sdk);
    await session.send({ text: "plan it", attachments: [] });

    const first = permission("ExitPlanMode", { plan: "v1" }, "p1");
    await settle();
    const [approval] = items("approval_request");
    if (approval?.kind !== "approval_request") throw new Error("no approval");
    await session.respond(approval.requestId, {
      kind: "approval",
      decision: "deny",
      message: "Split step 2 in two",
    });
    expect(await first).toEqual({ behavior: "deny", message: "Split step 2 in two" });

    const second = permission("ExitPlanMode", { plan: "v2" }, "p2");
    await settle();
    const again = items("approval_request").at(-1);
    if (again?.kind !== "approval_request") throw new Error("no approval");
    await session.respond(again.requestId, { kind: "approval", decision: "deny" });
    expect(await second).toEqual({ behavior: "deny", message: KEEP_PLANNING });

    expect(planUpdates()).toEqual([]);
    expect(await preToolUse("Write", inWorktree)).toBe("deny");
    expect(sdk.modes).toEqual([]);
  });

  it("turns plan mode on and off live, and a restarted query keeps the current state", async () => {
    const sdk = stubSdk();
    const { session, preToolUse } = open(sdk, { planMode: false });
    expect(sdk.launches[0]?.permissionMode).toBe("acceptEdits");
    await session.setPlanMode(true);
    expect(sdk.modes).toEqual(["plan"]);
    expect(await preToolUse("Write", inWorktree)).toBe("deny");

    sdk.exit();
    await settle();
    await session.send({ text: "again", attachments: [] });
    expect(sdk.launches[1]?.permissionMode).toBe("plan");

    await session.setPlanMode(false);
    expect(sdk.modes).toEqual(["plan", "acceptEdits"]);
  });
});
