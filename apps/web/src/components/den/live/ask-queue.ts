import type { DenOption } from "../model/engine";
import { LATER, type LiveNeed } from "./needs";

/** What was put off isn't asked again for this long. */
const LATER_MS = 30 * 60_000;
/** How long an agent may wait without the inbox saying what for, before that is told as it is. */
const UNSURE_MS = 10_000;

/** What waits on the person, the oldest first: asked one at a time, and answered or put off. */
export class AskQueue {
  waiting: LiveNeed[] = [];
  /** Answered here; hidden until the server's snapshot says the same. */
  private settling = new Set<string>();
  /** Put off by the person, and until when. */
  private later = new Map<string, number>();
  /** The one that was asked for (`want`). */
  wanted: string | null = null;
  /** Since when something waits that nothing says more about. */
  private unsure = new Map<string, number>();

  /** More ways on from a question, which someone else answers (`LiveEngine.waysOn`). */
  waysOn: ((need: LiveNeed) => DenOption[]) | null = null;

  /** Takes in everything the server says waits. */
  replace(all: readonly LiveNeed[], now: number): void {
    const ids = new Set(all.map((n) => n.id));
    for (const known of [this.settling, this.later, this.unsure])
      for (const id of known.keys()) if (!ids.has(id)) known.delete(id);
    for (const n of all) if (n.unsure && !this.unsure.has(n.id)) this.unsure.set(n.id, now);
    this.waiting = all.filter(
      (n) =>
        !this.settling.has(n.id) && !(n.unsure && now - (this.unsure.get(n.id) ?? now) < UNSURE_MS),
    );
  }

  find(id: string | null | undefined): LiveNeed | undefined {
    return this.waiting.find((n) => n.id === id);
  }

  /** Whether it still waits, or its answer is on its way and may yet fail. */
  isOpen(id: string): boolean {
    return this.isSettling(id) || this.find(id) !== undefined;
  }

  /** Whether it was answered here, and the answer is on its way. */
  isSettling(id: string): boolean {
    return this.settling.has(id);
  }

  /**
   * The next thing to ask: what the person wants to see now, then what whoever they talk to asks, and
   * then the oldest. With others behind it, it can be put off, so none is held up.
   */
  next(now: number): LiveNeed | undefined {
    const due = this.waiting.filter((n) => !n.loading && (this.later.get(n.id) ?? 0) < now);
    const next =
      due.find((n) => n.id === this.wanted) ?? due.find((n) => n.asker === null) ?? due[0];
    return next && this.offered(next, due.length > 1);
  }

  private offered(need: LiveNeed, later: boolean): LiveNeed {
    const more = [...(this.waysOn?.(need) ?? []), ...(later ? [LATER] : [])];
    return more.length > 0 ? { ...need, options: [...need.options, ...more] } : need;
  }

  /** What was asked, as it is now; undefined once nothing waits on it any more. */
  current(asked: { id: string; options: LiveNeed["options"] }): LiveNeed | undefined {
    const now = this.find(asked.id);
    return now && this.offered(now, asked.options.includes(LATER));
  }

  settle(id: string): void {
    this.settling.add(id);
    this.waiting = this.waiting.filter((n) => n.id !== id);
  }

  /** The answer didn't get through: it waits again from the next snapshot on. */
  reopen(id: string): void {
    this.settling.delete(id);
  }

  putOff(id: string, now: number): void {
    this.later.set(id, now + LATER_MS);
    if (this.wanted === id) this.wanted = null;
  }

  /** The person wants to see this one now. */
  want(id: string): void {
    this.later.delete(id);
    this.wanted = id;
  }
}
