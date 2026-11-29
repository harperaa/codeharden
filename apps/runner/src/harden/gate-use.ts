import { networkInterfaces } from "node:os";

/**
 * Whose requests count as use of a public preview link (the review of the fixes, link use): only
 * ones from outside the sandbox. A request from the sandbox's loopback or from one of its own
 * addresses is the agent's own code (or anything else running there), which must not keep a paid
 * sandbox awake. The runner reports the result (`gateIdleMs`); an agent that controls the runner
 * itself can still report anything, which the server bounds by the link's lifetime and the caps.
 */

/** The address without an IPv4-mapped IPv6 prefix, lower case. */
function plain(address: string): string {
  const lower = address.toLowerCase();
  return lower.startsWith("::ffff:") && lower.includes(".") ? lower.slice(7) : lower;
}

/** Whether `address` is loopback (127.0.0.0/8, ::1) or one of the sandbox's own `own`. */
export function insideSandbox(address: string | undefined, own: ReadonlySet<string>): boolean {
  // An address that can't be told counts as inside: it doesn't keep anything awake.
  if (!address) return true;
  const a = plain(address);
  if (a === "::1" || a.startsWith("127.")) return true;
  return own.has(a);
}

/** The sandbox's interface addresses, read when asked (they may change with the network). */
export function sandboxAddresses(): ReadonlySet<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) out.add(plain(entry.address));
  }
  return out;
}
