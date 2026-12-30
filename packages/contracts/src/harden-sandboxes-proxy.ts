import { z } from "zod";
import { Timestamp } from "./common";

/**
 * Credentials at the provider's proxy (`docs/codeharden-cloud-sandboxes.md` §9.2, §9.5, phase
 * C8), on backends whose capability `credentialInjection` is true (Vercel Sandbox). The sandbox
 * holds only a random placeholder; a header rule in the sandbox's network policy, at the
 * provider, swaps it for the real value on requests to the one host it is for. The real value is
 * then stored in that policy at the provider while the rule exists.
 *
 * - The brokered GitHub token: always, per clone, fetch or push, for that operation only.
 * - A provider's API key: when a person chose "At the provider's proxy" for that provider on the
 *   Sandboxes page and the live check confirmed its CLI trusts the proxy's certificate authority.
 *   A subscription token (Claude's) always goes over the link.
 */

/** How a provider's API key reaches a sandbox: over the runner link (C6), or at the proxy. */
export const HardenKeyDelivery = z.enum(["link", "proxy"]);
export type HardenKeyDelivery = z.infer<typeof HardenKeyDelivery>;

/** How one sign-in option is injected: the host, the header and its form. */
export interface HardenProxyKeySpec {
  /** The provider (`HARDEN_PROVIDER_SIGN_IN`) and its option. */
  provider: string;
  option: string;
  /** The exact API host the CLI sends the key to; one rule per host (matching is by TLS name). */
  hosts: readonly string[];
  /** The request header that carries the key. */
  header: string;
  /** What precedes the key in it (`Bearer ` for OpenAI's). */
  prefix: string;
  /** Variables the CLI's process gets beside the placeholder, so it trusts the proxy's CA. */
  trustEnv: Readonly<Record<string, string>>;
  /**
   * A request that answers `absentStatus` when the header reaches the host unswapped (the rule
   * is gone), and something else while the rule still swaps it: how removal is checked by
   * behaviour. Never a model call.
   */
  probe: { path: string; headers: Readonly<Record<string, string>>; absentStatus: number };
  /**
   * The live check (design §13, 2026-11-28) saw this CLI trust the per-sandbox CA and send its
   * request through the rule. Only then is "At the provider's proxy" offered for it.
   */
  confirmed: boolean;
  /**
   * The live check saw the swap itself: the API's answer named the swapped (fake) key. False
   * where it only saw the request go through the proxy (Anthropic answers "invalid x-api-key" to
   * a placeholder that was never swapped too); the swap is then confirmed on the first real turn
   * (`HardenKeyDeliveryView.swapSeenAt`; final review, minor 3).
   */
  swapSeen: boolean;
  /** What the page says about it when it isn't confirmed. */
  note: string;
}

/**
 * What the page says where the live check couldn't see the swap. A turn's answer after the key
 * was laid is shown later (`swapSeenAt`), but only as a sign: it comes from the sandbox runner's
 * usage report (final review of the fixes, minor 6).
 */
export const HARDEN_SWAP_PENDING =
  "Confirmed that requests go through the proxy, not that the key is swapped in; when a turn first gets an answer after the key was laid there, the page shows it.";

const ANTHROPIC = {
  hosts: ["api.anthropic.com"],
  header: "x-api-key",
  prefix: "",
  probe: {
    path: "/v1/models",
    headers: { "anthropic-version": "2023-06-01" },
    absentStatus: 401,
  },
} as const;
const OPENAI = {
  hosts: ["api.openai.com"],
  header: "authorization",
  prefix: "Bearer ",
  probe: { path: "/v1/models", headers: {}, absentStatus: 401 },
} as const;

/**
 * The system bundle the per-sandbox CA is added to on Vercel (its firewall docs; seen live: every
 * command there gets `NODE_USE_SYSTEM_CA=1`, `NODE_EXTRA_CA_CERTS` and `SSL_CERT_FILE` pointing
 * at it). Set again for the CLI's process, so its trust doesn't hang on the runner's environment.
 */
const SYSTEM_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
const NODE_TRUST = {
  NODE_USE_SYSTEM_CA: "1",
  NODE_EXTRA_CA_CERTS: SYSTEM_BUNDLE,
  SSL_CERT_FILE: SYSTEM_BUNDLE,
} as const;

/**
 * Which sign-in options can be injected, and whether the live check (design §13, 2026-11-29,
 * fake values) confirmed each CLI: with a rule on the API host, the CLI's request went through
 * the proxy's TLS and was answered by the API, and with its trust broken on purpose the same
 * request failed on the proxy's certificate. An option missing here (Claude's subscription
 * token, Cursor's and Gemini's keys) always goes over the link.
 */
