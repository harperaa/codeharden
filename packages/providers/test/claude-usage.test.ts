import { tmpdir } from "node:os";
import { AgentEvent, type Usage } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import { AsyncQueue } from "../src/async-queue";
import { ClaudeEventMapper } from "../src/claude/mapper";
import { ClaudeSession } from "../src/claude/session";
import { turnDelta, usageFromResult } from "../src/claude/usage";
import { ClaudeCli, HAIKU, OPUS, type Tokens } from "./support/claude-cli";

/**
 * What a Claude turn is counted as while it runs and once it ended (§12.6). The rule everything
 * else depends on: the latest report of every turn, added up, is what Claude Code really used,
 * and nothing twice.
 */
function setup(resumed = false) {
  const events: AgentEvent[] = [];
  let n = 0;
  const mapper = new ClaudeEventMapper({
    sessionId: "s1",
    cwd: "/work/repo",
    emit: (e) => events.push(AgentEvent.parse(e)),
    newId: () => `id${++n}`,
  });
  mapper.usage.queryStarted(resumed);
  mapper.start();
  const feed = (...messages: unknown[]) => {
    for (const m of messages.flat()) mapper.handle(m);
  };
  const reports = () =>
    events.flatMap((e) =>
      e.type === "usage.updated" && e.turnId && e.usage.inputTokens !== undefined ? [e] : [],
    );
  /** The latest report of each turn: what the server keeps. */
  const turns = () => new Map(reports().map((e) => [e.turnId as string, e.usage]));
  const counted = () => [...turns().values()].reduce((sum, u) => sum + tokensOf(u), 0);
  return { mapper, events, feed, reports, turns, counted };
}

const tokensOf = (u: Usage) =>
  (u.inputTokens ?? 0) +
  (u.outputTokens ?? 0) +
  (u.cachedInputTokens ?? 0) +
  (u.cacheWriteTokens ?? 0);

const STEP: Tokens = { input: 3, output: 900, read: 180_000, write: 4_000 };

