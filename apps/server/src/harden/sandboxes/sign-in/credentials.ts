import {
  HARDEN_PROVIDER_SIGN_IN,
  HardenEndpointSettings,
  type HardenKeyDelivery,
  type HardenKeyDeliveryView,
  type HardenProviderSignIn,
  type HardenProviderSignInSpec,
  type HardenSignInHolder,
  type HardenSignInOption,
  type HardenSignInTest,
  type HardenSignInTested,
  type HardenSignInUse,
  hardenEndpointEnv,
  hardenEndpointHost,
  hardenSignInSpec,
  hardenSignInTested,
  hardenSignInTestIsCurrent,
  type ProviderInfo,
  tidyPastedSecret,
} from "@codeden/contracts";
import { badRequest, notFound, ServiceError } from "../../../services/errors";
import type { SecretStore } from "../../../services/secrets";
import type { HardenSignInStore } from "./store";

/** What a provider in a sandbox signs in with now, or why it can't. */
export interface SignInChoice {
  option: HardenSignInOption | null;
  reason: string | null;
}

const DAY = 24 * 60 * 60_000;
/** A stored credential that expires on its own is flagged a month before it does. */
const REMIND_MS = 30 * DAY;

/** Why a provider can't run in a sandbox: the picker's reason (its link opens the page). */
export function noSignInReason(label: string): string {
  return `${label} has no sign-in for sandboxes yet`;
}

/** The picker's fix for it. */
export const SIGN_IN_FIX = "Add one under Settings › Sandboxes › Provider sign-in";

/**
 * Provider credentials for sandboxes (`docs/codeharden-cloud-sandboxes.md` §9.2, phase C6). The
 * values live only in the keychain and are read only to be sent to a sandbox's runner for the
 * session's own provider (`credentials-delivery.ts`) or to its throwaway test; the page learns
 * whether each is stored, never what it is. Which one a provider uses, and whether it can run in
 * a sandbox at all, is decided from the sign-in file, without asking the keychain, so a start's
 * check stays synchronous.
 *
 * Claude Code's default (the owner's decision, 2026-11-28): the subscription token when one is
 * stored, else the API key; a person may pick one of them instead, and then only that one is used.
 */
export class ProviderSignIn {
  constructor(
    private readonly deps: {
      secrets: SecretStore;
      store: HardenSignInStore;
      now: () => number;
      log?: (message: string) => void;
    },
  ) {}

  /** The provider's row in the table, or a 404 for one that can't sign in in sandboxes. */
  spec(provider: string): HardenProviderSignInSpec {
    const spec = hardenSignInSpec(provider);
    if (!spec) throw notFound(`${provider} can't sign in inside a sandbox`, "unknown_provider");
    return spec;
  }

  private option(spec: HardenProviderSignInSpec, id: string): HardenSignInOption {
    const option = spec.options.find((o) => o.id === id);
    if (!option) throw notFound(`${spec.label} has no "${id}" sign-in`, "unknown_option");
    return option;
  }

  /** Its key is stored, and for an endpoint option its settings are too. */
  private isStored(provider: string, option: HardenSignInOption): boolean {
    if (option.endpoint && !this.deps.store.endpoint(provider)) return false;
    return this.deps.store.storedAt(provider, option.id) !== null;
  }

  /** The endpoint's saved settings (OpenCode's OpenAI-compatible option); null until saved. */
  endpoint(provider: string): HardenEndpointSettings | null {
    return this.deps.store.endpoint(provider);
  }

  /**
   * Save the endpoint's settings for the provider's endpoint option. This computer only (the route
   * checks). The settings are parsed again here, so a URL the schema refuses never gets in.
   */
  setEndpoint(provider: string, settings: HardenEndpointSettings): void {
    const spec = this.spec(provider);
    const option = spec.options.find((o) => o.endpoint);
    if (!option) throw notFound(`${spec.label} has no endpoint to set`, "unknown_option");
    this.deps.store.setEndpoint(provider, HardenEndpointSettings.parse(settings));
    this.deps.log?.(`sandboxes: ${spec.label}: ${option.label} settings saved`);
  }

  /**
   * The hosts a restricted sandbox of the provider's sessions allows for its API (§9.3): the
   * endpoint's own host when the option in use is an endpoint, else the row's `apiHosts`.
   */
  apiHosts(provider: string): readonly string[] {
    const spec = hardenSignInSpec(provider);
    if (!spec) return [];
    const { option } = this.choice(provider);
    const endpoint = option?.endpoint ? this.deps.store.endpoint(provider) : null;
    return endpoint ? [hardenEndpointHost(endpoint)] : spec.apiHosts;
  }

