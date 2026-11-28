import type {
  CloudBackendSettings,
  CloudCredentialField,
  HardenSandboxCredentialView,
  HardenSandboxSecretKey,
} from "@codeden/contracts";
import type { SecretStore } from "../../services/secrets";
import type { CloudDriverEnv, CloudSandboxDriver } from "./driver";
import type { HardenSandboxesStore } from "./settings-store";

/**
 * What the cloud backends are set to: the settings file and the backends' credentials in the
 * keychain. A credential's value is read only for its driver (`env`); everything else asks
 * whether it is set.
 */
export class HardenSandboxesConfig {
  constructor(
    readonly store: HardenSandboxesStore,
    private readonly secrets: SecretStore,
  ) {}

  /** Where credentials are kept: the OS keychain, or memory until the server stops. */
  get keychain(): SecretStore["backend"] {
    return this.secrets.backend;
  }

  /** A driver's settings, or its defaults. */
  settings(driver: Pick<CloudSandboxDriver, "id" | "defaultEnabled">): CloudBackendSettings {
    return this.store.backend(driver.id, driver.defaultEnabled);
  }

  /** What a driver may read: its credentials' values, for its provider's API only. */
  env(): CloudDriverEnv {
    return { secret: (key) => this.secrets.get(key) };
  }

  async isSet(key: HardenSandboxSecretKey): Promise<boolean> {
    return (await this.secrets.get(key)) !== null;
  }

  /** A driver's credential fields, each with whether it is set; never a value. */
  async credentials(
    driver: Pick<CloudSandboxDriver, "credentials">,
  ): Promise<HardenSandboxCredentialView[]> {
    return Promise.all(
      driver.credentials.map(async (field) => ({ ...field, set: await this.isSet(field.key) })),
    );
  }

  /** The credentials a driver needs that aren't set. */
  async missing(driver: Pick<CloudSandboxDriver, "credentials">): Promise<CloudCredentialField[]> {
    const fields = await this.credentials(driver);
    return fields.filter((field) => field.required && !field.set);
  }

  async setCredential(key: HardenSandboxSecretKey, value: string): Promise<void> {
    await this.secrets.set(key, value);
  }

  async removeCredential(key: HardenSandboxSecretKey): Promise<void> {
    await this.secrets.delete(key);
  }
}
