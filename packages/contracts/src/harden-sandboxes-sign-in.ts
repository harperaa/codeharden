import { z } from "zod";
import { ProviderId, Timestamp } from "./common";
import {
  HARDEN_OPENCODE_ENDPOINT_KEY_ENV,
  HARDEN_OPENCODE_ENDPOINT_OPTION,
  HardenEndpointSettings,
  hardenEndpointIdentity,
} from "./harden-sandboxes-endpoint";
import { HardenNetworkCommand, HardenNetworkResult } from "./harden-sandboxes-network";
import {
  HardenKeyDelivery,
  HardenKeyDeliveryView,
  HardenPolicyApplied,
} from "./harden-sandboxes-proxy";
import {
  HardenCommitId,
  HardenGitPushCommand,
  HardenGitPushResult,
  HardenPushBranch,
} from "./harden-sandboxes-push";
import type { HardenSecretShape } from "./harden-sign-in-token";

/**
 * Provider sign-in for sandboxes (`docs/codeharden-cloud-sandboxes.md` §9.2, cloud sandboxes
 * phase C6): which credential an agent provider uses when its session runs in a sandbox (Docker
 * or a cloud backend). Each value is one a person stored for sandboxes on the Sandboxes page and
 * lives only in the OS keychain, under the keys below; the app never reads a provider's own login
 * files or the person's environment to find one. It reaches a sandbox only over the runner link,
 * into the runner's memory (`harden.credentials`), and only for the session's own provider.
 */

/**
 * The keychain entries of provider credentials for sandboxes, spread into upstream's `SecretKey`
 * through `HARDEN_SANDBOX_SECRET_KEYS`, so upstream's own `/api/secrets` refuses and hides them
 * as it does the backends' keys. One per option in `HARDEN_PROVIDER_SIGN_IN` (a test holds them
 * to it).
 */
export const HARDEN_PROVIDER_SECRET_KEYS = [
  "harden.claude.oauth-token",
  "harden.claude.api-key",
  "harden.codex.api-key",
  "harden.opencode.anthropic-api-key",
  "harden.opencode.openai-api-key",
  "harden.opencode.custom-api-key",
  "harden.cursor.api-key",
  "harden.gemini.api-key",
  "harden.fake-keyed.api-key",
] as const;
export const HardenProviderSecretKey = z.enum(HARDEN_PROVIDER_SECRET_KEYS);
export type HardenProviderSecretKey = z.infer<typeof HardenProviderSecretKey>;

/** An environment variable a credential is handed to a provider process as. */
export const CredentialEnvName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);

/** One way a provider can sign in inside a sandbox. */
export interface HardenSignInOption {
  /** Unique within the provider, e.g. `subscription-token`, `api-key`. */
  id: string;
  /** How the page names it. */
  label: string;
  /** The variables the provider process gets it as (never the runner's own environment). */
  env: readonly string[];
  key: HardenProviderSecretKey;
  /** Where to get it, shown on the page. */
  help: string;
  /** How long one lasts once made, when it expires on its own (the page reminds a month before). */
  lifetimeDays?: number;
  /**
   * The command a person runs on this computer to make one, shown on the page and opened in a
   * terminal of the app when they ask; the app never runs it on its own. With a `shape` that has
   * a prefix, the page reads the value it prints out of that terminal's output, in the page's
   * memory only, and puts it into the option's field for the person to save
   * (`harden-sign-in-token.ts`).
   */
  makeCommand?: string;
  /**
   * What a value looks like: a pasted one is tidied to it (spaces and line breaks inside
   * removed, by the page and again by the server). Absent where any text is a value.
   */
  shape?: HardenSecretShape;
  /**
   * The option is OpenCode's OpenAI-compatible endpoint (`harden-sandboxes-endpoint.ts`): besides
   * the key it needs the endpoint's settings (base URL, provider id, models) from the sign-in
   * file, it counts as stored only with both, its processes also get the inline config naming the
   * provider, and a restricted sandbox allows the endpoint's host instead of the row's `apiHosts`.
   */
  endpoint?: true;
}

/**
 * What the sign-in test runs in a throwaway sandbox: the CLI's version and its own sign-in
 * status, never a model call. Argument lists, run without a shell; `scripted` for the keyed Fake.
 */
export interface HardenSignInCheck {
  version: readonly string[] | null;
  auth: readonly string[] | null;
  scripted?: boolean;
}

