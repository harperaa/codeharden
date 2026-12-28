import { chmodSync } from "node:fs";
import { join } from "node:path";
import {
  type HardenEndpointSettings,
  type HardenKeyDelivery,
  HardenSignInFile,
  type HardenSignInUse,
} from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../../json-file";

/** The file's name in the server's home. */
export const HARDEN_SIGN_IN_FILE = "harden-sandbox-sign-in.json";

/**
 * `<home>/harden-sandbox-sign-in.json` (phase C6): per provider, which credential sandboxes use
 * and when each stored one was saved. It names options and times only: the values are in the
 * keychain. Only the server reads and writes it (mode 0600); a file this build can't read counts
 * as empty, so every provider is then at its default and nothing counts as stored.
 */
export class HardenSignInStore {
  readonly file: string;
  private value: HardenSignInFile;

  constructor(home: string, log?: (message: string) => void) {
    this.file = join(home, HARDEN_SIGN_IN_FILE);
    const raw = readJsonFile(this.file);
    const parsed = HardenSignInFile.safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      log?.(`sandboxes: ${HARDEN_SIGN_IN_FILE} couldn't be read; no sign-in counts as stored`);
    }
    this.value = parsed.success ? parsed.data : { providers: {} };
  }

  private entry(provider: string) {
    return (
      this.value.providers[provider] ?? {
        use: "default",
        storedAt: {},
        delivery: "link" as HardenKeyDelivery,
        swapSeenAt: {},
      }
    );
  }

  /** When a real turn showed the option's key swapped at the proxy (minor 3); null until then. */
  swapSeenAt(provider: string, option: string): string | null {
    return this.entry(provider).swapSeenAt?.[option] ?? null;
  }

  swapSeen(provider: string, option: string, at: string): void {
    const entry = this.entry(provider);
    if (entry.swapSeenAt?.[option]) return;
    this.value.providers[provider] = {
      ...entry,
      swapSeenAt: { ...(entry.swapSeenAt ?? {}), [option]: at },
    };
    this.write();
  }

  /** How the provider's API key reaches a sandbox that can inject it (C8). */
  delivery(provider: string): HardenKeyDelivery {
    return this.entry(provider).delivery;
  }

  setDelivery(provider: string, delivery: HardenKeyDelivery): void {
    const entry = this.entry(provider);
    this.value.providers[provider] = { ...entry, delivery };
    this.write();
  }

  /** Which credential the provider's sandboxes use: `default` or one option. */
  use(provider: string): HardenSignInUse {
    return this.entry(provider).use;
  }

  /** When the option was stored for sandboxes; null when it isn't. */
  storedAt(provider: string, option: string): string | null {
    return this.entry(provider).storedAt[option] ?? null;
  }

  setUse(provider: string, use: HardenSignInUse): void {
    const entry = this.entry(provider);
    this.value.providers[provider] = { ...entry, use };
    this.write();
  }

  stored(provider: string, option: string, at: string): void {
    const entry = this.entry(provider);
    // A new key hasn't been seen swapped yet.
    const swapSeenAt = { ...(entry.swapSeenAt ?? {}) };
    delete swapSeenAt[option];
    this.value.providers[provider] = {
      ...entry,
      storedAt: { ...entry.storedAt, [option]: at },
      swapSeenAt,
    };
    this.write();
  }

  /** OpenCode's OpenAI-compatible endpoint's settings (never its key); null until saved. */
  endpoint(provider: string): HardenEndpointSettings | null {
    return this.entry(provider).endpoint ?? null;
  }

  setEndpoint(provider: string, endpoint: HardenEndpointSettings | null): void {
    const { endpoint: _old, ...entry } = this.entry(provider);
    this.value.providers[provider] = endpoint ? { ...entry, endpoint } : entry;
    this.write();
  }

  removed(provider: string, option: string): void {
    const entry = this.entry(provider);
    const storedAt = { ...entry.storedAt };
    delete storedAt[option];
    this.value.providers[provider] = { ...entry, storedAt };
    this.write();
  }

  private write(): void {
    writeJsonFile(this.file, this.value, 0o600);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
  }
}
