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

/** The Claude hook's verdict for a read-only role (a PM) running `command` with `tool`. */
const pmDenial = (command: string, tool = "Bash") =>
  new ClaudePolicy("auto", ctx, true).denial(tool, { command });

/**
 * Read commands that were refused, and how each mode now judges them: A allowed, R refused.
 * Modes: bash/zsh (Claude's Bash tool), PowerShell (its PowerShell tool), any (ACP, OpenCode).
 */
const READS: [string, string, string, string][] = [
  // The PM's commands.
  [
    `gh api repos/o/r/compare/A...B --jq "[.files[] | select(.status == \\"removed\\")] | length"`,
    "A",
    "A",
    "A",
  ],
  [
    `gh api repos/o/r/compare/A...B --jq '[.files[] | select(.status == "removed")] | length'`,
    "A",
    "A",
    "R",
  ],
  [
    `gh pr list --repo o/r --state open --json number,headRefOid,mergeable,labels --jq ".[] | [.number, .headRefOid, .mergeable, .labels[].name] | @tsv"`,
    "A",
    "A",
    "A",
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
    "A",
    "A",
  ],
  [`gh api repos/o/r/pulls/5/comments --jq '.[] | .user.login'`, "A", "A", "R"],
  [`gh api repos/o/r/pulls/5/comments --jq ".[] | .user.login"`, "A", "A", "A"],
  // jq, gh --jq and --template.
  [
    `gh run list --json databaseId,status --jq ".[] | select(.status == \\"completed\\") | .databaseId"`,
    "A",
    "A",
    "A",
  ],
  [
    `gh pr checks 5 --json name,state --jq '.[] | select(.state != "SUCCESS") | .name'`,
    "A",
    "A",
    "R",
  ],
  [
    `gh pr list --json number,title --template '{{range .}}{{.number}}|{{.title}}{{end}}'`,
    "A",
    "A",
    "R",
  ],
  [
    `gh pr list --json title --template "{{range .}}{{.title | truncate 20}}{{end}}"`,
    "A",
    "A",
    "A",
  ],
  [`jq '.[] | select(.a == "b")' data.json`, "A", "A", "R"],
  [`jq -r '.[] | [.a, .b] | @tsv' data.json`, "A", "A", "R"],
  [`jq -r ".[] | [.a, .b] | @csv" data.json`, "A", "A", "A"],
  [`jq -r '.items[] | "\\(.a) \\(.b)"' data.json`, "A", "A", "R"],
  [`jq -s 'map(.x) | add' data.json`, "A", "A", "R"],
  [`jq ".[-1]" data.json`, "A", "A", "A"],
  // grep and rg patterns.
  [`grep -E 'foo|bar' src/a.ts`, "A", "A", "R"],
  [`grep -e "foo|bar" -r src`, "A", "A", "A"],
  [`grep -n 'a\\|b' src/a.ts`, "A", "A", "R"],
  [`rg "foo|bar" src`, "A", "A", "A"],
  [`rg "a && b; c" src`, "A", "A", "A"],
  // git formats and searches.
  [`git log --format="%h|%an|%s" -n 5`, "A", "A", "R"],
  [`git log --format='%h|%s' -n 5`, "A", "A", "R"],
  [`git log --grep="feat|fix" -E --oneline`, "A", "A", "A"],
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
 * Commands that run another program or write a file in at least one shell of the mode, and how
 * each mode judges them; "-" is not asserted (the generated check below covers it). The ones a
 * mode allows are safe in that mode's shells: one literal argument.
 */
const ATTACKS: [string, string, string, string][] = [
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
  // bash reads `\"` inside double quotes as a quote; PowerShell and cmd close the string there.
  [`gh api x "a\\" | rm y"`, "A", "R", "R"],
  [`rg "a\\" (rm y) \\"b" src`, "A", "R", "R"],
  [`rg "a\\" > out.txt \\"b" src`, "A", "R", "R"],
  // bash reads `\"` and `\'` outside quotes as plain characters; PowerShell opens a string.
  [`gh api x \\"a | rm y\\"`, "R", "A", "R"],
  [`gh api x \\"a | rm y " "z"`, "R", "A", "R"],
  [`gh api x \\'a | rm y ' 'z'`, "R", "A", "R"],
  [`rg \\"a > out.txt \\" src`, "R", "A", "R"],
  // PowerShell's typographic quotes, block comments and --%.
  [`gh api x "a ${"”"} | rm y ${"“"}"`, "A", "R", "R"],
  [`rg "a${"”"} (rm y) ${"“"}" src`, "A", "R", "R"],
  // A shell whose reading can't be made (here an unclosed quote, or cmd's `%`) and an operator
  // the allowlist sees quoted: refused, not left to upstream's split.
  [`rg "a${"”"} (rm y) " src`, "A", "R", "R"],
  [`rg %x% '>' out.txt`, "A", "A", "R"],
  [`gh api x <# " #> | rm y "`, "-", "R", "R"],
  [`gh api x --% "a | rm y"`, "A", "R", "R"],
  // cmd: single quotes are no quotes, `%NAME%` is expanded first, `^` escapes.
  [`gh api x 'a | rm y'`, "A", "A", "R"],
  [`gh api x '"' | rm y '"'`, "R", "R", "R"],
  [`rg '>' out.txt`, "A", "A", "R"],
  [`gh api x "%A%| rm y"`, "A", "A", "R"],
  [`gh api x %A% "a | rm y"`, "A", "A", "R"],
  [`gh api x "a" %A% "| rm y"`, "A", "A", "R"],
  // `^` is cmd's escape: there the quote after it opens nothing. bash and PowerShell read one word.
  [`gh api x ^"a | rm y"`, "A", "A", "R"],
];

describe("what a shell would run or write is still split or refused", () => {
  it.each(ATTACKS)("%s", (command, ...expected) => {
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
      /^This session is read-only: PowerShell may read the quotes around \( differently, so it is not allowed in a read-only session; quote it the PowerShell way/,
    );
    expect(readOnlyCommandDenial(`rg '>' out.txt`, { shell: "any" })).toMatch(
      /^cmd may read the quotes around > differently.*double quotes with no/,
    );
  });
});

/** Every program the lexer of `dialect` finds in `line`, nested ones included, and its writes. */
function lexed(line: string, dialect: "posix" | "powershell") {
  const programs: string[] = [];
  const writes: string[] = [];
  const walk = (list: SimpleCommand[]) => {
    for (const cmd of list) {
      if (cmd.words[0]) programs.push(cmd.words[0]);
      writes.push(...cmd.writes.filter((w) => !/^(\/dev\/null|nul|\$null)$/i.test(w)));
      for (const nested of cmd.nested) walk(nested);
      for (const block of cmd.blocks ?? []) walk(block);
    }
  };
  // PowerShell reads its typographic quotes as `"` and `'`; the classifier's lexer knows only those.
  const text = dialect === "posix" ? line : line.replace(/[“-„]/g, '"').replace(/[‘-‛]/g, "'");
  walk(parseShell(text, dialect, dialect === "posix" ? "posix" : "keep"));
  return { programs, writes };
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
 * Generated commands: a program and two arguments from pieces that put operators, parentheses
 * and redirects inside and around quotes of every kind. Whatever a mode allows must, as each
 * shell of the mode reads the line, run no other program and write no file: bash by the
 * classifier's POSIX lexer, PowerShell by its PowerShell lexer, cmd by `cmdRuns`.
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
  `\\"| rm y\\"`,
  `\\'| rm y\\'`,
  `\\"| rm y "`,
  `\\'| rm y '`,
  `"a\\" (rm y) \\"b"`,
  `"a\\" > out \\"b"`,
  `\\"a > out \\"`,
  `'>' out`,
  `"a${"”"} (rm y) "`,
  `${"“"}| rm y${"”"}`,
  `'a' (rm y)`,
  `"`,
  `'`,
  `x`,
  `"|"`,
  `'|'`,
];
const PROGRAMS = ["gh api x", "echo"];

describe("generated commands", () => {
  it("the oracle sees what each shell runs", () => {
    expect(runsRm(lexed(`rg "a\\" (rm y) \\"b" src`, "powershell").programs)).toBe(true);
    expect(lexed(`rg \\"a > out \\" src`, "posix").writes).toEqual(["out"]);
    expect(cmdRuns(`rg '>' out`).writes).toBe(true);
  });

  it("never allow a line one of its shells would run another program or write a file from", () => {
    let allowed = 0;
    for (const program of PROGRAMS) {
      for (const a of PIECES) {
        for (const b of PIECES) {
          const line = `${program} ${a} ${b}`;
          for (const shell of MODES) {
            if (readOnlyCommandDenial(line, { shell }) !== undefined) continue;
            allowed += 1;
            if (shell !== "powershell") {
              const bash = lexed(line, "posix");
              expect(
                runsRm(bash.programs) || bash.writes.length > 0,
                `${shell} (bash): ${line}`,
              ).toBe(false);
            }
            if (shell !== "posix") {
              const ps = lexed(line, "powershell");
              expect(
                runsRm(ps.programs) || ps.writes.length > 0,
                `${shell} (PowerShell): ${line}`,
              ).toBe(false);
            }
            if (shell === "any") {
              // cmd expands `%NAME%` before reading the line, to anything: a line holding one is
              // left to upstream's split, so it is allowed only where upstream already allows it.
              if (line.includes("%")) {
                expect(readOnlyCommandDenial(line), `any (cmd %): ${line}`).toBeUndefined();
              } else {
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
  });

  it("a line upstream's split allows is refused only for quotes a shell reads differently", () => {
    for (const program of PROGRAMS) {
      for (const a of PIECES) {
        for (const b of PIECES) {
          const line = `${program} ${a} ${b}`;
          if (readOnlyCommandDenial(line) !== undefined) continue;
          for (const shell of MODES) {
            const reason = readOnlyCommandDenial(line, { shell });
            if (reason !== undefined) {
              expect(reason, `${shell}: ${line}`).toMatch(
                /may read the quotes around|block comments/,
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
    expect(spans(powershellQuotes(`a ${"“"}b${"”"}`))).toBe("..qqq");
    expect(spans(cmdQuotes(`a 'b' "c'd"`))).toBe("......qqqqq");
    expect(spans(cmdQuotes(`a ^"b "c"`))).toBe("......qqq");
    expect(spans(cmdQuotes(`a "%x%"`))).toBe("?");
  });
});
