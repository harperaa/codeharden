import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

interface Entry {
  at: string;
  /** Its create failed or outlived its deadline: whatever exists by this name is removed. */
  abandoned?: boolean;
}

/**
 * The sandboxes this install made on one backend (`<home>/harden-sandboxes/<backend>-created.json`,
 * 0600; names and times only), written before each create (review of C7, I2 and M7):
 * - A sandbox's install label is only a tag, which anyone with access to the provider's project
 *   can set, so a labelled sandbox counts as this install's only when this book names it too;
 *   nothing else is booked, counted against the caps, stopped or removed by this install.
 * - A create that fails or outlives the generic deadline leaves its name here, marked abandoned:
 *   the provider may still make it after the caller gave up, so it is removed (its run booked
 *   first) at once and again by the sweep whenever it shows up.
 *
 * A server from before this book had none: the first listing adopts the labelled sandboxes it
 * finds then (once), so an upgrade doesn't orphan sessions; after that, labels alone never do.
 */
export class CreatedBook {
  private entries: Record<string, Entry> | null;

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
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { names?: unknown };
      const names = parsed.names && typeof parsed.names === "object" ? parsed.names : {};
      const out: Record<string, Entry> = {};
      for (const [name, value] of Object.entries(names as Record<string, Partial<Entry>>)) {
        out[name] = {
          at: typeof value?.at === "string" ? value.at : new Date(0).toISOString(),
          ...(value?.abandoned ? { abandoned: true } : {}),
        };
      }
      return out;
    } catch {
      // Unreadable: nothing is trusted by label until it is written again.
      this.log?.(`sandboxes: ${this.file} couldn't be read; labels alone are trusted for nothing`);
      return {};
    }
  }

  private write(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, `${JSON.stringify({ names: this.entries ?? {} }, null, 2)}\n`, {
        mode: 0o600,
      });
      chmodSync(this.file, 0o600);
    } catch (error) {
      this.log?.(`sandboxes: ${this.file} couldn't be written: ${String(error)}`);
    }
  }

  /** Whether this install made `name` (or adopted it from before the book). */
  has(name: string): boolean {
    return !!this.entries?.[name];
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

  /** It is gone at its provider. */
  delete(name: string): void {
    if (!this.entries?.[name]) return;
    delete this.entries[name];
    this.write();
  }
}
