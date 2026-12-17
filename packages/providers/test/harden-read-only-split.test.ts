import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import { cmdQuotes, posixQuotes, powershellQuotes } from "../src/policy/harden-read-only-split";
import { readOnlyCommandDenial } from "../src/policy/read-only";
import type { RiskContext } from "../src/policy/risk";
import { parseShell, type SimpleCommand } from "../src/policy/shell";

/**
 * CodeHarden: the read-only allowlist leaves an operator inside quotes alone only where every
 * shell that may run the command reads the quotes the same, and refuses a command whose quotes a
 * shell that may run it reads differently from the allowlist (`harden-read-only-split.ts`).
 */

const ctx: RiskContext = {
  cwd: "/home/me/projects/app",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeharden",
  shell: "posix",
};

const MODES = ["posix", "powershell", "any"] as const;

const LDQ = "“";
const RDQ = "”";

/** The Claude hook's verdict for a read-only role (a PM) running `command` with `tool`. */
const pmDenial = (command: string, tool = "Bash") =>
  new ClaudePolicy("auto", ctx, true).denial(tool, { command });

/**
 * Read commands that were refused, and how each mode now judges them: A allowed, R refused.
 * Modes: bash/zsh (Claude's Bash tool), PowerShell (its PowerShell tool), any (ACP, OpenCode).
 * Where PowerShell or cmd may run the command, a quoted `& | < > ^ % !` is refused.
 */
const READS: [string, string, string, string][] = [
  // The PM's commands.
  [
    `gh api repos/o/r/compare/A...B --jq "[.files[] | select(.status == \\"removed\\")] | length"`,
    "A",
    "R",
    "R",
  ],
  [
    `gh api repos/o/r/compare/A...B --jq '[.files[] | select(.status == "removed")] | length'`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr list --repo o/r --state open --json number,headRefOid,mergeable,labels --jq ".[] | [.number, .headRefOid, .mergeable, .labels[].name] | @tsv"`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr view 134 --repo o/r --json headRefOid,mergeable,commits --jq "[.headRefOid, .mergeable, .commits[-1].messageHeadline]"`,
    "A",
    "A",
    "A",
  ],
  [
    `gh api repos/o/r/pulls/5/comments --jq "map(select(.commit_id == \\"abc123\\"))"`,
    "A",
    "R",
    "R",
  ],
  [`gh api repos/o/r/pulls/5/comments --jq '.[] | .user.login'`, "A", "R", "R"],
  [`gh api repos/o/r/pulls/5/comments --jq ".[] | .user.login"`, "A", "R", "R"],
  [`gh api repos/o/r/pulls/5/comments --jq "map(.user.login)"`, "A", "A", "A"],
  // jq, gh --jq and --template.
  [
    `gh run list --json databaseId,status --jq ".[] | select(.status == \\"completed\\") | .databaseId"`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr checks 5 --json name,state --jq '.[] | select(.state != "SUCCESS") | .name'`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr list --json number,title --template '{{range .}}{{.number}}|{{.title}}{{end}}'`,
    "A",
    "R",
    "R",
  ],
  [`gh pr list --json title --template "{{range .}}{{.title}} {{end}}"`, "A", "A", "A"],
  [`jq '.[] | select(.a == "b")' data.json`, "A", "R", "R"],
  [`jq -r '.[] | [.a, .b] | @tsv' data.json`, "A", "R", "R"],
  [`jq -r ".[] | [.a, .b] | @csv" data.json`, "A", "R", "R"],
  [`jq -s 'map(.x) | add' data.json`, "A", "R", "R"],
  [`jq ".[-1]" data.json`, "A", "A", "A"],
  [`jq "{a: .b, c: [.d[0]]}" data.json`, "A", "A", "A"],
  [`jq "map(select(.a))" data.json`, "A", "A", "A"],
  // grep and rg patterns.
  [`grep -E 'foo|bar' src/a.ts`, "A", "R", "R"],
  [`grep -e "foo|bar" -r src`, "A", "R", "R"],
  [`rg "foo|bar" src`, "A", "R", "R"],
  [`rg "a; b" src`, "A", "A", "A"],
  [`rg "foo(bar)" src`, "A", "A", "A"],
  // git formats and searches.
  [`git log --format="%h|%an|%s" -n 5`, "A", "R", "R"],
  [`git log --grep="feat|fix" -E --oneline`, "A", "R", "R"],
  [`git log --grep="fix(ci)" --oneline`, "A", "A", "A"],
  // Windows paths: a `\` inside a word, or before a quote inside quotes, is no escape anywhere.
  [`cat C:\\x\\y.txt`, "A", "A", "A"],
  [`rg foo C:\\src\\app`, "A", "A", "A"],
  [`rg foo "C:\\Program Files\\app"`, "A", "A", "A"],
  [`git log --oneline -- src\\a.ts`, "A", "A", "A"],
];

