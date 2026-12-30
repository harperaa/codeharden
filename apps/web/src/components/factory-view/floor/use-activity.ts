import { type Item, isAgentEnvelope } from "@codeden/contracts";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useClient } from "@/lib/api";
import { usePageHidden } from "@/lib/page-hidden";
import { onLiveEvent } from "@/lib/realtime";
import {
  type Activity,
  type AgentActivity,
  activityOf,
  NO_ACTIVITY,
  nextChange,
  noteActivity,
  recallActivity,
  tickActivity,
} from "../scene/activity";

/**
 * The live activity of the agents on screen (#264), for their thought bubbles. It keeps one
 * small state per session (the bubble and the last few activities) and re-renders only what
 * reads it, on a new activity or when a bubble's time comes, never on a timer that polls.
 */
export class ActivityStore {
  private bySession = new Map<string, AgentActivity>();
  private listeners = new Set<() => void>();
  private version = 0;
  private timer = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  /** Takes in a transcript item of a session that has just begun or changed. */
  note(sessionId: string, item: Item) {
    this.take(sessionId, item, (s, activity) => noteActivity(s, activity, this.clock()));
  }

  /** Takes in the item its agent was already at when somebody began to watch. */
  recall(sessionId: string, item: Item) {
    this.take(sessionId, item, recallActivity);
  }

  private take(
    sessionId: string,
    item: Item,
    into: (s: AgentActivity, activity: Activity) => AgentActivity,
  ) {
    const activity = activityOf(item);
    if (!activity) return;
    const before = this.bySession.get(sessionId) ?? NO_ACTIVITY;
    const after = into(before, activity);
    if (after === before) return;
    this.bySession.set(sessionId, after);
    this.changed();
  }

  get(sessionId: string | null): AgentActivity {
    return (sessionId && this.bySession.get(sessionId)) || NO_ACTIVITY;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes whenever a bubble does. */
  getVersion = () => this.version;

  dispose() {
    window.clearTimeout(this.timer);
    this.listeners.clear();
  }

  private changed() {
    this.version += 1;
    for (const l of this.listeners) l();
    this.schedule();
  }

  /** Wakes up when the next bubble shows, starts to fade, or goes. */
  private schedule() {
    window.clearTimeout(this.timer);
    const now = this.clock();
    let next = Number.POSITIVE_INFINITY;
    for (const s of this.bySession.values()) next = Math.min(next, nextChange(s, now) ?? next);
    if (next === Number.POSITIVE_INFINITY) return;
    this.timer = window.setTimeout(() => this.tick(), Math.max(16, next - now));
  }

  private tick() {
    const now = this.clock();
    for (const [id, s] of this.bySession) this.bySession.set(id, tickActivity(s, now));
    this.changed();
  }
}

/**
 * Follows what the given sessions' agents do: at once what each is in now (`Activity.past`), then
 * every new act. The server sends the acts alone, never the text as it is written, and nothing
 * while nobody can see the page. (The mock client sends agent events on the live stream instead.)
 */
export function useAgentActivity(sessionIds: readonly string[]): ActivityStore {
  const client = useClient();
  const store = useMemo(() => new ActivityStore(), []);
  useEffect(() => () => store.dispose(), [store]);
  const hidden = usePageHidden();
  const key = [...sessionIds].sort().join(",");
  useEffect(() => {
    if (hidden || !key) return;
    const ids = key.split(",");
    const watched = new Set(ids);
    const offLive = onLiveEvent((env) => {
      if (!isAgentEnvelope(env) || !watched.has(env.sessionId)) return;
      const e = env.payload;
      if (e.type === "item.started" || e.type === "item.updated" || e.type === "item.completed")
        store.note(env.sessionId, e.item);
    });
    const off = client.watchActivity(ids, (acts) => {
      for (const { sessionId, item, past } of acts)
        if (past) store.recall(sessionId, item);
        else store.note(sessionId, item);
    });
    return () => {
      offLive();
      off();
    };
  }, [client, store, key, hidden]);
  return store;
}

/** Re-renders the caller whenever a bubble changes. */
export function useActivityVersion(store: ActivityStore): number {
  return useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
}
