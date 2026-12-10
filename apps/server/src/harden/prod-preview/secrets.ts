import {
  HARDEN_PREVIEW_SECRETS_ENV,
  HARDEN_PREVIEW_SECRETS_NONE,
  HardenPreviewSecretsRead,
  isHardenSandboxSecretKey,
  type SecretKey,
} from "@codeden/contracts";
import { MemorySecretStore, type SecretStore } from "../../services/secrets";
import { namespacedAccount } from "../keychain-namespace";

/**
 * The secret store of a server started as a prod preview (`docs/codeharden-prod-preview.md`,
 * "Credentials"). The app that starts a preview says in `CODEHARDEN_PREVIEW_SECRETS` what it may
 * use; any other server (the variable unset) keeps `store` as it is.
 *
 * - `none`: an in-memory store. Nothing is read from the keychain and nothing is written there.
 * - `read:default` / `read:<home mark>`: the installed home's entries, read only. The fork's keys
 *   are read under that home's accounts (`keychain-namespace.ts`; none for the default home);
 *   every write and delete stays in memory and never reaches the keychain.
 *
 * A value it doesn't know is treated as `none`. This is what the built code does when it is
 * honest; it can't keep code that ignores it from the keychain (the plan's threat notes).
 */
export function hardenPreviewSecrets(
  store: SecretStore,
  env: NodeJS.ProcessEnv = process.env,
): SecretStore {
  const value = env[HARDEN_PREVIEW_SECRETS_ENV];
  if (value === undefined) return store;
  if (value === HARDEN_PREVIEW_SECRETS_NONE || !HardenPreviewSecretsRead.safeParse(value).success) {
    return new MemorySecretStore();
  }
  const mark = value.slice("read:".length);
  return readOnlySecrets(store, mark === "default" ? null : mark);
}

/** Reads `keychain` (the fork's keys under `mark`'s accounts); writes go to memory only. */
export function readOnlySecrets(keychain: SecretStore, mark: string | null): SecretStore {
  const written = new Map<SecretKey, string | null>();
  const account = (key: SecretKey): SecretKey =>
    mark && isHardenSandboxSecretKey(key) ? (namespacedAccount(key, mark) as SecretKey) : key;
  return {
    // Not the keychain's own store, so the fork's namespacing doesn't wrap it again.
    backend: "memory",
    async get(key) {
      if (written.has(key)) return written.get(key) ?? null;
      return keychain.get(account(key));
    },
    async set(key, value) {
      written.set(key, value);
    },
    async delete(key) {
      written.set(key, null);
    },
  };
}