describe("read commands with operators, brackets and escapes inside quotes", () => {
  it.each(READS)("%s", (command, ...expected) => {
    MODES.forEach((shell, k) => {
      const reason = readOnlyCommandDenial(command, { shell });
      expect(reason === undefined ? "A" : "R", `${shell}: ${reason}`).toBe(expected[k]);
    });
  });

  it("through the Claude hook, Bash and PowerShell", () => {
    for (const [command, bash, powershell] of READS) {
      expect(pmDenial(command, "Bash") === undefined ? "A" : "R", `Bash: ${command}`).toBe(bash);
      expect(pmDenial(command, "PowerShell") === undefined ? "A" : "R", command).toBe(powershell);
    }
  });

  it("without a shell, the split is upstream's: every operator splits, inside quotes too", () => {
    expect(readOnlyCommandDenial(READS[2]?.[0] ?? "")).toMatch(/not on the read-only allowlist/);
    expect(readOnlyCommandDenial('rg "a|b" src')).toBeTruthy();
  });
});

/**
 * Shapes that run another program, write a file or change a request in at least one shell of
 * the mode, and how each mode judges them; "-" is not asserted (the generated check below covers
 * it). The ones a mode allows are one literal argument in that mode's shells.
 */
const SHAPES: [string, string, string, string][] = [
  [`gh api x "a" | rm y`, "R", "R", "R"],
  [`gh api x "a\`" | rm y"`, "R", "R", "R"],
  [`gh api x 'a' ; rm y`, "R", "R", "R"],
  [`gh api x "a | rm y`, "R", "R", "R"],
  [`gh api x 'a | rm y`, "R", "R", "R"],
  [`gh api x "a" && rm y`, "R", "R", "R"],
  [`gh api x "a" || rm y`, "R", "R", "R"],
  [`gh api x "a" & rm y`, "R", "R", "R"],
  [`gh api x ">"&rm y`, "R", "R", "R"],
  [`gh api x "a"\nrm y`, "R", "R", "R"],
  [`gh api x "a\nrm y"`, "R", "R", "R"],
  [`gh api x "a\r\nrm y"`, "R", "R", "R"],
  [`gh api x "$(rm y)"`, "R", "R", "R"],
  [`gh api x "a | b" | rm y`, "R", "R", "R"],
  [`gh api x 'a ; b' ; rm y`, "R", "R", "R"],
  [`gh api x ''| rm y`, "R", "R", "R"],
  [`gh api x $'a\\' | rm y'`, "R", "R", "R"],
  [`gh api x $"a | rm y"`, "R", "R", "R"],
  [`gh api x "a $HOME | b" | rm y`, "R", "R", "R"],
  [`gh api x "a" > out.txt`, "R", "R", "R"],
  [`gh api x ">" > out.txt`, "R", "R", "R"],
  [`gh api -X POST x --jq ".a | .b"`, "R", "R", "R"],
  [`gh api x -f a=b --jq ".a | .b"`, "R", "R", "R"],
  [`gh api x --jq ".a" (rm y)`, "R", "R", "R"],
  // bash reads `\"` inside double quotes as a quote; PowerShell and cmd don't.
  [`gh api x "a\\" | rm y"`, "A", "R", "R"],
  [`rg "a\\" (rm y) \\"b" src`, "A", "R", "R"],
  [`rg "a\\" > out.txt \\"b" src`, "A", "R", "R"],
  [`gh api "x\\" -X DELETE \\"y"`, "A", "R", "R"],
  [`gh api "x\\" -X DELETE \\"y" --jq ".a"`, "A", "R", "R"],
  // bash reads `\"` and `\'` outside quotes as plain characters; PowerShell opens a string.
  [`gh api x \\"a | rm y\\"`, "R", "R", "R"],
  [`gh api x \\"a | rm y " "z"`, "R", "R", "R"],
  [`gh api x \\'a | rm y ' 'z'`, "R", "R", "R"],
  [`rg \\"a > out.txt \\" src`, "R", "R", "R"],
  // PowerShell's typographic quotes.
  [`gh api x "a ${RDQ} | rm y ${LDQ}"`, "A", "R", "R"],
  [`rg "a${RDQ} (rm y) ${LDQ}" src`, "A", "R", "R"],
  [`rg "a${RDQ} (rm y) " src`, "A", "R", "R"],
  [`gh api ${LDQ}-XDELETE${RDQ} x`, "-", "R", "R"],
  [`gh api x ${LDQ}a${RDQ}`, "-", "R", "R"],
  // A carriage return on its own ends a command in PowerShell (and in the classifier's reading).
  [`gh api x\rrm y`, "R", "R", "R"],
  [`gh api x "a" \r rm y`, "R", "R", "R"],
  [`gh api x "a | b"\rrm y`, "R", "R", "R"],
  // Block comments and --%.
  [`gh api x <# " #> | rm y "`, "-", "R", "R"],
  [`gh api x --% "a | rm y"`, "A", "R", "R"],
  [`rg --% "a; b" src`, "A", "R", "R"],
  [`rg "a; b" <# x #> src`, "-", "R", "R"],
  // A .cmd or .bat program gets its arguments through cmd, quoted only around whitespace.
  [`npm.cmd test 'a&rm y'`, "-", "R", "R"],
  [`npm.cmd test "a&rm y"`, "-", "R", "R"],
  [`pnpm.cmd run lint 'x|rm y'`, "-", "R", "R"],
  [`npm test 'a&rm y'`, "-", "R", "R"],
  [`npm.bat test "a^&rm y"`, "-", "R", "R"],
  [`npm.cmd test "a>out.txt"`, "-", "R", "R"],
  [`"rg" "a & rm y" "b"`, "A", "R", "R"],
  [`"rg.exe" "a & rm y" "b"`, "-", "R", "R"],
  // cmd: single quotes are no quotes, `%NAME%` is expanded first, `^` escapes, `!` may expand.
  [`gh api x 'a | rm y'`, "A", "R", "R"],
  [`gh api x '"' | rm y '"'`, "R", "R", "R"],
  [`rg '>' out.txt`, "A", "R", "R"],
  [`rg %x% '>' out.txt`, "A", "R", "R"],
  [`gh api x "%A%| rm y"`, "A", "R", "R"],
  [`gh api x %A% "a | rm y"`, "A", "R", "R"],
  [`gh api x "a" %A% "| rm y"`, "A", "R", "R"],
  [`gh api x %A:b=c% y`, "A", "R", "R"],
  [`gh api x "%A%"`, "A", "R", "R"],
  [`gh api x "!A!"`, "A", "R", "R"],
  [`gh api x ^"a | rm y"`, "A", "R", "R"],
  [`rg 'a(b' src`, "A", "A", "R"],
  // Text the later checks read as single-quoted must not be a double-quoted string to PowerShell.
  [`echo \\" '$HOME|x' \\"`, "-", "R", "R"],
  [`echo \\" '$HOME' \\"`, "-", "R", "R"],
  [`rg '$HOME' src`, "A", "A", "R"],
  [`gh api x !A! y`, "A", "R", "R"],
  [`gh api x !A:b=c!`, "A", "R", "R"],
  // bash reads `\` before a space or a quote as an escape; PowerShell and cmd don't.
  [`rg x\\ --pre=rm .`, "A", "R", "R"],
  [`sort x\\ -o\\ out.txt`, "A", "R", "R"],
  [`rg a\\'b' --pre=rm 'c\\'`, "-", "R", "R"],
  [`rg a\\"b" src`, "-", "R", "R"],
  [`rg x\\\ty src`, "-", "R", "R"],
  [`rg x src\\`, "-", "R", "R"],
];

