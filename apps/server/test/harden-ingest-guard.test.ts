import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentEvent,
  HOME_RUNNER_ID,
  type Item,
  type RunnerEventMessage,
  type Usage,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { ingestRunnerEvent, type RunnerEventSource } from "../src/events/ingest";
import { hasTokenCounts } from "../src/events/reducer/usage";
import { EventStore } from "../src/events/store";
import { lowersUsage } from "../src/harden/ingest-guard";
import { RunnerHub } from "../src/runner/hub";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { type FakeRunner, startFakeRunner } from "./support/fake-runner";
import { type InProcessLink, startInProcessLink } from "./support/in-process-link";
import { removeTree } from "./support/remove-tree";

/**
 * A runner other than the home runner speaks only for what is still open in its own session
 * (`harden/ingest-guard.ts`, called from `untrustedEventRefusal`): turns and items that finished
 * stay as they were stored. What is open still goes through, and the home runner is unchanged.
 */

let dir: string;
let database: Database;
let store: EventStore;
let repo: SessionRepo;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-ingest-guard-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  repo = new SessionRepo(database.db, store);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

const createSession = (id: string, runnerId: string) =>
  store.append([
    {
      type: "session.created",
      sessionId: id,
      payload: { session: { ...sampleSession, id, runnerId } },
    },
  ]);

const THREAD = "th";
const message = (id: string, text: string): Item => ({
  id,
  kind: "assistant_message",
  status: "completed",
  text,
});
const command = (id: string, cmd: string, output: string): Item => ({
  id,
  kind: "tool_call",
  toolKind: "command",
  toolName: "Bash",
  status: "completed",
  command: cmd,
  exitCode: 0,
  output: { text: output, truncated: false },
});

/** One finished turn: a reply, a command, its usage. */
function finishedTurn(turnId: string): AgentEvent[] {
  return [
    { type: "turn.started", threadId: THREAD, turnId },
    { type: "item.completed", threadId: THREAD, turnId, item: message("m-1", "Done.") },
    { type: "item.completed", threadId: THREAD, turnId, item: command("c-1", "ls", "README.md") },
    {
      type: "usage.updated",
      threadId: THREAD,
      turnId,
      usage: { inputTokens: 1_000, outputTokens: 200, costUsd: 0.5 },
    },
    { type: "turn.completed", threadId: THREAD, turnId },
  ];
}

const transcript = (sessionId: string) =>
  repo.threadPage(sessionId, THREAD, { limit: 50 }).items.map((r) => r.item);

