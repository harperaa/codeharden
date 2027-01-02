import type { AgentEvent } from "@codeden/contracts";
import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TimelineRowView } from "@/components/thread/timeline-row";
import { WorkGroup } from "@/components/thread/work/work-group";
import { applyAgentEvent, emptyTranscript } from "@/lib/transcript/reducer";
import { buildTimeline, type WorkStep } from "@/lib/transcript/timeline";
import { renderWithClient } from "./utils";

/**
 * Collapsed live work groups (#300): the live-step slot stays while a turn is running, so the
 * transcript above Working does not jump when Thinking or a tool row comes and goes.
 */

const T = "t1";
const U = "u1";
const SESSION = "s1";

const read = (id: string, path: string, status: WorkStep["status"]): WorkStep => ({
  id,
  kind: "tool_call",
  toolKind: "file_read",
  status,
  toolName: "Read",
  path,
});

const think = (id: string, status: WorkStep["status"]): WorkStep => ({
  id,
  kind: "reasoning",
  status,
  text: "",
});

function liveSlot(container: HTMLElement) {
  return container.querySelector('[title^="Now:"]');
}

function run(events: AgentEvent[]) {
  return events.reduce(
    (s, e, i) => applyAgentEvent(s, e, { seq: i + 1, ts: `2027-01-02T10:00:0${i}.000Z` }),
    emptyTranscript(SESSION),
  );
}

function workRow(state: ReturnType<typeof emptyTranscript>) {
  const row = buildTimeline(state, T).find((r) => r.type === "work");
  if (row?.type !== "work") throw new Error("expected a work row");
  return row;
}

describe("WorkGroup live slot", () => {
  it("shows the in-progress step under a collapsed group of two or more", () => {
    const { container } = renderWithClient(
      <WorkGroup
        sessionId={SESSION}
        live
        entries={[read("r1", "a.ts", "completed"), think("t1", "in_progress")]}
      />,
    );
    expect(liveSlot(container)?.getAttribute("title")).toBe("Now: Thinking");
    expect(container.textContent).toContain("Thinking");
  });

  it("keeps the live slot on a live collapsed group with no in-progress step", () => {
    const { container } = renderWithClient(
      <WorkGroup
        sessionId={SESSION}
        live
        entries={[read("r1", "a.ts", "completed"), think("t1", "completed")]}
      />,
    );
    // Between steps the slot must stay so the group height does not drop.
    expect(liveSlot(container)).not.toBeNull();
    expect(liveSlot(container)?.getAttribute("title")).toBe("Now: Thought");
  });

  it("drops the live slot when the group is expanded", () => {
    const { container } = renderWithClient(
      <WorkGroup
        sessionId={SESSION}
        live
        entries={[read("r1", "a.ts", "completed"), think("t1", "in_progress")]}
      />,
    );
    fireEvent.click(container.querySelector("button[aria-expanded]") as HTMLButtonElement);
    expect(liveSlot(container)).toBeNull();
    expect(container.textContent).toContain("Thinking");
  });

  it("keeps the live slot between steps of a running turn in the timeline", () => {
    const started: AgentEvent[] = [
      { type: "thread.started", thread: { id: T } },
      { type: "turn.started", threadId: T, turnId: U },
      {
        type: "item.started",
        threadId: T,
        turnId: U,
        item: {
          id: "r1",
          kind: "tool_call",
          toolKind: "file_read",
          status: "in_progress",
          toolName: "Read",
          path: "a.ts",
        },
      },
      {
        type: "item.completed",
        threadId: T,
        turnId: U,
        item: {
          id: "r1",
          kind: "tool_call",
          toolKind: "file_read",
          status: "completed",
          toolName: "Read",
          path: "a.ts",
        },
      },
      {
        type: "item.started",
        threadId: T,
        turnId: U,
        item: { id: "think1", kind: "reasoning", status: "in_progress", text: "" },
      },
    ];
    const thinking = workRow(run(started));
    const during = renderWithClient(<TimelineRowView row={thinking} sessionId={SESSION} />);
    expect(liveSlot(during.container)?.getAttribute("title")).toBe("Now: Thinking");

    const gap = workRow(
      run([
        ...started,
        {
          type: "item.completed",
          threadId: T,
          turnId: U,
          item: { id: "think1", kind: "reasoning", status: "completed", text: "" },
        },
      ]),
    );
    expect(gap.live).toBe(true);
    const between = renderWithClient(<TimelineRowView row={gap} sessionId={SESSION} />);
    expect(liveSlot(between.container)).not.toBeNull();

    const finished = workRow(
      run([
        ...started,
        {
          type: "item.completed",
          threadId: T,
          turnId: U,
          item: { id: "think1", kind: "reasoning", status: "completed", text: "" },
        },
        { type: "turn.completed", threadId: T, turnId: U },
      ]),
    );
    expect(finished.live).toBe(false);
    const done = renderWithClient(<TimelineRowView row={finished} sessionId={SESSION} />);
    expect(liveSlot(done.container)).toBeNull();
  });
});
