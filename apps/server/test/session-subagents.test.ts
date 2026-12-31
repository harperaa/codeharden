import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentEvent,
  agentEventToNewEvent,
  type ItemOf,
  type SessionSnapshot,
  SessionSubagents,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

/** `GET /api/usage/sessions/:id/subagents` (§7.3): the list behind Session details' Subagents. */

const TOKEN = "a".repeat(64);
const ROOT = "t-root";
let home: string;
let server: RunningServer;

const get = async (path: string) => {
  const res = await fetch(`${server.url}/api${path}`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  return { status: res.status, body: (await res.json()) as unknown };
};

/** Each append gets its own timestamp, so the order by start is real. */
const append = (...events: AgentEvent[]) =>
  server.store.append(events.map((e) => agentEventToNewEvent("s1", e)));

const subagent = (
  id: string,
  status: ItemOf<"subagent">["status"],
  extra: Partial<ItemOf<"subagent">> = {},
): ItemOf<"subagent"> => ({
  id,
  kind: "subagent",
  status,
  childThreadId: `t-${id}`,
  description: `Task ${id}`,
  prompt: "A long prompt",
  ...extra,
});

/** A subagent started in `threadId`/`turnId`, with its own thread and a running turn. */
function start(id: string, threadId: string, turnId: string): void {
  append(
    { type: "item.started", threadId, turnId, item: subagent(id, "in_progress") },
    {
      type: "thread.started",
      thread: { id: `t-${id}`, parentThreadId: threadId, parentItemId: id },
    },
    { type: "turn.started", threadId: `t-${id}`, turnId: `u-${id}` },
  );
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-subagents-"));
  server = await startServer({
    port: 0,
    dataDir: home,
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
  });
  server.store.append([
    { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
  ]);
  append({ type: "thread.started", thread: { id: ROOT } });

  append({ type: "turn.started", threadId: ROOT, turnId: "u1" });
  start("old", ROOT, "u1");
  start("nested", "t-old", "u-old");
  append(
    { type: "turn.completed", threadId: "t-nested", turnId: "u-nested" },
    {
      type: "item.completed",
      threadId: "t-old",
      turnId: "u-old",
      item: subagent("nested", "failed", { summary: "It broke" }),
    },
    { type: "turn.completed", threadId: "t-old", turnId: "u-old" },
    {
      type: "item.completed",
      threadId: ROOT,
      turnId: "u1",
      item: subagent("old", "completed", {
        summary: "A long summary",
        stats: { totalTokens: 1_200, durationMs: 4_000 },
      }),
    },
  );
  append({ type: "turn.completed", threadId: ROOT, turnId: "u1" });

  append({ type: "turn.started", threadId: ROOT, turnId: "u2" });
  start("cut", ROOT, "u2");
  append({
    type: "turn.interrupted",
    threadId: "t-cut",
    turnId: "u-cut",
    reason: "runner_restart",
  });
  start("now", ROOT, "u2");
});

afterAll(async () => {
  await server.close();
  await removeTree(home);
});

describe("session subagents", () => {
  it("lists nested runs and those of turns before the transcript's page", async () => {
    // The page a long session opens with leaves the first turn's subagents out.
    const page = (await get("/sessions/s1/snapshot?turns=1")).body as SessionSnapshot;
    expect(page.earlierTurns).toBe(1);
    expect(page.items.map((r) => r.item.id).sort()).toEqual(["cut", "now"]);

    const res = await get("/usage/sessions/s1/subagents");
    expect(res.status).toBe(200);
    const list = SessionSubagents.parse(res.body).subagents;
    expect(list.map((s) => [s.item.id, s.item.status, s.threadId, s.turnId]).sort()).toEqual([
      ["cut", "in_progress", ROOT, "u2"],
      ["nested", "failed", "t-old", "u-old"],
      ["now", "in_progress", ROOT, "u2"],
      ["old", "completed", ROOT, "u1"],
    ]);
    expect(list.find((s) => s.item.id === "old")?.item.stats).toEqual({
      totalTokens: 1_200,
      durationMs: 4_000,
    });
  });

  it("sends no prompt or summary", async () => {
    const text = JSON.stringify((await get("/usage/sessions/s1/subagents")).body);
    expect(text).not.toMatch(/prompt|summary/);
  });

  it("marks a run whose own turn was cut off, and only that one", async () => {
    const list = SessionSubagents.parse((await get("/usage/sessions/s1/subagents")).body).subagents;
    expect(list.filter((s) => s.interrupted).map((s) => s.item.id)).toEqual(["cut"]);
  });

  it("answers 404 for a session that doesn't exist", async () => {
    const res = await get("/usage/sessions/nope/subagents");
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { code: "session_not_found" } });
  });
});