describe("a Claude turn's usage while it runs", () => {
  it("counts every finished response, a subagent's included, one report each", () => {
    const { mapper, feed, reports, turns, counted } = setup();
    const cli = new ClaudeCli();
    const turn = mapper.beginTurn();
    for (let i = 0; i < 300; i++)
      feed(cli.response({ ...STEP, write1h: 4_000 }), cli.toolResult(`t${i}`, null));
    // About 55 million tokens with no `result` yet: the figures the spend limits go by.
    expect(reports()).toHaveLength(300);
    expect(counted()).toBe(cli.tokens);
    expect(turns().get(turn)).toEqual({
      inputTokens: 900,
      outputTokens: 270_000,
      cachedInputTokens: 54_000_000,
      cacheWriteTokens: 1_200_000,
      contextTokens: 184_003,
      // Claude Code reports no cost before the turn ends, so the tokens come by model.
      uncosted: [
        {
          model: OPUS,
          inputTokens: 900,
          outputTokens: 270_000,
          cacheReadTokens: 54_000_000,
          cacheWriteTokens: 1_200_000,
          cacheWrite1hTokens: 1_200_000,
          // Every prompt was over 100,000 tokens, which some models charge more for.
          largePrompts: {
            inputTokens: 900,
            outputTokens: 270_000,
            cacheReadTokens: 54_000_000,
            cacheWriteTokens: 1_200_000,
            cacheWrite1hTokens: 1_200_000,
          },
        },
      ],
    });

    feed(cli.startSubagent("a1", { input: 1, output: 40 }));
    const before = reports().length;
    for (let i = 0; i < 5; i++) feed(cli.subResponse("a1", { input: 2, output: 1, read: 10_000 }));
    expect(reports()).toHaveLength(before + 5);
    expect(counted()).toBe(cli.tokens);
    expect(
      turns()
        .get(turn)
        ?.uncosted?.map((m) => m.model),
    ).toEqual([OPUS, HAIKU]);
  });

  it("tells large prompts apart by each response's own size, not by the turn's total", () => {
    const { mapper, feed, turns } = setup();
    const cli = new ClaudeCli();
    const turn = mapper.beginTurn();
    const small = { input: 1_000, output: 5, read: 90_000, write: 9_000 };
    for (let i = 0; i < 3; i++) feed(cli.response(small, { model: HAIKU }));
    expect(turns().get(turn)?.uncosted?.[0]).not.toHaveProperty("largePrompts");
    feed(cli.result({ queued_turn_count: 1 }));
    for (const read of [90_001, 90_000, 150_000])
      feed(cli.response({ ...small, read }, { model: HAIKU }));
    expect(turns().get(turn)?.uncosted).toEqual([
      {
        model: HAIKU,
        inputTokens: 3_000,
        outputTokens: 15,
        cacheReadTokens: 330_001,
        cacheWriteTokens: 27_000,
        largePrompts: {
          inputTokens: 2_000,
          outputTokens: 10,
          cacheReadTokens: 240_001,
          cacheWriteTokens: 18_000,
        },
      },
    ]);
  });

  it("gives way to the result's figures, which are exactly the growth of its totals", () => {
    const { mapper, feed, turns, counted } = setup();
    const cli = new ClaudeCli();
    let before: Usage | undefined;
    for (let i = 0; i < 3; i++) {
      const turn = mapper.beginTurn();
      feed(cli.response(STEP), cli.startSubagent("a1"));
      feed(
        cli.subResponse("a1", { input: 9, output: 700, read: 5_000 }),
        cli.toolResult("a1", null),
      );
      cli.spend({ input: 5, output: 1_500, read: 150_000 }); // a compaction's own call
      feed(cli.response({ ...STEP, thinking: 300 }));
      const result = cli.result();
      feed(result);
      const total = usageFromResult(result, 184_003);
      expect(turns().get(turn)).toEqual(turnDelta(total, before));
      expect(turns().get(turn)).not.toHaveProperty("uncosted");
      expect(counted()).toBe(cli.tokens);
      before = total;
    }
  });

  it("counts a response once however many frames, deltas and repeats of it come", () => {
    const { mapper, feed, turns, counted } = setup();
    const cli = new ClaudeCli();
    const turn = mapper.beginTurn();
    const messages = cli.response(STEP, { id: "msg_a", blocks: 5 });
    feed(messages, messages.slice(1, 4), cli.toolResult("t", null));
    expect(counted()).toBe(cli.tokens);
    feed(cli.result());
    // The same response again after its result: already in the totals.
    feed(messages.slice(1, 4), cli.toolResult("t", null));
    expect(counted()).toBe(cli.tokens);
    const next = mapper.beginTurn();
    feed(messages, cli.response({ input: 7, output: 8 }));
    expect(tokensOf(turns().get(next) as Usage)).toBe(15);
    expect(tokensOf(turns().get(turn) as Usage)).toBe(cli.tokens - 15);
  });

  it("keeps the context size moving with the main thread only", () => {
    const { mapper, feed, reports } = setup();
    const cli = new ClaudeCli();
    mapper.beginTurn();
    feed(
      cli.response({ input: 10, output: 5, read: 1_000 }),
      cli.startSubagent("a1", { input: 20, output: 1, read: 1_000 }),
    );
    feed(cli.subResponse("a1", { input: 5, read: 90_000 }));
    feed({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "auto", pre_tokens: 1_020, post_tokens: 300 },
    });
    feed(cli.subResponse("a1", { input: 5, read: 90_000 }));
    feed(cli.response({ input: 400, output: 5 }), cli.result());
    expect(reports().map((e) => e.usage.contextTokens)).toEqual([1_010, 1_020, 300, 400, 400]);
  });
});