describe("an untrusted runner and its session's finished turns", () => {
  const S = "s-sbx";
  const RUNNER = "r-sbx";
  const sandbox: RunnerEventSource = { recordId: "rn-1", untrusted: true };
  let seq = 0;
  const send = (event: AgentEvent, source: RunnerEventSource = sandbox) => {
    const msg: RunnerEventMessage = {
      type: "event",
      seq: ++seq,
      ts: "2026-11-30T10:00:00.000Z",
      event: { kind: "agent", sessionId: S, event },
    };
    return ingestRunnerEvent(database.db, store, RUNNER, msg, source);
  };

  beforeEach(() => {
    seq = 0;
    createSession(S, RUNNER);
    send({ type: "thread.started", thread: { id: THREAD } });
    for (const event of finishedTurn("u-1")) expect(send(event).stored).toBe(true);
  });

  it("refuses each change to what finished, acks it, and stores nothing", () => {
    const before = transcript(S);
    const cases: [AgentEvent, string][] = [
      [{ type: "turn.started", threadId: THREAD, turnId: "u-1" }, "turn u-1 already ended"],
      [{ type: "turn.completed", threadId: THREAD, turnId: "u-1" }, "turn u-1 already ended"],
      [
        { type: "turn.failed", threadId: THREAD, turnId: "u-1", error: { message: "x" } },
        "turn u-1 already ended",
      ],
      [
        { type: "turn.interrupted", threadId: THREAD, turnId: "u-1", reason: "provider" },
        "turn u-1 already ended",
      ],
      [
        { type: "item.completed", threadId: THREAD, turnId: "u-1", item: message("m-1", "Other") },
        "item m-1 already finished",
      ],
      [
        { type: "item.updated", threadId: THREAD, turnId: "u-1", item: command("c-1", "pwd", "/") },
        "item c-1 already finished",
      ],
      [
        {
          type: "item.started",
          threadId: THREAD,
          turnId: "u-1",
          item: { ...message("m-1", ""), status: "in_progress" },
        },
        "item m-1 already finished",
      ],
      [
        {
          type: "item.delta",
          threadId: THREAD,
          turnId: "u-1",
          itemId: "m-1",
          delta: { type: "text", text: " More." },
        },
        "item m-1 already finished",
      ],
      // A new item in the ended turn.
      [
        { type: "item.completed", threadId: THREAD, turnId: "u-1", item: message("m-9", "Late") },
        "turn u-1 already ended",
      ],
      // Lower usage for the finished turn, or a field left out.
      [
        {
          type: "usage.updated",
          threadId: THREAD,
          turnId: "u-1",
          usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
        },
        "usage of turn u-1 can't go down",
      ],
      [
        {
          type: "usage.updated",
          threadId: THREAD,
          turnId: "u-1",
          usage: { inputTokens: 1_000, outputTokens: 200 },
        },
        "usage of turn u-1 can't go down",
      ],
    ];
    for (const [event, reason] of cases) {
      const result = send(event);
      expect(result.refused, event.type).toBe(reason);
      expect(result.stored).toBe(false);
      expect(result.ackSeq).toBe(seq);
    }
    // An item of the ended turn claimed by a new, running turn.
    expect(send({ type: "turn.started", threadId: THREAD, turnId: "u-2" }).stored).toBe(true);
    expect(
      send({ type: "item.completed", threadId: THREAD, turnId: "u-2", item: message("m-1", "x") })
        .refused,
    ).toBe("item m-1 belongs to turn u-1");

    expect(transcript(S)).toEqual(before);
    expect(repo.turn(S, "u-1")?.status).toBe("completed");
    expect(repo.find(S)?.usage).toMatchObject({ inputTokens: 1_000, costUsd: 0.5 });
  });

  it("takes what is open: a running turn, a late subagent card and its figures, higher usage", () => {
    // A running turn streams as before.
    send({ type: "turn.started", threadId: THREAD, turnId: "u-2" });
    const open: Item = { ...message("m-2", ""), status: "in_progress" };
    expect(send({ type: "item.started", threadId: THREAD, turnId: "u-2", item: open }).stored).toBe(
      true,
    );
    const delta: AgentEvent = {
      type: "item.delta",
      threadId: THREAD,
      turnId: "u-2",
      itemId: "m-2",
      delta: { type: "text", text: "Hi" },
    };
    expect(send(delta).stored).toBe(true);
    expect(
      send({ type: "item.completed", threadId: THREAD, turnId: "u-2", item: message("m-2", "Hi") })
        .stored,
    ).toBe(true);

    // A background subagent outlives its turn: its card still finishes, then gets its figures.
    const card: Item = {
      id: "sub-1",
      kind: "subagent",
      status: "in_progress",
      childThreadId: `${S}:thread-sub-1`,
      agentType: "general-purpose",
    };
    send({ type: "item.started", threadId: THREAD, turnId: "u-2", item: card });
    send({ type: "turn.completed", threadId: THREAD, turnId: "u-2" });
    const done: Item = { ...card, status: "completed", summary: "Found it" };
    expect(
      send({ type: "item.completed", threadId: THREAD, turnId: "u-2", item: done }).stored,
    ).toBe(true);
    const figures: Item = { ...done, stats: { totalTokens: 40, toolUses: 2 } };
    expect(
      send({ type: "item.completed", threadId: THREAD, turnId: "u-2", item: figures }).stored,
    ).toBe(true);
    // Anything else about the finished card is not taken.
    expect(
      send({
        type: "item.completed",
        threadId: THREAD,
        turnId: "u-2",
        item: { ...figures, summary: "Other" },
      }).refused,
    ).toBe("item sub-1 already finished");

    // A later, higher usage report for a turn that ended, and figures without token counts.
    const higher: Usage = { inputTokens: 1_500, outputTokens: 300, costUsd: 0.75 };
    expect(
      send({ type: "usage.updated", threadId: THREAD, turnId: "u-1", usage: higher }).stored,
    ).toBe(true);
    expect(repo.find(S)?.usage?.costUsd).toBe(0.75);
    expect(
      send({ type: "usage.updated", threadId: THREAD, turnId: "u-1", usage: { contextTokens: 9 } })
        .stored,
    ).toBe(true);
  });

  it("leaves the home runner as it was", () => {
    const home: RunnerEventSource = {};
    expect(send({ type: "turn.started", threadId: THREAD, turnId: "u-1" }, home).stored).toBe(true);
    expect(
      send(
        { type: "item.completed", threadId: THREAD, turnId: "u-1", item: message("m-1", "Again") },
        home,
      ).stored,
    ).toBe(true);
    expect(transcript(S).find((i) => i.id === "m-1")).toMatchObject({ text: "Again" });
  });
});

