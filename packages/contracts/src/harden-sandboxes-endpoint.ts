import { z } from "zod";
import { isPlainHostname } from "./harden-sandboxes-network";
import type { Settings } from "./settings";

/**
 * OpenCode's OpenAI-compatible endpoint in sandboxes (`docs/codeharden-cloud-sandboxes.md` §9.2,
 * "OpenCode's own endpoint"): a third way for OpenCode to sign in inside a sandbox, for an
 * inference API of the person's own that speaks OpenAI's protocol. Its API key is a keychain entry
 * like every other sandbox credential (`harden.opencode.custom-api-key`); the rest (the base URL,
 * the provider id OpenCode knows it by and its models) is not secret and lives in the sign-in file.
 *
 * In the sandbox the runner gets two variables for OpenCode's processes: the key, under
 * `HARDEN_OPENCODE_ENDPOINT_KEY`, and an inline OpenCode config (`OPENCODE_CONFIG_CONTENT`) that
 * declares the provider and names the key's variable in the provider's `env` list. The config
 * holds the variable's name only, never the key.
 */

/** The sign-in option's id in OpenCode's row of `HARDEN_PROVIDER_SIGN_IN`. */
export const HARDEN_OPENCODE_ENDPOINT_OPTION = "custom-endpoint";

/** The variable OpenCode's processes get the endpoint's API key in. */
export const HARDEN_OPENCODE_ENDPOINT_KEY_ENV = "HARDEN_OPENCODE_ENDPOINT_KEY";

/** OpenCode's inline config variable, layered over its own (`openCodeServerEnv`). */
export const HARDEN_OPENCODE_CONFIG_ENV = "OPENCODE_CONFIG_CONTENT";

/** OpenCode's bundled runtime for an OpenAI-compatible provider (its "Custom" provider docs). */
export const HARDEN_OPENCODE_COMPATIBLE_PACKAGE = "@opencode/ai/providers/openai-compatible";

/** The most models one endpoint lists, besides its default. */
export const HARDEN_ENDPOINT_MODELS_MAX = 32;

/** IPv4 ranges a sandbox must never be pointed at: private, loopback, link-local and the like. */
const PRIVATE_V4: readonly (readonly [number, number, number])[] = [
  // [first octet, second octet from, second octet to]
  [0, 0, 255], // "this network"
  [10, 0, 255], // private
  [100, 64, 127], // carrier-grade NAT
  [127, 0, 255], // loopback
  [169, 254, 254], // link-local (cloud metadata lives here)
  [172, 16, 31], // private
  [192, 168, 168], // private
  [198, 18, 19], // benchmarking
];

/** Whether a dotted IPv4 address is in a private, loopback, link-local or reserved range. */
function privateV4(host: string): boolean {
  const [a, b] = host.split(".").map(Number) as [number, number];
  if (a >= 224) return true; // multicast and reserved
  if (a === 192 && b === 0) return true; // IETF protocol assignments
  return PRIVATE_V4.some(([first, from, to]) => a === first && b >= from && b <= to);
}

/** Whether a bracketed IPv6 address is loopback, unspecified, unique-local, link-local or mapped. */
function privateV6(host: string): boolean {
  const ip = host.slice(1, -1).toLowerCase();
  return (
    ip === "::1" ||
    ip === "::" ||
    /^f[cd]/.test(ip) ||
    /^fe[89ab]/.test(ip) ||
    ip.startsWith("::ffff:")
  );
}

/** Names that only ever mean this machine or the local network. */
const LOCAL_NAME = /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/;

/**
 * Why `raw` can't be an endpoint's base URL, in a sentence for the page; null when it can. It
 * must be `https://` to a plain hostname on the default port: no user name or password in it, no
 * query or fragment, and no IP address (a private, loopback or link-local one would reach the
 * sandbox's own network or its provider's metadata service, and a restricted sandbox's network
 * allows names, not addresses). The text is never echoed back: it might hold a credential.
 */
export function hardenEndpointUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "The base URL isn't a URL: give one like https://api.example.com/v1";
  }
  if (url.protocol !== "https:") return "The base URL must start with https://";
  if (url.username || url.password) {
    return "The base URL mustn't hold a user name or password: the API key goes in its own field";
  }
  if (url.port !== "") return "The base URL must use HTTPS's default port (443)";
  if (url.search || url.hash) return "The base URL mustn't have a query (?…) or a fragment (#…)";
  const host = url.hostname;
  if (host.startsWith("[")) {
    return privateV6(host)
      ? "The base URL points at a private, loopback or link-local address"
      : "The base URL needs a hostname, not an IP address: a sandbox's network allows names only";
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return privateV4(host)
      ? "The base URL points at a private, loopback or link-local address"
      : "The base URL needs a hostname, not an IP address: a sandbox's network allows names only";
  }
  if (LOCAL_NAME.test(host)) {
    return "The base URL names this computer or the local network: a sandbox can't reach it";
  }
  if (!isPlainHostname(host)) {
    return "The base URL needs a full hostname, like api.example.com";
  }
  return null;
}