  /** What a sign-in test started now is sent: the option in use, its key's age and endpoint. */
  tested(provider: string): HardenSignInTested | null {
    const { option } = this.choice(provider);
    if (!option) return null;
    return hardenSignInTested({
      id: option.id,
      storedAt: this.deps.store.storedAt(provider, option.id),
      ...(option.endpoint ? { endpoint: { settings: this.deps.store.endpoint(provider) } } : {}),
    });
  }

  /** Which option the provider's sandboxes use now, or why none can be. */
  choice(provider: string): SignInChoice {
    const spec = hardenSignInSpec(provider);
    if (!spec) return { option: null, reason: `${provider} can't sign in inside a sandbox` };
    const use = this.deps.store.use(provider);
    if (use !== "default") {
      const chosen = spec.options.find((o) => o.id === use);
      if (chosen && this.isStored(provider, chosen)) return { option: chosen, reason: null };
      const label = chosen?.label ?? use;
      return {
        option: null,
        reason: chosen?.endpoint
          ? `${spec.label} is set to use only: ${label}, in sandboxes, and its settings or key aren't stored`
          : `${spec.label} is set to use only: ${label}, in sandboxes, and none is stored`,
      };
    }
    const first = spec.options.find((o) => this.isStored(provider, o));
    return first
      ? { option: first, reason: null }
      : { option: null, reason: noSignInReason(spec.label) };
  }

  /**
   * Why a session of `provider` can't start in a sandbox, or null when it can: a provider that
   * needs no sign-in always can; one with a row needs a stored credential; one the table doesn't
   * know can't, when the home runner says it needs a sign-in (unknown there, the sandbox's own
   * runner decides, as upstream's rule does).
   */
  refusal(
    provider: string,
    info?: Pick<ProviderInfo, "capabilities" | "displayName">,
  ): string | null {
    if (info?.capabilities.credentialFree) return null;
    const spec = hardenSignInSpec(provider);
    if (!spec) return info ? `${info.displayName} can't sign in inside a sandbox` : null;
    return this.choice(provider).reason;
  }

  /**
   * The variables the provider's processes get in a sandbox, read from the keychain now; null
   * when it has none to send. A stored entry the keychain lost is forgotten, so the page and
   * the picker say it is missing.
   */
  async envFor(provider: string): Promise<Record<string, string> | null> {
    const { option } = this.choice(provider);
    if (!option) return null;
    const value = await this.deps.secrets.get(option.key);
    if (value === null) {
      this.deps.store.removed(provider, option.id);
      this.deps.log?.(`sandboxes: ${provider}: its ${option.label} is gone from the keychain`);
      return null;
    }
    if (option.endpoint) {
      // Checked by `choice`: an endpoint option is in use only with its settings saved.
      const settings = this.deps.store.endpoint(provider);
      return settings ? hardenEndpointEnv(settings, value) : null;
    }
    return Object.fromEntries(option.env.map((name) => [name, value]));
  }

  /** Every value stored for sandboxes, to hide wherever one might show (the runner log, C8). */
  async knownValues(): Promise<string[]> {
    const keys = HARDEN_PROVIDER_SIGN_IN.flatMap((spec) => spec.options.map((o) => o.key));
    const values = await Promise.all(
      keys.map((key) => this.deps.secrets.get(key).catch(() => null)),
    );
    return values.filter((v): v is string => typeof v === "string" && v.length > 0);
  }

  /**
   * Keep a credential for the provider's sandboxes. This computer only (the route checks). A
   * value of a known shape is tidied as the page tidies a paste (a token copied from a terminal
   * with a line break inside still works); the error never quotes it.
   */
  async set(provider: string, optionId: string, value: string): Promise<void> {
    const spec = this.spec(provider);
    const option = this.option(spec, optionId);
    const stored = option.shape ? tidyPastedSecret(value, option.shape).value : value;
    if (!stored) throw badRequest(`The ${option.label} is empty once its spaces are removed`);
    await this.deps.secrets.set(option.key, stored);
    this.deps.store.stored(provider, option.id, new Date(this.deps.now()).toISOString());
    this.deps.log?.(`sandboxes: ${spec.label}: ${option.label} for sandboxes set`);
  }

  async remove(provider: string, optionId: string): Promise<void> {
    const spec = this.spec(provider);
    const option = this.option(spec, optionId);
    await this.deps.secrets.delete(option.key);
    this.deps.store.removed(provider, option.id);
    this.deps.log?.(`sandboxes: ${spec.label}: ${option.label} for sandboxes removed`);
  }

  /** How the provider's API key reaches a sandbox that can inject it (C8). */
  delivery(provider: string): HardenKeyDelivery {
    return this.deps.store.delivery(provider);
  }