describe("a Claude turn that ends without its result", () => {
  it("keeps what was counted when it is stopped, fails or the session closes", () => {
    for (const end of ["interrupted", "failed", "closed"] as const) {
      const { mapper, events, feed, turns, counted } = setup();
      const cli = new ClaudeCli();
      const turn = mapper.beginTurn();
      feed(cli.response(STEP), cli.cutOff({ input: 6, output: 1, read: 184_000 }));
      if (end === "closed") mapper.closeAll();
      else if (end === "failed") mapper.endTurn({ type: "failed", error: { message: "exited" } });
      else mapper.endTurn({ type: "interrupted", reason: "user" });
      expect(counted()).toBe(cli.tokens);
      expect(turns().get(turn)?.uncosted).toHaveLength(1);
      // Reported before the turn's end, as every turn's figures are.
      expect(events.at(-1)?.type).toMatch(/^turn\./);
      expect(events.at(-2)?.type).toBe("usage.updated");
    }
  });

  it("isn't charged again by the next turn's result, nor is its cost", () => {
    const { mapper, feed, turns, counted } = setup();
    const cli = new ClaudeCli();
    mapper.beginTurn();
    feed(cli.response(STEP), cli.result());
    const stopped = mapper.beginTurn();
    feed(cli.response(STEP));
    mapper.endTurn({ type: "interrupted", reason: "user" });
    const kept = turns().get(stopped);

    const next = mapper.beginTurn();
    feed(cli.response({ input: 11, output: 22 }), cli.result());
    expect(turns().get(stopped)).toEqual(kept);
    expect(turns().get(next)).toMatchObject({
      inputTokens: 11,
      outputTokens: 22,
      cachedInputTokens: 0,
    });
    // The total's cost holds the stopped turn's too: no figure rather than a wrong one.
    expect(turns().get(next)).not.toHaveProperty("costUsd");
    expect(counted()).toBe(cli.tokens);

    const after = mapper.beginTurn();
    const cost = cli.cost;
    feed(cli.response(STEP), cli.result());
    expect(turns().get(after)?.costUsd).toBeCloseTo(cli.cost - cost, 8);
    expect(counted()).toBe(cli.tokens);
  });

  it("takes the exact figures of a result that comes after the stop's deadline", () => {
    const { mapper, feed, turns, counted } = setup();
    const cli = new ClaudeCli();
    const turn = mapper.beginTurn();
    feed(cli.response(STEP));
    mapper.requestInterrupt();
    mapper.endTurn({ type: "interrupted", reason: "user" });
    cli.spend({ output: 250 });
    feed(cli.result({ subtype: "error_during_execution", is_error: true }));
    expect(turns().get(turn)).toMatchObject({
      outputTokens: 1_150,
      costUsd: expect.closeTo(cli.cost, 8),
    });
    mapper.beginTurn();
    feed(cli.response(STEP), cli.result());
    expect(counted()).toBe(cli.tokens);
  });

  it("keeps what was counted when a crash ends the turn with zeroed totals", () => {
    const { mapper, feed, counted } = setup();
    const cli = new ClaudeCli();
    mapper.beginTurn();
    feed(cli.response(STEP));
    feed(
      cli.result({
        subtype: "error_during_execution",
        is_error: true,
        total_cost_usd: 0,
        modelUsage: {},
      }),
    );
    expect(mapper.turnId).toBeUndefined();
    expect(counted()).toBe(cli.tokens);
  });
});

