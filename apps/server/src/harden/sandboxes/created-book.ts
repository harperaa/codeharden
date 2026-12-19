import { existsSync, readFileSync, renameSync } from "node:fs";
import { writeJsonAtomic } from "./atomic-file";

interface Entry {
  at: string;
  /** Its create failed or outlived its deadline: whatever exists by this name is removed. */
  abandoned?: boolean;
}

/** How long an abandoned name that never showed up is kept: no create takes longer. */
const ABANDONED_KEEP_MS = 7 * 24 * 3_600_000;

/**
 * The sandboxes this install made on one backend (`<home>/harden-sandboxes/<backend>-created.json`,
 * 0600; names and times only), written before each create (review of C7, I2 and M7):
 * - A sandbox's install label is only a tag, which anyone with access to the provider's project
 *   can set, so a labelled sandbox counts as this install's only when this book names it too;
 *   nothing else is booked, counted against the caps, stopped or removed by this install.
 * - A create that fails or outlives the generic deadline leaves its name here, marked abandoned:
 *   the provider may still make it after the caller gave up, so it is removed (its run booked
 *   first) at once, and again by the lifecycle's tick whenever it shows up. A name that never
 *   shows up is dropped after a week.
 *
 * A server from before this book had none: the first listing adopts the labelled sandboxes it
 * finds then (once), so an upgrade doesn't orphan sessions; after that, labels alone never do.
 *
 * It is written whole (`writeJsonAtomic`), never cut off (final review, minor 7). A file that
 * still can't be read is set aside and the book turns **suspect**, which it stays (written in the
 * file, so a restart keeps it): every sandbox with this install's label then counts as this
 * install's (booked, counted against the caps, stopped when no live session uses it, and, like
 * every sandbox the sweep finds with the sign-in test's project label, deleted with its disk when
 * it carries that label too), instead of none, so real sandboxes are never left running
 * unmanaged; the page says so. Names the server's own runner records hold are trusted again
 * (`reconcile`); the book leaves the suspect state only once no labelled sandbox it doesn't know
 * is left, so one such sandbox (made by anyone with the provider project's access who copied the
 * label, or one whose runner record is gone) keeps it suspect until it is deleted: the guide's
 * advice is a provider project of this install's own.
 */
export class CreatedBook {
  private entries: Record<string, Entry> | null;
  /** When the book was found unreadable; null while it is sound. */
  private suspectSince: string | null = null;

  constructor(
    private readonly file: string,
    private readonly log?: (message: string) => void,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.entries = this.read();
  }

  private read(): Record<string, Entry> | null {
    if (!existsSync(this.file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as {
        names?: unknown;
        suspectSince?: unknown;
      };
      const names = parsed.names && typeof parsed.names === "object" ? parsed.names : {};
      const out: Record<string, Entry> = {};
      for (const [name, value] of Object.entries(names as Record<string, Partial<Entry>>)) {
        out[name] = {
          at: typeof value?.at === "string" ? value.at : new Date(0).toISOString(),
          ...(value?.abandoned ? { abandoned: true } : {}),
        };
      }
      if (typeof parsed.suspectSince === "string") this.suspectSince = parsed.suspectSince;
      return out;
    } catch {
      // Unreadable: set aside, and every labelled sandbox is this install's until known again.
      this.suspectSince = new Date(this.now()).toISOString();
      try {
        renameSync(this.file, `${this.file}.unreadable-${this.now()}`);
      } catch {
        // Left where it is; the next write replaces it.
      }
      this.log?.(
        `sandboxes: ${this.file} couldn't be read; set aside, and every sandbox with this install's label is treated as its own until it is known again`,
      );
      const out: Record<string, Entry> = {};
      this.entries = out;
      this.write();
      return out;
    }
  }

  private write(): void {
    try {
      writeJsonAtomic(this.file, {
        names: this.entries ?? {},
        ...(this.suspectSince ? { suspectSince: this.suspectSince } : {}),
      });
    } catch (error) {
      this.log?.(`sandboxes: ${this.file} couldn't be written: ${String(error)}`);
    }
  }

  /** Whether this install made `name` (or adopted it from before the book). */
  has(name: string): boolean {
    return !!this.entries?.[name];
  }

  /** When the book was found unreadable, while it is suspect; null otherwise. */
  get unreadableSince(): string | null {
    return this.suspectSince;
  }

  /** It isn't in the book, but the book is suspect: a labelled sandbox counts as this install's. */
  isSuspect(name: string): boolean {
    return this.suspectSince !== null && !this.has(name);
  }

  /** Whether a labelled sandbox is this install's: in the book, or the book is suspect. */
  owns(name: string): boolean {
    return this.has(name) || this.suspectSince !== null;
  }

  /**
   * A listing's labelled names, and the names the server's own runner records hold: the latter
   * are this install's (only this server makes records), so they are booked if missing. A
   * suspect book whose listing holds no unknown name is sound again.
   */
  reconcile(labelled: string[], recorded: string[]): void {
    let changed = false;
    const at = new Date(this.now()).toISOString();
    const entries = this.entries ?? {};
    for (const name of recorded) {
      if (!labelled.includes(name) || entries[name]) continue;
      entries[name] = { at };
      changed = true;
    }
    this.entries = entries;
    if (this.suspectSince && labelled.every((name) => entries[name])) {
      this.suspectSince = null;
      changed = true;
      this.log?.(`sandboxes: ${this.file} is sound again`);
    }
    // An abandoned name that never showed up in a week is dropped.
    for (const [name, entry] of Object.entries(entries)) {
      if (!entry.abandoned || labelled.includes(name)) continue;
      if (this.now() - Date.parse(entry.at) > ABANDONED_KEEP_MS) {
        delete entries[name];
        changed = true;
      }
    }
    if (changed) this.write();
  }

  /** The first listing of a server that never had a book adopts what it finds; then never. */
  adoptOnce(names: string[]): void {
    if (this.entries !== null) return;
    const at = new Date(this.now()).toISOString();
    this.entries = Object.fromEntries(names.map((name) => [name, { at }]));
    this.write();
  }

  /** Before a create: the name it will have. */
  add(name: string): void {
    this.entries = { ...(this.entries ?? {}), [name]: { at: new Date(this.now()).toISOString() } };
    this.write();
  }

  abandon(name: string): void {
    const entries = this.entries ?? {};
    entries[name] = {
      at: entries[name]?.at ?? new Date(this.now()).toISOString(),
      abandoned: true,
    };
    this.entries = entries;
    this.write();
  }

  isAbandoned(name: string): boolean {
    return !!this.entries?.[name]?.abandoned;
  }

  /** The names whose create was abandoned (removed whenever they show up). */
  abandoned(): string[] {
    return Object.entries(this.entries ?? {})
      .filter(([, entry]) => entry.abandoned)
      .map(([name]) => name);
  }

  /** The names it holds whose create wasn't abandoned: sandboxes this install made. */
  names(): string[] {
    return Object.entries(this.entries ?? {})
      .filter(([, entry]) => !entry.abandoned)
      .map(([name]) => name);
  }

  /** It is gone at its provider. */
  delete(name: string): void {
    if (!this.entries?.[name]) return;
    delete this.entries[name];
    this.write();
  }
}
