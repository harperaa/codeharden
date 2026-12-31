import type {
  Item,
  ItemOf,
  ItemRecord,
  SessionSnapshot,
  SessionSubagent,
  SessionUsage,
  SubagentCost,
  Turn,
} from "@codeden/contracts";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubagentCard } from "@/components/thread/cards/subagent-card";
import { mockUsageApi } from "@/components/usage/mock-data";
import { ChildThreadPanel } from "@/components/workbench/child-thread-panel";
import { SubagentsSection } from "@/components/workbench/subagents-section";
import { subagentsSummary } from "@/components/workbench/subagents-summary";
import { createMockClient } from "@/lib/api/mock";
import { MockWorld } from "@/lib/api/mock/world";
import { mergeSubagents, subagentLoaded, subagentState } from "@/lib/transcript/subagents";
import { useLayoutStore } from "@/stores/layout";
import { useTranscriptsStore } from "@/stores/transcripts";
import { renderWithClient } from "./utils";

/** Session details' Subagents section (§7.3): the whole list, and opening a run from it. */

const S = "s1";
const ROOT = "t-root";
const at = (min: number) => new Date(Date.UTC(2026, 11, 30, 10, min)).toISOString();

type Sub = ItemOf<"subagent">;
const sub = (id: string, status: Sub["status"], extra: Partial<Sub> = {}): Sub => ({
  id,
  kind: "subagent",
  status,
  childThreadId: `t-${id}`,
  description: `Task ${id}`,
  ...extra,
});
const listed = (item: Sub, min: number, extra: Partial<SessionSubagent> = {}): SessionSubagent => ({
  item,
  threadId: ROOT,
  turnId: "u1",
  startedAt: at(min),
  interrupted: false,
  ...extra,
});
const tokens = {
  inputTokens: 1_000,
  outputTokens: 10,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};
const cost = (itemId: string, costUsd: number, costSource: SubagentCost["costSource"]) => ({
  itemId,
  costUsd,
  costSource,
  models: [{ ...tokens, reasoningTokens: 0, model: "m", costUsd, costSource }],
});

const turn = (id: string, threadId: string, min: number, status: Turn["status"]): Turn => ({
  id,
  threadId,
  sessionId: S,
  status,
  startedAt: at(min),
  completedAt: status === "running" ? null : at(min + 1),
  error: null,
});
let position = 0;
const record = (item: Item, threadId: string, turnId: string, min: number): ItemRecord => ({
  sessionId: S,
  threadId,
  turnId,
  position: position++,
  item,
  createdAt: at(min),
  updatedAt: at(min),
});
const thread = (id: string, parentItemId: string | null) => ({
  id,
  sessionId: S,
  parentThreadId: parentItemId ? ROOT : null,
  parentItemId,
  title: parentItemId ? `Thread of ${parentItemId}` : null,
  agentType: null,
  createdAt: at(0),
});
const say = (id: string, text: string): Item => ({
  id,
  kind: "assistant_message",
  status: "completed",
  text,
});

const base = new MockWorld().sessionSnapshot("s-checkout");
const snapshot = (over: Partial<SessionSnapshot>): SessionSnapshot => ({
  seq: 10,
  session: { ...base.session, id: S, rootThreadId: ROOT },
  threads: [],
  turns: [],
  items: [],
  earlierTurns: 0,
  ...over,
});

/** The latest page: turn u2 with a running subagent; turn u1 before it isn't loaded. */
const latest = () =>
  snapshot({
    threads: [thread(ROOT, null), thread("t-live", "live")],
    turns: [turn("u2", ROOT, 20, "running"), turn("u-live", "t-live", 21, "running")],
    items: [
      record(sub("live", "in_progress"), ROOT, "u2", 21),
      record(say("live-1", "Reading the cart. Then more."), "t-live", "u-live", 22),
    ],
    earlierTurns: 1,
  });

const rows = () => screen.getAllByTestId("subagent-row");
const list = (subagents: SessionSubagent[]) =>
  vi.spyOn(mockUsageApi, "subagents").mockResolvedValue({ sessionId: S, subagents });
const usage = (subagents: SubagentCost[], billing: SessionUsage["billing"] = "api") =>
  vi.spyOn(mockUsageApi, "session").mockImplementation(async (sessionId) => ({
    sessionId,
    totals: {} as SessionUsage["totals"],
    billing,
    turns: [],
    subagents,
  }));

// jsdom has no element scrolling, which the transcript uses to follow its end.
if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};

beforeEach(() => {
  position = 0;
  useTranscriptsStore.setState({ byId: {}, current: {} });
  useLayoutStore.setState({ childThread: null });
});
afterEach(() => vi.restoreAllMocks());