describe("Claude usage across turns and processes", () => {
  it("keeps counting between a steered message's result and the turn's last one", () => {
    const { mapper, feed, turns, counted } = setup();
    const cli = new ClaudeCli();
    const turn = mapper.beginTurn();
    feed(cli.response(STEP));
    const cost = cli.cost;
    feed(cli.result({ queued_turn_count: 1 }), cli.response({ input: 1, output: 2, read: 3 }));
    expect(mapper.turnId).toBe(turn);
    expect(counted()).toBe(cli.tokens);
    // The cost reported so far, and the tokens it doesn't cover yet.
    expect(turns().get(turn)?.costUsd).toBeCloseTo(cost, 8);
    expect(turns().get(turn)?.uncosted).toMatchObject([
      { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3 },
    ]);
    feed(cli.result({ queued_turn_count: 0 }));
    expect(turns().size).toBe(1);
    expect(counted()).toBe(cli.tokens);
    expect(turns().get(turn)?.costUsd).toBeCloseTo(cli.cost, 8);
    expect(turns().get(turn)).not.toHaveProperty("uncosted");
  });

  it("moves what a background subagent used after its turn into the turn that reports it", () => {
    const { mapper, feed, turns, counted } = setup();
    const cli = new ClaudeCli();
    const first = mapper.beginTurn();
    feed(cli.startSubagent("a1"), cli.background("a1"));
    feed(cli.subResponse("a1", { input: 5, output: 1, read: 500 }), cli.result());
    const settled = turns().get(first);
    // The turn is over and the subagent works on: its responses still count somewhere.
    feed(cli.subResponse("a1", { input: 5, output: 1, read: 700 }));
    expect(counted()).toBe(cli.tokens);
    expect(tokensOf(turns().get(first) as Usage)).toBe(cli.tokens);

    const second = mapper.beginTurn();
    expect(turns().get(first)).toEqual(settled);
    expect(counted()).toBe(cli.tokens);
    feed(cli.subResponse("a1", { input: 5, output: 1, read: 900 }), cli.taskDone("a1"));
    feed(cli.response({ input: 2, output: 3 }), cli.result());
    expect(turns().get(first)).toEqual(settled);
    expect(tokensOf(turns().get(second) as Usage)).toBe(cli.tokens - tokensOf(settled as Usage));
  });

  it("takes a subagent's final output counts from its transcript", () => {
    const { mapper, feed, reports, counted } = setup();
    const cli = new ClaudeCli();
    mapper.beginTurn();
    feed(cli.startSubagent("a1"));
    const t = { input: 4, output: 2_000, read: 30_000 };
    feed(cli.subResponse("a1", t, { id: "sub_1" }));
    expect(counted()).toBe(cli.tokens - 1_999);
    // Read while it works: its next response reports the correction, no event of its own.
    const before = reports().length;
    mapper.correctSubagentUsage("a1", cli.transcript([{ id: "sub_1", t }]));
    expect(reports()).toHaveLength(before);
    feed(cli.subResponse("a1", t, { id: "sub_2" }));
    expect(counted()).toBe(cli.tokens - 1_999);
    // Read again once it has finished, with a response of an earlier run in it.
    feed(cli.toolResult("a1", null));
    const all = ["sub_1", "sub_2", "sub_old"].map((id) => ({ id, t }));
    mapper.correctSubagentUsage("a1", cli.transcript(all));
    expect(counted()).toBe(cli.tokens);
    feed(cli.result());
    mapper.correctSubagentUsage("a1", cli.transcript(all));
    expect(counted()).toBe(cli.tokens);
  });

  it("leaves earlier turns out of a resumed conversation's first turn", () => {
    const history = { [OPUS]: { input: 100, output: 5_000, read: 9_000_000 } };
    const own = { input: 3, output: 40, read: 20_000 };

    // Claude Code said where its totals start: exact figures, cost included.
    const known = setup(true);
    let cli = new ClaudeCli(history);
    const start = usageFromResult(cli.result(), undefined);
    known.mapper.usage.noteTotals(
      { ...start, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0 },
      false,
    );
    expect(known.mapper.usage.needsTotals).toBe(true); // Asked before the conversation loaded.
    const turn = known.mapper.beginTurn();
    known.mapper.usage.noteTotals(start, true);
    const cost = cli.cost;
    known.feed(cli.response(own));
    cli.spend({ output: 10 });
    known.feed(cli.result());
    expect(known.counted()).toBe(20_053);
    expect(known.turns().get(turn)?.costUsd).toBeCloseTo(cli.cost - cost, 8);

    // It never said, or only after a response: the turn is its responses, at an estimated cost.
    const unknown = setup(true);
    cli = new ClaudeCli(history);
    unknown.mapper.beginTurn();
    unknown.feed(cli.response(own));
    unknown.mapper.usage.noteTotals(usageFromResult(cli.result(), undefined), true);
    unknown.feed(cli.result());
    expect(unknown.counted()).toBe(20_043);
    expect([...unknown.turns().values()][0]).not.toHaveProperty("costUsd");
    // From then on its totals are known.
    const next = unknown.mapper.beginTurn();
    unknown.feed(cli.response(own), cli.result());
    expect(unknown.turns().get(next)).toMatchObject({
      outputTokens: 40,
      costUsd: expect.any(Number),
    });
    expect(unknown.counted()).toBe(2 * 20_043);
  });

  it("loses and repeats nothing when the conversation is cleared in the middle of a turn", () => {
    const cleared = { type: "conversation_reset", new_conversation_id: "c2" };
    const small = { input: 3, output: 4 };
    // What Claude Code answers when asked where its totals stand after the reset.
    for (const answer of ["started over", "went on", "none"] as const) {
      const { mapper, feed, turns, counted } = setup();
      const cli = new ClaudeCli();
      const turn = mapper.beginTurn();
      feed(cli.response(STEP), cli.result({ queued_turn_count: 1 }), cli.response(STEP));
      const before = cli.tokens;
      feed(cleared);
      if (answer === "started over") cli.totals = {};
      if (answer !== "none")
        mapper.usage.noteTotals(usageFromResult(cli.result(), undefined), true);
      const start = answer === "started over" ? 0 : before;
      feed(cli.response(small));
      expect(counted()).toBe(before + 7);
      feed(cli.result());
      expect(counted()).toBe(before + cli.tokens - start);
      // The next turn is charged its own part alone.
      mapper.beginTurn();
      feed(cli.response(small), cli.result());
      expect(counted()).toBe(before + 14);
      expect(tokensOf(turns().get(turn) as Usage)).toBe(before + 7);
    }
  });

  it("counts on after /clear starts the totals over", () => {
    const { mapper, feed, counted } = setup();
    let cli = new ClaudeCli();
    mapper.beginTurn();
    feed(cli.response(STEP), cli.result());
    const before = cli.tokens;
    mapper.beginTurn();
    cli = new ClaudeCli();
    feed({ type: "conversation_reset", new_conversation_id: "c2" }, cli.result());
    mapper.beginTurn();
    feed(cli.response({ input: 3, output: 4 }), cli.result());
    expect(counted()).toBe(before + 7);
  });

  it("never counts more than was used, and ends up at exactly that, whatever happens", () => {
    for (let seed = 1; seed <= 200; seed++) randomSession(seed);
  });
});

