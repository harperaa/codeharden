import type { CloudProbe, CloudProxyPolicy, CloudProxyRule } from "../../driver";
import type { VercelCommand, VercelPolicy, VercelRule, VercelSandbox } from "./port";
import { policyOf } from "./summary";

/**
 * Vercel's side of credentials at the proxy (`docs/codeharden-cloud-sandboxes.md` §9.2, §9.5,
 * phase C8): the neutral policy in the SDK's record form, and the probe a policy change is
 * checked with. Vercel's firewall docs (read 2026-11-28): "Credentials brokering injects
 * credentials into egressing traffic. The secrets never enter the sandbox"; "only matching
 * requests are transformed. A request that matches no rule still reaches the domain unchanged";
 * the firewall terminates TLS only for domains with such rules, with a per-sandbox CA it adds to
 * the system store; matching is on the TLS server name, so each host has its own rules; header
 * names match in any case, values exactly; "Each supplied policy replaces the previous policy in
 * full".
 */

/** The neutral rule as Vercel's: the placeholder's header, the path and methods, the headers set. */
function vercelRule(rule: CloudProxyRule): VercelRule {
  return {
    match: {
      headers: [{ key: { exact: rule.header.toLowerCase() }, value: { exact: rule.equals } }],
      ...(rule.path ? { path: { regex: rule.path } } : {}),
      ...(rule.methods ? { method: [...rule.methods] } : {}),
    },
    transform: [{ headers: { ...rule.set } }],
  };
}

/** Whether the policy's allow-list lets the sandbox reach `host` at all. */
function allows(policy: CloudProxyPolicy, host: string): boolean {
  return policy.network.mode === "open" || policy.network.hosts.includes(host);
}

/**
 * The SDK's policy for `policy`: without rules exactly C7's (`policyOf`); with rules the record
 * form, each allowed host with its rules (none for most) and `"*"` for an open network. A rule
 * for a host the allow-list doesn't allow is dropped, so a rule never widens the network.
 */
export function vercelPolicy(policy: CloudProxyPolicy): VercelPolicy {
  const rules = policy.rules.filter((rule) => allows(policy, rule.host));
  if (rules.length === 0) return policyOf(policy.network);
  const allow: Record<string, VercelRule[]> = {};
  if (policy.network.mode === "open") allow["*"] = [];
  else for (const host of policy.network.hosts) allow[host] = [];
  for (const rule of rules) {
    const list = allow[rule.host] ?? [];
    list.push(vercelRule(rule));
    allow[rule.host] = list;
  }
  return { allow };
}

/** Every value a policy's rules set: secrets, scrubbed from the driver's messages. */
export function policySecrets(policy: CloudProxyPolicy): string[] {
  return policy.rules.flatMap((rule) => Object.values(rule.set));
}

/**
 * The probe: one request with Node's own `fetch` (Node is in every runner image), trusting the
 * system store, which the per-sandbox CA is added to (`NODE_USE_SYSTEM_CA=1`), no redirects, a
 * 20 s limit; it prints `status:<code>` or `error:<reason>`. The URL and headers are arguments,
 * never a shell's.
 */
const PROBE_SCRIPT = [
  "const [url, headers] = process.argv.slice(1);",
  "fetch(url, { headers: JSON.parse(headers), redirect: 'manual', signal: AbortSignal.timeout(20000) })",
  "  .then((r) => console.log('status:' + r.status))",
  "  .catch((e) => console.log('error:' + String((e && e.cause && e.cause.code) || e)))",
].join("\n");

export function probeCommand(request: CloudProbe): { cmd: string; args: string[] } {
  return {
    cmd: "env",
    args: [
      "NODE_USE_SYSTEM_CA=1",
      "node",
      "-e",
      PROBE_SCRIPT,
      request.url,
      JSON.stringify(request.headers),
    ],
  };
}

/** What a probe's command printed, as an HTTP status; null for none. */
export function probeStatus(output: string): number | null {
  const match = /status:(\d{3})/.exec(output);
  return match ? Number(match[1]) : null;
}

/** Run the probe in `box` and read its answer (its output is bounded to 4 KiB). */
export async function runProbe(
  box: VercelSandbox,
  request: CloudProbe,
  signal: AbortSignal,
): Promise<number | null> {
  const command: VercelCommand = await box.runCommand(probeCommand(request));
  let out = "";
  for await (const line of command.logs(signal)) {
    if (out.length < 4096) out += line.data;
  }
  return probeStatus(out);
}
