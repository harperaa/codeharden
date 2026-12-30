import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentEvent,
  agentEventToNewEvent,
  type ModelPrice,
  type RunnerEventMessage,
  type Usage,
  type UsageQuery,
} from "@codeden/contracts";
import { ClaudeEventMapper } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { ingestRunnerEvents } from "../src/events/ingest-batch";
import { applyProjection } from "../src/events/projector";
import { EventStore } from "../src/events/store";
import { dayStart } from "../src/services/usage/aggregate";
import { findPrice } from "../src/services/usage/prices";
import { UsageService } from "../src/services/usage/usage-service";
import { sampleSession } from "./helpers";
import { createFactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * Usage that counts while a turn runs (§12.6), from the events to the figures the limits and the
 * reports read, on a real database.
 */

const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";
const M = 1_000_000;

let open: Database[] = [];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-usage-"));
});
afterEach(() => {
  for (const db of open) db.close();
  open = [];
  rmSync(dir, { recursive: true, force: true });
});

function usageOver(database: Database, store: EventStore): UsageService {
  return new UsageService({
    db: database.db,
    store,
    settingsFile: join(dir, "usage-settings.json"),
  });
}

function setup() {
  const database = openDatabase(":memory:");
  open.push(database);
  const store = new EventStore(database.db);
  const session = { ...sampleSession, provider: "claude", model: OPUS };
  store.append([{ type: "session.created", sessionId: "s1", payload: { session } }]);
  const usage = usageOver(database, store);
  const emit = (...events: AgentEvent[]) =>
    store.append(events.map((e) => agentEventToNewEvent("s1", e)));
  const report = (turnId: string, u: Usage) =>
    emit({ type: "usage.updated", threadId: "t", turnId, usage: u });
  emit({ type: "thread.started", thread: { id: "t" } });
  return { database, store, usage, emit, report };
}

const tokens = (input: number, output: number, read: number, write: number) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: read,
  cacheWriteTokens: write,
});
const session = (database: Database) =>
  JSON.parse(
    (
      database.client.prepare("SELECT usage FROM sessions WHERE id = 's1'").get() as {
        usage: string;
      }
    ).usage,
  ) as Usage;