  /** When a real turn showed this option's key swapped at the proxy (minor 3); null until then. */
  swapSeenAt(provider: string, option: string): string | null {
    return this.deps.store.swapSeenAt(provider, option);
  }

  /** A real turn showed it: recorded once per stored key. */
  swapSeen(provider: string, option: string, at: string): void {
    this.deps.store.swapSeen(provider, option, at);
  }

  /** Choose how the provider's key is delivered. This computer only (the route checks). */
  setDelivery(provider: string, mode: HardenKeyDelivery): void {
    const spec = this.spec(provider);
    this.deps.store.setDelivery(provider, mode);
    this.deps.log?.(`sandboxes: ${spec.label}: key delivery set to ${mode}`);
  }

  setUse(provider: string, use: HardenSignInUse): void {
    const spec = this.spec(provider);
    if (use !== "default") this.option(spec, use);
    this.deps.store.setUse(provider, use);
  }

  /** Each provider's row: what is stored (checked in the keychain), what is used, who holds it. */
  async view(
    holders: (provider: string) => HardenSignInHolder[],
    tests: (provider: string) => HardenSignInTest | null,
    opts: { fake: boolean; delivery?: (provider: string) => HardenKeyDeliveryView },
  ): Promise<HardenProviderSignIn[]> {
    // The scripted keyed provider is listed only where its runners load (the Fake provider on).
    const specs = HARDEN_PROVIDER_SIGN_IN.filter((spec) => opts.fake || !spec.check.scripted);
    return Promise.all(
      specs.map(async (spec) => {
        const options = await Promise.all(
          spec.options.map(async (option) => {
            const set = (await this.deps.secrets.get(option.key)) !== null;
            if (!set && this.deps.store.storedAt(spec.provider, option.id) !== null) {
              this.deps.store.removed(spec.provider, option.id);
            }
            const storedAt = set ? this.deps.store.storedAt(spec.provider, option.id) : null;
            const expires =
              storedAt && option.lifetimeDays
                ? Date.parse(storedAt) + option.lifetimeDays * DAY
                : null;
            return {
              id: option.id,
              label: option.label,
              env: [...option.env],
              help: option.help,
              set,
              storedAt,
              expiresAt: expires === null ? null : new Date(expires).toISOString(),
              expiringSoon: expires !== null && expires - this.deps.now() <= REMIND_MS,
              makeCommand: option.makeCommand ?? null,
              ...(option.endpoint
                ? { endpoint: { settings: this.deps.store.endpoint(spec.provider) } }
                : {}),
            };
          }),
        );
        const choice = this.choice(spec.provider);
        // A test's result shows only while it is about the sign-in in use now: one of another
        // option, an older key or another endpoint (or one that finished after a change) doesn't.
        const now = hardenSignInTested(options.find((o) => o.id === choice.option?.id));
        const lastTest = tests(spec.provider);
        return {
          provider: spec.provider,
          label: spec.label,
          options,
          use: this.deps.store.use(spec.provider),
          using: choice.option?.id ?? null,
          reason: choice.reason,
          holders: holders(spec.provider),
          lastTest: hardenSignInTestIsCurrent(lastTest, now) ? lastTest : null,
          delivery: opts.delivery?.(spec.provider) ?? {
            mode: this.delivery(spec.provider),
            proxy: "not_offered" as const,
            reason: "No backend here can inject keys at its proxy",
            note: null,
            backends: [],
            swapSeenAt: null,
          },
        };
      }),
    );
  }
}

/** Refuse a provider that can't sign in inside a sandbox (400, with where to fix it). */
export function assertSignedIn(
  signIn: ProviderSignIn,
  provider: string,
  info?: Pick<ProviderInfo, "capabilities" | "displayName">,
): void {
  const reason = signIn.refusal(provider, info);
  if (reason) {
    throw new ServiceError(400, "sandbox_credentials_unavailable", `${reason}. ${SIGN_IN_FIX}`);
  }
}

/**
 * The provider as upstream's sandbox rule should see it once `assertSignedIn` passed: its
 * credential reaches the sandbox over the link, so upstream's "needs no credentials" holds.
 */
export function signedIn<P extends { capabilities: ProviderInfo["capabilities"] }>(provider: P): P {
  return { ...provider, capabilities: { ...provider.capabilities, credentialFree: true } };
}

/** A `use` a request sent that isn't the default or one of the provider's options. */
export function assertUse(spec: HardenProviderSignInSpec, use: string): void {
  if (use !== "default" && !spec.options.some((o) => o.id === use)) {
    throw badRequest(`${spec.label} has no "${use}" sign-in`, "unknown_option");
  }
}