/** One provider's sign-in for sandboxes. */
export interface HardenProviderSignInSpec {
  provider: string;
  label: string;
  /** In order of preference: the first stored one is the default (§9.2, the owner's decision). */
  options: readonly HardenSignInOption[];
  check: HardenSignInCheck;
  /**
   * The hosts its CLI talks to for inference, which a restricted sandbox of one of its sessions
   * allows (§9.3). Exact names; the CLI's telemetry and update hosts are left out on purpose.
   * When the option in use is an `endpoint` one, the endpoint's own host is allowed instead.
   */
  apiHosts: readonly string[];
}

const ANTHROPIC_KEYS = "Create one at console.anthropic.com › API keys.";
const OPENAI_KEYS = "Create one at platform.openai.com › API keys.";
/** A key or token with no spaces inside: a paste is only tidied of them. */
const KEY: HardenSecretShape = {};
/** Anthropic's API keys (`sk-ant-api03-…`, as its console shows them). */
const ANTHROPIC_KEY: HardenSecretShape = { prefix: "sk-ant-api" };
/** What `claude setup-token` prints (the prefix Claude Code itself checks an OAuth token by). */
const OAUTH_TOKEN: HardenSecretShape = { prefix: "sk-ant-oat" };

/**
 * Every provider whose sessions can sign in inside a sandbox, and how. Claude Code defaults to
 * the subscription token when one is stored (the owner's decision, 2026-11-28) and to an API key
 * otherwise; Codex uses API keys (no copied login files until upstream's broker exists). The
 * `fake-keyed` row is the scripted provider that reads a key from its environment (development
 * and tests; its runners load it only with the Fake provider on).
 */
export const HARDEN_PROVIDER_SIGN_IN: readonly HardenProviderSignInSpec[] = [
  {
    provider: "claude",
    label: "Claude Code",
    options: [
      {
        id: "subscription-token",
        label: "Subscription token",
        env: ["CLAUDE_CODE_OAUTH_TOKEN"],
        key: "harden.claude.oauth-token",
        help: "A one-year, inference-only token from your Claude subscription (Pro, Max, Team or Enterprise), made with `claude setup-token`. Your own sign-in on this computer isn't copied.",
        lifetimeDays: 365,
        makeCommand: "claude setup-token",
        shape: OAUTH_TOKEN,
      },
      {
        id: "api-key",
        label: "Anthropic API key",
        env: ["ANTHROPIC_API_KEY"],
        key: "harden.claude.api-key",
        help: `${ANTHROPIC_KEYS} Billed per use to the key's organization.`,
        shape: ANTHROPIC_KEY,
      },
    ],
    check: { version: ["claude", "--version"], auth: ["claude", "auth", "status"] },
    apiHosts: ["api.anthropic.com"],
  },
  {
    provider: "codex",
    label: "Codex",
    options: [
      {
        id: "api-key",
        label: "OpenAI API key",
        env: ["CODEX_API_KEY", "OPENAI_API_KEY"],
        key: "harden.codex.api-key",
        help: `${OPENAI_KEYS} A copied ChatGPT sign-in isn't offered: its refresh token rotates.`,
        shape: KEY,
      },
    ],
    check: { version: ["codex", "--version"], auth: ["codex", "login", "status"] },
    apiHosts: ["api.openai.com"],
  },
  {
    provider: "opencode",
    label: "OpenCode",
    options: [
      {
        id: "anthropic-api-key",
        label: "Anthropic API key",
        env: ["ANTHROPIC_API_KEY"],
        key: "harden.opencode.anthropic-api-key",
        help: ANTHROPIC_KEYS,
        shape: ANTHROPIC_KEY,
      },
      {
        id: "openai-api-key",
        label: "OpenAI API key",
        env: ["OPENAI_API_KEY"],
        key: "harden.opencode.openai-api-key",
        help: OPENAI_KEYS,
        shape: KEY,
      },
      {
        id: HARDEN_OPENCODE_ENDPOINT_OPTION,
        label: "OpenAI-compatible endpoint",
        env: [HARDEN_OPENCODE_ENDPOINT_KEY_ENV],
        key: "harden.opencode.custom-api-key",
        help: "An inference API of your own that speaks OpenAI's protocol: its HTTPS base URL, the provider id and models OpenCode names it by, and its API key. OpenCode gets the key in a variable and a config that names the variable, never the key.",
        shape: KEY,
        endpoint: true,
      },
    ],
    check: { version: ["opencode", "--version"], auth: ["opencode", "auth", "list"] },
    apiHosts: ["api.anthropic.com", "api.openai.com"],
  },
  {
    provider: "cursor",
    label: "Cursor",
    options: [
      {
        id: "api-key",
        label: "Cursor API key",
        env: ["CURSOR_API_KEY"],
        key: "harden.cursor.api-key",
        help: "Create one in Cursor's dashboard › Integrations › API keys.",
        shape: KEY,
      },
    ],
    check: { version: ["cursor-agent", "--version"], auth: ["cursor-agent", "status"] },
    apiHosts: ["api2.cursor.sh"],
  },
  {
    provider: "gemini",
    label: "Gemini CLI",
    options: [
      {
        id: "api-key",
        label: "Gemini API key",
        env: ["GEMINI_API_KEY"],
        key: "harden.gemini.api-key",
        help: "Create one at aistudio.google.com › Get API key.",
        shape: KEY,
      },
    ],
    check: { version: ["gemini", "--version"], auth: null },
    apiHosts: ["generativelanguage.googleapis.com"],
  },
  {
    provider: "fake-keyed",
    label: "Fake (keyed)",
    options: [
      {
        id: "api-key",
        label: "Test key",
        env: ["FAKE_KEYED_API_KEY"],
        key: "harden.fake-keyed.api-key",
        help: "The scripted provider's key (development and tests): any value.",
      },
    ],
    check: { version: null, auth: null, scripted: true },
    apiHosts: [],
  },
];

