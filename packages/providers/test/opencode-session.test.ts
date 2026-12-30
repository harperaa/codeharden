import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ItemOf, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { OpenCodeAdapter } from "../src/opencode/adapter";
import { validateEventStream } from "../src/replay/validate";

const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

type Logged = {
  pid: number;
  kind: string;
  method?: string;
  path?: string;
  body?: Record<string, unknown>;
  config?: Record<string, unknown>;
  hasPassword?: boolean;
  electron?: string | null;
  extraEnv?: string | null;
};

let dir: string;
const logFile = () => join(dir, "requests.log");
const logged = (): Logged[] =>
  existsSync(logFile())
    ? readFileSync(logFile(), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const requests = (path: RegExp, method?: string) =>
  logged().filter(
    (r) => r.kind === "request" && path.test(r.path ?? "") && (!method || r.method === method),
  );

function options(extra: Partial<SessionOptions> = {}): SessionOptions {
  return {
    sessionId: "s1",
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    ...extra,
  };
}

const isRootEnd = (e: AgentEvent) =>
  (e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.interrupted") &&
  e.threadId.endsWith(":thread-root");

/** Reads a session's events; answers approvals and questions with `answer`. */
class Reader {
  readonly all: AgentEvent[] = [];
  private readonly it: AsyncIterator<AgentEvent>;
  answer: (item: ItemOf<"approval_request"> | ItemOf<"user_question">) => unknown = () => ({
    kind: "approval",
    decision: "allow_once",
  });

  constructor(private readonly session: ProviderSession) {
    this.it = session.events[Symbol.asyncIterator]();
  }

  async until(match: (e: AgentEvent) => boolean, timeoutMs = 8000): Promise<AgentEvent> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const next = await Promise.race([
        this.it.next(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("timed out waiting for an event")),
            deadline - Date.now(),
          ),
        ),
      ]);
      if (next.done) throw new Error("event stream ended");
      const e = next.value;
      this.all.push(e);
      if (
        e.type === "item.started" &&
        (e.item.kind === "approval_request" || e.item.kind === "user_question")
      ) {
        const response = this.answer(e.item);
        // biome-ignore lint/suspicious/noExplicitAny: test helper
        if (response) await this.session.respond(e.item.requestId, response as any);
      }
      if (match(e)) return e;
    }
  }

  async turn(text: string): Promise<AgentEvent[]> {
    const from = this.all.length;
    await this.session.send({ text, attachments: [] });
    await this.until(isRootEnd);
    return this.all.slice(from);
  }
}

const sessions: ProviderSession[] = [];
/** The fake's lists are complete at once: settle them in milliseconds, not the product's ~1.6 s. */
const catalog = { pollMs: 10, settlePolls: 2 };
const adapter = () =>
  new OpenCodeAdapter({ executable: fakeOpenCode, noGuardPlugin: true, catalog });

async function open(extra: Partial<SessionOptions> = {}, a = adapter()) {
  const session = await a.openSession(options(extra));
  sessions.push(session);
  return { session, reader: new Reader(session) };
}

const completed = (events: AgentEvent[], kind: string) =>
  events.filter(
    (e): e is Extract<AgentEvent, { type: "item.completed" }> =>
      e.type === "item.completed" && e.item.kind === kind,
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-opencode-"));
  process.env.FAKE_OPENCODE_LOG = logFile();
  process.env.FAKE_OPENCODE_STATE = join(dir, "state.json");
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  delete process.env.FAKE_OPENCODE_LOG;
  delete process.env.FAKE_OPENCODE_STATE;
  delete process.env.FAKE_OPENCODE_MODE;
});

