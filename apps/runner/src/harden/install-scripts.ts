import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Package install scripts in a sandbox (`docs/codeharden-cloud-sandboxes.md` §9.6, phase C6): the
 * user-level settings npm, pnpm (its `.npmrc`-style `rc` and its own `config.yaml`, which newer
 * versions read), Yarn 1 and Yarn 2+ honour to skip a dependency's install scripts. Scripts run
 * by name (`npm run build`) are untouched. Written under the sandbox user's home before setup,
 * one line per file, appended only when it isn't there; taken out again (that line only) when
 * the project's sandboxes may run them. A default, not a boundary: an agent with a shell can
 * change these files; it stops the automatic case a compromised package relies on.
 */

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