/** A provider's sign-in for sandboxes; undefined when it has none (it can't sign in there). */
export function hardenSignInSpec(provider: string): HardenProviderSignInSpec | undefined {
  return HARDEN_PROVIDER_SIGN_IN.find((spec) => spec.provider === provider);
}

/** Which credential a provider uses in sandboxes: the default rule, or one option only. */
export const HardenSignInUse = z.string().regex(/^(default|[a-z][a-z0-9-]{0,39})$/);
export type HardenSignInUse = z.infer<typeof HardenSignInUse>;

/**
 * `<home>/harden-sandbox-sign-in.json`: per provider, which credential sandboxes use and when
 * each stored one was saved (for the expiry reminder). Never a value: values are in the keychain.
 */
export const HardenSignInFile = z.object({
  providers: z.record(
    ProviderId,
    z.object({
      use: HardenSignInUse.default("default"),
      storedAt: z.record(z.string(), Timestamp).default({}),
      /** How its API key reaches a sandbox that can inject (C8): over the link by default. */
      delivery: HardenKeyDelivery.default("link"),
      /**
       * Per option, when a real turn with its key at the proxy got the model's answer (final
       * review, minor 3): the swap, seen working. Reset when the key is stored again.
       */
      swapSeenAt: z.record(z.string(), Timestamp).default({}),
      /**
       * OpenCode's OpenAI-compatible endpoint (`harden-sandboxes-endpoint.ts`): its base URL,
       * provider id and models. Not secret; its key is in the keychain. Absent until saved.
       */
      endpoint: HardenEndpointSettings.optional(),
    }),
  ),
});
export type HardenSignInFile = z.infer<typeof HardenSignInFile>;

/**
 * Which sign-in a test was sent, so the page shows its result only while that is still what
 * sandboxes use: the option, when its credential was stored, and for an endpoint option its
 * settings' identity (`hardenEndpointIdentity`). Never a value.
 */
export const HardenSignInTested = z.object({
  option: z.string().min(1).max(64),
  /** When the option's credential was stored: a key set again since makes the result old. */
  storedAt: Timestamp.nullable(),
  /** An endpoint option's provider id, base URL and default model; null for any other option. */
  endpoint: z.string().max(800).nullable(),
});
export type HardenSignInTested = z.infer<typeof HardenSignInTested>;

/** What the sign-in test found in a throwaway sandbox. */
export const HardenSignInTest = z.object({
  provider: ProviderId,
  /** Where it ran: Docker or a cloud backend. */
  backend: z.string().min(1).max(64),
  /**
   * The sign-in it was sent, read when the test started (null: none could be used). The page's
   * `lastTest` is the result only while this matches the option in use (`hardenSignInTestIsCurrent`).
   */
  tested: HardenSignInTested.nullable(),
  /** The CLI answered and reports a sign-in. */
  ok: z.boolean(),
  version: z.string().max(200).nullable(),
  auth: z.enum(["signed_in", "signed_out", "unknown"]),
  /** What went wrong, or what the status said; never a credential. */
  detail: z.string().max(2000).nullable(),
  checkedAt: Timestamp,
});
export type HardenSignInTest = z.infer<typeof HardenSignInTest>;