describe("usage of a running turn", () => {
  it("is priced by model, then gives way to the provider's own cost", async () => {
    const { database, usage, emit, report } = setup();
    emit({ type: "turn.started", threadId: "t", turnId: "u1" });
    const live: Usage = {
      inputTokens: 2 * M,
      outputTokens: 2 * M,
      cachedInputTokens: 20 * M,
      cacheWriteTokens: 2 * M,
      uncosted: [
        { model: OPUS, ...tokens(M, M, 10 * M, 2 * M), cacheWrite1hTokens: M },
        { model: HAIKU, ...tokens(M, M, 10 * M, 0) },
      ],
    };
    report("u1", live);
    // Opus: 4 + 20 + 2 + 5 (a write for 5 minutes) + 8 (one for an hour). Haiku: 0.1 + 0.5 + 0.1.
    const [row] = usage.turnsOf(new Set(["s1"]));
    expect(row).toMatchObject({ costUsd: 39.7, costSource: "estimated" });
    expect(usage.spendSince(usage.today())).toEqual({ usd: 39.7, tokens: 26 * M });
    expect((await usage.sessionUsage("s1")).totals).toMatchObject({ costUsd: 39.7, turns: 1 });

    // A cost for a part of the turn, and tokens since.
    report("u1", {
      inputTokens: 3 * M,
      costUsd: 30,
      uncosted: [{ model: HAIKU, ...tokens(M, 0, 0, 0) }],
    });
    expect(usage.turnsOf(new Set(["s1"]))[0]).toMatchObject({
      costUsd: 30.1,
      costSource: "estimated",
    });

    // The end of the turn: the provider's figures alone, as if nothing had been counted before.
    const final: Usage = { inputTokens: 2 * M, outputTokens: 3 * M, costUsd: 41.25 };
    report("u1", final);
    expect(usage.turnsOf(new Set(["s1"]))).toHaveLength(1);
    expect(usage.turnsOf(new Set(["s1"]))[0]).toMatchObject({
      inputTokens: 2 * M,
      outputTokens: 3 * M,
      cacheReadTokens: 0,
      costUsd: 41.25,
      costSource: "reported",
    });
    expect(session(database)).toMatchObject({
      inputTokens: 2 * M,
      outputTokens: 3 * M,
      costUsd: 41.25,
    });
    expect(session(database).cachedInputTokens).toBe(0);
  });

  it("prices tokens no model is named for as the session's model, as before", () => {
    const { usage, emit, report } = setup();
    emit({ type: "turn.started", threadId: "t", turnId: "u1" });
    report("u1", { inputTokens: 3 * M, uncosted: [{ model: HAIKU, ...tokens(M, 0, 0, 0) }] });
    expect(usage.turnsOf(new Set(["s1"]))[0]).toMatchObject({ costUsd: 8.1 });
    report("u1", { inputTokens: 3 * M });
    expect(usage.turnsOf(new Set(["s1"]))[0]).toMatchObject({ costUsd: 12 });
  });

  it("is stored once when the runner replays its journal, and rebuilt from the log", () => {
    const { database, store, usage } = setup();
    const events: AgentEvent[] = [];
    const mapper = new ClaudeEventMapper({
      sessionId: "s1",
      cwd: dir,
      emit: (e) => events.push(e),
    });
    mapper.start();
    mapper.beginTurn();
    for (const n of [1, 2, 3]) {
      const message = {
        id: `msg_${n}`,
        model: OPUS,
        content: [],
        usage: { input_tokens: 1_000, output_tokens: 1, cache_read_input_tokens: 90_000 },
      };
      const stream = (event: object) =>
        mapper.handle({ type: "stream_event", event, parent_tool_use_id: null });
      stream({ type: "message_start", message });
      mapper.handle({ type: "assistant", message, parent_tool_use_id: null });
      stream({ type: "message_delta", usage: { output_tokens: 500 } });
      stream({ type: "message_stop" });
    }
    const journal = events.map(
      (event, i): RunnerEventMessage => ({
        type: "event",
        seq: i + 1,
        ts: "2026-12-24T10:00:00.000Z",
        event: { kind: "agent", sessionId: "s1", event },
      }),
    );
    const ingest = (msgs: RunnerEventMessage[]) =>
      ingestRunnerEvents(database.db, store, "r1", msgs);
    // The server went away in the middle of the turn, then the runner sent everything again.
    ingest(journal.slice(0, -2));
    ingest(journal);
    ingest(journal);
    // The process died: no result ever comes, and what was counted stands.
    store.append([
      agentEventToNewEvent("s1", {
        type: "turn.interrupted",
        threadId: mapper.rootThreadId,
        turnId: mapper.turnId as string,
        reason: "runner_restart",
      }),
    ]);
    const spent = { usd: 0.096, tokens: 274_500 };
    expect(usage.spendSince(usage.today())).toEqual(spent);
    expect(session(database)).toMatchObject({ inputTokens: 3_000, outputTokens: 1_500 });

    const rebuilt = openDatabase(":memory:");
    open.push(rebuilt);
    rebuilt.db.transaction((tx) => {
      for (const e of store.listAfter(0, 10_000)) applyProjection(tx, e as never);
    });
    const tables = (db: Database) =>
      ["usage_ledger", "turns", "sessions"].map((t) =>
        db.client.prepare(`SELECT * FROM ${t}`).all(),
      );
    expect(tables(rebuilt)).toEqual(tables(database));
    expect(usageOver(rebuilt, new EventStore(rebuilt.db)).spendSince(usage.today())).toEqual(spent);
  });
});

