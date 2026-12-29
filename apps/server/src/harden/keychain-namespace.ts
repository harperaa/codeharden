import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { HARDEN_HOME_DIRNAME, isHardenSandboxSecretKey, type SecretKey } from "@codeden/contracts";
import { KeyringSecretStore, type SecretStore } from "../services/secrets";

/**
 * The fork's sandbox credentials in the OS keychain, kept apart per home. Every server from this
 * product shares one keychain service (`HARDEN_KEYCHAIN_SERVICE`), so a server started from source
 * with another home (`pnpm dev`, a dev preview, a test run on the real keychain) would read and
 * write the installed app's own entries: a fake test value could replace a real sign-in. Only the
 * installed app's default home (`~/<HARDEN_HOME_DIRNAME>`, as `resolveHome` resolves it) keeps the
 * entries it has always had; any other home gets entries of its own for the fork's keys
 * (`HARDEN_SANDBOX_SECRET_KEYS`): the same service, the account `<key>@home-<hash of the home>`.
 * Nothing is moved or copied. Upstream's own keys pass through unchanged, and an in-memory store
 * (`MemorySecretStore`, or any store that isn't the keychain) is returned as it is.
 */

/** How a home's own keychain accounts are marked: `<key>@home-<12 hex digits>`. */
const ACCOUNT_MARK = "@home-";

/** The path as the file system names it: links followed, up to the first part that exists. */
function realPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(realPath(parent), basename(absolute));
  }
}

/** Case doesn't tell two folders apart on macOS's and Windows' usual file systems. */
function comparable(path: string, platform: NodeJS.Platform): string {
  const real = realPath(path);
  return platform === "darwin" || platform === "win32" ? real.toLowerCase() : real;
}

/** Whether `home` is the installed app's default home. */
export function isDefaultHardenHome(
  home: string,
  opts: { defaultHome?: string; platform?: NodeJS.Platform } = {},
): boolean {
  const platform = opts.platform ?? process.platform;
  const defaultHome = opts.defaultHome ?? join(homedir(), HARDEN_HOME_DIRNAME);
  return comparable(home, platform) === comparable(defaultHome, platform);
}

/** The short, stable mark of a home: 12 hex digits of the sha256 of its real path. */
export function hardenHomeMark(home: string, platform: NodeJS.Platform = process.platform): string {
  return createHash("sha256").update(comparable(home, platform), "utf8").digest("hex").slice(0, 12);
}

/** The keychain account a fork's key gets in a home other than the default one. */
export function namespacedAccount(key: SecretKey, mark: string): string {
  return `${key}${ACCOUNT_MARK}${mark}`;
}

/**
 * The store the fork's sandbox code uses for `home`: `secrets` itself for the default home or a
 * store that isn't the keychain; otherwise the keychain with the fork's keys under accounts of
 * this home's own.
 */
export function hardenKeychainFor(
  secrets: SecretStore,
  home: string,
  opts: { defaultHome?: string; platform?: NodeJS.Platform } = {},
): SecretStore {
  if (!(secrets instanceof KeyringSecretStore)) return secrets;
  if (isDefaultHardenHome(home, opts)) return secrets;
  const mark = hardenHomeMark(home, opts.platform);
  // The keychain store takes the key as its account name, so a fork's key goes in under its
  // namespaced name; nothing else reads these accounts.
  const account = (key: SecretKey): SecretKey =>
    isHardenSandboxSecretKey(key) ? (namespacedAccount(key, mark) as SecretKey) : key;
  return {
    backend: secrets.backend,
    get: (key) => secrets.get(account(key)),
    set: (key, value) => secrets.set(account(key), value),
    delete: (key) => secrets.delete(account(key)),
  };
}
