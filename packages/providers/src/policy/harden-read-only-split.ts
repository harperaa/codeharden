/**
 * CodeHarden: where the read-only allowlist (`./read-only`) splits a command line into simple
 * commands. Upstream splits on every `;`, `&&`, `||`, `|`, `&` and line break, inside quotes too,
 * so a quoted argument holding one (`gh pr list --jq ".[] | .number"`) is cut into pieces that are
 * then refused. Here an operator inside quotes is left alone, but only where every shell the
 * command may run under reads those quotes the same way; anywhere else the command is split as
 * upstream splits it. Over-splitting only refuses more; under-splitting would let a shell run a
 * command no check saw, so every doubt falls back to upstream's split (or a refusal).
 *
 * The shells, and where the caller knows which one runs the command:
 * - `posix`: bash or zsh. Claude's Bash tool, a POSIX shell on every platform (Git Bash on
 *   Windows); the risk classifier reads it so too (`assessClaudeTool`, `../claude/tools.ts`).
 * - `powershell`: Claude's PowerShell tool (same place).
 * - `any`: not known. ACP agents and OpenCode run commands in a shell of their own choosing, which
 *   on Windows may be PowerShell or cmd; the classifier reads such a command as POSIX, PowerShell
 *   and cmd alike (`./shell-readings.ts`, "a shell that isn't known").
 * - unset: upstream's split, unchanged. The risk classifier's own use (`./workdir.ts`) stays so.
 *
 * How the shells read quotes. bash and zsh: `'…'` is literal (zsh's RC_QUOTES reads `''` inside
 * as a quote); `"…"` expands `$` and backticks, and `\` escapes. PowerShell: `'…'` is literal but
 * for `''`; `"…"` expands `$` and the backtick escapes, `""` is a literal quote, and `\` escapes
 * nothing, so `"a\" | rm x"` pipes into `rm`; the typographic quotes are quotes too. cmd: only `"`
 * quotes (`'` is an ordinary character), `%NAME%` is expanded before the line is split into
 * commands, even inside quotes, `^` outside quotes escapes the next character, and a line break
 * ends the command even inside quotes.
 *
 * So a quoted part protects an operator only when it closes on the same line, isn't empty or
 * doubled (`""`, `''`), isn't opened by an escaped quote (`\"`) or as `$'…'` / `$"…"`, and, for
 * `"…"`, holds no `\`, backtick, `$` or (where cmd may run it) `%`. Single quotes protect only
 * where cmd can't run the command: with `any`, an operator must be inside quotes both as bash and
 * PowerShell read them and as cmd reads them. A command with a typographic quote, a PowerShell
 * block comment (`<#`) or stop-parsing token (`--%`), one of the stand-in characters below, or,
 * where cmd may run it, an unquoted `^` or `%` (a `%NAME%` whose value holds `"` would move the
 * quotes), is split as upstream splits it.
 */

/** The shell that runs a read-only session's command (see the top of this file). */
export type ReadOnlyShell = "posix" | "powershell" | "any";

/** The fork's options of `readOnlyCommandDenial` (`./read-only`). */
export interface HardenReadOnlyOptions {
  /**
   * The shell that runs the command, when the caller knows it, or `any`: an operator inside
   * quotes that every such shell reads the same is not split on. Unset: every operator splits,
   * inside quotes too (upstream's split).
   */
  shell?: ReadOnlyShell;
}

const char = (code: number) => String.fromCodePoint(code);