describe("a turn that runs past midnight", () => {
  // Midnight in Johannesburg is 22:00 UTC, all year round.
  const TZ = "Africa/Johannesburg";
  const at = (time: string) => vi.setSystemTime(new Date(time));
  const day = (usage: UsageService, from: string, to = from) =>
    usage.report({ from, to } as UsageQuery).then((r) => r.totals);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    writeFileSync(join(dir, "usage-settings.json"), JSON.stringify({ timezone: TZ }));
  });
  afterEach(() => vi.useRealTimers());

  it("counts what it used on the day it used it, and once in all", async () => {
    const { usage, emit, report } = setup();
    at("2026-12-23T21:50:00Z");
    emit({ type: "turn.started", threadId: "t", turnId: "u1" });
    report("u1", { inputTokens: 25_000, uncosted: [{ model: OPUS, ...tokens(25_000, 0, 0, 0) }] });
    expect(usage.spendSince("2026-12-23")).toEqual({ usd: 0.1, tokens: 25_000 });
    at("2026-12-23T22:10:00Z");
    expect(usage.spendSince("2026-12-24")).toEqual({ usd: 0, tokens: 0 });
    report("u1", { inputTokens: M, costUsd: 20 });
    expect(usage.spendSince("2026-12-24")).toEqual({ usd: 19.9, tokens: 975_000 });
    // Two days on it goes on after a wait, and ends.
    at("2026-12-26T08:00:00Z");
    report("u1", { inputTokens: 2 * M, costUsd: 40 });
    expect(usage.spendSince("2026-12-26")).toEqual({ usd: 20, tokens: M });
    expect(await day(usage, "2026-12-23")).toMatchObject({ costUsd: 0.1, turns: 1 });
    expect(await day(usage, "2026-12-24")).toMatchObject({ costUsd: 19.9, turns: 1 });
    expect(await day(usage, "2026-12-25")).toMatchObject({ costUsd: 0, turns: 0 });
    // The turn itself stays one turn with one total, however it is looked at.
    const all = { costUsd: 40, inputTokens: 2 * M, turns: 1, sessions: 1 };
    expect(await day(usage, "2026-12-23", "2026-12-26")).toMatchObject(all);
    expect(usage.spendSince("2026-12-23")).toEqual({ usd: 40, tokens: 2 * M });
    expect(usage.turnsOf(new Set(["s1"]))).toMatchObject([{ costUsd: 40, costSource: "reported" }]);
    expect((await usage.sessionUsage("s1")).totals).toMatchObject(all);
  });

  it("keeps the days adding up when figures shown at midnight move to the next turn", async () => {
    const { usage, emit, report } = setup();
    at("2026-12-23T21:50:00Z");
    emit({ type: "turn.started", threadId: "t", turnId: "u1" });
    // $4 of its own, and $2 a background subagent used after it ended.
    report("u1", {
      inputTokens: 1_500_000,
      costUsd: 4,
      uncosted: [{ model: OPUS, ...tokens(500_000, 0, 0, 0) }],
    });
    at("2026-12-23T22:10:00Z");
    emit({ type: "turn.started", threadId: "t", turnId: "u2" });
    report("u1", { inputTokens: M, costUsd: 4 });
    report("u2", { inputTokens: 700_000, costUsd: 2.8 });
    expect(usage.spendSince("2026-12-24")).toEqual({ usd: 0.8, tokens: 200_000 });
    expect(usage.spendSince("2026-12-23")).toEqual({ usd: 6.8, tokens: 1_700_000 });
    expect(await day(usage, "2026-12-23")).toMatchObject({ costUsd: 6, inputTokens: 1_500_000 });
  });

  it("goes on with a day it had read as over when the clock is set back", async () => {
    const { usage, emit, report } = setup();
    at("2026-12-23T21:50:00Z");
    emit({ type: "turn.started", threadId: "t", turnId: "u1" });
    report("u1", { inputTokens: M, costUsd: 1 });
    at("2026-12-23T22:05:00Z");
    usage.saveSettings({
      timezone: TZ,
      budgets: [{ id: "b", projectId: null, period: "monthly", limitUsd: 40 }],
    });
    const spent = async () => (await usage.budgets()).budgets[0]?.spentUsd;
    expect(await spent()).toBe(1);
    at("2026-12-23T21:30:00Z");
    report("u2", { inputTokens: M, costUsd: 39 });
    expect(await spent()).toBe(40);
    at("2026-12-23T22:10:00Z");
    expect(await spent()).toBe(40);
    usage.stop();
  });

  it("knows when a day begins, daylight saving time included", () => {
    expect(dayStart("2026-12-24", TZ).toISOString()).toBe("2026-12-23T22:00:00.000Z");
    expect(dayStart("2026-03-08", "America/New_York").toISOString()).toBe(
      "2026-03-08T05:00:00.000Z",
    );
    expect(dayStart("2026-03-09", "America/New_York").toISOString()).toBe(
      "2026-03-09T04:00:00.000Z",
    );
    expect(dayStart("2026-12-24", "Asia/Kathmandu").toISOString()).toBe("2026-12-23T18:15:00.000Z");
  });
});

