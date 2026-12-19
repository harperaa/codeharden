import type { RiskAssessment } from "../policy/assessment";
import { binName, unwrap } from "../policy/command-words";
import type { SimpleCommand } from "../policy/shell";

/**
 * CodeHarden: GitHub CLI commands that delete or archive something on GitHub ask at every level,
 * Full included. Upstream reads `gh` only for read-only sessions (`../policy/read-only.ts`), so at
 * Auto and Full `gh repo delete owner/name --yes` ran without asking. Asked here:
 *
 * - `gh repo delete` and `gh repo archive`;
 * - `gh release delete` and `gh release delete-asset`;
 * - `gh api` sending a DELETE, to any endpoint;
 * - `gh api` sending a PATCH or a PUT to a repository itself (`repos/<owner>/<repo>`), which
 *   changes its visibility, name, default branch or archived state.
 *
 * Everything else `gh` does is judged as before. Looked for across the whole command first
 * (`firstInList` in `../policy/risk.ts`), so wrappers, assignments, lists, subshells,
 * substitutions and inline scripts reach it, in every shell the classifier reads. A doubt asks:
 * the command group is read both as gh's parser reads it (an option's value skipped) and without
 * skipping, and a method is found in any word that sets one.
 */

/** The `<group> <command>` pairs that delete or archive, lower-cased. */
const DESTRUCTIVE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["repo", new Set(["delete", "archive"])],
  ["release", new Set(["delete", "delete-asset"])],
]);

/** gh's options that take no value, which its parser doesn't skip a word after. */
const GH_BOOLEAN = new Set(["--help", "-h", "--version", "--yes", "-y"]);

/**
 * The first two command words of `gh <args>`: gh's own reading, where an option written as one
 * word without `=` takes the next word as its value unless it takes none (`gh -R o/r repo
 * delete`), and the plain reading of the first two words that aren't options. After `--`, every
 * word is a command word.
 */
function commandWords(args: readonly string[]): string[][] {
  const read = (skip: boolean): string[] => {
    const words: string[] = [];
    for (let i = 0; i < args.length && words.length < 2; i += 1) {
      const word = args[i] as string;
      if (word === "--") return [...words, ...args.slice(i + 1)].slice(0, 2);
      if (!word.startsWith("-") || word === "-") {
        words.push(word);
        continue;
      }
      const takesNext = !word.includes("=") && (word.startsWith("--") || word.length === 2);
      if (skip && takesNext && !GH_BOOLEAN.has(word)) i += 1;
    }
    return words;
  };
  return [read(true), read(false)];
}

/**
 * The HTTP methods `gh api` is given anywhere in `args` (lower-cased): `-X M`, `-XM`, `-X=M`,
 * `--method M`, `--method=M`, and `-X` at the end of short options run together (`-iXM`).
 */
export function ghApiMethods(args: readonly string[]): string[] {
  const methods: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] as string;
    const next = args[i + 1] ?? "";
    if (word === "--method") methods.push(next);
    else if (word.startsWith("--method=")) methods.push(word.slice("--method=".length));
    else if (!word.startsWith("--") && word.startsWith("-")) {
      const at = word.indexOf("x");
      if (at < 1) continue;
      const rest = word.slice(at + 1).replace(/^=/, "");
      methods.push(rest || next);
    }
  }
  return methods;
}

/** A repository itself as a `gh api` endpoint: `repos/<owner>/<repo>`, with or without `/` or a query. */
const REPOSITORY = /^\/?repos\/[^/?#\s]+\/[^/?#\s]+\/?(?:[?#].*)?$/;

/** Why `gh <args>` deletes or archives something on GitHub, or undefined. `args` are lower-cased. */
export function ghDestructiveReason(args: readonly string[]): string | undefined {
  const readings = commandWords(args);
  for (const [group = "", command = ""] of readings) {
    if (DESTRUCTIVE.get(group)?.has(command)) {
      return `Runs gh ${group} ${command}, which can't be undone from here`;
    }
  }
  if (!readings.some(([group]) => group === "api")) return undefined;
  const methods = ghApiMethods(args);
  if (methods.includes("delete")) return "Sends a DELETE request to GitHub with gh api";
  if (methods.some((m) => m === "patch" || m === "put") && args.some((a) => REPOSITORY.test(a))) {
    return "Changes a GitHub repository's settings with gh api";
  }
  return undefined;
}

/** A verdict on a destructive gh command, which every level asks about. */
function ghDestructiveRisk(reason: string): RiskAssessment {
  return { risky: true, action: "other", reason, always: true };
}

/** One simple command's destructive gh call (`gh repo delete …`, `gh api -X DELETE …`), if any. */
export function ghDestructiveCommand(cmd: SimpleCommand): RiskAssessment | undefined {
  const { tokens } = unwrap(cmd.words);
  if (binName(tokens[0]) !== "gh") return undefined;
  const reason = ghDestructiveReason(tokens.slice(1).map((a) => a.toLowerCase()));
  return reason ? ghDestructiveRisk(reason) : undefined;
}