/** Line breaks: `\n` and `\r`, and the ones PowerShell reads too (U+0085, U+2028, U+2029). */
const LINE_BREAKS = ["\n", "\r", char(0x85), char(0x2028), char(0x2029)];
/** The typographic quotes PowerShell reads as quotes, U+2018 to U+201E. */
const TYPOGRAPHIC_QUOTES = [0x2018, 0x2019, 0x201a, 0x201b, 0x201c, 0x201d, 0x201e].map(char);
/** PowerShell syntax that changes how the rest of the line is read: block comments, `--%`. */
const POWERSHELL_MODES = /<#|--%/;
/** What a double-quoted part may not hold in any shell (they expand or escape). */
const UNSAFE_IN_DOUBLE_QUOTES = /[\\`$]/;
/** Operator characters; inside protected quotes they become private-use stand-ins (U+E000…). */
const STAND_INS = new Map([";", "&", "|", "<", ">"].map((op, k) => [op, char(0xe000 + k)]));
const BACK = new Map([...STAND_INS].map(([op, sub]) => [sub, op]));

const holdsAny = (text: string, chars: readonly string[]) => chars.some((c) => text.includes(c));

/**
 * One shell's reading of the quotes: for each character, whether it is inside quotes (the quotes
 * themselves included); `plain` when the reading can't vouch for them (split as upstream does);
 * `escaped` when a quoted part is escaped, doubled or holds what expands or escapes.
 */
type Reading = boolean[] | "plain" | "escaped";

/**
 * Where `command`'s quotes are, as a shell that quotes with `quotes` reads them. `cmd`: cmd may
 * run it, so `%` and an unquoted `^` can't be vouched for: cmd expands `%NAME%` before it reads
 * the quotes, and a value holding `"` would move them.
 */
function quotesOf(command: string, quotes: string, cmd: boolean): Reading {
  const inside = new Array<boolean>(command.length).fill(false);
  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    if (!quotes.includes(c)) {
      if (cmd && (c === "^" || c === "%")) return "plain";
      i += 1;
      continue;
    }
    const before = command[i - 1];
    if (before === "\\" || before === "$") return "escaped";
    const close = command.indexOf(c, i + 1);
    if (close < 0) return "plain";
    if (close === i + 1 || command[close + 1] === c) return "escaped";
    const body = command.slice(i + 1, close);
    if (holdsAny(body, LINE_BREAKS)) return "plain";
    if (c === '"' && (UNSAFE_IN_DOUBLE_QUOTES.test(body) || (cmd && body.includes("%")))) {
      return "escaped";
    }
    inside.fill(true, i, close + 1);
    i = close + 1;
  }
  return inside;
}

/** True when a quoted part (as `unquoted` reads it) holds an operator or a line break. */
function operatorInQuotes(command: string, unquoted: (command: string) => string): boolean {
  const ops = (s: string) => s.match(/[;&|<>\n]/g)?.length ?? 0;
  return ops(command) !== ops(unquoted(command));
}

/** Why an operator inside quotes can't be vouched for, by shell. */
function escapedDenial(shell: ReadOnlyShell): string {
  const what =
    "Escaped or doubled quotes, backslashes or $ inside a quoted argument that holds |, ;, &, < or > aren't allowed in a read-only session";
  if (shell === "any") {
    return `${what} (nor % inside double quotes); single quotes don't quote in every shell this session may use, so put the argument in double quotes with none of them inside`;
  }
  return `${what}; put the argument in single quotes instead`;
}

/**
 * The simple commands of `command` for the read-only allowlist, or why it is refused. `crude` is
 * upstream's split, used whenever the quotes can't be vouched for in every shell `options.shell`
 * stands for. `unquoted` blanks quoted parts (`./shell-words`): a command whose quotes can't be
 * vouched for because of an escape, but which holds an operator inside them, is refused with a
 * reason that says how to write it, instead of being cut into pieces that fail for no clear reason.
 */
export function hardenReadOnlySplit(
  command: string,
  options: HardenReadOnlyOptions,
  crude: (command: string) => string[],
  unquoted: (command: string) => string,
): string[] | string {
  const shell = options.shell;
  if (!shell) return crude(command);
  if (
    holdsAny(command, [...BACK.keys()]) ||
    holdsAny(command, TYPOGRAPHIC_QUOTES) ||
    POWERSHELL_MODES.test(command)
  ) {
    return crude(command);
  }
  const readings =
    shell === "any"
      ? [quotesOf(command, "'\"", false), quotesOf(command, '"', true)]
      : [quotesOf(command, "'\"", false)];
  if (readings.includes("escaped")) {
    return operatorInQuotes(command, unquoted) ? escapedDenial(shell) : crude(command);
  }
  const spans = readings.filter((r): r is boolean[] => Array.isArray(r));
  if (spans.length !== readings.length) return crude(command);
  let hidden = "";
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i] as string;
    const quoted = spans.every((inside) => inside[i]);
    hidden += quoted ? (STAND_INS.get(c) ?? c) : c;
  }
  return crude(hidden).map((part) => [...part].map((c) => BACK.get(c) ?? c).join(""));
}
