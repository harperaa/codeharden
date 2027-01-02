/**
 * CodeHarden: where the read-only allowlist (`./read-only`) splits a command line into simple
 * commands, and whether the shell that runs it reads its quotes as the allowlist does. Upstream
 * splits on every `;`, `&&`, `||`, `|`, `&` and line break, inside quotes too, so a quoted argument
 * holding one (`gh pr list --jq ".[] | .number"`) is cut into pieces that are then refused. Here an
 * operator inside quotes is left alone, but only where every shell that may run the command reads
 * those quotes the same way. Over-splitting only refuses more; under-splitting would let a shell
 * run a command no check saw, so every doubt falls back to upstream's split or to a refusal.
 *
 * The shells, and where the caller knows which one runs the command:
 * - `posix`: bash or zsh. Claude's Bash tool, a POSIX shell on every platform (Git Bash on
 *   Windows); the risk classifier reads it so too (`assessClaudeTool`, `../claude/tools.ts`).
 * - `powershell`: Claude's PowerShell tool (same place).
 * - `any`: not known. OpenCode, and ACP agents on Windows, run commands in a shell of their own
 *   choosing, which may be PowerShell or cmd; the classifier reads such a command as POSIX,
 *   PowerShell and cmd alike (`./shell-readings.ts`, "a shell that isn't known"). Off Windows an
 *   ACP agent's read-only split is POSIX (`../harden/acp-read-only-shell.ts`).
 * - unset: upstream's split, unchanged. The risk classifier's own use (`./workdir.ts`) stays so.
 *
 * How each shell reads quotes (`posixQuotes`, `powershellQuotes`, `cmdQuotes`):
 * - bash, zsh: `'…'` is literal to the next `'`; in `"…"` a backslash escapes the next character
 *   (`\"` doesn't close it); outside quotes a backslash escapes the next character (`\"` opens
 *   nothing). `$'…'` and `$"…"` are other quoting and aren't read.
 * - PowerShell: `'…'` is literal but for `''`, a literal quote; in `"…"` `""` is a literal quote
 *   and the backtick escapes, while `\` escapes nothing. The typographic quotes `‘’‚‛` and `“”„`
 *   are quotes too, and a carriage return on its own ends a command. It hands a `.cmd` or `.bat`
 *   program its arguments through cmd, quoted only where they hold whitespace.
 * - cmd: only `"` quotes, and `'` is an ordinary character; outside quotes `^` escapes the next
 *   character; `%NAME%` is expanded before the line is read at all, so a line holding `%` is not
 *   read.
 *
 * A carriage return on its own is refused for every shell. Where PowerShell or cmd may run the
 * command (`powershell`, `any`), these are refused too (`windowsShellsDenial`): `<#` and `--%`,
 * whitespace other than a space or a tab (PowerShell separates at U+0085, U+00A0 and the like),
 * typographic quotes, `\"` anywhere, and two or more `%` or `!`. So is any of `& | < > ^ % !`
 * inside quotes, as the allowlist or PowerShell reads them (the program may be a `.cmd` or `.bat`
 * file, or a shim for one, whatever its name), and, outside quotes, a `\` before whitespace, a
 * quote or the end of the line, which bash reads as an escape and PowerShell and cmd don't.
 *
 * The checks after the split (redirects, parentheses and braces, variables) read quotes as
 * `unquoted` and `parseShellWords` (`./shell-words`) do: bash's way. So a command is refused when
 * a shell that may run it leaves a character those checks treat as quoted outside its quotes, and
 * that character means something to a shell (`; & | < > ( ) { } $ @` or a line break).
 * Otherwise an operator is left alone exactly where those checks see it quoted, which is then
 * inside quotes in every shell that may run the command. Where a shell's reading can't be made
 * (an unclosed quote, a line break inside quotes, `$'…'`, cmd's `%`), a command with such a
 * character inside the allowlist's quotes is refused, and any other is left to upstream's split.
 */

/** The shell that runs a read-only session's command (see the top of this file). */
export type ReadOnlyShell = "posix" | "powershell" | "any";

