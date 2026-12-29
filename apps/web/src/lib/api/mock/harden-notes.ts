import type { AgentEvent } from "@codeden/contracts";

/**
 * The sandbox notes (cloud sandboxes phase C4) in the mock app's sandboxed session ("Fix the
 * flaky checkout test"): an idle stop and the wake before the next message, as the server writes
 * them. Only in the mock app itself (`VITE_CODEDEN_MOCK=1 pnpm --filter @codeden/web dev`): the
 * tests read that session's transcript as it is and get none.
 */
export function addMockSandboxNotes(world: {
  emitAgent(sessionId: string, event: AgentEvent): void;
}): void {
  if (import.meta.env.MODE === "test") return;
  const notes: [string, string, string][] = [
    [
      "harden-sandbox-idle",
      "idle_stop",
      "The sandbox was stopped after 15 minutes without a turn, a terminal or a viewer. Its disk is kept; the next message wakes it.",
    ],
    [
      "harden-sandbox-woken",
      "woken",
      "The sandbox was woken after being stopped while idle; the session resumed where it was.",
    ],
  ];
  for (const [id, event, message] of notes) {
    world.emitAgent("s-checkout", {
      type: "item.completed",
      threadId: "t-checkout",
      turnId: "ck-turn-1",
      item: {
        id,
        kind: "notice",
        status: "completed",
        level: "info",
        code: "harden_sandbox",
        message,
        data: { event },
      },
    });
  }
}
