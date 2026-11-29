import { existsSync, readFileSync } from "node:fs";
import { writeJsonAtomic } from "./atomic-file";

/** One sandbox that must stop, and why. */
export interface MustStopEntry {
  backend: string;
  name: string;
  /** Why, as the session's timeline and the page say it (names only, never a credential). */
  reason: string;
  since: string;
  /** Stops tried so far. */
  attempts: number;
  /** The last stop's error, when it failed. */
  lastError: string | null;
}

/**
 * The sandboxes that must stop (`<home>/harden-sandboxes/must-stop.json`, 0600; final review,
 * I-B). A sandbox goes in when a credential rule at the provider's proxy, or anything else that
 * fails closed, couldn't be confirmed removed: its stop ends the run the rule lives in. The usual
 * reason a removal can't be confirmed (the provider's API failing) fails the stop too, so the
 * entry is written first and kept until the provider reports the sandbox stopped or gone; the
 * lifecycle's minute tick tries again meanwhile, and a restart reads the file back.
 *
 * While a sandbox is in it, nothing is linked to it, resumed, woken or sent through its rules
 * (`CloudExecutionBackend.guards`, `PolicyLanes`), and the rule is treated as live. A file that
 * can't be read keeps what this server run knows and says so in the log; it is written whole
 * (`writeJsonAtomic`).
 */
export class MustStopBook {
  private entries: MustStopEntry[];

  constructor(
    private readonly file: string,
    private readonly now: () => number = () => Date.now(),
    private readonly log?: (message: string) => void,
  ) {
    this.entries = this.read();
  }

  private read(): MustStopEntry[] {
    if (!existsSync(this.file)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { sandboxes?: unknown };
      if (!Array.isArray(parsed.sandboxes)) return [];
      return parsed.sandboxes.flatMap((raw: Partial<MustStopEntry>) =>
        typeof raw?.backend === "string" && typeof raw.name === "string"
          ? [
              {
                backend: raw.backend,
                name: raw.name,
                reason: typeof raw.reason === "string" ? raw.reason : "It must stop",
                since: typeof raw.since === "string" ? raw.since : new Date(0).toISOString(),
                attempts: typeof raw.attempts === "number" ? raw.attempts : 0,
                lastError: typeof raw.lastError === "string" ? raw.lastError : null,
              },
            ]
          : [],
      );
    } catch (error) {
      this.log?.(`sandboxes: ${this.file} couldn't be read: ${String(error)}`);
      return [];
    }
  }

  private write(): void {
    try {
      writeJsonAtomic(this.file, { sandboxes: this.entries });
    } catch (error) {
      // Kept in memory for this server run; the next change writes it again.
      this.log?.(`sandboxes: ${this.file} couldn't be written: ${String(error)}`);
    }
  }

  /** Every sandbox that must stop now. */
  all(): readonly MustStopEntry[] {
    return this.entries;
  }

  /** The entry for a sandbox, or undefined. */
  get(backend: string, name: string): MustStopEntry | undefined {
    return this.entries.find((e) => e.backend === backend && e.name === name);
  }

  /** It must stop (written before the stop is tried). The first reason is kept. */
  add(backend: string, name: string, reason: string): void {
    if (this.get(backend, name)) return;
    this.entries = [
      ...this.entries,
      {
        backend,
        name,
        reason,
        since: new Date(this.now()).toISOString(),
        attempts: 0,
        lastError: null,
      },
    ];
    this.write();
  }

  /** A stop was tried; `error` when it failed. */
  tried(backend: string, name: string, error: string | null): void {
    const entry = this.get(backend, name);
    if (!entry) return;
    entry.attempts += 1;
    entry.lastError = error;
    this.write();
  }

  /** The provider reports it stopped (or gone): nothing more is owed. */
  done(backend: string, name: string): void {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => !(e.backend === backend && e.name === name));
    if (this.entries.length !== before) this.write();
  }

  /** Why a link, a resume or an operation on it is refused now, or null. */
  refusal(backend: string, name: string): string | null {
    const entry = this.get(backend, name);
    return entry
      ? `${name} must stop and its stop isn't confirmed yet (${entry.reason}); nothing reaches it until it is`
      : null;
  }
}