/** The fork's options of `readOnlyCommandDenial` (`./read-only`). */
export interface HardenReadOnlyOptions {
  /**
   * The shell that runs the command, when the caller knows it, or `any`: an operator inside
   * quotes that every such shell reads the same is not split on, and a command whose quotes such
   * a shell reads differently from the allowlist is refused. Unset: upstream's split, unchanged.
   */
  shell?: ReadOnlyShell;
}

const char = (code: number) => String.fromCodePoint(code);

/**
 * Line breaks: `\n` and `\r`. Also U+0085 (whitespace to PowerShell) and U+2028 and U+2029
 * (ordinary characters to it), which are treated as line breaks here only to refuse more.
 */
const LINE_BREAKS = ["\n", "\r", char(0x85), char(0x2028), char(0x2029)];
/**
 * Whitespace other than a space, a tab, `\n` and `\r` (which have rules of their own): vertical
 * tab, form feed, U+0085, U+00A0, U+1680, U+180E, U+2000 to U+200A, U+2028, U+2029, U+202F,
 * U+205F, U+3000 and U+FEFF. PowerShell separates arguments or lines at them; bash doesn't.
 */
const OTHER_WHITESPACE = new RegExp(
  `[${["\\v", "\\f", ...[0x85, 0xa0, 0x1680, 0x180e, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff].map((c) => `\\u{${c.toString(16)}}`), "\\u{2000}-\\u{200a}"].join("")}]`,
  "u",
);
/** Typographic quotes, which PowerShell reads as quotes: U+2018 to U+201E. */
const TYPOGRAPHIC_QUOTES = [0x2018, 0x2019, 0x201a, 0x201b, 0x201c, 0x201d, 0x201e].map(char);
/**
 * Characters cmd gives a meaning to. PowerShell hands a `.cmd` or `.bat` program its arguments
 * through cmd, quoting only those with whitespace, and cmd re-reads them; a program named
 * without an extension, or a shim with one, may be such a file. So on the PowerShell and
 * unknown-shell paths none of these may stand inside quotes.
 */
const CMD_META = new Set(["&", "|", "<", ">", "^", "%", "!"]);
/** PowerShell's single quotes: `'` and U+2018 to U+201B. */
const PS_SINGLE = ["'", ...[0x2018, 0x2019, 0x201a, 0x201b].map(char)];
/** PowerShell's double quotes: `"` and U+201C to U+201E. */
const PS_DOUBLE = ['"', ...[0x201c, 0x201d, 0x201e].map(char)];
/** PowerShell syntax that changes how the rest of the line is read: block comments, `--%`. */
const POWERSHELL_MODES = /<#|--%/;
/** Characters that mean something to a shell outside quotes. */
const SPECIAL = new Set([";", "&", "|", "<", ">", "(", ")", "{", "}", "$", "@", ...LINE_BREAKS]);
/** Operator characters; inside quotes they become private-use stand-ins (U+E000…) for the split. */
const STAND_INS = new Map([";", "&", "|", "<", ">"].map((op, k) => [op, char(0xe000 + k)]));
const BACK = new Map([...STAND_INS].map(([op, sub]) => [sub, op]));

const holdsAny = (text: string, chars: readonly string[]) => chars.some((c) => text.includes(c));

/** Whether `c` (the character after a `\`) is whitespace, a quote, a line break or nothing. */
const endsWord = (c: string | undefined) =>
  c === undefined || /\s/.test(c) || c === '"' || c === "'" || LINE_BREAKS.includes(c);

/** For each character of a command, whether it is inside quotes (the quotes included). */
type Coverage = boolean[];

/** Mark `from` to `to` (inclusive) as quoted, unless the quoted text holds a line break. */
function mark(inside: Coverage, command: string, from: number, to: number): boolean {
  if (holdsAny(command.slice(from + 1, to), LINE_BREAKS)) return false;
  inside.fill(true, from, to + 1);
  return true;
}

