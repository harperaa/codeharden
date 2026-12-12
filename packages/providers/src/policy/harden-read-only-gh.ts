/**
 * CodeHarden: the forms of `gh api` that make gh send something other than a GET, read the way
 * gh's own option parser reads them, for the read-only allowlist (`./read-only-tools`, `ghDenial`).
 * Upstream's rule matches `-f`, `-F`, `--field`, `--raw-field` and `--input` only as whole words
 * and takes the first method it finds. gh also reads:
 *
 * - a short option with its value in the same word: `-fkey=value`, `-Fkey=value`, `-XPOST`;
 * - short options run together, the last one taking the rest of the word or the next word as its
 *   value: `-ifkey=value`, `-iXPOST`, `-if key=value`;
 * - a repeated method, of which the last counts: `-X GET -X POST`;
 * - `--method`, `--field`, `--raw-field` and `--input` with their value after `=`.
 *
 * Every word of the command is read (a value that looks like an option is read as one too), so
 * a doubt only refuses more. A short option gh's `api` doesn't have is refused as well (gh
 * would fail on it anyway), and so is the `graphql` endpoint, whose queries gh sends as a POST.
 * This only adds refusals to upstream's rule, which stays as it is.
 *
 * `args` are the words after `gh`, lower-cased by the caller, so `-F` reads as `-f` and `-X` as
 * `-x`; both of each pair are handled alike here.
 */

/** `gh api`'s short option that takes no value: `-i` (`--include`). */
const SHORT_FLAGS = new Set(["i"]);
/**
 * `gh api`'s short options that take a value (the rest of the word, else the next word), lower-
 * cased: `-F`/`-f` fields, `-H` header, `-X` method, `-p` preview, `-q` jq, `-t` template, and
 * `-R` (repository), which the allowlist also skips. gh's `-h` (help) reads as `-H` here: taken
 * for a value taker, it only stops reading the word sooner.
 */
const SHORT_VALUED = new Set(["f", "h", "x", "p", "q", "t", "r"]);
/** Long options that send a body, and so a POST. */
const BODY_LONG = ["--field", "--raw-field", "--input"];

const REFUSED = "Only GET requests with gh api are allowed in a read-only session";

/**
 * What one word asks of gh, read as gh's parser reads it: the methods it sets (none for most
 * words), `body` for a field or input (which make the request a POST), or `unknown` for a short
 * option gh's api doesn't have. `next` is the word after it, a value taken from there.
 */
function methodsOf(word: string, next: string | undefined): string[] | "body" | "unknown" {
  if (word.startsWith("--")) {
    const name = word.split("=")[0] as string;
    if (BODY_LONG.includes(name)) return "body";
    if (name !== "--method") return [];
    const at = word.indexOf("=");
    return [at >= 0 ? word.slice(at + 1) : (next ?? "")];
  }
  if (!word.startsWith("-") || word === "-") return [];
  for (let i = 1; i < word.length; i += 1) {
    const c = word[i] as string;
    if (SHORT_FLAGS.has(c)) continue;
    if (!SHORT_VALUED.has(c)) return "unknown";
    if (c === "f") return "body";
    if (c !== "x") return [];
    const rest = word.slice(i + 1);
    // gh's parser takes `-X=POST` as `POST`.
    return [rest ? rest.replace(/^=/, "") : (next ?? "")];
  }
  return [];
}

/** gh's own options that take no value, which its command parser doesn't skip a word after. */
const GH_BOOLEAN = new Set(["--help", "-h", "--version"]);

/**
 * The command gh runs, found the way its command parser finds it: the first word that is not an
 * option and not taken as an option's value. An option written as one word without `=` (`--x`,
 * or `-x` alone) takes the next word as its value there unless gh knows it takes none, so
 * `gh --preview search api …` runs `api`.
 */
function ghCommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] as string;
    if (word === "--") return args[i + 1];
    if (!word.startsWith("-") || word === "-") return word;
    const takesNext = !word.includes("=") && (word.startsWith("--") || word.length === 2);
    if (takesNext && !GH_BOOLEAN.has(word)) i += 1;
  }
  return undefined;
}

/**
 * Why `gh <args>` (lower-cased) is refused before upstream's rule reads its command group, or
 * undefined. `group` is the group upstream's rule found; when gh's own parser would run another
 * command, which of the two checks applies can't be told, so the command is refused.
 */
export function hardenGhCommandDenial(
  args: readonly string[],
  group: string | undefined,
): string | undefined {
  const command = ghCommand(args);
  if (command === group) return undefined;
  return "gh may run a different command than the one checked here, so this is not allowed in a read-only session; put the command first (gh pr list …, gh api …) and its options after it";
}

/** The endpoint words of `gh api`: `graphql`, written with or without a leading `/` or a query. */
const isGraphql = (word: string) => /^\/*graphql(?:[?#/].*)?$/.test(word);

/**
 * Why `gh api <args>` is refused in a read-only session beyond upstream's rule, or undefined.
 * `args` are lower-cased and hold every word after `gh`.
 */
export function hardenGhApiDenial(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] as string;
    if (isGraphql(word)) {
      return "gh api graphql sends a POST, so it is not allowed in a read-only session; use gh's reading commands or a REST GET";
    }
    // Words before `api` are read too: gh's command parser hands options written before the
    // command's name (`gh -XPOST api …`) to the command.
    const read = methodsOf(word, args[i + 1]);
    if (read === "body") return REFUSED;
    if (read === "unknown") {
      return `gh api with the option ${word} is not allowed in a read-only session; use -X GET, -H, -q, -t, -i, --paginate or --jq`;
    }
    if (read.some((method) => method !== "get")) return REFUSED;
  }
  return undefined;
}