/** One option as the page shows it: whether it is stored, never its value. */
export const HardenSignInOptionView = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  env: z.array(CredentialEnvName),
  help: z.string(),
  set: z.boolean(),
  storedAt: Timestamp.nullable(),
  /** When a stored one expires on its own; null when it doesn't or isn't stored. */
  expiresAt: Timestamp.nullable(),
  /** It expires within a month (or has): the page reminds the person to make a new one. */
  expiringSoon: z.boolean(),
  makeCommand: z.string().nullable(),
  /**
   * For an endpoint option only: its saved settings (null until saved). The option is used only
   * once both these and its key are stored (`set` says whether the key is).
   */
  endpoint: z.object({ settings: HardenEndpointSettings.nullable() }).optional(),
});
export type HardenSignInOptionView = z.infer<typeof HardenSignInOptionView>;

/**
 * What a test of the option in use now would be sent (`HardenSignInTested`); null when no option
 * is in use, or an endpoint option has no settings.
 */
export function hardenSignInTested(
  option: Pick<HardenSignInOptionView, "id" | "storedAt" | "endpoint"> | null | undefined,
): HardenSignInTested | null {
  if (!option) return null;
  if (option.endpoint && !option.endpoint.settings) return null;
  return {
    option: option.id,
    storedAt: option.storedAt,
    endpoint: option.endpoint?.settings ? hardenEndpointIdentity(option.endpoint.settings) : null,
  };
}

/** Whether a test's result is about the sign-in in use now: same option, key and endpoint. */
export function hardenSignInTestIsCurrent(
  test: Pick<HardenSignInTest, "tested"> | null | undefined,
  now: HardenSignInTested | null,
): boolean {
  const tested = test?.tested;
  if (!tested || !now) return false;
  return (
    tested.option === now.option &&
    tested.storedAt === now.storedAt &&
    tested.endpoint === now.endpoint
  );
}

/** A sandbox whose runner still holds a provider's credential in memory. */
export const HardenSignInHolder = z.object({
  backend: z.string().min(1),
  name: z.string().min(1),
  sessionId: z.string().min(1),
});
export type HardenSignInHolder = z.infer<typeof HardenSignInHolder>;

/** One provider's row on the page. */
export const HardenProviderSignIn = z.object({
  provider: ProviderId,
  label: z.string().min(1),
  options: z.array(HardenSignInOptionView),
  use: HardenSignInUse,
  /** The option sandboxes use now; null when none can be (`reason` says why). */
  using: z.string().nullable(),
  reason: z.string().nullable(),
  /** Running sandboxes of this provider's sessions: they keep what they were sent until they stop. */
  holders: z.array(HardenSignInHolder),
  lastTest: HardenSignInTest.nullable(),
  /** Where its API key is delivered on backends that can inject it (C8). */
  delivery: HardenKeyDeliveryView,
});
export type HardenProviderSignIn = z.infer<typeof HardenProviderSignIn>;

/** `GET /api/harden/sandboxes/sign-in`. */
export const HardenSignInView = z.object({
  providers: z.array(HardenProviderSignIn),
  /** Where the values are kept: the OS keychain, or memory until the server stops. */
  keychain: z.enum(["keyring", "memory"]),
  /** The page is open on another device: values and choices are this computer's to change. */
  remote: z.boolean(),
  /** Where a test can run: Docker and the cloud backends that can be used now. */
  testPlaces: z.array(z.object({ backend: z.string().min(1), label: z.string().min(1) })),
  /** After a change of how a key is delivered (C8): what it did to its sandboxes. */
  applied: HardenPolicyApplied.optional(),
});
export type HardenSignInView = z.infer<typeof HardenSignInView>;

/** `PUT …/sign-in/:provider/use`. This computer only. */
export const SetHardenSignInUse = z.object({ use: HardenSignInUse });
/** `POST …/sign-in/:provider/test`. */
export const TestHardenSignIn = z.object({ backend: z.string().min(1).max(64) });
/** `POST …/sign-in/:provider/stop-sandboxes`: stop the sandboxes holding it (keeps their disks). */
export const HardenSignInStopped = z.object({ stopped: z.array(HardenSignInHolder) });
export type HardenSignInStopped = z.infer<typeof HardenSignInStopped>;

/** The most bytes one credential value may have over the link. */
export const HARDEN_CREDENTIAL_MAX = 10_000;