/** The URL as stored: origin and path, without a trailing slash. Call only on a valid one. */
function normalUrl(raw: string): string {
  const url = new URL(raw.trim());
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

/** An endpoint's base URL, checked (`hardenEndpointUrlProblem`) and stored without a trailing slash. */
export const HardenEndpointUrl = z
  .string()
  .max(512)
  .superRefine((value, ctx) => {
    const problem = hardenEndpointUrlProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  })
  .transform(normalUrl);

/** The provider id OpenCode knows the endpoint by: the part before the slash of a model id. */
export const HardenEndpointProviderId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, {
    message: "The provider id is letters, digits, dots, dashes and underscores (no slash)",
  });

/** A model id the endpoint serves, as OpenCode sends it (it may have slashes of its own). */
export const HardenEndpointModelId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/, {
    message: "A model id is letters, digits and . _ : @ / + - (128 characters at most)",
  });

/**
 * The endpoint's settings, kept in the sign-in file beside OpenCode's row (never a key): where it
 * is, the provider id sessions name its models by, the model a session uses by default and the
 * others it may choose.
 */
export const HardenEndpointSettings = z.object({
  baseUrl: HardenEndpointUrl,
  providerId: HardenEndpointProviderId,
  model: HardenEndpointModelId,
  models: z.array(HardenEndpointModelId).max(HARDEN_ENDPOINT_MODELS_MAX).default([]),
});
export type HardenEndpointSettings = z.infer<typeof HardenEndpointSettings>;

/** `PUT /api/harden/sandboxes/sign-in/:provider/endpoint`. This computer only. */
export const SetHardenEndpoint = z.object({ settings: HardenEndpointSettings });
export type SetHardenEndpoint = z.infer<typeof SetHardenEndpoint>;

/** The endpoint's host: what a restricted sandbox of an OpenCode session allows for it (§9.3). */
export function hardenEndpointHost(settings: Pick<HardenEndpointSettings, "baseUrl">): string {
  return new URL(settings.baseUrl).hostname;
}

/**
 * The endpoint's identity for a sign-in test's record (`HardenSignInTested`): its provider id,
 * base URL and default model. Not secret (the URL holds no credential); its key is never in it.
 */
export function hardenEndpointIdentity(
  settings: Pick<HardenEndpointSettings, "providerId" | "baseUrl" | "model">,
): string {
  return `${settings.providerId} ${settings.baseUrl} ${settings.model}`;
}

/** Every model the endpoint offers, its default first, each once. */
export function hardenEndpointModels(
  settings: Pick<HardenEndpointSettings, "model" | "models">,
): string[] {
  return [...new Set([settings.model, ...settings.models])];
}

/**
 * The inline OpenCode config for the endpoint: one OpenAI-compatible provider whose key OpenCode
 * reads from `HARDEN_OPENCODE_ENDPOINT_KEY` (its `env` list), its models, and the default model.
 * It names the variable, never the key.
 */
export function hardenEndpointConfig(settings: HardenEndpointSettings): Record<string, unknown> {
  const models = hardenEndpointModels(settings);
  return {
    model: `${settings.providerId}/${settings.model}`,
    providers: {
      [settings.providerId]: {
        name: settings.providerId,
        env: [HARDEN_OPENCODE_ENDPOINT_KEY_ENV],
        package: HARDEN_OPENCODE_COMPATIBLE_PACKAGE,
        settings: { baseURL: settings.baseUrl },
        models: Object.fromEntries(models.map((id) => [id, { name: id }])),
      },
    },
  };
}

/** What OpenCode's processes in a sandbox get for the endpoint: the key and the config. */
export function hardenEndpointEnv(
  settings: HardenEndpointSettings,
  key: string,
): Record<string, string> {
  return {
    [HARDEN_OPENCODE_ENDPOINT_KEY_ENV]: key,
    [HARDEN_OPENCODE_CONFIG_ENV]: JSON.stringify(hardenEndpointConfig(settings)),
  };
}

