import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineRowView } from "@/components/thread/timeline-row";
import type { TurnState } from "@/lib/transcript/reducer";
import type { TimelineRow } from "@/lib/transcript/timeline";
import { renderWithClient } from "./utils";

/**
 * The timestamps in a conversation: under the user's message, at the left end of a finished
 * turn's line, beside a running turn's "Working"; the "ago" part moves with the page's one clock.
 */

const NOW = Date.parse("2026-12-01T23:52:00Z");
const SESSION = "11111111-2222-4333-8444-555555555555";

const turn = (extra: Partial<TurnState> = {}): TurnState => ({
  id: "turn-1",
  threadId: "thread-1",
  status: "completed",
  startedAt: "2026-12-01T23:40:00Z",
  completedAt: "2026-12-01T23:49:00Z",
  error: null,
  ...extra,
});

const userRow = (createdAt?: string): TimelineRow => ({
  key: "m1",
  type: "user",
  createdAt,
  item: {
    id: "m1",
    kind: "user_message",
    status: "completed",
    input: { text: "Add the timestamps", attachments: [] },
  },
});

const endRow = (t: TurnState): TimelineRow => ({
  key: "end",
  type: "turn-end",
  turn: t,
  filesChanged: 0,
  durationMs: 3800,
  latest: false,
});

const relatives = () =>
  Array.from(document.querySelectorAll("[data-relative]")).map((e) => e.textContent);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("conversation timestamps", () => {
  it("shows the user's message time and moves the ago part when the clock ticks", () => {
    renderWithClient(<TimelineRowView row={userRow("2026-12-01T23:49:00Z")} sessionId={SESSION} />);
    const time = document.querySelector("time");
    expect(time?.getAttribute("dateTime")).toBe("2026-12-01T23:49:00.000Z");
    expect(time?.getAttribute("title")).toMatch(/2026/);
    expect(relatives()).toEqual(["3 min ago"]);
    act(() => {
      // The clock ticks just past the next whole minute.
      vi.advanceTimersByTime(60_100);
    });
    expect(relatives()).toEqual(["4 min ago"]);
  });

  it("reads the clock again when the tab comes back", () => {
    renderWithClient(<TimelineRowView row={userRow("2026-12-01T23:49:00Z")} sessionId={SESSION} />);
    // The computer slept for two hours: no timer fired, the tab is shown again.
    vi.setSystemTime(NOW + 2 * 3_600_000);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(relatives()).toEqual(["2 h ago"]);
  });

  it("shows nothing for a message without a stored time", () => {
    renderWithClient(<TimelineRowView row={userRow(undefined)} sessionId={SESSION} />);
    expect(screen.getByText("Add the timestamps")).toBeTruthy();
    expect(document.querySelector("time")).toBeNull();
  });

  it("puts the finish time on the turn line, beside the summary", () => {
    renderWithClient(<TimelineRowView row={endRow(turn())} sessionId={SESSION} />);
    expect(screen.getByText("Worked for 3.8s")).toBeTruthy();
    // The narrow row, the line's left end, and the unseen copy that keeps the summary centred.
    const times = Array.from(document.querySelectorAll("time"));
    expect(times.map((t) => t.getAttribute("dateTime"))).toEqual(
      Array(3).fill("2026-12-01T23:49:00.000Z"),
    );
    expect(relatives()).toEqual(["3 min ago", "3 min ago", "3 min ago"]);
    expect(document.querySelectorAll('[aria-hidden="true"] time')).toHaveLength(1);
  });

  it("shows no time on a turn line without a finish time", () => {
    renderWithClient(
      <TimelineRowView row={endRow(turn({ completedAt: null }))} sessionId={SESSION} />,
    );
    expect(document.querySelector("time")).toBeNull();
  });

  it("shows when a running turn started", () => {
    const running = turn({ status: "running", completedAt: null });
    renderWithClient(
      <TimelineRowView row={{ key: "w", type: "working", turn: running }} sessionId={SESSION} />,
    );
    expect(document.querySelector("time")?.textContent).toMatch(/^· started .+\(12 min ago\)$/);
  });
});