export const HARDEN_PROXY_KEYS: readonly HardenProxyKeySpec[] = [
  {
    provider: "claude",
    option: "api-key",
    ...ANTHROPIC,
    // Claude Code 2.1.332 (a native binary) trusts it through NODE_EXTRA_CA_CERTS or SSL_CERT_FILE.
    trustEnv: NODE_TRUST,
    confirmed: true,
    swapSeen: false,
    note: `Checked with Claude Code 2.1.332: it trusts the proxy's certificate. ${HARDEN_SWAP_PENDING}`,
  },
  {
    provider: "codex",
    option: "api-key",
    ...OPENAI,
    // Codex 0.172.0 reads the system store itself; OpenAI's answer named the swapped (fake) key.
    trustEnv: {},
    confirmed: true,
    swapSeen: true,
    note: "Checked with Codex 0.172.0. Its WebSocket connection is refused at the proxy and it falls back to HTTPS after a few retries, so its first request in a turn is slower.",
  },
  {
    provider: "opencode",
    option: "anthropic-api-key",
    ...ANTHROPIC,
    // OpenCode 1.19.6 (a native binary) trusts it through NODE_EXTRA_CA_CERTS or SSL_CERT_FILE.
    trustEnv: NODE_TRUST,
    confirmed: true,
    swapSeen: false,
    note: `Checked with OpenCode 1.19.6: it trusts the proxy's certificate. ${HARDEN_SWAP_PENDING}`,
  },
  {
    provider: "opencode",
    option: "openai-api-key",
    ...OPENAI,
    trustEnv: NODE_TRUST,
    confirmed: true,
    swapSeen: true,
    note: "Checked with OpenCode 1.19.6: OpenAI's answer named the swapped key, so the rule replaced the placeholder.",
  },
];

/** The injection spec of a provider's option; undefined when it always goes over the link. */
export function hardenProxyKey(provider: string, option: string): HardenProxyKeySpec | undefined {
  return HARDEN_PROXY_KEYS.find((k) => k.provider === provider && k.option === option);
}

/**
 * The placeholders the sandbox holds: random, 48 hex digits after a fixed prefix, made for one
 * operation (GitHub) or one link (a key). Worthless outside that rule.
 */
export const HARDEN_PLACEHOLDER = /^ch-ph-[0-9a-f]{48}$/;

/** What a provider row says about "At the provider's proxy". */
export const HardenKeyDeliveryView = z.object({
  /** What a person chose for the provider (default: over the link). */
  mode: HardenKeyDelivery,
  /**
   * `available`: offered for the option the provider uses now; `not_confirmed`: shown,
   * disabled, until the live check confirms its CLI; `not_offered`: the option goes over the
   * link always (a subscription token), or no backend here can inject.
   */
  proxy: z.enum(["available", "not_confirmed", "not_offered"]),
  /** Why it isn't available, in a sentence; null when it is. */
  reason: z.string().max(500).nullable(),
  /** What the live check saw for this CLI (a caveat when available); null for none. */
  note: z.string().max(500).nullable(),
  /** The backends that can inject (their names), where "at the proxy" applies. */
  backends: z.array(z.string().min(1).max(100)).max(16),
  /**
   * When a turn in a sandbox holding only the placeholder first got the model's answer after the
   * key's rule was laid (final review, minor 3), as the sandbox runner's usage report says: a sign
   * that the proxy swapped it for the key, not proof (a sign-in made inside the sandbox some other
   * way gives the same report; final review of the fixes, minor 6). Nothing is gated on it. Null
   * or absent until then.
   */
  swapSeenAt: Timestamp.nullable().optional(),
});
export type HardenKeyDeliveryView = z.infer<typeof HardenKeyDeliveryView>;

/** `PUT /api/harden/sandboxes/sign-in/:provider/delivery`. This computer only. */
export const SetHardenKeyDelivery = z.object({ mode: HardenKeyDelivery });
export type SetHardenKeyDelivery = z.infer<typeof SetHardenKeyDelivery>;

/** What changing a policy did to the sandboxes it applies to (a delivery switch, a host edit). */
export const HardenPolicyApplied = z.object({
  /** Running sandboxes whose policy changed now. */
  running: z.int().nonnegative(),
  /** Stopped ones whose saved policy changed (their next run starts with it). */
  stopped: z.int().nonnegative(),
  /** Sandboxes it couldn't be applied to, with why; a stricter policy that failed stops them. */
  failed: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        reason: z.string().max(500),
        stopped: z.boolean(),
      }),
    )
    .max(64),
});
export type HardenPolicyApplied = z.infer<typeof HardenPolicyApplied>;

/** The most lines and bytes of a runner log the page is sent. */
export const HARDEN_RUNNER_LOG_MAX_LINES = 400;
export const HARDEN_RUNNER_LOG_MAX_BYTES = 128 * 1024;

/** `GET /api/harden/sandboxes/sandboxes/:name/log?backend=`: the sandbox runner's own output. */
export const HardenRunnerLog = z.object({
  backend: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  /** The newest lines, oldest first, with secrets redacted. */
  lines: z.array(z.string().max(4000)).max(HARDEN_RUNNER_LOG_MAX_LINES),
  /** Older output was left out (more than the limit). */
  truncated: z.boolean(),
  /** How many values were redacted. */
  redacted: z.int().nonnegative(),
  readAt: Timestamp,
});
export type HardenRunnerLog = z.infer<typeof HardenRunnerLog>;
