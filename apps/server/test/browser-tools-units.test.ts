import { type McpTokenClaims, UNKNOWN_BROWSER_AGENT } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/db/client";
import { items, turns } from "../src/db/schema";
import { browserAgent } from "../src/mcp/browser-agent";
import { createMcpHandler, RunningCalls } from "../src/mcp/endpoint";
import type { ToolRegistry } from "../src/mcp/registry";
import type { McpTokenStore } from "../src/mcp/tokens";
import { BATCH_DEADLINE_MS, browserBatch } from "../src/mcp/tools/browser-batch";
import { BrowserService } from "../src/services/browser/browser-service";
import type { RunnerPort } from "../src/services/runner-port";
import type { SessionRepo } from "../src/services/sessions/repo";

/** Session browser logic on the server, without a runner: cancelling, deadlines, addresses. */

afterEach(() => {
  vi.useRealTimers();
});

describe("cancelling a tool call", () => {
  /** An endpoint whose one tool runs until its signal aborts, for the tokens `a` and `b`. */
  function endpoint() {
    const calls: { sessionId: string | null; signal: AbortSignal }[] = [];
    const registry = {
      call: (_name: string, _args: unknown, caller: { sessionId: string; signal: AbortSignal }) =>
        new Promise((resolve) => {
          calls.push(caller);
          caller.signal.addEventListener("abort", () => resolve({ text: "stopped" }));
        }),
    } as unknown as ToolRegistry;
    const tokens = {
      verify: (token?: string) =>
        token === "a" || token === "b"
          ? ({ role: "agent", sessionId: `session-${token}`, projectId: null } as McpTokenClaims)
          : undefined,
    } as unknown as McpTokenStore;
    const handle = createMcpHandler({ tokens, registry });
    const post = (token: string, message: object) =>
      handle(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", ...message }),
        }),
      );
    const call = (token: string, id: number | string) =>
      post(token, { id, method: "tools/call", params: { name: "browser_batch", arguments: {} } });
    const cancel = (token: string, requestId: number | string) =>
      post(token, { method: "notifications/cancelled", params: { requestId } });
    const signalOf = (token: string) =>
      calls.filter((c) => c.sessionId === `session-${token}`).map((c) => c.signal.aborted);
    return { calls, call, cancel, signalOf };
  }

  it("stops the call of that token and id, and no other session's call with the same id", async () => {
    const { calls, call, cancel, signalOf } = endpoint();
    const responses = [await call("a", 7), await call("b", 7), await call("a", 8)];
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    // An unknown id, the id as another type, and an invalid token reach nothing.
    await cancel("a", 99);
    await cancel("a", "7");
    expect((await cancel("stranger", 7)).status).toBe(401);
    expect(signalOf("a")).toEqual([false, false]);

    expect((await cancel("a", 7)).status).toBe(202);
    await vi.waitFor(() => expect(signalOf("a")).toEqual([true, false]));
    expect(signalOf("b")).toEqual([false]);
    expect(await responses[0]?.text()).toContain("stopped");
    await cancel("a", 8);
    await cancel("b", 7);
    await Promise.all(responses.slice(1).map((r) => r.text()));
  });

  it("cancels neither of two calls it can't tell apart, and forgets calls however they end", async () => {
    const running = new RunningCalls();
    const never = new AbortController().signal;
    const ends: (() => void)[] = [];
    const signals: AbortSignal[] = [];
    const start = () =>
      running.run("a", 1, never, (signal) => {
        signals.push(signal);
        return new Promise<void>((resolve) => ends.push(resolve));
      });
    const both = [start(), start()];
    running.cancel("a", 1);
    expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    ends[0]?.();
    await both[0];
    running.cancel("a", 1);
    expect(signals.map((s) => s.aborted)).toEqual([false, true]);
    ends[1]?.();
    await both[1];
    await expect(
      running.run("a", 2, never, () => Promise.reject(new Error("failed"))),
    ).rejects.toThrow("failed");
    expect(running.size).toBe(0);
  });
});