describe("OpenCode session", () => {
  it("maps a plain turn: reasoning, text, usage with cost", async () => {
    const a = adapter();
    await a.refreshModels();
    const { reader } = await open({}, a);
    const events = await reader.turn("hello");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(completed(events, "reasoning")[0]?.item).toMatchObject({ text: "Thinking. " });
    expect(completed(events, "assistant_message")[0]?.item).toMatchObject({
      text: "Hello from fake OpenCode.",
    });
    const usage = events.filter((e) => e.type === "usage.updated").at(-1);
    expect(usage).toMatchObject({
      usage: {
        inputTokens: 100,
        outputTokens: 25,
        reasoningTokens: 5,
        cachedInputTokens: 10,
        costUsd: 0.0025,
        contextWindow: 200000,
      },
    });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("auto-approves safe edits and commands at auto, with the diff on the file edit", async () => {
    const { reader } = await open();
    reader.answer = () => {
      throw new Error("no approval expected at auto");
    };
    const edit = await reader.turn("edit");
    const item = completed(edit, "tool_call")[0]?.item;
    expect(item).toMatchObject({
      toolKind: "file_edit",
      status: "completed",
      changes: [{ path: join(dir, "a.txt"), change: "modify", additions: 1, deletions: 1 }],
    });
    const shell = await reader.turn("shell");
    expect(completed(shell, "tool_call")[0]?.item).toMatchObject({
      toolKind: "command",
      command: "pnpm test",
      exitCode: 0,
      status: "completed",
    });
    expect(requests(/permission\/.+\/reply$/).map((r) => r.body)).toEqual([
      { decision: "once" },
      { decision: "once" },
    ]);
    // Approved by policy: no approval card, but both calls are in the transcript from start
    // to finish, like Claude's policy-approved calls.
    const turns = [...edit, ...shell];
    expect(
      turns.some(
        (e) =>
          (e.type === "item.started" || e.type === "item.completed") &&
          e.item.kind === "approval_request",
      ),
    ).toBe(false);
    const started = turns.filter((e) => e.type === "item.started" && e.item.kind === "tool_call");
    expect(started.map((e) => e.type === "item.started" && e.item.id)).toEqual(
      [...completed(edit, "tool_call"), ...completed(shell, "tool_call")].map((e) => e.item.id),
    );
  });

  it("asks the user for risky commands; a denial reaches the agent with a message", async () => {
    const { reader } = await open();
    const seen: ItemOf<"approval_request">[] = [];
    reader.answer = (item) => {
      if (item.kind === "approval_request") seen.push(item);
      return { kind: "approval", decision: "deny", message: "Not on main" };
    };
    const events = await reader.turn("push");
    expect(seen[0]).toMatchObject({
      action: "git_destructive",
      command: "git push --force origin main",
      options: ["allow_once", "allow_session", "deny"],
    });
    expect(completed(events, "approval_request")[0]?.item).toMatchObject({
      status: "declined",
      decision: "deny",
    });
    expect(completed(events, "tool_call")[0]?.item).toMatchObject({ status: "declined" });
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(requests(/permission\/.+\/reply$/).at(-1)?.body).toEqual({
      decision: "reject",
      message: "Not on main",
    });
  });

  it("asks for every edit in supervised mode and remembers allow_session (never OpenCode's always)", async () => {
    const { reader } = await open({ autonomy: "supervised" });
    let asked = 0;
    reader.answer = () => {
      asked += 1;
      return { kind: "approval", decision: "allow_session" };
    };
    await reader.turn("edit");
    await reader.turn("edit");
    expect(asked).toBe(1);
    const replies = requests(/permission\/.+\/reply$/).map((r) => r.body?.decision);
    expect(replies).toEqual(["once", "once"]);
  });

  it("refuses edits and writing commands in read-only sessions without asking", async () => {
    const { reader } = await open({ readOnly: true });
    reader.answer = () => {
      throw new Error("read-only sessions never ask");
    };
    const events = await reader.turn("edit");
    expect(completed(events, "tool_call")[0]?.item).toMatchObject({ status: "declined" });
    const reply = requests(/permission\/.+\/reply$/)[0]?.body;
    expect(reply).toMatchObject({ decision: "reject" });
    expect(String(reply?.message)).toMatch(/read-only/);
  });

  it("injects CodeDen's MCP server with its headers and shows its tools as MCP calls", async () => {
    const { reader } = await open({
      mcpServers: [
        {
          transport: "http",
          name: "codeden",
          url: "http://127.0.0.1:9/mcp",
          headers: { Authorization: "Bearer role-token" },
          toolTimeoutSec: 600,
          trusted: true,
        },
      ],
    });
    const events = await reader.turn("mcp");
    const config = logged().find((r) => r.kind === "start")?.config;
    expect(config).toEqual({
      mcp: {
        servers: {
          codeden: {
            type: "remote",
            url: "http://127.0.0.1:9/mcp",
            headers: { Authorization: "Bearer role-token" },
            oauth: false,
            codemode: false,
            timeout: 600000,
          },
        },
      },
    });
    expect(completed(events, "tool_call")[0]?.item).toMatchObject({
      toolKind: "mcp",
      server: "codeden",
      tool: "finish",
      toolName: "codeden_finish",
    });
    // The token is in the server's environment only, never on its command line.
    const start = logged().find((r) => r.kind === "start") as { args?: string[] } | undefined;
    expect(JSON.stringify(start?.args)).not.toContain("role-token");
  });

  it("interrupts a running turn and stays usable", async () => {
    const { session, reader } = await open();
    await session.send({ text: "slow", attachments: [] });
    await reader.until((e) => e.type === "item.delta");
    await session.interrupt();
    const end = await reader.until(isRootEnd);
    expect(end).toMatchObject({ type: "turn.interrupted", reason: "user" });
    // The text that streamed before the interrupt is kept, not replaced with nothing.
    const streamed = reader.all
      .filter((e) => e.type === "item.delta")
      .map((e) => (e.type === "item.delta" && e.delta.type === "text" ? e.delta.text : ""))
      .join("");
    expect(streamed.length).toBeGreaterThan(0);
    expect(completed(reader.all, "assistant_message").at(-1)?.item).toMatchObject({
      status: "cancelled",
      text: streamed,
    });
    expect((await reader.turn("hello")).at(-1)).toMatchObject({ type: "turn.completed" });
  });

  it("survives a server crash: the turn fails, the next send resumes the same session", async () => {
    const { session, reader } = await open();
    await reader.turn("hello");
    const token = session.resumeToken();
    const crash = await reader.turn("crash");
    expect(crash.at(-1)).toMatchObject({
      type: "turn.failed",
      error: { code: "provider_exited", kind: "transient" },
    });
    const after = await reader.turn("hello");
    expect(after.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(session.resumeToken()).toBe(token);
    expect(
      new Set(
        logged()
          .filter((r) => r.kind === "start")
          .map((r) => r.pid),
      ).size,
    ).toBe(2);
    expect(requests(/^\/api\/session\/ses_[^/]+$/, "PATCH").length).toBeGreaterThan(0);
  });
});