/**
 * Runner commands for sandboxes (spread into upstream's union through `HardenRunnerCommands`):
 * - `harden.credentials` replaces the provider credentials the runner holds in memory, per
 *   provider, as the variables that provider's processes get. Never journaled or logged; the
 *   runner's own environment never holds them. Sent by the server after every link handshake.
 * - `harden.installScripts` writes (`allow: false`) or takes out (`allow: true`) the user-level
 *   npm, pnpm and Yarn settings that skip package install scripts (§9.6), once per file.
 * - `harden.signIn.check` runs the provider's version and sign-in status commands from the
 *   runner's own copy of `HARDEN_PROVIDER_SIGN_IN` (the server names only the provider).
 * - `harden.git.inspect` reads a clone's effective git configuration and its hooks, for the
 *   server's push rule (§9.5).
 * - `harden.git.push` is the only push a sandbox's runner is sent (`harden-sandboxes-push.ts`).
 */
export const HardenCredentialsCommand = z.object({
  name: z.literal("harden.credentials"),
  providers: z.record(
    ProviderId,
    z.record(CredentialEnvName, z.string().min(1).max(HARDEN_CREDENTIAL_MAX)),
  ),
});
export const HardenInstallScriptsCommand = z.object({
  name: z.literal("harden.installScripts"),
  allow: z.boolean(),
});
export const HardenSignInCheckCommand = z.object({
  name: z.literal("harden.signIn.check"),
  provider: ProviderId,
});
export const HardenGitInspectCommand = z.object({
  name: z.literal("harden.git.inspect"),
  cwd: z.string().min(1).max(4096),
  /**
   * The branch about to be pushed: the runner also says how many bytes of objects it holds that
   * `origin` doesn't have yet (`pushBytes`), which sizes the push's window (final review, I-A).
   */
  branch: HardenPushBranch.optional(),
});

/** One entry of a clone's effective git configuration, as `git config --list --show-scope` gives it. */
export const HardenGitConfigEntry = z.object({
  scope: z.string().max(32),
  key: z.string().max(512),
  value: z.string().max(4096),
});
export type HardenGitConfigEntry = z.infer<typeof HardenGitConfigEntry>;

/** The most configuration entries `harden.git.inspect` lists; more is a truncated listing. */
export const HARDEN_GIT_CONFIG_MAX = 4000;

export const HardenSandboxRunnerCommands = [
  HardenCredentialsCommand,
  HardenInstallScriptsCommand,
  HardenSignInCheckCommand,
  HardenGitInspectCommand,
  HardenGitPushCommand,
  HardenNetworkCommand,
] as const;

export const HardenSandboxRunnerCommandResults = {
  /** Whether the runner holds a restricted-network notice for its sessions now (C7). */
  "harden.network": HardenNetworkResult,
  /** The providers whose credentials it holds now (names only). */
  "harden.credentials": z.object({ providers: z.array(ProviderId).max(64) }),
  /** The settings files it changed, relative to the user's home; `skipped` without one. */
  "harden.installScripts": z.object({
    changed: z.array(z.string().max(256)).max(16),
    skipped: z.boolean(),
  }),
  "harden.signIn.check": z.object({
    version: z.string().max(200).nullable(),
    auth: z.enum(["signed_in", "signed_out", "unknown"]),
    detail: z.string().max(2000).nullable(),
  }),
  "harden.git.inspect": z.object({
    config: z.array(HardenGitConfigEntry).max(HARDEN_GIT_CONFIG_MAX),
    /** Hook files git would run (not `.sample`), by name. */
    hooks: z.array(z.string().max(256)).max(64),
    /**
     * True when the listing isn't the whole configuration: more entries than
     * `HARDEN_GIT_CONFIG_MAX`, a key or value cut short, more than 64 hooks, or a listing git
     * couldn't finish. The push rule refuses then: what it couldn't read can't be checked.
     */
    truncated: z.boolean(),
    /**
     * With `branch`: the on-disk size of the objects reachable from it that no `origin` ref
     * reaches; null when git couldn't say (or no branch was named). Only sizes the window: a
     * bigger number gives a longer one, never a refusal.
     */
    pushBytes: z.int().nonnegative().nullable().optional(),
    /**
     * With `branch`: the commit the clone's `refs/heads/<branch>` points at, which the server
     * then names in `harden.git.push` (`commit`), so it knows what the push sets the branch to
     * before the window opens (the ref watch's attribution, F2). Null when there is none.
     */
    commit: HardenCommitId.nullable().optional(),
  }),
  "harden.git.push": HardenGitPushResult,
} as const;

/** The setup failure's hint when install scripts are off in the sandbox (§9.6). */
export const HARDEN_INSTALL_SCRIPTS_HINT =
  "Package install scripts are off in this sandbox, so a dependency's native build or postinstall step was skipped; that may be why setup failed. The project's \"Install scripts\" switch on Settings › Sandboxes turns them on for its sandboxes.";