/** The endpoint as the runner reads it back from what it holds: provider id and its models. */
export interface HardenHeldEndpoint {
  providerId: string;
  model: string;
  models: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The endpoint a runner holds for OpenCode, read from the variables the server sent; null when
 * they aren't an endpoint's (another option, or nothing). Only a config the server built is read:
 * the key's variable must be there, and the config must name exactly one provider.
 */
export function hardenHeldEndpoint(
  held: Record<string, string> | undefined,
): HardenHeldEndpoint | null {
  if (!held?.[HARDEN_OPENCODE_ENDPOINT_KEY_ENV]) return null;
  const text = held[HARDEN_OPENCODE_CONFIG_ENV];
  if (!text) return null;
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(config) || !isRecord(config.providers) || typeof config.model !== "string") {
    return null;
  }
  const ids = Object.keys(config.providers);
  const providerId = ids[0];
  if (ids.length !== 1 || !providerId) return null;
  const provider = config.providers[providerId];
  if (!isRecord(provider)) return null;
  const prefix = `${providerId}/`;
  if (!config.model.startsWith(prefix)) return null;
  const model = config.model.slice(prefix.length);
  const models = isRecord(provider.models) ? Object.keys(provider.models) : [model];
  return { providerId, model, models };
}

/**
 * The model an OpenCode session uses in a sandbox that signs in at the endpoint: a model of the
 * endpoint's own that it lists is kept; anything else ("default", another provider's model, one
 * the endpoint doesn't list) becomes the endpoint's default model, since nothing else can answer
 * there.
 */
export function hardenEndpointModel(
  model: string | null | undefined,
  endpoint: HardenHeldEndpoint,
): string {
  const prefix = `${endpoint.providerId}/`;
  const id = model?.trim();
  if (id?.startsWith(prefix) && endpoint.models.includes(id.slice(prefix.length))) return id;
  return `${prefix}${endpoint.model}`;
}

/** What the page can offer to fill the endpoint's form from the app's own settings. */
export interface HardenEndpointSuggestion {
  /** Provider ids of OpenCode models the app's settings name (excluding OpenCode's built-ins). */
  providerIds: string[];
  /** Per provider id, the model ids the settings name for it. */
  models: Record<string, string[]>;
}

/** Providers OpenCode ships with: a model of theirs isn't the person's own endpoint. */
const OPENCODE_BUILT_INS = new Set([
  "anthropic",
  "openai",
  "google",
  "opencode",
  "github-copilot",
  "openrouter",
  "amazon-bedrock",
  "azure",
  "google-vertex",
  "groq",
  "mistral",
  "xai",
  "deepseek",
]);

/**
 * The endpoint's provider id and models as the app's own settings name them (`settings.json`):
 * OpenCode's default models per role, its custom models and its starred models. Nothing else is
 * read (not OpenCode's own config or login files, not the environment), and the app stores no
 * base URL or key for OpenCode, so those are always entered on the page. Offered, never copied.
 */
export function hardenEndpointSuggestion(
  settings: Pick<Settings, "providers" | "models" | "utilityModel">,
): HardenEndpointSuggestion {
  const ids: string[] = [];
  const add = (model: string | null | undefined) => {
    const id = model?.trim();
    const slash = id ? id.indexOf("/") : -1;
    if (!id || slash <= 0 || slash === id.length - 1) return;
    const provider = id.slice(0, slash);
    const modelId = id.slice(slash + 1);
    if (OPENCODE_BUILT_INS.has(provider)) return;
    if (!HardenEndpointProviderId.safeParse(provider).success) return;
    if (!HardenEndpointModelId.safeParse(modelId).success) return;
    ids.push(`${provider}/${modelId}`);
  };
  const roles = [settings.providers.agent, settings.providers.pm, settings.providers.orchestrator];
  for (const role of roles) if (role.provider === "opencode") add(role.model);
  if (settings.utilityModel.provider === "opencode") add(settings.utilityModel.model);
  for (const custom of settings.models.custom.opencode ?? []) add(custom.id);
  for (const fav of settings.models.favorites) if (fav.provider === "opencode") add(fav.model);
  // A Map, so a provider id such as `constructor` never reads an inherited property.
  const byProvider = new Map<string, string[]>();
  for (const id of ids) {
    const slash = id.indexOf("/");
    const provider = id.slice(0, slash);
    const list = byProvider.get(provider) ?? [];
    const modelId = id.slice(slash + 1);
    if (!list.includes(modelId)) list.push(modelId);
    byProvider.set(provider, list);
  }
  const models: Record<string, string[]> = Object.create(null);
  for (const [provider, list] of byProvider) models[provider] = list;
  return { providerIds: [...byProvider.keys()], models };
}