describe("the list", () => {
  it("puts running runs first, then the rest, newest first, with live items over the server's", () => {
    const runs = mergeSubagents(
      [
        listed(sub("a", "completed"), 1),
        listed(sub("b", "in_progress"), 2),
        listed(sub("c", "in_progress"), 3),
        listed(sub("d", "failed"), 4),
      ],
      [
        { item: sub("c", "completed"), threadId: ROOT, turnId: "u1", createdAt: at(3) },
        { item: sub("new", "in_progress"), threadId: ROOT, turnId: "u2", createdAt: at(9) },
      ],
      new Set(),
    );
    expect(runs.map((r) => [r.item.id, r.state])).toEqual([
      ["new", "running"],
      ["b", "running"],
      ["d", "failed"],
      ["c", "finished"],
      ["a", "finished"],
    ]);
  });

  it("reads cancelled, declined and cut-off runs as stopped", () => {
    expect(subagentState("cancelled", false)).toBe("stopped");
    expect(subagentState("declined", false)).toBe("stopped");
    expect(subagentState("in_progress", true)).toBe("stopped");
    expect(subagentState("completed", true)).toBe("finished");
  });
});

describe("the heading", () => {
  const runs = mergeSubagents(
    [
      listed(sub("r", "in_progress"), 1),
      listed(sub("a", "completed"), 2),
      listed(sub("b", "completed"), 3),
      listed(sub("f", "failed"), 4),
      listed(sub("x", "cancelled"), 5),
    ],
    [],
    new Set(),
  );

  it("counts each state and marks the sum when any part is estimated", () => {
    const s = subagentsSummary(
      runs,
      [cost("a", 1.5, "reported"), cost("b", 0.34, "estimated"), cost("f", 0, "unpriced")],
      "api",
    );
    expect(s.text).toBe("1 running · 2 finished · 1 failed · 1 stopped · ≈ $1.84");
    expect(s.note).toBe(
      "Cost, already part of the session's total · no cost for 2 ended subagents",
    );
  });

  it("has no mark when every cost was reported, and leaves out counts at zero", () => {
    const one = runs.filter((r) => r.item.id === "a");
    const s = subagentsSummary(one, [cost("a", 1.5, "reported")], "subscription");
    expect(s).toEqual({
      text: "1 finished · $1.50",
      note: "API-equivalent cost, already part of the session's total",
    });
  });

  it("shows no sum when no run has a cost", () => {
    expect(subagentsSummary(runs, [cost("f", 0, "unpriced")], "api")).toEqual({
      text: "1 running · 2 finished · 1 failed · 1 stopped",
      note: null,
    });
    expect(subagentsSummary(runs, undefined, "unknown").note).toBeNull();
  });
});

describe("SubagentsSection", () => {
  it("lists older runs beside live ones, with activity and figures", async () => {
    useTranscriptsStore.getState().load(latest());
    const old = sub("old", "completed", {
      agentType: "Explore",
      stats: { totalTokens: 48_213, durationMs: 72_000, usage: [{ model: "m", ...tokens }] },
    });
    list([listed(old, 1), listed(sub("live", "in_progress"), 21, { turnId: "u2" })]);
    usage([cost("old", 0.42, "estimated")]);
    renderWithClient(<SubagentsSection sessionId={S} />);
    await screen.findByText("1 running · 1 finished · ≈ $0.42");
    expect(rows().map((r) => r.getAttribute("data-state"))).toEqual(["running", "finished"]);
    expect(rows()[0]?.textContent).toContain("Reading the cart.");
    expect(rows()[1]?.textContent).toContain("Explore");
    expect(rows()[1]?.textContent).toContain("≈ $0.42 · 48.2k tokens · 1m 12s");
  });

  it("shows a run's figures and tooltip as its card does", async () => {
    const item = sub("old", "completed", {
      stats: {
        totalTokens: 48_213,
        toolUses: 2,
        durationMs: 72_000,
        usage: [{ model: "m", ...tokens }],
      },
    });
    list([listed(item, 1)]);
    usage([cost("old", 0.42, "estimated")]);
    renderWithClient(
      <>
        <SubagentCard item={item} sessionId={S} />
        <SubagentsSection sessionId={S} />
      </>,
    );
    await screen.findByText("1 finished · ≈ $0.42");
    const card = screen.getByTestId("subagent-figures");
    const row = rows()[0]?.querySelector("[title]");
    expect(row?.textContent).toBe(card.textContent);
    expect(row?.getAttribute("title")).toBe(card.getAttribute("title"));
    expect(card.textContent).toContain("2 tool calls");
  });

  it("adds a run the moment it starts, and stops counting it as running when it is cut off", async () => {
    useTranscriptsStore.getState().load(latest());
    list([]);
    usage([]);
    renderWithClient(<SubagentsSection sessionId={S} />);
    await screen.findByText("1 running");
    const { apply } = useTranscriptsStore.getState();
    act(() =>
      apply(
        S,
        { type: "item.started", threadId: ROOT, turnId: "u2", item: sub("new", "in_progress") },
        11,
        at(30),
      ),
    );
    expect(screen.getByTestId("subagents-summary").textContent).toBe("2 running");
    expect(rows()[0]?.textContent).toContain("Task new");
    act(() =>
      apply(
        S,
        {
          type: "turn.interrupted",
          threadId: "t-live",
          turnId: "u-live",
          reason: "runner_restart",
        },
        12,
        at(31),
      ),
    );
    expect(screen.getByTestId("subagents-summary").textContent).toBe("1 running · 1 stopped");
  });

  it("shows nothing for a session without subagents", async () => {
    const asked = list([]);
    renderWithClient(<SubagentsSection sessionId={S} />);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("session-subagents")).toBeNull();
  });

  it("says when the list can't be read, and still lists the live runs", async () => {
    useTranscriptsStore.getState().load(latest());
    vi.spyOn(mockUsageApi, "subagents").mockRejectedValue(new Error("no answer"));
    renderWithClient(<SubagentsSection sessionId={S} />);
    await screen.findByText(/older subagents may be missing: no answer/);
    expect(rows()).toHaveLength(1);
  });

  it("opens a run's thread with its item, so the panel can load it", async () => {
    list([listed(sub("old", "completed"), 1)]);
    renderWithClient(<SubagentsSection sessionId={S} />);
    fireEvent.click(await screen.findByTestId("subagent-row"));
    expect(useLayoutStore.getState().childThread).toEqual({
      sessionId: S,
      threadId: "t-old",
      itemId: "old",
    });
    expect(useLayoutStore.getState().rightTab).toBe("thread");
  });
});

