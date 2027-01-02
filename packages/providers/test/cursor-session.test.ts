import { join } from "node:path";
import type { ItemOf } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { validateEventStream } from "../src/replay/validate";
import {
  chunk,
  completedOf,
  fakeAcp,
  isTurnEnd,
  permission,
  type Request,
} from "./support/fake-acp";

const acp = fakeAcp();
const { logged, open } = acp;

describe("Cursor session over ACP", () => {
  it("opens a session in the worktree and streams a turn: message, command and file edit", async () => {
    const dir = acp.dir;
    const edited = join(dir, "src", "app.ts");
    const { session, reader } = await open(
      [
        chunk("Let me "),
        chunk("check."),
        {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "call-1",
            title: "`pnpm test`",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "pnpm test" },
          },
        },
        {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "call-1",
            status: "completed",
            content: [{ type: "content", content: { type: "text", text: "12 passed" } }],
            rawOutput: { exitCode: 0 },
          },
        },
        {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "call-2",
            title: "Edit app.ts",
            kind: "edit",
            status: "completed",
            content: [{ type: "diff", path: edited, oldText: "a", newText: "b" }],
          },
        },
        chunk("All good."),
        {
          stopReason: "end_turn",
          usage: { inputTokens: 120, outputTokens: 30, cachedReadTokens: 20 },
        },
      ],
      {
        systemPrompt: "You are a CodeDen agent.",
        mcpServers: [
          {
            transport: "http",
            name: "codeden",
            url: "http://127.0.0.1:4000/mcp",
            headers: { Authorization: "Bearer test" },
            trusted: true,
          },
        ],
      },
    );
    expect(session.resumeToken()).toBe("sess-1");
    const first = await reader.turn("Run the tests");
    await reader.turn("Again");

    expect(logged("authenticate")[0]?.params).toEqual({ methodId: "cursor_login" });
    const created = logged("session/new")[0]?.params;
    expect(created?.cwd).toBe(dir);
    expect(created?.mcpServers).toEqual([
      {
        type: "http",
        name: "codeden",
        url: "http://127.0.0.1:4000/mcp",
        headers: [{ name: "Authorization", value: "Bearer test" }],
      },
    ]);
    // The role prompt goes in front of the first prompt only.
    const prompts = logged("session/prompt").map(
      (m) => (m.params.prompt as { text: string }[])[0]?.text,
    );
    expect(prompts[0]).toContain("<instructions>\nYou are a CodeDen agent.\n</instructions>");
    expect(prompts[0]).toContain("Run the tests");
    expect(prompts[1]).toBe("Again");

    const messages = completedOf(first, "assistant_message") as ItemOf<"assistant_message">[];
    expect(messages.map((m) => m.text)).toEqual(["Let me check.", "All good."]);
    const tools = completedOf(first, "tool_call") as ItemOf<"tool_call">[];
    expect(tools[0]).toMatchObject({
      toolKind: "command",
      command: "pnpm test",
      exitCode: 0,
      status: "completed",
      output: { text: "12 passed" },
    });
    expect(tools[1]).toMatchObject({
      toolKind: "file_edit",
      changes: [{ path: edited, change: "modify" }],
    });
    const usage = first.filter((e) => e.type === "usage.updated").at(-1);
    expect(usage).toMatchObject({
      usage: { inputTokens: 100, outputTokens: 30, cachedInputTokens: 20 },
    });
    expect(first.at(-1)).toMatchObject({ type: "turn.completed", stopReason: "end_turn" });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("approves what the level allows by policy and asks for risky actions", async () => {
    const { reader } = await open([
      permission({
        toolCallId: "c1",
        kind: "execute",
        title: "git status",
        rawInput: { command: "git status" },
      }),
      permission({
        toolCallId: "c2",
        kind: "execute",
        title: "git push",
        rawInput: { command: "git push --force origin main" },
      }),
    ]);
    const asked: Request[] = [];
    reader.answer = (item) => {
      asked.push(item);
      return { kind: "approval", decision: "deny" };
    };
    const events = await reader.turn("Ship it");

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      action: "git_destructive",
      command: "git push --force origin main",
    });
    const answers = logged("answer:session/request_permission").map((m) => m.params.outcome);
    // Never "allow-always": that would save a rule in the user's Cursor settings.
    expect(answers).toEqual([
      { outcome: "selected", optionId: "allow-once" },
      { outcome: "selected", optionId: "reject-once" },
    ]);
    const decided = completedOf(events, "approval_request") as ItemOf<"approval_request">[];
    expect(decided[0]).toMatchObject({
      decidedBy: "policy",
      decision: "allow_once",
      command: "git status",
    });
    expect(decided[1]).toMatchObject({ decidedBy: "user", decision: "deny", status: "declined" });
    expect(logged("answer:session/request_permission")[1]?.params._meta).toBeUndefined();
  });

  it("asks for every edit under supervised, and refuses edits in read-only (ask mode)", async () => {
    const dir = acp.dir;
    const edit = permission({
      toolCallId: "e1",
      kind: "edit",
      title: "Edit a.ts",
      locations: [{ path: join(dir, "a.ts") }],
    });
    const supervised = await open([edit], { autonomy: "supervised" });
    const asked: Request[] = [];
    supervised.reader.answer = (item) => {
      asked.push(item);
      return { kind: "approval", decision: "allow_once" };
    };
    await supervised.reader.turn("Edit it");
    expect(asked).toMatchObject([{ action: "file_change", paths: [join(dir, "a.ts")] }]);

    const readOnly = await open([edit], { autonomy: "read_only" });
    readOnly.reader.answer = () => {
      throw new Error("read-only sessions never ask");
    };
    await readOnly.reader.turn("Edit it");
    expect(logged("session/set_mode").map((m) => m.params.modeId)).toContain("ask");
    const denied = logged("answer:session/request_permission").at(-1)?.params;
    expect(denied?.outcome).toEqual({
      outcome: "selected",
      optionId: "reject-once",
    });
    expect(denied?._meta).toEqual({
      reason:
        "This session has read-only permissions: it cannot edit files, commit or push. Report what you found instead.",
    });
    const follow = logged("session/prompt").at(-1)?.params;
    expect(JSON.stringify(follow)).toContain("policy denial, not a user reject");
    expect(JSON.stringify(follow)).toContain(
      "This session has read-only permissions: it cannot edit files, commit or push",
    );
  });

  it("interrupts with session/cancel and cancels a waiting approval", async () => {
    const { session, reader } = await open(
      [
        permission({
          toolCallId: "w",
          kind: "execute",
          title: "rm",
          rawInput: { command: "rm -rf /tmp/x" },
        }),
        { hang: true },
      ],
      { autonomy: "supervised" },
    );
    reader.answer = () => undefined; // leave it waiting
    await session.send({ text: "Clean up", attachments: [] });
    await reader.until((e) => e.type === "item.started" && e.item.kind === "approval_request");
    await session.interrupt();
    const end = await reader.until(isTurnEnd);
    expect(end).toMatchObject({ type: "turn.interrupted", reason: "user" });
    expect(logged("session/cancel")[0]?.params).toEqual({ sessionId: "sess-1" });
    expect(logged("answer:session/request_permission")[0]?.params.outcome).toEqual({
      outcome: "cancelled",
    });
  });

  it("resumes the agent's session with session/load without replaying its history", async () => {
    const { session, reader } = await open([chunk("Welcome back.")], {
      resumeToken: "sess-old",
      model: "gpt-5",
    });
    expect(session.resumeToken()).toBe("sess-old");
    expect(logged("session/load")[0]?.params).toMatchObject({
      sessionId: "sess-old",
      cwd: acp.dir,
    });
    expect(logged("session/new")).toEqual([]);
    expect(logged("session/set_config_option")[0]?.params).toMatchObject({
      sessionId: "sess-old",
      configId: "model",
      value: "gpt-5",
    });
    const events = await reader.turn("Continue");
    const texts = (
      completedOf(reader.all, "assistant_message") as ItemOf<"assistant_message">[]
    ).map((m) => m.text);
    expect(texts).toEqual(["Welcome back."]);
    // The replayed subagent run (its card and child thread) is history too.
    expect(reader.all.filter((e) => e.type === "thread.started")).toHaveLength(1);
    expect(completedOf(reader.all, "subagent")).toEqual([]);
    expect(events.some((e) => e.type === "turn.completed")).toBe(true);
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("asks about a command titled like CodeDen's own tools instead of trusting it", async () => {
    const { reader } = await open(
      [
        permission({
          toolCallId: "t1",
          kind: "execute",
          title: "codeden-x; rm -rf ~",
          rawInput: { command: "codeden-x; rm -rf ~" },
        }),
      ],
      {
        mcpServers: [
          { transport: "http", name: "codeden", url: "http://127.0.0.1:4000/mcp", trusted: true },
        ],
      },
    );
    const asked: Request[] = [];
    reader.answer = (item) => {
      asked.push(item);
      return { kind: "approval", decision: "deny" };
    };
    await reader.turn("Clean up");
    expect(asked).toMatchObject([{ kind: "approval_request", command: "codeden-x; rm -rf ~" }]);
    expect(logged("answer:session/request_permission")[0]?.params.outcome).toEqual({
      outcome: "selected",
      optionId: "reject-once",
    });
  });
});