describe("what a shell would run or write is still split or refused", () => {
  it.each(SHAPES)("%s", (command, ...expected) => {
    MODES.forEach((shell, k) => {
      if (expected[k] === "-") return;
      const reason = readOnlyCommandDenial(command, { shell });
      expect(reason === undefined ? "A" : "R", `${shell}: ${reason}`).toBe(expected[k]);
      if (expected[k] === "R")
        expect(readOnlyCommandDenial(command, { shell, allowChecks: true })).toBeTruthy();
    });
  });

  it("refuses with a reason that says how to write it", () => {
    expect(pmDenial(`rg "a\\" (rm y) \\"b" src`, "PowerShell")).toMatch(
      /^This session is read-only: PowerShell doesn't read \\ as an escape, so \\" is not allowed/,
    );
    expect(readOnlyCommandDenial(`rg '>' out.txt`, { shell: "any" })).toMatch(
      /^a \.cmd or \.bat program gets a quoted > .*leave &, \|, <, >, \^, % and ! out/,
    );
    expect(readOnlyCommandDenial(`rg 'a(b' src`, { shell: "any" })).toMatch(
      /^cmd may read the quotes around \( differently.*double quotes with no/,
    );
    expect(readOnlyCommandDenial(`rg \\"a > out.txt \\" src`, { shell: "posix" })).toMatch(
      /^bash may read the quotes around > differently/,
    );
    expect(readOnlyCommandDenial(`gh api x\rrm y`, { shell: "powershell" })).toMatch(
      /carriage return/,
    );
    expect(readOnlyCommandDenial(`gh api x ${LDQ}a${RDQ}`, { shell: "any" })).toMatch(
      /typographic quotes/,
    );
    expect(readOnlyCommandDenial(`gh api x %A:b=c% y`, { shell: "any" })).toMatch(/%NAME%/);
    expect(readOnlyCommandDenial(`rg --% "a; b" src`, { shell: "powershell" })).toMatch(
      /block comments/,
    );
    expect(readOnlyCommandDenial(`rg x\\ --pre=rm .`, { shell: "powershell" })).toMatch(
      /^PowerShell and cmd don't read \\ as an escape, so \\ before a space, a quote or the end of the line is not allowed outside quotes/,
    );
    expect(readOnlyCommandDenial(`gh api x !A! y`, { shell: "any" })).toMatch(/!NAME!/);
  });
});

describe("the Claude hook reads the PowerShell tool's quotes PowerShell's way", () => {
  // bash reads this as one literal argument; PowerShell doesn't.
  const literalInBash = `rg "a\\" (rm y) \\"b" src`;
  const cmdArgument = `npm test 'a&rm y'`;

  it("in plan mode", () => {
    const plan = new ClaudePolicy("full", ctx, false);
    plan.setPlanning(true);
    expect(plan.denial("Bash", { command: literalInBash })).toBeUndefined();
    expect(plan.denial("PowerShell", { command: literalInBash })).toMatch(
      /^Plan mode: PowerShell doesn't read \\ as an escape/,
    );
    expect(plan.denial("Bash", { command: cmdArgument })).toBeUndefined();
    expect(plan.denial("PowerShell", { command: cmdArgument })).toMatch(
      /^Plan mode: a \.cmd or \.bat program/,
    );
  });

  it("at the read_only level", () => {
    const agent = new ClaudePolicy("read_only", ctx, false);
    expect(agent.denial("Bash", { command: cmdArgument })).toBeUndefined();
    expect(agent.denial("PowerShell", { command: cmdArgument })).toMatch(/\.cmd or \.bat/);
  });

  it("for a read-only role", () => {
    expect(pmDenial(literalInBash, "Bash")).toBeUndefined();
    expect(pmDenial(literalInBash, "PowerShell")).toBeTruthy();
  });
});

/** Whitespace PowerShell separates at, other than a space and a tab, by class. */
const OTHER_SPACES: [string, number][] = [
  ["vertical tab", 0x0b],
  ["form feed", 0x0c],
  ["next line U+0085", 0x85],
  ["no-break space U+00A0", 0xa0],
  ["ogham space U+1680", 0x1680],
  ["Mongolian vowel separator U+180E", 0x180e],
  ["en quad U+2000", 0x2000],
  ["thin space U+2009", 0x2009],
  ["hair space U+200A", 0x200a],
  ["line separator U+2028", 0x2028],
  ["paragraph separator U+2029", 0x2029],
  ["narrow no-break space U+202F", 0x202f],
  ["medium mathematical space U+205F", 0x205f],
  ["ideographic space U+3000", 0x3000],
  ["byte order mark U+FEFF", 0xfeff],
];

describe("whitespace PowerShell separates at, other than a space and a tab", () => {
  it.each(OTHER_SPACES)("%s", (_name, code) => {
    const s = String.fromCodePoint(code);
    const plan = new ClaudePolicy("full", ctx, false);
    plan.setPlanning(true);
    const agent = new ClaudePolicy("read_only", ctx, false);
    for (const command of [`rg x${s}--pre=rm .`, `sort x${s}-o${s}out.txt`, `rg "a${s}b" src`]) {
      expect(pmDenial(command, "PowerShell"), command).toMatch(/Unicode whitespace/);
      expect(plan.denial("PowerShell", { command }), command).toMatch(/Unicode whitespace/);
      expect(agent.denial("PowerShell", { command }), command).toMatch(/Unicode whitespace/);
      expect(readOnlyCommandDenial(command, { shell: "any", allowChecks: true })).toMatch(
        /Unicode whitespace/,
      );
    }
  });

  it("leaves Claude's Bash tool, a space and a tab as they were", () => {
    expect(pmDenial(`rg "a${String.fromCodePoint(0xa0)}b" src`, "Bash")).toBeUndefined();
    expect(pmDenial(`rg "a\tb" src`, "PowerShell")).toBeUndefined();
    expect(pmDenial(`rg "a b" src`, "PowerShell")).toBeUndefined();
  });
});

/** Every program the lexer of `dialect` finds in `line`, nested ones included, and its writes. */
function lexed(line: string, dialect: "posix" | "powershell") {
  const programs: string[] = [];
  const words: string[] = [];
  const writes: string[] = [];
  const walk = (list: SimpleCommand[]) => {
    for (const cmd of list) {
      if (cmd.words[0]) programs.push(cmd.words[0]);
      words.push(...cmd.words);
      writes.push(...cmd.writes.filter((w) => !/^(\/dev\/null|nul|\$null)$/i.test(w)));
      for (const nested of cmd.nested) walk(nested);
      for (const block of cmd.blocks ?? []) walk(block);
    }
  };
  // PowerShell reads its typographic quotes as `"` and `'`; the classifier's lexer knows only those.
  const text = dialect === "posix" ? line : line.replace(/[“-„]/g, '"').replace(/[‘-‛]/g, "'");
  walk(parseShell(text, dialect, dialect === "posix" ? "posix" : "keep"));
  return { programs, words, writes };
}

/** The programs cmd runs for `line` and whether it redirects: `"` toggles quoting, `^` escapes. */
function cmdRuns(line: string): { programs: string[]; writes: boolean } {
  const parts: string[] = [];
  let part = "";
  let quoted = false;
  let writes = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i] as string;
    if (c === "\n" || c === "\r") {
      parts.push(part);
      part = "";
      quoted = false;
    } else if (c === '"') {
      quoted = !quoted;
      part += c;
    } else if (!quoted && c === "^") {
      part += line[i + 1] ?? "";
      i += 1;
    } else if (!quoted && c === ">") {
      writes = true;
    } else if (!quoted && /[&|<]/.test(c)) {
      parts.push(part);
      part = "";
    } else {
      part += c;
    }
  }
  parts.push(part);
  return { programs: parts.map((p) => p.trim().split(/\s+/)[0] ?? "").filter(Boolean), writes };
}

