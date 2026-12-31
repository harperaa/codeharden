import { describe, expect, it } from "vitest";
import { SessionSubagents } from "../src";

const run = {
  item: {
    id: "i8",
    kind: "subagent",
    status: "completed",
    childThreadId: "t2",
    agentType: "reviewer",
    description: "Review the fix",
    stats: { totalTokens: 48_213, toolUses: 23, durationMs: 72_000 },
  },
  threadId: "t1",
  turnId: "u1",
  startedAt: "2026-12-30T10:00:00.000Z",
  interrupted: false,
};

describe("SessionSubagents", () => {
  it("round-trips", () => {
    const value = { sessionId: "s1", subagents: [run] };
    const parsed = SessionSubagents.parse(value);
    expect(parsed).toEqual(value);
    expect(SessionSubagents.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("holds no prompt or summary, and reads a run without `interrupted` as not interrupted", () => {
    const { interrupted: _, ...rest } = run;
    const parsed = SessionSubagents.parse({
      sessionId: "s1",
      subagents: [{ ...rest, item: { ...run.item, prompt: "long", summary: "long" } }],
    });
    expect(parsed.subagents).toEqual([run]);
  });
});
