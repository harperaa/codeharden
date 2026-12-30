import type { DenState } from "./engine";

/** The state before the server has said anything. */
export function emptyState(): DenState {
  return {
    now: Date.now(),
    dayStart: 0,
    factory: "software",
    projects: [],
    works: [],
    messages: [],
    today: {
      merged: 0,
      working: 0,
      queued: 0,
      checking: 0,
      needsYou: 0,
      inFlight: 0,
      spendUsd: 0,
      budgetUsd: null,
    },
    stopped: false,
    draining: false,
    partner: "the orchestrator",
    speaking: false,
    doing: null,
    earlier: false,
    offline: false,
  };
}
