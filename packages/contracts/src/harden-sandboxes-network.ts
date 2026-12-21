import { z } from "zod";

/**
 * Outbound network in a cloud sandbox (`docs/codeharden-cloud-sandboxes.md` §9.3): restricted by
 * default on every backend that can enforce it, to exact hostnames (no wildcards: an entry that
 * matches more than it says is a hole nobody chose). This module imports only zod, so the sandbox
 * spec (`harden-sandboxes.ts`) and the settings (`harden-sandboxes-settings.ts`) can both use it.
 */

/** Labels of letters, digits and inner hyphens, at least two of them, 253 characters at most. */
const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Whether `host` is a plain hostname: no scheme, port, path, wildcard or IP address. */
export function isPlainHostname(host: string): boolean {
  if (!HOSTNAME.test(host)) return false;
  // An all-digit last label is an IPv4 address, not a name.
  return !/^\d+$/.test(host.slice(host.lastIndexOf(".") + 1));
}

/**
 * A host on a restricted list: a plain hostname, matched exactly (no wildcards, which would match
 * more than they say). Spaces around it and capitals are taken off.
 */
export const SandboxHostname = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isPlainHostname, {
    error: (issue) =>
      `"${String(issue.input)}" isn't a plain hostname: give a name like registry.example.com, without a scheme, port, path or wildcard`,
  });
export type SandboxHostname = z.infer<typeof SandboxHostname>;

/** At most this many hosts on one sandbox's restricted list (the base list, a provider's, extras). */
export const HARDEN_SANDBOX_POLICY_HOSTS_MAX = 256;

/**
 * A sandbox's outbound network, applied when it is made: `open` to the whole internet, or
 * `restricted` to exactly `hosts` (everything else is refused by the provider's proxy).
 */
export const CloudNetworkPolicy = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("open") }),
  z.object({
    mode: z.literal("restricted"),
    hosts: z.array(SandboxHostname).max(HARDEN_SANDBOX_POLICY_HOSTS_MAX),
  }),
]);
export type CloudNetworkPolicy = z.infer<typeof CloudNetworkPolicy>;

/** A policy that allows nothing: what a spec gets when nobody said otherwise (fails closed). */
export const NO_NETWORK: CloudNetworkPolicy = { mode: "restricted", hosts: [] };

/**
 * Every restricted sandbox may reach these: GitHub (clone, fetch, push, release downloads), the
 * public package registries and the image's OS package archive (Ubuntu, x64). Exact names.
 */
export const HARDEN_SANDBOX_BASE_HOSTS: readonly string[] = [
  // GitHub
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "uploads.github.com",
  "objects.githubusercontent.com",
  "raw.githubusercontent.com",
  "release-assets.githubusercontent.com",
  // npm, Yarn, JSR, Node.js headers (node-gyp)
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "repo.yarnpkg.com",
  "jsr.io",
  "npm.jsr.io",
  "nodejs.org",
  // PyPI
  "pypi.org",
  "files.pythonhosted.org",
  // crates.io and the Rust toolchain
  "crates.io",
  "index.crates.io",
  "static.crates.io",
  "static.rust-lang.org",
  // Go modules
  "proxy.golang.org",
  "sum.golang.org",
  // RubyGems
  "rubygems.org",
  "index.rubygems.org",
  // Maven Central and Gradle
  "repo.maven.apache.org",
  "repo1.maven.org",
  "plugins.gradle.org",
  "services.gradle.org",
  // The image's OS archive (Ubuntu)
  "archive.ubuntu.com",
  "security.ubuntu.com",
];

/**
 * A restricted sandbox's hosts: the base list, the session's provider's API hosts and the hosts a
 * person added, each once, sorted. Throws when they come to more than a policy may hold.
 */
export function restrictedNetwork(opts: {
  providerHosts: readonly string[];
  extraHosts: readonly string[];
}): CloudNetworkPolicy {
  const hosts = [
    ...new Set([...HARDEN_SANDBOX_BASE_HOSTS, ...opts.providerHosts, ...opts.extraHosts]),
  ].sort();
  return CloudNetworkPolicy.parse({ mode: "restricted", hosts });
}

/**
 * The one line a session in a restricted sandbox gets in its system prompt (§9.3), so it says
 * which host it needs instead of retrying.
 */
export const HARDEN_RESTRICTED_NETWORK_NOTICE =
  "This session runs in a cloud sandbox whose outbound network is restricted to GitHub, the public package registries and its own provider's API (plus hosts the person added): requests to any other host fail. Don't retry them or look for a way around it; say which host you need and why, and the person can add it in Settings › Sandboxes.";

/**
 * `harden.network`: what the runner adds to each session's system prompt about its sandbox's
 * network (the notice above, or nothing when it is open). Sent by the server after every link
 * handshake, like the credentials.
 */
export const HardenNetworkCommand = z.object({
  name: z.literal("harden.network"),
  notice: z.string().min(1).max(2000).nullable(),
});
export type HardenNetworkCommand = z.infer<typeof HardenNetworkCommand>;

/** Its result: whether the runner holds a notice now. */
export const HardenNetworkResult = z.object({ restricted: z.boolean() });
