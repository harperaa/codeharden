import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type HardenHandoffRecord,
  type HardenHandoffStarting,
  HardenHandoffsFile,
} from "@codeden/contracts";
import { writeJsonAtomic } from "../atomic-file";

/** The file's name in the server's home. */
export const HARDEN_HANDOFFS_FILE = "harden-handoffs.json";

/** A session id as the file writes one: what an unreadable file is searched for. */
const NAMED_ID = /"(?:from|to)"\s*:\s*"([^"\\]{1,200})"/g;

/**
 * `<home>/harden-handoffs.json` (phase C10): which session continues which, so a handed-over
 * session stays read-only with its link across restarts. Ids, backend ids, titles and times only
 * (mode 0600, written whole: `writeJsonAtomic`). A record whose new session's start didn't finish
 * (`done: false`) holds nothing read-only by itself; after a restart it is completed or rolled
 * back (`recover.ts`). `starting` notes a start before it is asked, with its own id, and the
 * start step writes the new session's id into it as soon as the session exists (`created`), so
 * a restart in its middle knows which session the start made.
 *
 * A file that exists but can't be read (cut off, not JSON, a wrong shape) fails closed (final
 * review of the fixes, minor 11): it is never written over, no handoff starts, and every session
 * id found in its text is held read-only (`suspect`), until it is fixed or removed on the
 * computer running the app and the app restarts. One that can't be opened at all (no permission)
 * or names nobody is `blind`: every session that could be a handed-off one is held instead.
 */
export class HandoffBook {
  private readonly file: string;
  private records: HardenHandoffRecord[] = [];
  private intents: HardenHandoffStarting[] = [];
  /** The file exists and couldn't be read. */
  readonly unreadable: boolean;
  /** The session ids an unreadable file names. */
  private readonly named = new Set<string>();
  /**
   * The file exists and names no session that can be read out of it (it couldn't be opened at
   * all, or its text names none): every handed-off or sandbox session is held (`HardenHandoffs`).
   */
  readonly blind: boolean = false;

  constructor(home: string, log?: (message: string) => void) {
    this.file = join(home, HARDEN_HANDOFFS_FILE);
    let text: string | null = null;
    try {
      text = existsSync(this.file) ? readFileSync(this.file, "utf8") : null;
    } catch {
      text = "";
    }
    let parsed: ReturnType<typeof HardenHandoffsFile.safeParse> | null = null;
    if (text !== null) {
      try {
        parsed = HardenHandoffsFile.safeParse(JSON.parse(text));
      } catch {
        parsed = null;
      }
    }
    this.unreadable = text !== null && !parsed?.success;
    if (this.unreadable) {
      for (const match of (text ?? "").matchAll(NAMED_ID)) {
        if (match[1]) this.named.add(match[1]);
      }
      // Nothing could be read (no permission, an I/O error) or it names nobody: which sessions
      // it held can't be known, so every session that could be one is held (N11).
      this.blind = this.named.size === 0;
      log?.(
        `sandboxes: ${HARDEN_HANDOFFS_FILE} couldn't be read; no handoff starts and the ${this.named.size} session(s) it names are held read-only until it is fixed or removed`,
      );
    } else if (parsed?.success) {
      this.records = parsed.data.handoffs;
      this.intents = parsed.data.starting;
    }
  }

  /** An unreadable file names this session: it is held read-only. */
  suspect(sessionId: string): boolean {
    return this.unreadable && this.named.has(sessionId);
  }

  /** The finished handoff that continues `sessionId` elsewhere (it is read-only). */
  continuedAs(sessionId: string): HardenHandoffRecord | undefined {
    return this.records.find((r) => r.from === sessionId && r.done);
  }

  /** The handoff that started `sessionId`. */
  continuedFrom(sessionId: string): HardenHandoffRecord | undefined {
    return this.records.find((r) => r.to === sessionId);
  }

  /** Handoffs whose new session's start hadn't finished when they were last written. */
  unfinished(): HardenHandoffRecord[] {
    return this.records.filter((r) => !r.done);
  }

  /** Starts that were asked for and not yet recorded either way. */
  starting(): HardenHandoffStarting[] {
    return [...this.intents];
  }

  /** A start is about to be asked for: noted first, so a restart in its middle finds it. */
  intend(intent: HardenHandoffStarting): void {
    this.intents = [...this.intents.filter((i) => i.from !== intent.from), intent].slice(-100);
    this.write();
  }

  /** The start with this id made session `to` (from the start step, before the session runs). */
  created(id: string, to: string): void {
    let found = false;
    this.intents = this.intents.map((i) => {
      if (i.id !== id) return i;
      found = true;
      return { ...i, to };
    });
    if (found) this.write();
  }

  /** The start answered (or failed): its note goes. */
  settled(from: string): void {
    if (!this.intents.some((i) => i.from === from)) return;
    this.intents = this.intents.filter((i) => i.from !== from);
    this.write();
  }

  add(record: HardenHandoffRecord): void {
    this.records = [...this.records.filter((r) => r.to !== record.to), record];
    this.intents = this.intents.filter((i) => i.from !== record.from);
    this.write();
  }

  finish(to: string): void {
    this.records = this.records.map((r) => (r.to === to ? { ...r, done: true } : r));
    this.write();
  }

  /** A start that failed: the old session stays as it was. */
  drop(to: string): void {
    this.records = this.records.filter((r) => r.to !== to);
    this.write();
  }

  private write(): void {
    // Never over a file that couldn't be read: what it held would be forgotten.
    if (this.unreadable) return;
    const value: HardenHandoffsFile = {
      version: 1,
      handoffs: this.records.slice(-10_000),
      starting: this.intents,
    };
    writeJsonAtomic(this.file, value);
  }
}
