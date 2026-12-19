import type { VercelPolicy, VercelRule } from "../../src/harden/sandboxes/drivers/vercel/port";

/**
 * The scripted SDK's network proxy (phase C8): each sandbox's saved policy and its running
 * session's, replaced whole on each update as Vercel's are; header rules applied to a request as
 * the firewall docs describe (by host, the matched header's exact value, the path and method; a
 * request that matches nothing passes unchanged). The probe command the driver runs is answered
 * from here, as GitHub would: an `authorization` header carrying a valid token gets 200, any other
 * 401. Nothing here holds a real credential.
 */

export interface ProxyRequest {
  host: string;
  path: string;
  method: string;
  headers: Record<string, string>;
}

export interface PolicyWrite {
  name: string;
  save: boolean;
  policy: VercelPolicy;
  at: number;
}

export class FakeVercelProxy {
  /** Each sandbox's saved policy (its next run starts with it). */
  readonly saved = new Map<string, VercelPolicy>();
  /** Each running session's policy. */
  readonly live = new Map<string, VercelPolicy>();
  /** Every update, in order. */
  readonly writes: PolicyWrite[] = [];
  /** Tokens GitHub accepts (fake values, set by tests). */
  readonly validTokens = new Set<string>();
  /**
   * The next updates fail: `applied` true fails after the session took the new policy (Vercel's
   * update isn't atomic), false before.
   */
  failures: { applied: boolean }[] = [];
  /** Probes answer nothing (a TLS error, a refused request). */
  blindProbes = false;
  /** Called on each update, after it applied (tests look at the policy then). */
  onWrite: ((write: PolicyWrite) => void) | null = null;

  constructor(private readonly now: () => number) {}

  created(name: string, policy: VercelPolicy): void {
    this.saved.set(name, policy);
    this.live.set(name, policy);
  }

  /** A run starts from the saved policy; a stop drops the live one. */
  resumed(name: string): void {
    const saved = this.saved.get(name);
    if (saved) this.live.set(name, saved);
  }

  stopped(name: string): void {
    this.live.delete(name);
  }

  update(name: string, policy: VercelPolicy, opts: { save: boolean; running: boolean }): void {
    const failure = this.failures.shift();
    if (failure && !failure.applied) throw new Error("policy update failed");
    if (opts.running) this.live.set(name, policy);
    if (failure) throw new Error("saving the configuration failed");
    if (opts.save) this.saved.set(name, policy);
    const write = { name, save: opts.save, policy, at: this.now() };
    this.writes.push(write);
    this.onWrite?.(write);
  }

  /** The rules of a host in the sandbox's live policy. */
  rulesFor(name: string, host: string): VercelRule[] {
    const policy = this.live.get(name);
    if (!policy || typeof policy === "string" || Array.isArray(policy.allow)) return [];
    return (policy.allow as Record<string, VercelRule[]>)[host] ?? [];
  }

  /** The request as it leaves the proxy: the first matching rule's headers set. */
  send(name: string, request: ProxyRequest): ProxyRequest {
    const lower = Object.fromEntries(
      Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    for (const rule of this.rulesFor(name, request.host)) {
      if (!matches(rule, request, lower)) continue;
      const set = Object.fromEntries(
        rule.transform
          .flatMap((t) => Object.entries(t.headers))
          .map(([k, v]) => [k.toLowerCase(), v]),
      );
      return { ...request, headers: { ...lower, ...set } };
    }
    return { ...request, headers: lower };
  }

  /** GitHub's answer to a probe: 200 with a valid token, 401 with any other credential. */
  answer(name: string, url: string, headers: Record<string, string>): number | null {
    if (this.blindProbes || !this.live.has(name)) return null;
    const parsed = new URL(url);
    const out = this.send(name, {
      host: parsed.hostname,
      path: parsed.pathname,
      method: "GET",
      headers,
    });
    const auth = out.headers.authorization ?? out.headers["x-api-key"];
    if (!auth) return 200;
    const basic = /^Basic (.+)$/.exec(auth);
    const secret = basic
      ? Buffer.from(basic[1] ?? "", "base64")
          .toString()
          .split(":")
          .slice(1)
          .join(":")
      : auth.replace(/^Bearer /, "");
    return this.validTokens.has(secret) ? 200 : 401;
  }
}

function test(matcher: { exact: string } | { regex: string } | undefined, value: string): boolean {
  if (!matcher) return true;
  return "exact" in matcher ? matcher.exact === value : new RegExp(matcher.regex).test(value);
}

function matches(rule: VercelRule, request: ProxyRequest, headers: Record<string, string>) {
  const m = rule.match;
  if (m.method && !m.method.includes(request.method)) return false;
  if (!test(m.path, request.path)) return false;
  return m.headers.every((h) => {
    const key = "exact" in h.key ? h.key.exact.toLowerCase() : "";
    const value = headers[key];
    return value !== undefined && test(h.value, value);
  });
}