describe("a report over many turns", () => {
  it("lets other work run, and counts a turn that reports meanwhile once, as it ends up", async () => {
    const { database, usage, emit, report } = setup();
    emit({ type: "turn.started", threadId: "t", turnId: "first" });
    report("first", { inputTokens: 100, costUsd: 1 });
    const insert = database.client.prepare(
      `INSERT INTO usage_ledger SELECT session_id, 'turn-' || ?, thread_id, project_id, provider,
        model, role, source, automation_id, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, reasoning_tokens, reported_cost_usd, ts, updated_at, uncosted
        FROM usage_ledger WHERE turn_id = 'first'`,
    );
    for (let i = 0; i < 2_500; i++) insert.run(i);
    // Every step takes longer than a job may hold the server.
    let clock = 0;
    const slow = vi.spyOn(performance, "now").mockImplementation(() => (clock += 100));
    const day = usage.today();
    const reading = usage.report({ from: day, to: day } as UsageQuery);
    let turns = 0;
    const meanwhile = (async () => {
      while (turns < 3) {
        await new Promise((r) => setImmediate(r));
        turns++;
        report("first", { inputTokens: 100 + turns, costUsd: 1 + turns });
      }
    })();
    const { totals } = await reading.finally(() => slow.mockRestore());
    expect(turns).toBeGreaterThan(0);
    await meanwhile;
    expect(totals.turns).toBe(2_501);
    expect(totals.costUsd).toBeGreaterThan(2_501);
    expect(totals.costUsd).toBeLessThanOrEqual(2_504);
    expect(totals.inputTokens - 250_100).toBe(totals.costUsd - 2_501);
  });
});

describe("budget alerts", () => {
  const file = () => join(dir, "usage-settings.json");
  const budgets = [{ id: "b1", projectId: null, period: "daily", limitUsd: 1 }];
  const alerts = (database: Database) =>
    (
      database.client
        .prepare(
          "SELECT title FROM inbox_items WHERE id LIKE 'inbox:usage:budget:%' ORDER BY title",
        )
        .all() as { title: string }[]
    ).map((r) => r.title);
  /** Let the check that a timer started read its days and finish. */
  const settle = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  };
  const written = (time: string) => utimesSync(file(), new Date(time), new Date(time));
  const services: UsageService[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    writeFileSync(file(), JSON.stringify({ timezone: "UTC", budgets }));
    written("2026-12-01T12:00:00Z");
  });
  afterEach(() => {
    for (const s of services.splice(0)) s.stop();
    vi.useRealTimers();
  });
  const started = (database: Database, store: EventStore) => {
    const usage = usageOver(database, store);
    services.push(usage);
    usage.start();
    return usage;
  };
  const OVER = "Daily budget exceeded: All projects spent $1.20 of $1.00";

  it("come before the server stops, though the next check was not due yet", async () => {
    const { database, store, report } = setup();
    const usage = started(database, store);
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    report("u1", { inputTokens: M, costUsd: 1.2 });
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(alerts(database)).toEqual([]);
    usage.stop();
    expect(alerts(database)).toEqual([OVER]);
  });

  it("come when the day ends, for a budget crossed in its last seconds", async () => {
    const { database, store, report } = setup();
    vi.setSystemTime(new Date("2026-12-23T23:59:40Z"));
    started(database, store);
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    vi.setSystemTime(new Date("2026-12-23T23:59:59Z"));
    report("u1", { inputTokens: M, costUsd: 1.2 });
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    const late = "Daily budget for 2026-12-23 exceeded: All projects spent $1.20 of $1.00";
    expect(alerts(database)).toEqual([late]);
    // Once is enough, and the new day starts at nothing.
    await vi.advanceTimersByTimeAsync(3_600_000);
    await settle();
    expect(alerts(database)).toEqual([late]);
  });

  it("come at the next start when the server went away without a check, even a day later", async () => {
    const { database, store, report } = setup();
    report("u1", { inputTokens: M, costUsd: 1.2 });
    started(database, store);
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(alerts(database)).toEqual([OVER]);

    vi.setSystemTime(new Date("2026-12-24T09:00:00Z"));
    report("u2", { inputTokens: M, costUsd: 1.5 });
    vi.setSystemTime(new Date("2026-12-26T09:00:00Z"));
    // Not when the budget was only set after that day: it was no limit then.
    written("2026-12-26T08:00:00Z");
    started(database, store);
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(alerts(database)).toEqual([OVER]);
    written("2026-12-01T12:00:00Z");
    started(database, store);
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(alerts(database)).toEqual([
      OVER,
      "Daily budget for 2026-12-24 exceeded: All projects spent $1.50 of $1.00",
    ]);
  });
});

