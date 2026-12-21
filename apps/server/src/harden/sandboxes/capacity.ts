import type { CloudBackendId } from "@codeden/contracts";

/** A slot held for a session whose sandbox is being made or woken. */
interface Hold {
  at: number;
  /** A start that wasn't kept for a session yet (`SessionService.start` may still return). */
  provisional: boolean;
}

/** A hold older than this is dropped: no start or wake waits that long. */
const HOLD_MS = 10 * 60_000;

/**
 * How many sandboxes of each cloud backend run, against its concurrency cap (design §10.1): the
 * sandboxes the lifecycle saw running, plus the slots held for sessions whose sandbox is being
 * made or woken. Synchronous, so a check and its hold are one step: two starts can never both
 * take the last slot. A start past the cap waits in upstream's `queued` status.
 */
export class SandboxCapacity {
  private readonly running = new Map<CloudBackendId, Set<string>>();
  private readonly holds = new Map<CloudBackendId, Map<string, Hold>>();

  constructor(private readonly now: () => number) {}

  private holdsOf(backend: CloudBackendId): Map<string, Hold> {
    let holds = this.holds.get(backend);
    if (!holds) {
      holds = new Map();
      this.holds.set(backend, holds);
    }
    const stale = this.now() - HOLD_MS;
    for (const [key, hold] of holds) if (hold.at < stale) holds.delete(key);
    return holds;
  }

  /** Sandboxes running or about to. */
  count(backend: CloudBackendId): number {
    return (this.running.get(backend)?.size ?? 0) + this.holdsOf(backend).size;
  }

  /** The sandboxes seen running. */
  runningCount(backend: CloudBackendId): number {
    return this.running.get(backend)?.size ?? 0;
  }

  /** Whether `key` holds a slot (a start or a wake in progress). */
  holding(backend: CloudBackendId, key: string): boolean {
    return this.holdsOf(backend).has(key);
  }

  /**
   * Take a slot for `key` when there is one under `cap`; true when it holds one now (it may have
   * held it already). `provisional`: released on the next turn of the event loop unless `keep`
   * moves it to a session first.
   */
  tryHold(backend: CloudBackendId, key: string, cap: number, provisional = false): boolean {
    const holds = this.holdsOf(backend);
    if (holds.has(key)) return true;
    if (this.count(backend) >= cap) return false;
    holds.set(key, { at: this.now(), provisional });
    if (provisional) {
      setImmediate(() => {
        if (holds.get(key)?.provisional) holds.delete(key);
      });
    }
    return true;
  }

  /** Move a provisional slot to the session it was taken for. */
  keep(backend: CloudBackendId, from: string, to: string): void {
    const holds = this.holdsOf(backend);
    const hold = holds.get(from);
    if (!hold) return;
    holds.delete(from);
    holds.set(to, { at: hold.at, provisional: false });
  }

  release(backend: CloudBackendId, key: string): void {
    this.holdsOf(backend).delete(key);
  }

  /** A sandbox is running now (its slot moves from the hold to it), or stopped. */
  setRunning(backend: CloudBackendId, name: string, running: boolean): void {
    let names = this.running.get(backend);
    if (!names) {
      names = new Set();
      this.running.set(backend, names);
    }
    if (running) names.add(name);
    else names.delete(name);
  }

  /** What the backend itself lists as running: replaces what was seen before. */
  sync(backend: CloudBackendId, names: Iterable<string>): void {
    this.running.set(backend, new Set(names));
  }
}
