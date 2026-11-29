import { existsSync, readFileSync, renameSync } from "node:fs";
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
 * and keeps the holds raised meanwhile). The ref watch's record (`ref-watch.json`) failing to
 * read holds them the same way, and the same repair sets it aside.
 */
export class SecurityHolds {
  private holds: HardenSecurityHold[] = [];
  private unreadable = false;
  /**
   * The ref watch, whose own record failing to read holds every sandbox session the same way
   * (N1): set once it exists (`wire.ts`).
   */
  refWatch: { readonly unreadable: boolean; repair(): void } | null = null;

  constructor(private readonly deps: SecurityHoldsDeps) {
    this.read();
  }

  private read(): void {
    const { file } = this.deps;
    this.holds = [];
    this.unreadable = false;
    if (!existsSync(file)) return;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { holds?: unknown };
      if (!Array.isArray(parsed.holds)) throw new Error("no list of holds");
      this.holds = parsed.holds.map((raw) => HardenSecurityHold.parse(raw));
    } catch (error) {
      this.unreadable = true;
      this.deps.log?.(
        `sandboxes: ${file} couldn't be read, so sandbox sessions are held: ${error}`,
      );
    }
  }

  private write(): void {
    // An unreadable file is left as it is until it is repaired: writing would forget its holds.
    if (this.unreadable) return;
    try {
      writeJsonAtomic(this.deps.file, { holds: this.holds });
    } catch (error) {
      // Kept in memory for this server run, which holds the session anyway.
      this.deps.log?.(`sandboxes: ${this.deps.file} couldn't be written: ${String(error)}`);
    }
  }

  /** Why the session is held now, or null. Synchronous; never throws (it fails closed). */
  refusal(sessionId: string): string | null {
    if (this.holds.some((h) => h.sessionId === sessionId)) return HARDEN_SECURITY_HOLD_TEXT.held;
    const refsUnreadable = this.refWatch?.unreadable === true;
    if (!this.unreadable && !refsUnreadable) return null;
    let sandboxed = true;
    try {
      sandboxed = this.deps.inSandbox(sessionId);
    } catch {
      // Not known: held.
    }
    if (!sandboxed) return null;
    return this.unreadable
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
      unreadable: this.unreadable,
      refWatchUnreadable: this.refWatch?.unreadable === true,
      remote,
    };
  }

  /** Lift a session's hold. This computer only: another device gets 403. */
  dismiss(sessionId: string, remote: boolean): HardenSecurityHolds {
    if (remote) throw thisComputerOnly("lifting a security hold");
    if (this.unreadable) {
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
   * An unreadable file is set aside (`security-holds.json.unreadable-<time>`, never deleted).
   * What the damaged file held can't be known, so those holds end; the holds raised in this run
   * while it was unreadable (kept in memory only) are kept and written to the new file (the
   * fixes' verification, N2). This computer only. A readable file isn't touched.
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
    if (!this.unreadable) return this.view(remote);
    const raised = [...this.holds];
    const aside = `${this.deps.file}.unreadable-${this.deps.now()}`;
    try {
      renameSync(this.deps.file, aside);
    } catch (error) {
      throw new ServiceError(
        500,
        "holds_repair_failed",
        `The security holds file couldn't be set aside: ${String(error)}`,
      );
    }
    this.read();
    if (!this.unreadable && raised.length > 0) {
      const known = new Set(this.holds.map((h) => h.sessionId));
      this.holds = [...this.holds, ...raised.filter((h) => !known.has(h.sessionId))];
      this.write();
    }
    this.deps.log?.(`sandboxes: the unreadable security holds file was set aside as ${aside}`);
    return this.view(remote);
  }
}
