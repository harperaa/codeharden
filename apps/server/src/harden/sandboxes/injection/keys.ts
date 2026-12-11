import {
  type HardenKeyDeliveryView,
  type HardenProxyKeySpec,
  hardenProxyKey,
  hardenSignInSpec,
} from "@codeden/contracts";
import type { CloudExecutionBackend } from "../backend";
import type { ProviderSignIn } from "../sign-in/credentials";
import {
  canInject,
  type LaidRule,
  type LaneTarget,
  newPlaceholder,
  type PolicyLanes,
} from "./lanes";

/**
 * A provider's API key at the proxy (`docs/codeharden-cloud-sandboxes.md` §9.2, phase C8; the
 * owner's decision, §14.2): when a person chose it for the provider and the live check confirmed
 * its CLI trusts the proxy's certificate authority, the sandbox's runner gets a placeholder (with
 * the trust setting the CLI needs) instead of the key, and the sandbox's policy, saved at the
 * provider, gets one rule per API host that swaps it for the key. The key is then stored in that
 * policy while the sandbox exists (or until delivery goes back over the link). A subscription
 * token is never injected: it always goes over the link.
 */

/** The injection spec for the option the provider uses now, if any (confirmed or not). */
export function proxySpecFor(signIn: ProviderSignIn, provider: string): HardenProxyKeySpec | null {
  const option = signIn.choice(provider).option;
  return (option && hardenProxyKey(provider, option.id)) || null;
}

/** What the page says about "At the provider's proxy" for one provider. */
export function keyDeliveryView(
  signIn: ProviderSignIn,
  provider: string,
  injectors: readonly string[],
): HardenKeyDeliveryView {
  const mode = signIn.delivery(provider);
  const current = signIn.choice(provider).option;
  const swapSeenAt = current ? signIn.swapSeenAt(provider, current.id) : null;
  const base = { mode, backends: [...injectors], note: null, swapSeenAt };
  if (injectors.length === 0) {
    return {
      ...base,
      proxy: "not_offered",
      reason: "No backend here can inject keys at its proxy",
    };
  }
  const option = signIn.choice(provider).option;
  if (!option) {
    return { ...base, proxy: "not_offered", reason: "Store a key first" };
  }
  const spec = hardenProxyKey(provider, option.id);
  if (!spec) {
    const reason = option.lifetimeDays
      ? `A ${option.label.toLowerCase()} always goes over the link`
      : `${hardenSignInSpec(provider)?.label ?? provider}'s ${option.label} goes over the link: injecting it isn't supported`;
    return { ...base, proxy: "not_offered", reason };
  }
  if (!spec.confirmed) return { ...base, proxy: "not_confirmed", reason: spec.note };
  return { ...base, proxy: "available", reason: null, note: spec.note };
}

/**
 * A sandbox holding only a provider key's placeholder whose session got a model's answer since
 * the rule was laid (final review, minor 3): the first such turn is recorded for the stored key,
 * and the session's timeline says so. The answer is the sandbox runner's usage report, so this is
 * a sign the proxy swapped the key in, not proof, and nothing is gated on it (final review of the
 * fixes, minor 6). True when it was recorded now.
 */
export function noteSwapSeen(opts: {
  signIn: ProviderSignIn;
  provider: string;
  /** When the key's rule was laid over the sandbox's policy (ms). */
  laidAt: number;
  /** The newest time a turn of the session reported output tokens (ms), or null. */
  answeredAt: number | null;
  now: number;
  note: (message: string) => void;
}): boolean {
  const option = opts.signIn.choice(opts.provider).option;
  if (!option || opts.answeredAt === null || opts.answeredAt < opts.laidAt) return false;
  if (opts.signIn.swapSeenAt(opts.provider, option.id)) return false;
  const spec = hardenProxyKey(opts.provider, option.id);
  if (!spec || spec.swapSeen) return false;
  opts.signIn.swapSeen(opts.provider, option.id, new Date(opts.now).toISOString());
  opts.note(
    `A turn got an answer after your ${option.label} was laid at the provider's proxy (the sandbox holds only a placeholder). This is what the sandbox's runner reported: a good sign the proxy swaps the key in, not proof.`,
  );
  return true;
}

/** The rules that inject `value` for `spec`, each with the request that shows it is gone. */
export function keyRules(spec: HardenProxyKeySpec, value: string, placeholder: string): LaidRule[] {
  const sent = `${spec.prefix}${placeholder}`;
  return spec.hosts.map((host) => ({
    rule: {
      host,
      header: spec.header,
      equals: sent,
      set: { [spec.header]: `${spec.prefix}${value}`, host },
    },
    check: {
      url: `https://${host}${spec.probe.path}`,
      headers: { ...spec.probe.headers, [spec.header]: sent },
      absentStatus: spec.probe.absentStatus,
    },
  }));
}

export interface KeysDeps {
  signIn: ProviderSignIn;
  lanes: PolicyLanes;
}

/**
 * On every link to a sandbox whose backend can set its policy: the whole policy written from the
 * server's own copy (the base allow-list, and the provider's key rules when it is injected), so a
 * rule left by anything earlier (an operation the server didn't see finish, a key whose delivery
 * changed) is gone; and the variables to send the runner: placeholders when injected, the key
 * otherwise (C6's delivery over the link).
 */
export class ProxyKeys {
  constructor(private readonly deps: KeysDeps) {}

  /** The spec to inject the provider's key with on `backend` now; null: over the link. */
  injecting(backend: CloudExecutionBackend, provider: string): HardenProxyKeySpec | null {
    if (!canInject(backend) || this.deps.signIn.delivery(provider) !== "proxy") return null;
    const spec = proxySpecFor(this.deps.signIn, provider);
    return spec?.confirmed ? spec : null;
  }

  /**
   * Write the sandbox's policy for a new link and return what its runner gets for `provider`.
   * Throws (and the sandbox is stopped) when a rule taken off can't be confirmed gone.
   */
  async prepare(
    target: LaneTarget,
    provider: string,
    env: Record<string, string> | null,
  ): Promise<Record<string, string> | null> {
    const spec = env ? this.injecting(target.backend, provider) : null;
    return this.deps.lanes.exclusive(target, async (lane) => {
      const before = lane.keys;
      let out = env;
      if (spec && env) {
        const option = this.deps.signIn.choice(provider).option;
        const value = option ? env[option.env[0] ?? ""] : undefined;
        if (option && value) {
          const placeholder = newPlaceholder();
          lane.keys = keyRules(spec, value, placeholder);
          lane.keysLaidAt = Date.now();
          out = {
            ...Object.fromEntries(option.env.map((name) => [name, placeholder])),
            ...spec.trustEnv,
          };
        } else lane.keys = [];
      } else lane.keys = [];
      const removed = before.filter((old) => !lane.keys.includes(old));
      // Every link's write must hold: one that can't leaves a policy nobody can vouch for.
      await this.deps.lanes.writeConfirmed(target, lane, {
        save: true,
        removed,
        stopOnFailure: true,
      });
      return out;
    });
  }

  /** Take the key rules off a sandbox (its delivery went back over the link, or the key went). */
  async drop(target: LaneTarget): Promise<void> {
    await this.deps.lanes.exclusive(target, async (lane) => {
      const removed = lane.keys;
      lane.keys = [];
      await this.deps.lanes.writeConfirmed(target, lane, { save: true, removed });
    });
  }
}
