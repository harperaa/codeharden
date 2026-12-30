import type { DenEventName, DenEvents } from "./engine";

/** The listeners of an engine: its events, and "something changed" for whoever renders from it. */
export interface DenEmitter {
  on<K extends DenEventName>(name: K, listen: (event: DenEvents[K]) => void): () => void;
  subscribe(listen: () => void): () => void;
  emit<K extends DenEventName>(name: K, event: DenEvents[K]): void;
  changed(): void;
  /** Whether anything was told since the last call. */
  takeDirty(): boolean;
  /**
   * Runs `work` without telling anyone: catching up is never shown as if it happened now. Says
   * whether there would have been anything to tell.
   */
  silently(work: () => void): boolean;
  clear(): void;
}

export function createEmitter(): DenEmitter {
  const listeners = new Map<DenEventName, Set<(event: never) => void>>();
  const watchers = new Set<() => void>();
  let silent = false;
  let dirty = false;
  let muted = false;
  return {
    on(name, listen) {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set);
      set.add(listen);
      return () => set.delete(listen);
    },
    subscribe(listen) {
      watchers.add(listen);
      return () => watchers.delete(listen);
    },
    emit(name, event) {
      if (silent) {
        muted = true;
        return;
      }
      dirty = true;
      // Copied: a listener may add or remove one while it runs.
      for (const listen of [...(listeners.get(name) ?? [])]) listen(event as never);
    },
    changed() {
      if (silent) return;
      for (const listen of [...watchers]) listen();
    },
    takeDirty() {
      const was = dirty;
      dirty = false;
      return was;
    },
    silently(work) {
      const before = silent;
      silent = true;
      muted = false;
      try {
        work();
      } finally {
        silent = before;
      }
      return muted;
    },
    clear() {
      listeners.clear();
      watchers.clear();
    },
  };
}

/** A stable number from 0 to 1 for an id, for layout that must not jump (`DenWork.seed`). */
export function seedOf(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) / 4294967296;
}