describe("a Claude session's usage", () => {
  const PLAN_USAGE = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET";

  it("asks a resumed process for its totals, and keeps a closed session's turn", async () => {
    const cli = new ClaudeCli({ [OPUS]: { output: 5_000, read: 9_000_000 } });
    const messages = new AsyncQueue<unknown>();
    /** The totals the process has loaded: none until the first turn begins. */
    let loaded = false;
    const session = new ClaudeSession(
      {
        sessionId: "s1",
        role: "agent",
        cwd: tmpdir(),
        autonomy: "auto",
        mcpServers: [],
        additionalDirectories: [],
        planMode: false,
        resumeToken: "claude-1",
      },
      {
        executable: { kind: "native", path: "/bin/claude" } as never,
        query: (() => ({
          [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
          supportedModels: async () => [],
          supportedCommands: async () => [],
          mcpServerStatus: async () => [],
          [PLAN_USAGE]: async () => ({
            session: {
              total_cost_usd: loaded ? cli.cost : 0,
              model_usage: loaded ? cli.modelUsage() : {},
            },
            rate_limits_available: false,
            rate_limits: null,
          }),
          close: () => messages.close(),
        })) as never,
      },
    );
    const events: AgentEvent[] = [];
    const done = (async () => {
      for await (const e of session.events) events.push(e);
    })();
    const usageOf = (turnId: string) =>
      events.flatMap((e) => (e.type === "usage.updated" && e.turnId === turnId ? [e.usage] : []));
    const turnIds = () => events.flatMap((e) => (e.type === "turn.started" ? [e.turnId] : []));

    await session.send({ text: "go", attachments: [] });
    loaded = true;
    messages.push({ type: "system", subtype: "init", session_id: "claude-1", model: OPUS });
    await vi.waitFor(() => expect(events.some((e) => e.type === "session.updated")).toBe(true));
    await new Promise((r) => setImmediate(r));
    const cost = cli.cost;
    for (const m of [...cli.response(STEP), cli.result()]) messages.push(m);
    await vi.waitFor(() => expect(events.some((e) => e.type === "turn.completed")).toBe(true));
    const first = usageOf(turnIds()[0] as string).at(-1) as Usage;
    expect(tokensOf(first)).toBe(184_903);
    expect(first.costUsd).toBeCloseTo(cli.cost - cost, 8);

    // The factory stops a session by closing it, without waiting for a result.
    await session.send({ text: "again", attachments: [] });
    for (const m of cli.response(STEP)) messages.push(m);
    await vi.waitFor(() => expect(usageOf(turnIds()[1] as string)).toHaveLength(1));
    await session.close();
    await done;
    expect(tokensOf(usageOf(turnIds()[1] as string).at(-1) as Usage)).toBe(184_903);
    expect(events.at(-1)?.type).toBe("turn.interrupted");
  });
});

/** Small deterministic generator, so a failing seed can be run again. */
function random(seed: number): (below: number) => number {
  let s = seed;
  return (below) => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0;
    return (s >>> 8) % below;
  };
}

