/**
 * The oldest Node.js CodeHarden runs on, as a post-quantum control (CodeHarden,
 * `docs/security/POST-QUANTUM-PLAN.md`).
 *
 * Node.js 24.5.0 is the first 24.x built on OpenSSL 3.5, whose default TLS key shares are the
 * hybrid `X25519MLKEM768` and `X25519`. On 24.0 to 24.4 (OpenSSL 3.0) every TLS connection the
 * server and the runner make is classical, open to "harvest now, decrypt later". The CLI refuses
 * an older Node.js and the setup check reports it; `engines.node` in `package.json` says the same,
 * and `scripts/harden/pq-runtime-floor.test.mjs` keeps them all equal to this value.
 *
 * Setting `ecdhCurve` or TLS `groups` anywhere would replace that hybrid default, so the same
 * test refuses them in the product's source and scripts.
 */
export const HARDEN_MIN_NODE_VERSION = "24.5.0";

/**
 * `major.minor.patch` of a Node.js version string (`v24.5.0`, `24.5.0-pre`), or undefined. Named
 * apart from upstream's `parseNodeVersion` (`node-runtime.ts`), which the same barrel exports.
 */
export function hardenParseNodeVersion(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether `version` is at or above `HARDEN_MIN_NODE_VERSION`. An unreadable version is not. */
export function meetsHardenNodeFloor(version: string): boolean {
  const found = hardenParseNodeVersion(version);
  const floor = hardenParseNodeVersion(HARDEN_MIN_NODE_VERSION);
  if (!found || !floor) return false;
  for (let i = 0; i < 3; i += 1) {
    if (found[i] !== floor[i]) return (found[i] ?? 0) > (floor[i] ?? 0);
  }
  return true;
}