describe("opening a run whose turn isn't loaded", () => {
  /** The page reaching back to turn u1, which started `old`. */
  const reaching = () => {
    const page = latest();
    return {
      ...page,
      threads: [...page.threads, thread("t-old", "old")],
      turns: [
        turn("u1", ROOT, 0, "completed"),
        turn("u-old", "t-old", 1, "completed"),
        ...page.turns,
      ],
      items: [
        { ...record(sub("old", "completed"), ROOT, "u1", 1), position: -1 },
        { ...record(say("old-1", "The first part."), "t-old", "u-old", 1), position: 0 },
        { ...record(say("old-2", "The last part."), "t-old", "u-old", 2), position: 1 },
        ...page.items,
      ],
      earlierTurns: 0,
    };
  };
  const panel = <ChildThreadPanel sessionId={S} threadId="t-old" itemId="old" />;

  it("loads the thread, reaching back to the run's item", async () => {
    useTranscriptsStore.getState().load(latest());
    const client = createMockClient();
    const get = vi.spyOn(client, "getSessionSnapshot").mockResolvedValue(reaching());
    renderWithClient(panel, client);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    await screen.findByText("Thread of old");
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(S, { turns: 20, item: "old" });
  });

  it("counts a thread with only its live part loaded as not loaded", async () => {
    // A late update of the old run's thread reached the transcript; its beginning didn't.
    const part = latest();
    useTranscriptsStore.getState().load({
      ...part,
      threads: [...part.threads, thread("t-old", "old")],
      items: [
        ...part.items,
        { ...record(say("old-2", "The last part."), "t-old", "u-old", 2), position: 1 },
      ],
    });
    const before = useTranscriptsStore.getState().byId[S];
    expect(before && subagentLoaded(before, "old")).toBe(false);
    expect(before && subagentLoaded(before, "live")).toBe(true);

    const client = createMockClient();
    vi.spyOn(client, "getSessionSnapshot").mockResolvedValue(reaching());
    renderWithClient(panel, client);
    await screen.findByText("Thread of old");
    const after = useTranscriptsStore.getState().byId[S];
    expect(after?.threads["t-old"]?.itemIds).toEqual(["old-1", "old-2"]);
  });

  it("says when it can't be loaded, and tries again", async () => {
    useTranscriptsStore.getState().load(latest());
    const client = createMockClient();
    const get = vi.spyOn(client, "getSessionSnapshot").mockRejectedValueOnce(new Error("offline"));
    renderWithClient(panel, client);
    expect((await screen.findByRole("alert")).textContent).toContain("offline");
    get.mockResolvedValue(reaching());
    fireEvent.click(screen.getByText("Try again"));
    await screen.findByText("Thread of old");
  });

  it("loads it for a search hit inside the thread too", async () => {
    useTranscriptsStore.getState().load(latest());
    const client = createMockClient();
    const get = vi.spyOn(client, "getSessionSnapshot").mockResolvedValue(reaching());
    renderWithClient(
      <ChildThreadPanel sessionId={S} threadId="t-old" focusItemId="old-1" />,
      client,
    );
    expect(screen.getByRole("status").textContent).toContain("Loading");
    await screen.findByText("Thread of old");
    expect(get).toHaveBeenCalledWith(S, { turns: 20, item: "old-1" });
  });

  it("asks for nothing when the turn is loaded", async () => {
    useTranscriptsStore.getState().load(latest());
    const client = createMockClient();
    const get = vi.spyOn(client, "getSessionSnapshot");
    renderWithClient(<ChildThreadPanel sessionId={S} threadId="t-live" itemId="live" />, client);
    await screen.findByText("Thread of live");
    expect(get).not.toHaveBeenCalled();
  });
});