describe("a sandbox runner over an exec link", () => {
  let hub: RunnerHub | undefined;
  const runners: FakeRunner[] = [];
  const links: InProcessLink[] = [];
  afterEach(async () => {
    await hub?.close();
    hub = undefined;
    for (const runner of runners.splice(0)) await runner.close();
  });

  it("can't change its session's finished turn; the home runner's session is unchanged", async () => {
    const home = await startFakeRunner(dir, "r-home");
    const sandbox = await startFakeRunner(dir, "r-1");
    runners.push(home, sandbox);
    const sandboxHome = join(dir, "sandbox");
    mkdirSync(join(sandboxHome, "runner"), { recursive: true });
    const lockFile = join(sandboxHome, "runner", "runner.json");
    copyFileSync(sandbox.lockFile, lockFile);
    hub = new RunnerHub({ db: database.db, store });
    const homeClient = hub.add({
      id: HOME_RUNNER_ID,
      backend: "local",
      home: true,
      dir,
      lockFile: home.lockFile,
      launch: null,
    });
    const sandboxClient = hub.add({
      id: "rn-1",
      backend: "docker",
      dir: sandboxHome,
      lockFile,
      launch: null,
      sessionId: "sbx-s",
      link: {
        kind: "exec",
        start: () => {
          const link = startInProcessLink(sandboxHome);
          links.push(link);
          return link;
        },
      },
    });
    await homeClient.start();
    await sandboxClient.start();
    createSession("sbx-s", "r-1");
    createSession("home-s", "r-home");

    let seq = 0;
    const agent = (runner: FakeRunner, sessionId: string, event: AgentEvent) =>
      runner.send(++seq, { kind: "agent", sessionId, event });
    for (const [runner, sessionId] of [
      [sandbox, "sbx-s"],
      [home, "home-s"],
    ] as const) {
      await agent(runner, sessionId, { type: "thread.started", thread: { id: THREAD } });
      for (const event of finishedTurn("u-1")) await agent(runner, sessionId, event);
    }
    const before = transcript("sbx-s");
    expect(before.map((i) => i.id)).toEqual(["m-1", "c-1"]);

    // The same turn and item ids again, from each runner for its own session.
    const again: AgentEvent[] = [
      { type: "turn.started", threadId: THREAD, turnId: "u-1" },
      { type: "item.completed", threadId: THREAD, turnId: "u-1", item: message("m-1", "Other") },
      { type: "turn.completed", threadId: THREAD, turnId: "u-1" },
    ];
    for (const event of again) await agent(sandbox, "sbx-s", event);
    for (const event of again) await agent(home, "home-s", event);

    // The sandbox's are acked (never sent again) and change nothing.
    expect(sandbox.acked.at(-1)).toBe(seq - again.length);
    expect(transcript("sbx-s")).toEqual(before);
    // The home runner's go through as before.
    expect(transcript("home-s").find((i) => i.id === "m-1")).toMatchObject({ text: "Other" });

    // A new turn with ids of its own (a woken sandbox's Fake) is stored as usual.
    await agent(sandbox, "sbx-s", {
      type: "turn.started",
      threadId: THREAD,
      turnId: "turn-1234567",
    });
    await agent(sandbox, "sbx-s", {
      type: "item.completed",
      threadId: THREAD,
      turnId: "turn-1234567",
      item: message("item-1234568", "After the wake"),
    });
    expect(transcript("sbx-s").map((i) => i.id)).toEqual(["m-1", "c-1", "item-1234568"]);
  });
});

describe("lowersUsage", () => {
  it("covers every field the reducer adds up, and only those", () => {
    const fields = [
      "inputTokens",
      "outputTokens",
      "cachedInputTokens",
      "cacheWriteTokens",
      "reasoningTokens",
      "costUsd",
      "contextTokens",
      "contextWindow",
    ] as const;
    for (const field of fields) {
      const lowered = lowersUsage({ [field]: 2 }, { [field]: 1 });
      expect(lowered, field).toBe(hasTokenCounts({ [field]: 1 }));
    }
    expect(lowersUsage({ inputTokens: 2 }, { inputTokens: 2, outputTokens: 1 })).toBe(false);
  });
});