/** Where bash and zsh see quotes, or undefined when that can't be read here. */
export function posixQuotes(command: string): Coverage | undefined {
  const inside: Coverage = new Array<boolean>(command.length).fill(false);
  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c !== "'" && c !== '"') {
      i += 1;
      continue;
    }
    if (command[i - 1] === "$") return undefined;
    let close: number;
    if (c === "'") {
      close = command.indexOf("'", i + 1);
    } else {
      close = i + 1;
      while (close < command.length && command[close] !== '"') {
        close += command[close] === "\\" ? 2 : 1;
      }
    }
    if (close < 0 || close >= command.length || !mark(inside, command, i, close)) return undefined;
    i = close + 1;
  }
  return inside;
}

/** Where PowerShell sees quotes, or undefined when that can't be read here. */
export function powershellQuotes(command: string): Coverage | undefined {
  const inside: Coverage = new Array<boolean>(command.length).fill(false);
  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    if (c === "`") {
      i += 2;
      continue;
    }
    const kind = PS_SINGLE.includes(c) ? PS_SINGLE : PS_DOUBLE.includes(c) ? PS_DOUBLE : undefined;
    if (!kind) {
      i += 1;
      continue;
    }
    let close = i + 1;
    for (;;) {
      if (close >= command.length) return undefined;
      const d = command[close] as string;
      if (kind === PS_DOUBLE && d === "`") {
        close += 2;
      } else if (kind.includes(d)) {
        if (!kind.includes(command[close + 1] ?? "")) break;
        close += 2;
      } else {
        close += 1;
      }
    }
    if (!mark(inside, command, i, close)) return undefined;
    i = close + 1;
  }
  return inside;
}

/** Where cmd sees quotes, or undefined when that can't be read here (`%`, an unclosed quote). */
export function cmdQuotes(command: string): Coverage | undefined {
  if (command.includes("%")) return undefined;
  const inside: Coverage = new Array<boolean>(command.length).fill(false);
  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    if (c === "^") {
      if (holdsAny(command[i + 1] ?? "\n", LINE_BREAKS)) return undefined;
      i += 2;
      continue;
    }
    if (c !== '"') {
      i += 1;
      continue;
    }
    const close = command.indexOf('"', i + 1);
    if (close < 0 || !mark(inside, command, i, close)) return undefined;
    i = close + 1;
  }
  return inside;
}

/**
 * The quoted spans `unquoted` (`./shell-words`) blanks, the way the allowlist's later checks read
 * quotes. Same pattern as there; `hardenReadOnlySplit` checks the two agree on every command.
 */
const ALLOWLIST_QUOTES = /"(?:[^"\\]|\\.)*"?|'[^']*'?/g;

function allowlistQuotes(command: string): { inside: Coverage; blanked: string } {
  const inside: Coverage = new Array<boolean>(command.length).fill(false);
  for (const m of command.matchAll(ALLOWLIST_QUOTES)) {
    inside.fill(true, m.index, m.index + m[0].length);
  }
  return { inside, blanked: command.replace(ALLOWLIST_QUOTES, " ") };
}

/** The shells that may run a command, by name, with their reading of its quotes. */
function readings(command: string, shell: ReadOnlyShell): [string, Coverage | undefined][] {
  if (shell === "posix") return [["bash", posixQuotes(command)]];
  if (shell === "powershell") return [["PowerShell", powershellQuotes(command)]];
  return [
    ["bash", posixQuotes(command)],
    ["PowerShell", powershellQuotes(command)],
    ["cmd", cmdQuotes(command)],
  ];
}

function differs(shell: ReadOnlyShell, name: string, c: string): string {
  const shown = holdsAny(c, LINE_BREAKS) ? "a line break" : c;
  const how =
    shell === "any"
      ? "write it so bash, PowerShell and cmd all read it alike: double quotes with no \\, \" or % inside (cmd doesn't take single quotes as quotes)"
      : shell === "powershell"
        ? 'quote it the PowerShell way (no \\" inside double quotes)'
        : 'quote it so the quotes are plain to read (no \\" outside quotes)';
  return `${name} may read the quotes around ${shown} differently, so it is not allowed in a read-only session; ${how}`;
}

