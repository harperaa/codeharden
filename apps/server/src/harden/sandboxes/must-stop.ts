import { existsSync, readFileSync, renameSync } from "node:fs";
import { basename } from "node:path";
import type { HardenMustStopBookState } from "@codeden/contracts";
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

/** Why every sandbox is refused while the book can't be trusted. */
export const MUST_STOP_BOOK_UNREADABLE =
  "the record of sandboxes that must stop couldn't be read, so every sandbox of this install is treated as one that must stop until it is repaired on this computer and each recorded sandbox is confirmed stopped";

function parseEntry(raw: unknown): MustStopEntry {
  const e = raw as Partial<MustStopEntry> | null;
  if (
    !e ||
    typeof e !== "object" ||
    typeof e.backend !== "string" ||
    typeof e.name !== "string" ||
    typeof e.reason !== "string" ||
    typeof e.since !== "string" ||
    typeof e.attempts !== "number" ||
    !(typeof e.lastError === "string" || e.lastError === null)
  ) {
    throw new Error("an entry isn't a sandbox that must stop");
  }
  return {
    backend: e.backend,
    name: e.name,
    reason: e.reason,
    since: e.since,
    attempts: e.attempts,
    lastError: e.lastError,
  };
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
 * (`CloudExecutionBackend.guards`, `PolicyLanes`), and the rule is treated as live. The file is
 * written whole (`writeJsonAtomic`).
 *
 * A file that can't be read (cut off, not JSON, a wrong shape, an entry that doesn't parse) fails
 * closed (final review of the fixes, minor 1): what it held isn't known, so every sandbox of this
 * install is treated as one that must stop (`refusal`), the tick stops every sandbox the server's
 * own records name (`retryMustStop`), and the file is never written over, so nothing it held is
 * lost. A person repairs it on this computer (`repair`): the file is set aside (renamed, never
 * deleted), and each backend's sandboxes are still refused until a tick has confirmed every
 * recorded one of them stopped or gone (`cleared`).
 */
export class MustStopBook {
  private entries: MustStopEntry[] = [];
  /** `ok`, or the file couldn't be read (`unreadable`) and was set aside since (`repaired`). */
  private status: "ok" | HardenMustStopBookState["state"] = "ok";
  private since: string | null = null;
  private asideAs: string | null = null;
  /** Backends whose recorded sandboxes a tick confirmed stopped since the file was repaired. */
  private readonly clearedBackends = new Set<string>();

  constructor(
    private readonly file: string,
    private readonly now: () => number = () => Date.now(),
    private readonly log?: (message: string) => void,
  ) {
    this.read();
  }

  private read(): void {
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { sandboxes?: unknown };
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.sandboxes)) {
        throw new Error("no list of sandboxes");
      }
      this.entries = parsed.sandboxes.map(parseEntry);
    } catch (error) {
      this.entries = [];
      this.status = "unreadable";
      this.since = new Date(this.now()).toISOString();
      this.log?.(
        `sandboxes: ${this.file} couldn't be read; every sandbox is treated as one that must stop until it is repaired: ${String(error)}`,
      );
    }
  }

  private write(): void {
    // An unreadable file is left as it is until it is repaired: writing would forget what it held.
    if (this.status === "unreadable") {
      this.log?.(`sandboxes: ${this.file} is unreadable; the change is kept for this server run`);
      return;
    }
    try {
      writeJsonAtomic(this.file, { sandboxes: this.entries });
    } catch (error) {
      // Kept in memory for this server run; the next change writes it again.
      this.log?.(`sandboxes: ${this.file} couldn't be written: ${String(error)}`);
    }
  }

  /** Every sandbox that must stop now (the ones the book names). */
  all(): readonly MustStopEntry[] {
    return this.entries;
  }

  /** The entry for a sandbox, or undefined. */
  get(backend: string, name: string): MustStopEntry | undefined {
    return this.entries.find((e) => e.backend === backend && e.name === name);
  }

  /**
   * Whether the book can't be trusted for `backend` now: the file is unreadable, or it was
   * repaired and a tick hasn't yet confirmed that backend's recorded sandboxes stopped.
   */
  suspect(backend: string): boolean {
    if (this.status === "ok") return false;
    if (this.status === "unreadable") return true;
    return !this.clearedBackends.has(backend);
  }

  /** The book's state, for the page; null while it reads fine. */
  state(): HardenMustStopBookState | null {
    if (this.status === "ok") return null;
    return {
      state: this.status,
      since: this.since ?? new Date(this.now()).toISOString(),
      setAsideAs: this.asideAs,
    };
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

  /**
   * A tick confirmed every sandbox the server's records name on `backend` stopped or gone, after
   * the file was repaired: that backend's sandboxes are no longer refused for the book's sake.
   * Before the repair it changes nothing (what the unreadable file held isn't known).
   */
  cleared(backend: string): void {
    if (this.status !== "repaired" || this.clearedBackends.has(backend)) return;
    this.clearedBackends.add(backend);
    this.log?.(`sandboxes: the must-stop record is trusted again for ${backend}`);
  }

  /**
   * Set an unreadable file aside (`must-stop.json.unreadable-<time>`, never deleted) and start a
   * new one with what this server run booked meanwhile. Each backend stays refused until a tick
   * confirms its recorded sandboxes stopped (`cleared`). Throws when the rename fails; a readable
   * file isn't touched.
   */
  repair(): HardenMustStopBookState | null {
    if (this.status !== "unreadable") return this.state();
    const aside = `${this.file}.unreadable-${this.now()}`;
    renameSync(this.file, aside);
    this.status = "repaired";
    this.asideAs = basename(aside);
    this.clearedBackends.clear();
    this.write();
    this.log?.(`sandboxes: the unreadable must-stop record was set aside as ${aside}`);
    return this.state();
  }

  /** Why a link, a resume or an operation on it is refused now, or null. */
  refusal(backend: string, name: string): string | null {
    const entry = this.get(backend, name);
    if (entry) {
      return `${name} must stop and its stop isn't confirmed yet (${entry.reason}); nothing reaches it until it is`;
    }
    return this.suspect(backend) ? `${name}: ${MUST_STOP_BOOK_UNREADABLE}` : null;
  }
}
