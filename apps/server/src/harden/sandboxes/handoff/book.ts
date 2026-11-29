import { chmodSync } from "node:fs";
import { join } from "node:path";
import {
  type HardenHandoffRecord,
  type HardenHandoffStarting,
  HardenHandoffsFile,
} from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../../json-file";

/** The file's name in the server's home. */
export const HARDEN_HANDOFFS_FILE = "harden-handoffs.json";

/**
 * `<home>/harden-handoffs.json` (phase C10): which session continues which, so a handed-over
 * session stays read-only with its link across restarts. Ids, backend ids, titles and times only
 * (mode 0600). A record whose new session's start didn't finish (`done: false`) holds nothing
 * read-only by itself; after a restart it is completed or rolled back (`recover.ts`). `starting`
 * notes a start before it is asked, so a restart in its middle still finds the new session.
 */
export class HandoffBook {
  private readonly file: string;
  private records: HardenHandoffRecord[];
  private intents: HardenHandoffStarting[];

  constructor(home: string, log?: (message: string) => void) {
    this.file = join(home, HARDEN_HANDOFFS_FILE);
    const raw = readJsonFile(this.file);
    const parsed = HardenHandoffsFile.safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      log?.(`sandboxes: ${HARDEN_HANDOFFS_FILE} couldn't be read; no session is held read-only`);
    }
    this.records = parsed.success ? parsed.data.handoffs : [];
    this.intents = parsed.success ? parsed.data.starting : [];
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
    const value: HardenHandoffsFile = {
      version: 1,
      handoffs: this.records.slice(-10_000),
      starting: this.intents,
    };
    writeJsonFile(this.file, value, 0o600);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
  }
}
