import { AgentEvent, type SessionOptions, UserInput } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { FakeProvider, type ProviderSession } from "../src";

const options: SessionOptions = {
  sessionId: "s1",
  role: "agent",
  cwd: "/tmp/work",
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
};

/** Collect events until `until` matches (inclusive). */
async function collectUntil(
  session: ProviderSession,
  until: (e: AgentEvent) => boolean,
  onEvent?: (e: AgentEvent) => void,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const event of session.events) {
    AgentEvent.parse(event); // every emitted event must satisfy the contract
    out.push(event);
    onEvent?.(event);
    if (until(event)) break;
  }
  return out;
}

const isTurnEnd = (e: AgentEvent) =>
  (e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.interrupted") &&
  e.threadId === "s1:thread-root";

describe("FakeProvider", () => {
  it("streams a deterministic turn", async () => {
    const session = await new FakeProvider().openSession(options);
    await session.send(UserInput.parse({ text: "hello world" }));
    const events = await collectUntil(session, isTurnEnd);
    expect(session.resumeToken()).toBe("fake-s1");

    const types = events.map((e) => e.type);
    expect(types.slice(0, 3)).toEqual(["thread.started", "session.updated", "turn.started"]);
    expect(types.at(-1)).toBe("turn.completed");

    const text = events
      .filter((e) => e.type === "item.delta" && e.delta.type === "text")
      .map((e) => (e.type === "item.delta" && e.delta.type === "text" ? e.delta.text : ""))
      .join("");
    expect(text).toBe("Echo: hello world");

    const completed = events.flatMap((e) => (e.type === "item.completed" ? [e.item] : []));
    const kinds = completed.map((i) => i.kind);
    expect(kinds).toEqual([
      "user_message",
      "assistant_message",
      "tool_call",
      "todo_list",
      "followups",
    ]);
    const tool = completed.find((i) => i.kind === "tool_call");
    expect(tool?.kind === "tool_call" && tool.toolKind === "command" && tool.exitCode).toBe(0);

    // Determinism: a second identical session yields the same event sequence.
    const again = await new FakeProvider().openSession(options);
    await again.send(UserInput.parse({ text: "hello world" }));
    expect(await collectUntil(again, isTurnEnd)).toEqual(events);
    await session.close();
    await again.close();
  });

  it("waits for an approval and continues when allowed", async () => {
    const session = await new FakeProvider().openSession(options);
    await session.send(UserInput.parse({ text: "do it [approval]" }));
    const events = await collectUntil(session, isTurnEnd, (e) => {
      if (e.type === "item.started" && e.item.kind === "approval_request") {
        void session.respond(e.item.requestId, { kind: "approval", decision: "allow_once" });
      }
    });
    const approval = events.find(
      (e) => e.type === "item.completed" && e.item.kind === "approval_request",
    );
    expect(approval?.type === "item.completed" && approval.item.status).toBe("completed");
    expect(events.some((e) => e.type === "item.completed" && e.item.kind === "tool_call")).toBe(
      true,
    );
    await session.close();
  });
});
