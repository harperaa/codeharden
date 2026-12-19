import type {
  CloudBackendSettings,
  HardenKeyDelivery,
  HardenKeyDeliveryView,
  HardenLiveSandbox,
  HardenPolicyApplied,
  HardenRunnerLog,
} from "@codeden/contracts";
import { hardenProxyKey } from "@codeden/contracts";

/**
 * Credentials at the provider's proxy in the mock client (phase C8): each provider's key
 * delivery as the server works it out, what a network edit applied to the mock's sandboxes, and a
 * runner log with a redacted line. Fake values only.
 */

export interface MockProxyState {
  delivery: Map<string, HardenKeyDelivery>;
  /** The backends that can inject (their names); empty: none here can. */
  injectors: string[];
  /** `provider:option` the stories show as not confirmed yet. */
  unconfirmed: Set<string>;
}

export function mockProxyState(over: Partial<MockProxyState> = {}): MockProxyState {
  return { delivery: new Map(), injectors: ["Vercel Sandbox"], unconfirmed: new Set(), ...over };
}

/** What the page says about "At the provider's proxy" for a provider using `option`. */
export function mockKeyDelivery(
  state: MockProxyState,
  provider: string,
  option: { id: string; label: string; lifetimeDays?: number } | null,
): HardenKeyDeliveryView {
  const base = {
    mode: state.delivery.get(provider) ?? "link",
    backends: state.injectors,
    note: null,
  };
  if (state.injectors.length === 0) {
    return {
      ...base,
      proxy: "not_offered",
      reason: "No backend here can inject keys at its proxy",
    };
  }
  if (!option) return { ...base, proxy: "not_offered", reason: "Store a key first" };
  const spec = hardenProxyKey(provider, option.id);
  if (!spec) {
    return {
      ...base,
      proxy: "not_offered",
      reason: option.lifetimeDays
        ? `A ${option.label.toLowerCase()} always goes over the link`
        : `${option.label} goes over the link: injecting it isn't supported`,
    };
  }
  if (!spec.confirmed || state.unconfirmed.has(`${provider}:${option.id}`)) {
    return {
      ...base,
      proxy: "not_confirmed",
      reason:
        "Not confirmed yet: the live check hasn't seen this CLI trust the proxy's certificate.",
    };
  }
  return { ...base, proxy: "available", reason: null, note: spec.note };
}

/** What a changed network did to the mock's sandboxes of that backend. */
export function mockApplied(
  before: CloudBackendSettings | undefined,
  after: CloudBackendSettings | undefined,
  sandboxes: HardenLiveSandbox[],
): HardenPolicyApplied | undefined {
  const net = (s: CloudBackendSettings | undefined) => JSON.stringify([s?.network, s?.extraHosts]);
  if (!after || net(before) === net(after)) return undefined;
  const mine = sandboxes.filter((s) => s.backend === "vercel-sandbox");
  return {
    running: mine.filter((s) => s.state === "running").length,
    stopped: mine.filter((s) => s.state !== "running").length,
    failed: [],
  };
}

/** A running sandbox's runner output, as the server sends it: redacted, oldest first. */
export function mockRunnerLog(backend: string, name: string): HardenRunnerLog {
  return {
    backend,
    name,
    lines: [
      "runner: CodeHarden runner listening (backend vercel-sandbox)",
      "runner: home /vercel/.codeharden",
      "runner: link connected (journal 3f9c…, seq 0)",
      "runner: harden.credentials: codex",
      "runner: harden.network: restricted",
      "runner: session 5b1e2a90 started (codex)",
      "git: clone https://github.com/acme/storefront.git (credential: placeholder)",
      "provider: OPENAI_API_KEY=[redacted]",
      "runner: turn 1 done",
    ],
    truncated: false,
    redacted: 1,
    readAt: new Date().toISOString(),
  };
}
