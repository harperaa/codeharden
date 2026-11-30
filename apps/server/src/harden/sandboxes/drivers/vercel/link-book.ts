import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Entry {
  /** The `runner-link` command holding the link now. */
  link: string | null;
  /** The runner's own command. */
  runner: string | null;
}

/**
 * Each Vercel sandbox's current link and runner command ids (`<home>/harden-sandboxes/vercel/
 * links.json`, mode 0600): names and command ids only. A dropped link leaves its `runner-link`
 * running with its stdin open, so the next link kills it first (design §4), also after a server
 * restart, which is why the ids are kept on disk.
 */
export class LinkBook {
  private readonly file: string;
  private entries: Record<string, Entry>;

  constructor(
    private readonly root: string,
    private readonly log?: (message: string) => void,
  ) {
    this.file = join(root, "links.json");
    this.entries = this.read();
  }

  private read(): Record<string, Entry> {
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object") return {};
      const out: Record<string, Entry> = {};
      for (const [name, value] of Object.entries(parsed as Record<string, Partial<Entry>>)) {
        out[name] = {
          link: typeof value?.link === "string" ? value.link : null,
          runner: typeof value?.runner === "string" ? value.runner : null,
        };
      }
      return out;
    } catch {
      return {};
    }
  }

  private write(): void {
    try {
      mkdirSync(this.root, { recursive: true });
      writeFileSync(this.file, `${JSON.stringify(this.entries, null, 2)}\n`, { mode: 0o600 });
      chmodSync(this.file, 0o600);
    } catch (error) {
      this.log?.(`vercel: the link book couldn't be written: ${String(error)}`);
    }
  }

  link(name: string): string | null {
    return this.entries[name]?.link ?? null;
  }

  runner(name: string): string | null {
    return this.entries[name]?.runner ?? null;
  }

  setLink(name: string, id: string | null): void {
    this.entries[name] = { runner: this.runner(name), link: id };
    this.write();
  }

  setRunner(name: string, id: string): void {
    this.entries[name] = { link: this.link(name), runner: id };
    this.write();
  }

  /** The sandbox stopped or is gone: its processes went with it. */
  forget(name: string): void {
    if (!(name in this.entries)) return;
    delete this.entries[name];
    this.write();
  }
}