describe("the price of a model", () => {
  const price = (model: string, provider = "claude", overrides: ModelPrice[] = []) => {
    const p = findPrice(provider, model, overrides);
    return p && [p.inputPerMTok, p.outputPerMTok, p.label ?? null];
  };
  const own = (model: string, inputPerMTok: number): ModelPrice => ({
    provider: "claude",
    model,
    inputPerMTok,
    outputPerMTok: 1,
    cacheReadPerMTok: 1,
    cacheWritePerMTok: 1,
    asOf: "2026-12-24",
  });

  it("covers dated ids of the same version, never another version", () => {
    expect(price("claude-opus-5-20260901")).toEqual([5, 25, "Opus 5"]);
    expect(price("claude-opus-5-5-20261215[1m]")).toEqual([4, 20, "Opus 5.5"]);
    expect(price("claude-opus-4-1-20250805")).toEqual([15, 75, "Opus 4.1"]);
    expect(price("gpt-5-2025-08-07", "codex")).toEqual([1.25, 10, "GPT-5"]);
    // A newer one is estimated at its family's newest price, and not called by its name.
    expect(price("claude-opus-5-7")).toEqual([4, 20, null]);
    expect(price("claude-opus-6-20270301")).toEqual([4, 20, null]);
    expect(price("anthropic/claude-haiku-5-6", "opencode")).toEqual([0.1, 0.5, null]);
    expect(price("gpt-6.3-astra", "codex")).toEqual([8, 40, null]);
    // Nothing of its family is known: no price rather than a made-up one.
    expect(price("claude-verse-1")).toBeNull();
    expect(price("some-model-2", "cursor")).toBeNull();
  });

  it("marks a turn with one model it can't price, beside the cost of the others", async () => {
    const { usage, emit, report } = setup();
    emit({ type: "turn.started", threadId: "t", turnId: "u1" });
    report("u1", {
      inputTokens: 2 * M,
      uncosted: [
        { model: OPUS, ...tokens(M, 0, 0, 0) },
        { model: "some-model", ...tokens(M, 0, 0, 0) },
      ],
    });
    const { totals, turns } = await usage.sessionUsage("s1");
    expect(totals).toMatchObject({ costUsd: 4, unpricedTurns: 1, turns: 1 });
    expect(turns).toMatchObject([{ costUsd: 4, costSource: "estimated", unpriced: true }]);
    // The provider's own cost covers all of it.
    report("u1", { inputTokens: 2 * M, costUsd: 5 });
    expect((await usage.sessionUsage("s1")).totals).toMatchObject({ costUsd: 5, unpricedTurns: 0 });
  });

  it("goes by the user's own prices first, by the same rule", () => {
    expect(price("claude-opus-5-7", "claude", [own("claude-opus-5-7", 9)])).toEqual([9, 1, null]);
    expect(price("claude-opus-5-7", "claude", [own("claude-opus-5", 9)])).toEqual([4, 20, null]);
    // One without a version is meant for all of them.
    expect(price("claude-opus-5-7", "claude", [own("claude-opus", 9)])).toEqual([9, 1, null]);
    // Someone who pays another rate for the newest version is estimated at that rate.
    expect(price("claude-opus-5-7", "claude", [own("claude-opus-5-6", 3)])).toEqual([3, 1, null]);
  });

  it("charges Haiku's higher rate for the calls with a large prompt alone", () => {
    const { usage, emit, report } = setup();
    emit({ type: "turn.started", threadId: "t", turnId: "u1" });
    const all = { ...tokens(2 * M, 2 * M, 2 * M, 4 * M), cacheWrite1hTokens: 2 * M };
    const largePrompts = { ...tokens(M, M, M, 2 * M), cacheWrite1hTokens: M };
    const cost = (model: string, large: boolean) => {
      report("u1", {
        inputTokens: 2 * M,
        outputTokens: 2 * M,
        cachedInputTokens: 2 * M,
        cacheWriteTokens: 4 * M,
        uncosted: [{ model, ...all, ...(large ? { largePrompts } : {}) }],
      });
      return usage.turnsOf(new Set(["s1"]))[0]?.costUsd;
    };
    // Half at 0.1 + 0.5 + 0.01 + 0.125 + 0.2, half at 0.5 + 2.5 + 0.05 + 0.625 + 1.
    expect(cost(HAIKU, true)).toBeCloseTo(0.935 + 4.675, 9);
    expect(cost("haiku", true)).toBeCloseTo(0.935 + 4.675, 9);
    expect(cost(HAIKU, false)).toBeCloseTo(2 * 0.935, 9);
    // No other model has a step.
    expect(cost(OPUS, true)).toBe(cost(OPUS, false));
  });
});