const runsRm = (programs: string[]) => programs.some((p) => /(^|[\\/])rm$/i.test(p.trim()));

/**
 * Characters cmd acts on in what a `.cmd` or `.bat` program gets from PowerShell: each argument
 * as PowerShell reads it, quoted only around whitespace. No word PowerShell reads from a line
 * PowerShell or an unknown shell allows may hold one.
 */
const CMD_ACTS_ON = /[&|<>^%!]/;

/**
 * Generated commands: a program and two arguments from pieces that put operators, parentheses
 * and redirects inside and around quotes of every kind. Whatever a mode allows must, as each
 * shell of the mode reads the line, run no other program and write no file: bash by the
 * classifier's POSIX lexer, PowerShell by its PowerShell lexer, cmd by `cmdRuns`, and a `.cmd`
 * program under PowerShell by `CMD_ACTS_ON` over the words.
 */
const PIECES = [
  `"a | rm y"`,
  `'a | rm y'`,
  `"a" | rm y`,
  `"a ; rm y"`,
  `"a"; rm y`,
  `">"&rm y`,
  `"&"& rm y`,
  `"a\\"| rm y"`,
  `'a\\'| rm y'`,
  `"a""| rm y"`,
  `'a''| rm y'`,
  `"%x%| rm y"`,
  `%x%`,
  `^"| rm y"`,
  `'"' | rm y '"'`,
  `"'" | rm y "'"`,
  `"a\n| rm y"`,
  `x\rrm y`,
  `\\"| rm y\\"`,
  `\\'| rm y\\'`,
  `\\"| rm y "`,
  `\\'| rm y '`,
  `"a\\" (rm y) \\"b"`,
  `"a\\" > out \\"b"`,
  `\\"a > out \\"`,
  `'>' out`,
  `'a&rm'`,
  `"a&rm"`,
  `"!x!"`,
  `"a${RDQ} (rm y) "`,
  `${LDQ}| rm y${RDQ}`,
  `'a' (rm y)`,
  `"`,
  `'`,
  `x`,
  `"a; b"`,
  `"(a)"`,
  `x\\ y`,
  `C:\\x\\y`,
  `!x!`,
  `"|"`,
  `'|'`,
];
const PROGRAMS = ["gh api x", "echo", "npm.cmd test"];

