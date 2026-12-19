import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARDEN_KEYCHAIN_SERVICE, type SecretKey } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hardenHomeMark,
  hardenKeychainFor,
  isDefaultHardenHome,
} from "../src/harden/keychain-namespace";
import { KeyringSecretStore, MemorySecretStore } from "../src/services/secrets";

/**
 * The fork's sandbox credentials keep to the installed app's keychain entries only in its default
 * home: a server with another home (`pnpm dev`, a dev preview) writes them under accounts of its
 * own and never touches the installed app's. A recording keyring stands in for the OS keychain.
 */

interface Call {
  op: "get" | "set" | "delete";
  service: string;
  account: string;
}

function recordingKeyring() {
  const calls: Call[] = [];
  const values = new Map<string, string>();
  class Entry {
    constructor(
      private readonly service: string,
      private readonly account: string,
    ) {}
    private get id() {
      return `${this.service}\n${this.account}`;
    }
    async getPassword() {
      calls.push({ op: "get", service: this.service, account: this.account });
      return values.get(this.id) ?? null;
    }
    async setPassword(password: string) {
      calls.push({ op: "set", service: this.service, account: this.account });
      values.set(this.id, password);
    }
    async deletePassword() {
      calls.push({ op: "delete", service: this.service, account: this.account });
      return values.delete(this.id);
    }
  }
  return { store: new KeyringSecretStore(Entry), calls };
}

const FORK_KEY: SecretKey = "harden.vercel.token";
const PROVIDER_KEY: SecretKey = "harden.claude.api-key";
const UPSTREAM_KEY: SecretKey = "openai.apiKey";

let dir: string;
let defaultHome: string;
let otherHome: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeharden-keychain-"));
  defaultHome = join(dir, "user", ".codeharden");
  otherHome = join(dir, "checkout", ".codeden-dev");
  mkdirSync(defaultHome, { recursive: true });
  mkdirSync(otherHome, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the fork's keychain entries per home", () => {
  it("the installed app's default home keeps its entries exactly as they are", async () => {
    const { store, calls } = recordingKeyring();
    const secrets = hardenKeychainFor(store, defaultHome, { defaultHome });
    expect(secrets).toBe(store);
    await secrets.set(FORK_KEY, "real");
    await secrets.get(PROVIDER_KEY);
    await secrets.delete(FORK_KEY);
    expect(calls).toEqual([
      { op: "set", service: HARDEN_KEYCHAIN_SERVICE, account: FORK_KEY },
      { op: "get", service: HARDEN_KEYCHAIN_SERVICE, account: PROVIDER_KEY },
      { op: "delete", service: HARDEN_KEYCHAIN_SERVICE, account: FORK_KEY },
    ]);
  });

  it("is the default home through a link or another case where the file system ignores it", () => {
    const link = join(dir, "linked-home");
    symlinkSync(defaultHome, link, "junction");
    expect(isDefaultHardenHome(link, { defaultHome })).toBe(true);
    expect(
      isDefaultHardenHome(defaultHome.toUpperCase(), { defaultHome, platform: "darwin" }),
    ).toBe(true);
    expect(isDefaultHardenHome(otherHome, { defaultHome })).toBe(false);
  });

  it("another home writes the fork's keys under its own accounts, never the app's", async () => {
    const { store, calls } = recordingKeyring();
    await store.set(FORK_KEY, "the installed app's real token");
    calls.length = 0;
    const secrets = hardenKeychainFor(store, otherHome, { defaultHome });
    expect(secrets).not.toBe(store);
    expect(await secrets.get(FORK_KEY)).toBeNull();
    await secrets.set(FORK_KEY, "a fake value");
    await secrets.set(PROVIDER_KEY, "another fake value");
    await secrets.delete(FORK_KEY);
    const mark = hardenHomeMark(otherHome);
    expect(mark).toMatch(/^[0-9a-f]{12}$/);
    for (const call of calls) {
      expect(call.service).toBe(HARDEN_KEYCHAIN_SERVICE);
      expect(call.account).not.toBe(FORK_KEY);
      expect(call.account).not.toBe(PROVIDER_KEY);
      expect(call.account.endsWith(`@home-${mark}`)).toBe(true);
    }
    // The installed app's own entry is still there, untouched.
    expect(await store.get(FORK_KEY)).toBe("the installed app's real token");
    // Two other homes don't share entries either.
    const third = join(dir, "preview");
    mkdirSync(third);
    expect(hardenHomeMark(third)).not.toBe(mark);
  });

  it("leaves upstream's own keys and a store in memory alone", async () => {
    const { store, calls } = recordingKeyring();
    const secrets = hardenKeychainFor(store, otherHome, { defaultHome });
    await secrets.set(UPSTREAM_KEY, "x");
    await secrets.get(UPSTREAM_KEY);
    expect(calls.map((c) => c.account)).toEqual([UPSTREAM_KEY, UPSTREAM_KEY]);
    const memory = new MemorySecretStore();
    expect(hardenKeychainFor(memory, otherHome, { defaultHome })).toBe(memory);
  });
});