describe("the per-item cap and a turn that hasn't ended", () => {
  it("stops an item in the middle of its builder's turn, on the pass after it went over", async () => {
    const env = createFactoryEnv({ limits: { itemBudget: { usd: 5 } } });
    try {
      const { item, tick, enable, backlogItem } = factorySteps(() => env);
      await enable();
      const { id } = backlogItem();
      await tick();
      const builder = item(id).builderSessionId as string;
      env.repo.update(builder, (s) => ({ ...s, provider: "claude", model: OPUS }));
      const usage = usageOver(env.db, env.store);
      const pass = async () => {
        env.ledger = usage.turnsOf(new Set([builder]));
        await tick();
      };
      const mapper = new ClaudeEventMapper({
        sessionId: builder,
        cwd: dir,
        emit: (e) => env.store.append([agentEventToNewEvent(builder, e)]),
      });
      mapper.start();
      mapper.beginTurn();
      let n = 0;
      const respond = (read: number) => {
        const usage = { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: read };
        const message = { id: `msg_${++n}`, model: OPUS, content: [], usage };
        const stream = (event: object) =>
          mapper.handle({ type: "stream_event", event, parent_tool_use_id: null });
        stream({ type: "message_start", message });
        stream({ type: "message_delta", usage: { output_tokens: 10 } });
        stream({ type: "message_stop" });
      };
      respond(20 * M); // $4.00 of cache reads
      await pass();
      expect(item(id).stage).toBe("building");
      expect(env.repo.get(builder).status).toBe("running");
      respond(6 * M); // $5.20
      await pass();
      expect(item(id)).toMatchObject({
        stage: "failed",
        failureKind: "stuck",
        reason: "Spend cap reached: $5.20 of $5.00 for this item",
      });
      expect(env.stopped).toContain(builder);
    } finally {
      await env.close();
    }
  });
});