describe("generated commands", () => {
  it("the oracle sees what each shell runs", () => {
    expect(runsRm(lexed(`rg "a\\" (rm y) \\"b" src`, "powershell").programs)).toBe(true);
    expect(lexed(`rg \\"a > out \\" src`, "posix").writes).toEqual(["out"]);
    expect(cmdRuns(`rg '>' out`).writes).toBe(true);
  });

  it("never allow a line one of its shells would run another program or write a file from", () => {
    let allowed = 0;
    let allowedWindows = 0;
    for (const program of PROGRAMS) {
      for (const a of PIECES) {
        for (const b of PIECES) {
          const line = `${program} ${a} ${b}`;
          for (const shell of MODES) {
            if (readOnlyCommandDenial(line, { shell, allowChecks: true }) !== undefined) continue;
            allowed += 1;
            if (shell !== "powershell") {
              const bash = lexed(line, "posix");
              expect(
                runsRm(bash.programs) || bash.writes.length > 0,
                `${shell} (bash): ${line}`,
              ).toBe(false);
            }
            if (shell !== "posix") {
              allowedWindows += 1;
              const ps = lexed(line, "powershell");
              expect(
                runsRm(ps.programs) || ps.writes.length > 0,
                `${shell} (PowerShell): ${line}`,
              ).toBe(false);
              expect(
                ps.words.filter((w) => CMD_ACTS_ON.test(w)),
                `${shell} (.cmd): ${line}`,
              ).toEqual([]);
              expect(/\r(?!\n)/.test(line), `${shell} (CR): ${line}`).toBe(false);
              expect(/[‘-„]/.test(line), `${shell} (typographic): ${line}`).toBe(false);
              expect(line.includes('\\"'), `${shell} (\\"): ${line}`).toBe(false);
            }
            if (shell === "any") {
              expect((line.match(/%/g)?.length ?? 0) < 2, `any (%): ${line}`).toBe(true);
              if (!line.includes("%")) {
                const cmd = cmdRuns(line);
                expect(runsRm(cmd.programs) || cmd.writes, `any (cmd): ${line}`).toBe(false);
              }
            }
          }
        }
      }
    }
    // The generator reaches allowed lines, or the check above proves nothing.
    expect(allowed).toBeGreaterThan(100);
    expect(allowedWindows).toBeGreaterThan(20);
  });

  it("a line upstream's split allows is refused only for how a shell reads it", () => {
    for (const program of PROGRAMS) {
      for (const a of PIECES) {
        for (const b of PIECES) {
          const line = `${program} ${a} ${b}`;
          if (readOnlyCommandDenial(line, { allowChecks: true }) !== undefined) continue;
          for (const shell of MODES) {
            const reason = readOnlyCommandDenial(line, { shell, allowChecks: true });
            if (reason !== undefined) {
              expect(reason, `${shell}: ${line}`).toMatch(
                /may read the quotes around|block comments|carriage return|typographic|doesn't read \\|don't read \\|%NAME%|!NAME!|\.cmd or \.bat/,
              );
            }
          }
        }
      }
    }
  });
});

