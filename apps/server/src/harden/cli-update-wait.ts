import { defaultShell, shellCommandLine } from "@codeden/providers";

/**
 * Updates of the agent CLIs (Settings › Updates), as CodeHarden offers them.
 *
 * Upstream's next version offers the newest release on npm's channel the moment it is
 * published, installs it with npm's install scripts, and for Cursor, Antigravity and copies not
 * installed with npm runs the tool's own updater, which picks a release itself.
 *
 * CodeHarden:
 * - offers a release only once it has been public on npm for 48 hours (npm's own publish time),
 *   the same wait its upstream syncs and its own releases keep;
 * - installs it with `--ignore-scripts` when the release declares no install script of its own
 *   (some CLIs need theirs to put their program in place, and those keep it);
 * - runs only a command that names that release: a tool's own updater that picks a release
 *   itself is left to the person, in a terminal.
 *
 * Nothing here imports upstream's update service, so the module is valid on either side of the
 * sync; the sync's merge adds two lines to upstream's `cli-updates.ts` that call it.
 */

export const HARDEN_CLI_RELEASE_WAIT_HOURS = 48;
const WAIT_MS = HARDEN_CLI_RELEASE_WAIT_HOURS * 3600_000;
const TIMEOUT_MS = 15_000;

/** npm's lifecycle scripts that run when a package is installed. */
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"] as const;

/** What upstream's release read returns (`services/updates/cli-updates.ts`). */
export interface HardenCliRelease {
  latest: string | null;
  error: string | null;
}

/** Upstream's planned command (`services/updates/cli-commands.ts`, `CliCommand`). */
export interface HardenCliCommand {
  file: string;
  args: string[];
  display: string;
}

/** Releases read since start whose package declares no install script: `<package>@<version>`. */
const scriptless = new Set<string>();

export const hardenReleaseTooNew = (version: string, hours: number) =>
  `${version} was published less than ${HARDEN_CLI_RELEASE_WAIT_HOURS} hours ago. CodeHarden offers a release once it has been public for ${HARDEN_CLI_RELEASE_WAIT_HOURS} hours (about ${hours} ${hours === 1 ? "hour" : "hours"} to go).`;

export const HARDEN_RELEASE_UNDATED =
  "Couldn't read when this release was published on npm. Try again later.";

export const HARDEN_OWN_UPDATER =
  "This copy updates with its own updater, which picks a release itself. CodeHarden installs only a named release that has been public for 48 hours: update it from a terminal when you choose to.";

/**
 * The channel's release, once it has been public for 48 hours. Reads the package's public
 * metadata from the same registry (no paths, versions of this computer or credentials go out).
 */
export async function hardenAgedRelease(
  registry: string,
  pkg: string,
  version: string,
  fetcher: typeof fetch,
  now: () => number = Date.now,
): Promise<HardenCliRelease> {
  try {
    const url = `${registry.replace(/\/+$/, "")}/${pkg.replaceAll("/", "%2f")}`;
    const response = await fetcher(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { latest: null, error: HARDEN_RELEASE_UNDATED };
    const body = (await response.json()) as {
      time?: Record<string, unknown>;
      versions?: Record<string, { scripts?: Record<string, unknown> } | undefined>;
    };
    const published = body.time?.[version];
    const at = typeof published === "string" ? Date.parse(published) : Number.NaN;
    if (!Number.isFinite(at)) return { latest: null, error: HARDEN_RELEASE_UNDATED };
    const left = at + WAIT_MS - now();
    if (left > 0)
      return { latest: null, error: hardenReleaseTooNew(version, Math.ceil(left / 3600_000)) };
    const scripts = body.versions?.[version]?.scripts ?? {};
    const key = `${pkg}@${version}`;
    if (INSTALL_SCRIPTS.some((name) => typeof scripts[name] === "string")) scriptless.delete(key);
    else scriptless.add(key);
    return { latest: version, error: null };
  } catch {
    return { latest: null, error: HARDEN_RELEASE_UNDATED };
  }
}

/**
 * The command CodeHarden runs for an update, or none. A command must name the release it
 * installs (`<package>@<version>` for npm, the version for a tool's own `upgrade`); npm skips
 * install scripts when the release declares none.
 */
export function hardenCliPlan<C extends HardenCliCommand>(
  command: C | null,
  error: string | null,
  latest: string | null,
): { command: C | null; error: string | null } {
  if (!command) return { command, error };
  if (!latest || !command.args.some((arg) => arg === latest || arg.endsWith(`@${latest}`)))
    return { command: null, error: error ?? HARDEN_OWN_UPDATER };
  const spec = command.args.at(-1) ?? "";
  if (command.file !== "npm" || command.args[0] !== "install" || !scriptless.has(spec))
    return { command, error };
  const args = [...command.args.slice(0, -1), "--ignore-scripts", spec];
  return {
    command: { ...command, args, display: shellCommandLine(defaultShell(), command.file, args) },
    error,
  };
}
