import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import {
  HARDEN_SECURITY_HOLD_CODE,
  HARDEN_SECURITY_HOLD_MAX_CHANGES,
  HARDEN_SECURITY_HOLD_TEXT,
  HardenSecurityHold,
  type HardenSecurityHolds,
} from "@codeden/contracts";
import { ServiceError } from "../../services/errors";
import { writeJsonAtomic } from "./atomic-file";
import { thisComputerOnly } from "./page-settings";

/** A hold as it is raised: everything but what the book adds. */
export type NewSecurityHold = Omit<HardenSecurityHold, "raisedAt" | "moreChanges" | "stopped">;

export interface SecurityHoldsDeps {
  /** `<home>/harden-sandboxes/security-holds.json`. */
  file: string;
  /** Whether the session runs in a cloud sandbox now (held when the file can't be read). */
  inSandbox(sessionId: string): boolean;
  /**
   * Stop what runs for a session that was just held: its running turn is interrupted. Returns
   * what was stopped, in the person's words. Never throws.
   */
  contain(sessionId: string): Promise<string[]>;
  now: () => number;
  log?: (message: string) => void;
}

/**
 * The security holds (final review of the fixes, F1): `<home>/harden-sandboxes/security-holds.json`,
 * 0600, written whole. A hold is raised by the ref watch (`injection/ref-watch.ts`) when the
 * repository's refs moved in a way the app's own pushes don't explain, or when the check couldn't
 * be completed. It is the server's, not the inbox's: the inbox item only tells the person, and
 * resolving or dismissing that item lifts nothing.
 *
 * While a session is held its running turn is interrupted and every path that would let its
 * agent act again refuses (409 `security_hold`, `assertNotHeld`): a turn, an answer, a queued
 * message, a push (the GitHub token's rule for its sandbox is never laid), `create_pull_request`
 * and every other MCP tool of the session, a handoff, a dev preview's start and a public link.
 * Only a person on the computer running the app lifts it (`dismiss`); another device sees it.
 *
 * A file that can't be read (cut off, not JSON, a wrong shape, no permission) fails closed: it
 * is kept as it is, every session that runs in a cloud sandbox is held, and the page shows it
 * until it is repaired on this computer (`repair`, which sets the file aside, never deletes it,
 * and keeps the holds raised meanwhile). A hold raised while the file can't be written goes to a
 * fallback record beside it (`pendingFile`), merged back at the next read that succeeds, so a
 * restart after the file is fixed by hand still holds the session; when neither can be written,
 * every sandbox session stays held until a repair. The ref watch's record (`ref-watch.json`) failing to
 * read holds them the same way, and the same repair sets it aside.
 */
export class SecurityHolds {
  private holds: HardenSecurityHold[] = [];
  /** `security-holds.json` can't be read: it is kept as it is until a repair. */
  private unreadable = false;
  /** The fallback record (`pendingFile`) can't be read: it is kept as it is until a repair. */
  private pendingUnreadable = false;
  /** Neither file could be written: what was raised is in memory only, until a repair. */
  private unwritable = false;
  /**
   * The ref watch, whose own record failing to read holds every sandbox session the same way
   * (N1): set once it exists (`wire.ts`).
   */
  refWatch: { readonly unreadable: boolean; repair(): void } | null = null;

  constructor(private readonly deps: SecurityHoldsDeps) {
    this.read();
  }

  /**
   * The fallback record beside the file (`security-holds.pending.json`, 0600, written whole):
   * every hold, written when `security-holds.json` can't be (it is unreadable, or the write
   * failed), and merged back at the next read that succeeds (the second verification, B2).
   */
  get pendingFile(): string {
    return `${this.deps.file.replace(/\.json$/, "")}.pending.json`;
  }

  /** Something on disk can't be trusted: every sandbox session is held until a repair. */
  private get broken(): boolean {
    return this.unreadable || this.pendingUnreadable || this.unwritable;
  }

  private read(): void {
    const { file } = this.deps;
    this.holds = [];
    this.unreadable = false;
    this.pendingUnreadable = false;
    this.unwritable = false;
    const main = this.load(file);
    if (main === null) this.unreadable = true;
    const pending = this.load(this.pendingFile);
    if (pending === null) this.pendingUnreadable = true;
    const known = new Set((main ?? []).map((h) => h.sessionId));
    this.holds = [...(main ?? []), ...(pending ?? []).filter((h) => !known.has(h.sessionId))];
    // Holds raised while the file couldn't be written go back into it, then the fallback goes.
    if (!this.unreadable && !this.pendingUnreadable && (pending ?? []).length > 0) this.write();
  }

