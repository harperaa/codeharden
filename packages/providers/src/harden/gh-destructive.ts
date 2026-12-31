import { type RiskAssessment, risky } from "../policy/assessment";
import { binName, unwrap } from "../policy/command-words";
import type { SimpleCommand } from "../policy/shell";

/**
 * CodeHarden: GitHub CLI commands that delete or archive something on GitHub. Upstream reads `gh`
 * only for read-only sessions (`../policy/read-only.ts`), so at Auto and Full they ran unasked.
 *
 * Every level asks about what takes a whole repository away (`ghDestructiveCommand`), or may:
 *
 * - `gh repo delete` and `gh repo archive`;
 * - `gh api` sending a DELETE, a PATCH or a PUT to a repository itself (`repos/<owner>/<repo>`,
 *   `repositories/<id>`; a PATCH changes its visibility, name or archived state), its owner and
 *   name written out or not (`repos/$OWNER/$NAME`);
 * - `gh api graphql` with the `deleteRepository` or `archiveRepository` mutation;
 * - `gh api` sending a DELETE to an organization itself, or to an endpoint that can't be told from
 *   these because a part of it is only known when the command runs.
 *
 * Only Auto asks about a delete that leaves the repository (`ghDeleteCommand`): `gh release
 * delete`, `gh release delete-asset`, and a DELETE to any other endpoint (a ref, a label, a
 * comment, a workflow run).
 *
 * Everything else `gh` does is judged as before. The first is looked for across the whole command
 * (`firstInList` in `../policy/risk.ts`), so wrappers, assignments, lists, subshells, substitutions
 * and inline scripts reach it, in every shell the classifier reads. A doubt asks: the command group
 * is read both as gh's parser reads it (an option's value skipped) and without skipping, and a
 * method is found in any word that sets one.
 */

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

/** A part of a word only known when the command runs: a variable, a substitution, `xargs`' `{}`. */
const RUN_TIME = /[$`%]|\{\}/;
/** `gh api`'s options that take the next word, in lower case (`-H`, `-F` and `-X` included). */
const API_VALUED = new Set([
  ...["-x", "--method", "-f", "--field", "--raw-field", "-h", "--header", "-q", "--jq"],
  ...["-t", "--template", "-p", "--preview", "--input", "--cache", "--hostname"],
]);

/** The words of `gh api <args>` that may be its endpoint: those that are no option or its value. */
function endpoints(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] as string;
    if (API_VALUED.has(word)) i += 1;
    else if (!word.startsWith("-") && word !== "api") out.push(word);
  }
  return out;
}

/** An endpoint's path, part by part: no host, query or empty part, and `.` and `..` followed. */
function pathParts(endpoint: string): string[] {
  let path = endpoint.replace(/^["']|["']$/g, "").replace(/^https?:\/\/[^/]*/, "");
  path = path
    .replace(/[?#].*$/s, "")
    .replace(/%2f/g, "/")
    .replace(/%2e/g, ".");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  // GitHub Enterprise Server's API is below `/api/v3`.
  return parts[0] === "api" && parts[1] === "v3" ? parts.slice(2) : parts;
}

/**
 * What `endpoint` names: the repository (or organization) `itself`, something `below` it or
 * elsewhere, or `unknown` when a part only known when the command runs decides it. A repository's
 * owner and name may be one variable (`repos/$REPO/releases/1`), and the last part may turn out
 * empty (`repos/o/r/$X`), so only a written part after them says that it is something below.
 */
function named(endpoint: string): "itself" | "below" | "unknown" {
  const [root = "", ...rest] = pathParts(endpoint);
  if (root === "" || RUN_TIME.test(root)) return "unknown";
  const names = root === "repos" ? 2 : root === "repositories" || root === "orgs" ? 1 : undefined;
  if (names === undefined) return "below";
  const open = rest.some((part) => RUN_TIME.test(part));
  if (rest.length <= names) return open ? "unknown" : "itself";
  return rest.slice(names).some((part) => !RUN_TIME.test(part)) ? "below" : "unknown";
}

/**
 * True when `endpoint` names a repository (or organization) itself, or may: no more parts follow
 * its root than name one, whether or not they are known (`repos/$O/$R`, `repos/$REPO`).
 */
function mayBeItself(endpoint: string): boolean {
  if (named(endpoint) === "itself") return true;
  const [root = "", ...rest] = pathParts(endpoint);
  return root === "repos" && rest.length > 0 && rest.length <= 2;
}

/** GraphQL's mutations that delete or archive a repository, in lower case. */
const REPOSITORY_MUTATION = /(?<!\w)(delete|archive)repository(?!\w)/;

/** A destructive gh command: why it asks, and whether it takes, or may take, the repository. */
interface Destructive {
  reason: string;
  repository: boolean;
}

/** What `gh <args>` deletes or archives on GitHub, or undefined. `args` are lower-cased. */
export function ghDestructive(args: readonly string[]): Destructive | undefined {
  const readings = commandWords(args);
  const runs = (group: string, ...commands: string[]) =>
    readings.find(([g, c = ""]) => g === group && commands.includes(c))?.[1];
  const repo = runs("repo", "delete", "archive");
  if (repo) {
    return { reason: `Runs gh repo ${repo}, which can't be undone from here`, repository: true };
  }
  if (readings.some(([group]) => group === "api")) {
    const methods = ghApiMethods(args);
    const targets = endpoints(args).map(named);
    const changes = methods.some((m) => m === "patch" || m === "put");
    if (methods.includes("delete")) {
      const below = targets.length > 0 && targets.every((t) => t === "below");
      return { reason: "Sends a DELETE request to GitHub with gh api", repository: !below };
    }
    // A PATCH or a PUT elsewhere is ordinary work (an issue's title, a file's contents).
    if (changes && endpoints(args).some(mayBeItself)) {
      return { reason: "Changes a GitHub repository's settings with gh api", repository: true };
    }
    const mutation = args.includes("graphql")
      ? args.map((word) => REPOSITORY_MUTATION.exec(word)?.[1]).find(Boolean)
      : undefined;
    if (mutation) {
      return { reason: `Asks GitHub to ${mutation} a repository with gh api`, repository: true };
    }
  }
  const release = runs("release", "delete", "delete-asset");
  if (!release) return undefined;
  return {
    reason: `Runs gh release ${release}, which can't be undone from here`,
    repository: false,
  };
}

/** `ghDestructive` for one simple command. */
function destructive(cmd: SimpleCommand): Destructive | undefined {
  const { tokens } = unwrap(cmd.words);
  if (binName(tokens[0]) !== "gh") return undefined;
  return ghDestructive(tokens.slice(1).map((a) => a.toLowerCase()));
}

/** A gh call that takes, or may take, a whole repository: every level asks. */
export function ghDestructiveCommand(cmd: SimpleCommand): RiskAssessment | undefined {
  const found = destructive(cmd);
  if (!found?.repository) return undefined;
  return { risky: true, action: "other", reason: found.reason, always: true };
}

/** A gh call that deletes something and leaves the repository: Auto asks. */
export function ghDeleteCommand(cmd: SimpleCommand): RiskAssessment | undefined {
  const found = destructive(cmd);
  return found && !found.repository ? risky("other", found.reason) : undefined;
}