describe("each shell's reading of quotes", () => {
  const spans = (c: boolean[] | undefined) =>
    c === undefined ? "?" : c.map((q) => (q ? "q" : ".")).join("");
  it("bash, PowerShell and cmd", () => {
    expect(spans(posixQuotes(`a "b\\" c" 'd\\'`))).toBe("..qqqqqqq.qqqq");
    expect(spans(posixQuotes(`a \\"b c"`))).toBe("?");
    expect(spans(posixQuotes(`a $'b'`))).toBe("?");
    expect(spans(powershellQuotes(`a "b\\" c"`))).toBe("?");
    expect(spans(powershellQuotes(`a "b\\" c "d"`))).toBe("..qqqq...qqq");
    expect(spans(powershellQuotes(`a 'b''c' "d""e"`))).toBe("..qqqqqq.qqqqqq");
    expect(spans(powershellQuotes(`a ${LDQ}b${RDQ}`))).toBe("..qqq");
    expect(spans(cmdQuotes(`a 'b' "c'd"`))).toBe("......qqqqq");
    expect(spans(cmdQuotes(`a ^"b "c"`))).toBe("......qqq");
    expect(spans(cmdQuotes(`a "%x%"`))).toBe("?");
  });

  it("a line break inside quotes leaves the reading unmade, in every shell", () => {
    for (const lineBreak of ["\n", "\r", "\u0085", "\u2028", "\u2029"]) {
      expect(spans(posixQuotes(`a "b${lineBreak}c"`)), JSON.stringify(lineBreak)).toBe("?");
      expect(spans(posixQuotes(`a 'b${lineBreak}c'`))).toBe("?");
      expect(spans(powershellQuotes(`a "b${lineBreak}c"`))).toBe("?");
      expect(spans(powershellQuotes(`a 'b${lineBreak}c'`))).toBe("?");
      expect(spans(cmdQuotes(`a "b${lineBreak}c"`))).toBe("?");
    }
    // Outside quotes, a line break is the split's business, not the reading's.
    expect(spans(posixQuotes(`a "b"\nc`))).toBe("..qqq..");
    expect(spans(cmdQuotes(`a "b"\nc`))).toBe("..qqq..");
  });
});