describe("browser_batch", () => {
  const steps = [
    { do: "press", key: "Tab" },
    { do: "wait", text: "Ready", timeoutMs: 60_000 },
    { do: "press", key: "Enter" },
  ];
  /** A browser whose key presses work at once and whose waits never end. */
  function batch(signal: AbortSignal) {
    const sent: string[] = [];
    const agentCommand = (command: { name: string }) => {
      sent.push(command.name);
      return command.name === "browser.wait" ? new Promise(() => {}) : Promise.resolve({});
    };
    const input = browserBatch.input.parse({ steps });
    const agentTabs = async () => ({ tabs: [{ tabId: "t1", active: true }], agentTab: "t1" });
    const browser = { agentCommand, agentTabs };
    const ctx = { services: { browser }, sessionId: "s1", signal, meta: { threadId: "th" } };
    const result = browserBatch.handler(input, ctx as never).then(
      () => "finished",
      (error: Error) => error.message,
    );
    return { sent, result };
  }

  it("stops at its deadline and says which steps ran", async () => {
    vi.useFakeTimers();
    const { sent, result } = batch(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(BATCH_DEADLINE_MS);
    const text = await result;
    expect(text).toMatch(/^1\. Pressed Tab\.\n2\. FAILED \(wait\): the batch ran out of its 4 min/);
    expect(text).toMatch(/Not run: step 3\.$/);
    expect(sent).toEqual(["browser.press", "browser.wait"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops when its call is cancelled, and runs nothing after", async () => {
    const call = new AbortController();
    const { sent, result } = batch(call.signal);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    call.abort();
    expect(await result).toMatch(/2\. FAILED \(wait\): the call was cancelled/);
    expect(sent).toEqual(["browser.press", "browser.wait"]);
  });
});

describe("which agent sent a browser call", () => {
  it("tells helpers apart, and says when it can't", async () => {
    const { db, client } = openDatabase(":memory:");
    const at = "2026-12-24T10:00:00.000Z";
    const item = (id: string, threadId: string) => ({
      ...{ sessionId: "s1", id, threadId, turnId: "u", position: 1, kind: "tool_call" },
      ...{ status: "in_progress", data: {} as never, createdAt: at, updatedAt: at },
    });
    db.insert(items)
      .values([item("toolu_root", "root"), item("toolu_helper", "helper")])
      .run();
    const sessionRepo = { get: () => ({ id: "s1", rootThreadId: "root" }) };
    const from = async (meta?: Record<string, unknown>) =>
      (await browserAgent({ services: { db, sessionRepo }, sessionId: "s1", meta } as never)).agent;

    const claude = (id: string) => ({ "claudecode/toolUseId": id });
    expect(await from(claude("toolu_root"))).toBe(await from());
    expect(await from(claude("toolu_helper"))).toBe("thread:helper");
    expect(await from({ threadId: "codex-1" })).toBe("thread:codex-1");
    expect(await from({ "x-codex-turn-metadata": '{"thread_id":"codex-2"}' })).toBe(
      "thread:codex-2",
    );
    // Without a word about who it is, a helper at work makes it anybody's.
    const turn = { sessionId: "s1", id: "u2", threadId: "helper", status: "running" };
    db.insert(turns)
      .values({ ...turn, startedAt: at })
      .run();
    expect(await from()).toBe(UNKNOWN_BROWSER_AGENT);
    expect(await from(claude("toolu_root"))).not.toBe(UNKNOWN_BROWSER_AGENT);
    client.close();
  });
});

describe("the steps of a batch", () => {
  /** A browser with the popup t2 in front of t1, which closes when its e2 is clicked. */
  function browserWithPopup() {
    const sent: Record<string, unknown>[] = [];
    let open = ["t1", "t2"];
    const runner = {
      request: async (command: { name: string; ref?: string; tabId?: string }) => {
        if (command.name === "browser.tabs.list") {
          const tabs = open.map((tabId, i) => ({ tabId, active: i === open.length - 1 }));
          return { tabs, agentTab: "t2" };
        }
        sent.push(command);
        if (command.ref === "t2e2") open = ["t1"];
        return {};
      },
    } as unknown as RunnerPort;
    const repo = { get: () => ({ id: "s1" }) } as unknown as SessionRepo;
    const ctx = {
      services: { browser: new BrowserService({ runner, repo }) },
      sessionId: "s1",
      signal: new AbortController().signal,
      meta: { threadId: "th" },
    };
    const batch = (steps: object[]) =>
      browserBatch.handler(browserBatch.input.parse({ steps }), ctx as never);
    return { sent, batch };
  }

  it("say whose they are and which call, and end when their tab closes", async () => {
    const { sent, batch } = browserWithPopup();
    const steps = [
      { do: "click", ref: "t2e2", button: "right", doubleClick: true },
      { do: "type", text: "secret" },
      { do: "press", key: "Enter" },
    ];
    await expect(batch(steps)).rejects.toThrow(/tab t2 closed\.\nNot run: steps 2 to 3\.$/);
    expect(sent).toEqual([
      expect.objectContaining({
        name: "browser.click",
        agent: "thread:th",
        batch: expect.any(String),
        button: "right",
        doubleClick: true,
      }),
    ]);
  });

  it("are refused with fields nobody knows, or that the step doesn't take", async () => {
    const { sent, batch } = browserWithPopup();
    const parse = (step: object) => browserBatch.input.safeParse({ steps: [step] }).success;
    expect(parse({ do: "click", ref: "e1", clickCount: 2 })).toBe(false);
    await expect(batch([{ do: "press", key: "a", button: "right" }])).rejects.toThrow(
      "press takes no button",
    );
    expect(sent).toEqual([]);
  });
});

describe("addresses the session browser may open", () => {
  it("refuses files on disk before they reach the runner, which may be older", async () => {
    const sent: { name: string; url?: string }[] = [];
    const runner = {
      request: async (command: { name: string; url?: string }) => {
        sent.push(command);
        return { tabs: [{ tabId: "t1", url: "about:blank", title: "", active: true }] };
      },
    } as unknown as RunnerPort;
    const repo = { get: () => ({ id: "s1" }) } as unknown as SessionRepo;
    const browser = new BrowserService({ runner, repo });
    for (const url of ["file:///etc/passwd", "C:\\Users\\me\\.env", "chrome://settings"]) {
      const refused = { code: "invalid_url" };
      await expect(browser.open("s1", url)).rejects.toMatchObject(refused);
      await expect(browser.navigate("s1", url)).rejects.toMatchObject(refused);
      await expect(browser.agentNavigate("s1", { agent: "main" }, url)).rejects.toMatchObject(
        refused,
      );
      await expect(
        browser.agentCommand({ name: "browser.tabs.open", sessionId: "s1", agent: "main", url }),
      ).rejects.toMatchObject(refused);
    }
    // Not even a browser to refuse it in.
    expect(sent).toEqual([]);
    await browser.navigate("s1", "localhost:5173");
    expect(sent.at(-1)).toMatchObject({ name: "browser.navigate", url: "localhost:5173" });
  });
});