/**
 * A session of turns that finish, are stopped, crash or are cut short by a new process, with
 * steered messages, foreground and background subagents, hidden calls and repeated frames. At
 * every report the turns add up to at most what was used, and to exactly that whenever a turn
 * of a process ends with its result.
 */
function randomSession(seed: number): void {
  const pick = random(seed);
  const { mapper, feed, reports, counted } = setup();
  let cli = new ClaudeCli();
  /** Used by processes that are gone, and the part of it they never got to report. */
  let earlier = 0;
  let lost = 0;
  /** What the running process's totals started at. */
  let start = 0;
  let tools = 0;
  let responses = 0;
  let background: string[] = [];
  const tokens = (): Tokens => ({
    input: pick(50),
    output: 1 + pick(3_000),
    read: pick(200_000),
    write: pick(9_000),
  });
  const used = () => earlier + cli.tokens - start;
  const check = (exact: boolean) => {
    const total = counted();
    expect(total, `seed ${seed}`).toBeLessThanOrEqual(used());
    if (exact) expect(total, `seed ${seed}`).toBe(used() - lost);
  };
  for (let t = 0; t < 12; t++) {
    mapper.beginTurn();
    for (let step = 0; step < 1 + pick(8); step++) {
      const what = pick(7);
      if (what <= 2) {
        const messages = cli.response(tokens(), { blocks: 1 + pick(3) });
        responses++;
        feed(messages, pick(4) === 0 ? messages.slice(1, 2) : [], cli.toolResult("t", null));
      } else if (what === 3) {
        const id = `sub${++tools}`;
        feed(cli.startSubagent(id, tokens()));
        responses++;
        if (pick(2) === 0) {
          feed(cli.background(id));
          background.push(id);
        } else {
          for (let i = 0; i < pick(4); i++) {
            feed(cli.subResponse(id, tokens()));
            responses++;
          }
          feed(cli.toolResult(id, null));
        }
      } else if (what === 4 && background.length > 0) {
        feed(cli.subResponse(background[0] as string, tokens()));
        responses++;
      } else if (what === 5) {
        cli.spend(tokens());
      } else if (what === 6) {
        feed(cli.result({ queued_turn_count: 1 }));
        check(true);
      }
      check(false);
    }
    const end = pick(6);
    if (end === 0) {
      mapper.endTurn({ type: "interrupted", reason: "user" });
      check(false);
    } else if (end === 1) {
      // The process dies, and the next one goes on from the totals it had saved.
      mapper.endTurn({ type: "failed", error: { message: "exited" } });
      background = [];
      earlier = used();
      lost = earlier - counted();
      const saved = pick(2) === 0 ? cli.totals : {};
      cli = new ClaudeCli(saved);
      start = cli.tokens;
      mapper.usage.queryStarted(true);
      mapper.usage.noteTotals(usageFromResult(cli.result(), undefined), true);
    } else {
      feed(cli.result());
      check(true);
    }
    // Background subagents work on between turns.
    if (background.length > 0 && pick(2) === 0) {
      feed(cli.subResponse(background[0] as string, tokens()));
      responses++;
      check(false);
      if (pick(3) === 0) feed(cli.taskDone(background.shift() as string));
    }
  }
  // Reports: at most one per response, one more per `result`, and two where a turn begins with
  // background work to move. Never one per streamed event.
  expect(reports().length, `seed ${seed}`).toBeLessThanOrEqual(responses + 12 * 11);
}