  /** A holds file's list: empty when it doesn't exist, null when it can't be read. */
  private load(file: string): HardenSecurityHold[] | null {
    if (!existsSync(file)) return [];
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { holds?: unknown };
      if (!Array.isArray(parsed.holds)) throw new Error("no list of holds");
      return parsed.holds.map((raw) => HardenSecurityHold.parse(raw));
    } catch (error) {
      this.deps.log?.(
        `sandboxes: ${file} couldn't be read, so sandbox sessions are held: ${error}`,
      );
      return null;
    }
  }

  private write(): void {
    // An unreadable file is left as it is until it is repaired: writing would forget its holds.
    if (!this.unreadable) {
      try {
        writeJsonAtomic(this.deps.file, { holds: this.holds });
        this.unwritable = false;
        this.dropPending();
        return;
      } catch (error) {
        this.deps.log?.(`sandboxes: ${this.deps.file} couldn't be written: ${String(error)}`);
      }
    }
    // The fallback record holds every hold until the file can be written again (B2). A damaged
    // fallback is left as it is too.
    if (!this.pendingUnreadable) {
      try {
        writeJsonAtomic(this.pendingFile, { holds: this.holds });
        return;
      } catch (error) {
        this.deps.log?.(`sandboxes: ${this.pendingFile} couldn't be written: ${String(error)}`);
      }
    }
    // Nowhere to write it: every sandbox session stays held until a repair on this computer.
    this.unwritable = true;
  }

  /** The file holds everything now: the fallback goes (a failure leaves it, which holds more). */
  private dropPending(): void {
    if (this.pendingUnreadable || !existsSync(this.pendingFile)) return;
    try {
      rmSync(this.pendingFile, { force: true });
    } catch (error) {
      this.deps.log?.(`sandboxes: ${this.pendingFile} couldn't be removed: ${String(error)}`);
    }
  }

  /** Why the session is held now, or null. Synchronous; never throws (it fails closed). */
  refusal(sessionId: string): string | null {
    if (this.holds.some((h) => h.sessionId === sessionId)) return HARDEN_SECURITY_HOLD_TEXT.held;
    const refsUnreadable = this.refWatch?.unreadable === true;
    if (!this.broken && !refsUnreadable) return null;
    let sandboxed = true;
    try {
      sandboxed = this.deps.inSandbox(sessionId);
    } catch {
      // Not known: held.
    }
    if (!sandboxed) return null;
    return this.broken
      ? HARDEN_SECURITY_HOLD_TEXT.unreadable
      : HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable;
  }

  /** `refusal`, thrown as the 409 every refused path gives. */
  assertNotHeld(sessionId: string): void {
    const why = this.refusal(sessionId);
    if (why) throw new ServiceError(409, HARDEN_SECURITY_HOLD_CODE, why);
  }

  /** The session's hold, if it has one. */
  get(sessionId: string): HardenSecurityHold | undefined {
    return this.holds.find((h) => h.sessionId === sessionId);
  }

  /**
   * Hold the session (written before anything else), then stop what runs for it. A session that
   * is held already keeps its first hold; the later finding is logged. Resolves with the hold.
   */
  async hold(next: NewSecurityHold): Promise<HardenSecurityHold> {
    const existing = this.get(next.sessionId);
    if (existing) {
      this.deps.log?.(
        `sandboxes: session ${next.sessionId} is held already; another finding: ${next.reason}`,
      );
      return existing;
    }
    const hold: HardenSecurityHold = {
      ...next,
      changes: next.changes.slice(0, HARDEN_SECURITY_HOLD_MAX_CHANGES),
      moreChanges: Math.max(0, next.changes.length - HARDEN_SECURITY_HOLD_MAX_CHANGES),
      stopped: [],
      raisedAt: new Date(this.deps.now()).toISOString(),
    };
    this.holds = [...this.holds, hold];
    this.write();
    let stopped: string[] = [];
    try {
      stopped = await this.deps.contain(next.sessionId);
    } catch (error) {
      this.deps.log?.(`sandboxes: containing ${next.sessionId}: ${String(error)}`);
    }
    hold.stopped = stopped.slice(0, 20);
    this.write();
    return hold;
  }

  /** Every hold, and whether the file is unreadable. */
  view(remote: boolean): HardenSecurityHolds {
    return {
      holds: [...this.holds],
      unreadable: this.broken,
      refWatchUnreadable: this.refWatch?.unreadable === true,
      remote,
    };
  }

  /** Lift a session's hold. This computer only: another device gets 403. */
  dismiss(sessionId: string, remote: boolean): HardenSecurityHolds {
    if (remote) throw thisComputerOnly("lifting a security hold");
    if (this.broken) {
      throw new ServiceError(
        409,
        "holds_unreadable",
        "The security holds file couldn't be read: repair it first",
      );
    }
    if (!this.get(sessionId)) {
      throw new ServiceError(404, "not_found", "That session isn't held");
    }
    this.holds = this.holds.filter((h) => h.sessionId !== sessionId);
    this.write();
    this.deps.log?.(`sandboxes: the security hold on ${sessionId} was lifted on this computer`);
    return this.view(remote);
  }

  /**
   * The files are read again first: one that reads now (its permission fixed by hand) is kept and
   * merged, never set aside (B2). One that still can't be read is set aside
   * (`<name>.unreadable-<time>`, never deleted); what it held can't be known, so those holds end.
   * The holds known in this run (raised while it was unreadable, and the fallback record's) are
   * kept and written to the new file (the fixes' verification, N2). This computer only.
   */
  repair(remote: boolean): HardenSecurityHolds {
    if (remote) throw thisComputerOnly("repairing the security holds file");
    // The ref watch's record is repaired the same way, by the same person and button (N1).
    if (this.refWatch?.unreadable) {
      try {
        this.refWatch.repair();
      } catch (error) {
        throw new ServiceError(
          500,
          "holds_repair_failed",
          `The record of owed ref checks couldn't be set aside: ${String(error)}`,
        );
      }
    }
    if (!this.broken) return this.view(remote);
    const raised = [...this.holds];
    this.read();
    for (const [file, unreadable] of [
      [this.deps.file, this.unreadable],
      [this.pendingFile, this.pendingUnreadable],
    ] as const) {
      if (!unreadable) continue;
      const aside = `${file}.unreadable-${this.deps.now()}`;
      try {
        renameSync(file, aside);
      } catch (error) {
        throw new ServiceError(
          500,
          "holds_repair_failed",
          `The security holds file couldn't be set aside: ${String(error)}`,
        );
      }
      this.deps.log?.(`sandboxes: the unreadable ${file} was set aside as ${aside}`);
    }
    if (this.unreadable || this.pendingUnreadable) this.read();
    const known = new Set(this.holds.map((h) => h.sessionId));
    this.holds = [...this.holds, ...raised.filter((h) => !known.has(h.sessionId))];
    this.write();
    return this.view(remote);
  }
}