/**
 * Why a command is refused where PowerShell or cmd may run it, before any split: syntax that
 * changes how PowerShell reads the rest, typographic quotes, `\"` (PowerShell doesn't take `\`
 * as an escape, so the quote ends or starts a string there), and a pair of `%` or `!` (cmd
 * expands `%NAME%` before reading, and `!NAME!` too where delayed expansion is on).
 */
function windowsShellsDenial(command: string): string | undefined {
  if (POWERSHELL_MODES.test(command)) {
    return "PowerShell block comments (<#) and --% are not allowed in a read-only session";
  }
  if (OTHER_WHITESPACE.test(command) || /[^\S \t\n\r]/u.test(command)) {
    return "PowerShell reads Unicode whitespace other than a space or a tab as a separator, so it is not allowed in a read-only session; use a plain space";
  }
  if (holdsAny(command, TYPOGRAPHIC_QUOTES)) {
    return "PowerShell reads typographic quotes as quotes, so they are not allowed in a read-only session; use ' or \" instead";
  }
  if (command.includes('\\"')) {
    return "PowerShell doesn't read \\ as an escape, so \\\" is not allowed in a read-only session; write the argument without it";
  }
  if ((command.match(/%/g)?.length ?? 0) >= 2) {
    return "cmd expands %NAME% before it reads a command, so two % signs are not allowed in a read-only session";
  }
  if ((command.match(/!/g)?.length ?? 0) >= 2) {
    return "cmd may expand !NAME! before it runs a command, so two ! signs are not allowed in a read-only session";
  }
  return undefined;
}

/**
 * The simple commands of `command` for the read-only allowlist, or why it is refused. `crude` is
 * upstream's split and `unquoted` upstream's blanking of quoted parts (`./shell-words`).
 */
export function hardenReadOnlySplit(
  command: string,
  options: HardenReadOnlyOptions,
  crude: (command: string) => string[],
  unquoted: (command: string) => string,
): string[] | string {
  const shell = options.shell;
  if (!shell) return crude(command);
  // PowerShell starts a new command at a carriage return on its own; bash doesn't, but the
  // classifier's own reading of a POSIX line does, so it is refused on every path.
  if (/\r(?!\n)/.test(command)) {
    return "a carriage return on its own may start a new command, so it is not allowed in a read-only session";
  }
  if (shell !== "posix") {
    const refused = windowsShellsDenial(command);
    if (refused) return refused;
  }
  const allowlist = allowlistQuotes(command);
  if (shell !== "posix") {
    const ps = powershellQuotes(command);
    for (let i = 0; i < command.length; i += 1) {
      const c = command[i] as string;
      // Where PowerShell's reading can't be made, any character may be inside its quotes.
      if (CMD_META.has(c) && (allowlist.inside[i] || !ps || ps[i])) {
        return `a .cmd or .bat program gets a quoted ${c} from PowerShell or cmd without its quotes, so it is not allowed in a read-only session; leave &, |, <, >, ^, % and ! out of quoted arguments here`;
      }
      // The later checks read `\` before a space or a quote bash's way, as part of the word;
      // PowerShell and cmd read it as an ordinary character. A Windows path (`C:\x\y`) passes.
      if (c === "\\" && endsWord(command[i + 1]) && !(allowlist.inside[i] && ps?.[i])) {
        return "PowerShell and cmd don't read \\ as an escape, so \\ before a space, a quote or the end of the line is not allowed outside quotes in a read-only session; quote the argument instead";
      }
    }
  }
  if (holdsAny(command, [...BACK.keys()])) return crude(command);
  if (allowlist.blanked !== unquoted(command)) return crude(command);
  const shells = readings(command, shell);
  for (const [name, inside] of shells) {
    for (let i = 0; i < command.length; i += 1) {
      const c = command[i] as string;
      if (allowlist.inside[i] && !inside?.[i] && SPECIAL.has(c)) return differs(shell, name, c);
    }
  }
  if (shells.some(([, inside]) => !inside)) return crude(command);
  let hidden = "";
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i] as string;
    hidden += allowlist.inside[i] ? (STAND_INS.get(c) ?? c) : c;
  }
  return crude(hidden).map((part) => [...part].map((c) => BACK.get(c) ?? c).join(""));
}
