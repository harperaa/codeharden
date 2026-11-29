import { chmodSync } from "node:fs";
import { join } from "node:path";
import { type HardenHandoffRecord, HardenHandoffsFile } from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../../json-file";

/** The file's name in the server's home. */
export const HARDEN_HANDOFFS_FILE = "harden-handoffs.json";

/**
 * `<home>/harden-handoffs.json` (phase C10): which session continues which, so a handed-over
 * session stays read-only with its link across restarts. Ids, backend ids and times only (mode
 * 0600). A record whose new session's start didn't finish (`done: false`) blocks nothing: the
 * old session stays usable, and a later handoff replaces it.
 */
export class HandoffBook {
  private readonly file: string;
  private records: HardenHandoffRecord[];

  constructor(home: string, log?: (message: string) => void) {
    this.file = join(home, HARDEN_HANDOFFS_FILE);
    const raw = readJsonFile(this.file);
    const parsed = HardenHandoffsFile.safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      log?.(`sandboxes: ${HARDEN_HANDOFFS_FILE} couldn't be read; no session is held read-only`);
    }
    this.records = parsed.success ? parsed.data.handoffs : [];
  }

  /** The finished handoff that continues `sessionId` elsewhere (it is read-only). */
  continuedAs(sessionId: string): HardenHandoffRecord | undefined {
    return this.records.find((r) => r.from === sessionId && r.done);
  }

  /** The handoff that started `sessionId`. */
  continuedFrom(sessionId: string): HardenHandoffRecord | undefined {
    return this.records.find((r) => r.to === sessionId);
  }

  add(record: HardenHandoffRecord): void {
    this.records = [...this.records.filter((r) => r.to !== record.to), record];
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
    const value: HardenHandoffsFile = { version: 1, handoffs: this.records.slice(-10_000) };
    writeJsonFile(this.file, value, 0o600);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
  }
}
