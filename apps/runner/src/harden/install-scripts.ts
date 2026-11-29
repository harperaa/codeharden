import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Package install scripts in a sandbox (`docs/codeharden-cloud-sandboxes.md` §9.6, phase C6): the
 * user-level settings npm, pnpm (its `.npmrc`-style `rc` and its own `config.yaml`, which newer
 * versions read), Yarn 1 and Yarn 2+ honour to skip a dependency's install scripts. Scripts run
 * by name (`npm run build`) are untouched. Written under the sandbox user's home before setup,
 * one line per file, appended only when it isn't there; taken out again (that line only) when
 * the project's sandboxes may run them. A sandbox's runner starts with them off and only the
 * server's delivered setting turns them on (`sandbox.ts`). A default, not a boundary: an agent
 * with a shell can change these files and variables; it stops the automatic case a compromised
 * package relies on.
 */

/**
 * The environment variables that turn install scripts off, for every process the sandbox's runner
 * starts while they are off (review fixes 2, F2). A repository's own settings file (`.npmrc`,
 * `.yarnrc`, `.yarnrc.yml`, `pnpm-workspace.yaml`) beats the user-level files below; these beat
 * the files, as checked with real installs:
 * - `npm_config_ignore_scripts`: npm (over a project `.npmrc`), and pnpm 10 (over a project
 *   `.npmrc` and an allow-list of dependencies to build);
 * - `pnpm_config_ignore_scripts`: pnpm 11 and later (over the project's `pnpm-workspace.yaml`),
 *   which no longer reads `npm_config_*` for it;
 * - `YARN_ENABLE_SCRIPTS` (Yarn 2 and later) and `YARN_IGNORE_SCRIPTS` (Yarn 1), from Yarn's
 *   documented rule that its environment variables beat its rc files (not run here).
 * Not covered: pnpm 10 with `ignoreScripts: false` in the project's own `pnpm-workspace.yaml`
 * (that file beats its environment), and Bun, which isn't in the sandbox image.
 */
export const INSTALL_SCRIPT_ENV: Readonly<Record<string, string>> = {
  npm_config_ignore_scripts: "true",
  pnpm_config_ignore_scripts: "true",
  YARN_ENABLE_SCRIPTS: "false",
  YARN_IGNORE_SCRIPTS: "true",
};

/** Set (`allow: false`) or take out (`allow: true`) `INSTALL_SCRIPT_ENV` in `env`. */
export function applyInstallScriptEnv(env: NodeJS.ProcessEnv, allow: boolean): void {
  for (const [name, value] of Object.entries(INSTALL_SCRIPT_ENV)) {
    if (allow) delete env[name];
    else env[name] = value;
  }
}

/** Each settings file, relative to the user's home, and the one line that turns scripts off. */
export const INSTALL_SCRIPT_SETTINGS: readonly { file: string; line: string }[] = [
  { file: ".npmrc", line: "ignore-scripts=true" },
  { file: ".config/pnpm/rc", line: "ignore-scripts=true" },
  { file: ".config/pnpm/config.yaml", line: "ignoreScripts: true" },
  { file: ".yarnrc", line: "ignore-scripts true" },
  { file: ".yarnrc.yml", line: "enableScripts: false" },
];

function linesOf(text: string): string[] {
  return text.split(/\r?\n/);
}

/**
 * Turn install scripts off (`allow: false`) or back on (`allow: true`) for the user whose home is
 * `userHome`. Running it again with the same answer changes nothing. Returns the files changed,
 * relative to the home.
 */
export function applyInstallScripts(userHome: string, allow: boolean): string[] {
  const changed: string[] = [];
  for (const { file, line } of INSTALL_SCRIPT_SETTINGS) {
    const path = join(userHome, file);
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    const lines = linesOf(text);
    const present = lines.some((l) => l.trim() === line);
    if (!allow && !present) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const sep = text === "" || text.endsWith("\n") ? "" : "\n";
      writeFileSync(path, `${text}${sep}${line}\n`, { mode: 0o600 });
      changed.push(file);
    } else if (allow && present) {
      const kept = lines.filter((l) => l.trim() !== line);
      writeFileSync(path, kept.join("\n"), { mode: 0o600 });
      changed.push(file);
    }
  }
  return changed;
}
