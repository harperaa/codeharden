import { type AgentEvent, type SessionOptions, UserInput } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { FakeProvider, type ProviderSession } from "../src";
import { fakeCounterStart } from "../src/harden/fake-ids";

/**
 * A resumed Fake session (a runner restart, a woken or rolled-over sandbox) gives its turns and
 * items ids of their own, so they never take the ids of the turns before it. A new session's ids
 * are as before (`turn-1`, `item-2`, …).
 */

const options: SessionOptions = {
  sessionId: "s1",
  role: "agent",
  cwd: "/tmp/work",
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
};

/** The turn and item ids of one turn. */
async function turnIds(session: ProviderSession): Promise<string[]> {
  await session.send(UserInput.parse({ text: "hello" }));
  const ids: string[] = [];
  for await (const event of session.events as AsyncIterable<AgentEvent>) {
    if (event.type === "turn.started") ids.push(event.turnId);
    if (event.type === "item.completed") ids.push(event.item.id);
    if (event.type === "turn.completed" && event.threadId === "s1:thread-root") break;
  }
  return ids;
}

describe("the Fake provider's ids after a resume", () => {
  it("a new session counts from 1; a resumed one uses ids the first never did", async () => {
    const first = await new FakeProvider().openSession(options);
    const before = await turnIds(first);
    expect(before[0]).toBe("turn-1");
    const token = first.resumeToken();
    await first.close();

    const resumed = await new FakeProvider().openSession({ ...options, resumeToken: token });
    const after = await turnIds(resumed);
    await resumed.close();
    expect(after.length).toBe(before.length);
    expect(after.filter((id) => before.includes(id))).toEqual([]);
  });

  it("starts the counter at 0 without a resume token, and far past it with one", () => {
    expect(fakeCounterStart(undefined)).toBe(0);
    for (let i = 0; i < 20; i++) expect(fakeCounterStart("fake-s1")).toBeGreaterThanOrEqual(1e6);
  });
});
