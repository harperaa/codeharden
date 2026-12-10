import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import type { ReadOnlyShell } from "../src/policy/harden-read-only-split";
import { readOnlyCommandDenial } from "../src/policy/read-only";
import type { RiskContext } from "../src/policy/risk";
import { parseShell, type SimpleCommand } from "../src/policy/shell";

/**
 * CodeHarden: the read-only allowlist leaves an operator inside quotes alone only where every
 * shell that may run the command reads the quotes the same (`harden-read-only-split.ts`).
 */

const ctx: RiskContext = {
  cwd: "/home/me/projects/app",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeharden",
  shell: "posix",
};

const SHELLS: (ReadOnlyShell | undefined)[] = ["posix", "powershell", "any", undefined];

/** The PM's commands that were refused, as written and in single quotes. */
const PM_JQ_REMOVED = `gh api repos/o/r/compare/A...B --jq '[.files[] | select(.status == "removed")] | length'`;
const PM_JQ_REMOVED_ESCAPED = `gh api repos/o/r/compare/A...B --jq "[.files[] | select(.status == \\"removed\\")] | length"`;
const PM_PR_LIST = `gh pr list --repo o/r --state open --json number,headRefOid,mergeable,labels --jq ".[] | [.number, .headRefOid, .mergeable, .labels[].name] | @tsv"`;
const PM_PR_VIEW = `gh pr view 134 --repo o/r --json headRefOid,mergeable,commits --jq "[.headRefOid, .mergeable, .commits[-1].messageHeadline]"`;

/** The Claude hook's verdict for a read-only role (a PM) running `command` with `tool`. */
const pmDenial = (command: string, tool = "Bash") =>
  new ClaudePolicy("auto", ctx, true).denial(tool, { command });

describe("the PM's quoted jq filters", () => {
  it("are allowed through the Claude hook, Bash and PowerShell alike", () => {
    for (const tool of ["Bash", "PowerShell"]) {
      for (const command of [PM_JQ_REMOVED, PM_PR_LIST, PM_PR_VIEW]) {
        expect(pmDenial(command, tool), `${tool}: ${command}`).toBeUndefined();
      }
    }
  });

  it("double quotes without escapes work in a shell that isn't known; single quotes don't", () => {
    expect(readOnlyCommandDenial(PM_PR_LIST, { shell: "any" })).toBeUndefined();
    expect(readOnlyCommandDenial(PM_PR_VIEW, { shell: "any" })).toBeUndefined();
    expect(readOnlyCommandDenial(PM_JQ_REMOVED, { shell: "any" })).toBeTruthy();
  });

  it("escaped quotes inside a quoted filter are refused with the reason and the way out", () => {
    expect(pmDenial(PM_JQ_REMOVED_ESCAPED)).toMatch(
      /^This session is read-only: Escaped or doubled quotes, backslashes or \$ inside a quoted argument .* aren't allowed in a read-only session; put the argument in single quotes instead\.$/,
    );
    expect(readOnlyCommandDenial(PM_JQ_REMOVED_ESCAPED, { shell: "any" })).toMatch(
      /single quotes don't quote in every shell/,
    );
  });

  it("without a shell, the split is upstream's: every operator splits, inside quotes too", () => {
    expect(readOnlyCommandDenial(PM_PR_LIST)).toMatch(/not on the read-only allowlist/);
    expect(readOnlyCommandDenial('rg "a|b" src')).toBeTruthy();
  });
});

/** Commands that run `rm` (or might, in one of the shells) and must be refused in every mode. */
const ATTACKS = [
  `gh api x "a" | rm y`,
  `gh api x "a\\" | rm y"`,
  `gh api x "a\`" | rm y"`,
  `gh api x 'a' ; rm y`,
  `gh api x "a | rm y`,
  `gh api x 'a | rm y`,
  `gh api x "a" && rm y`,
  `gh api x "a" || rm y`,
  `gh api x "a" & rm y`,
  `gh api x ">"&rm y`,
  `gh api x "a"\nrm y`,
  `gh api x "a\nrm y"`,
  `gh api x "a\r\nrm y"`,
  `gh api x "$(rm y)"`,
  `gh api x "a | b" | rm y`,
  `gh api x 'a ; b' ; rm y`,
  `gh api x "a""| rm y"`,
  `gh api x ''| rm y`,
  `gh api x $'a\\' | rm y'`,
  `gh api x $"a | rm y"`,
  `gh api x \\"a | rm y\\"`,
  `gh api x \\"a | rm y " "z"`,
  `gh api x \\'a | rm y ' 'z'`,
  `gh api x "a ${"”"} | rm y ${"“"}"`,
  `gh api x <# " #> | rm y "`,
  `gh api x --% "a | rm y"`,
  `gh api x "a $HOME | b" | rm y`,
  `gh api x "a" > out.txt`,
  `gh api x ">" > out.txt`,
  `gh api -X POST x --jq ".a | .b"`,
  `gh api x -f a=b --jq ".a | .b"`,
  `gh api x --jq ".a" (rm y)`,
];

/** Refused only where cmd may run the command (`any`): cmd reads these as running `rm`. */
const CMD_ATTACKS = [
  `gh api x 'a | rm y'`,
  `gh api x '"' | rm y '"'`,
  `gh api x "%A%| rm y"`,
  // cmd expands `%A%` before it splits the line: as `"`, it moves which operators are quoted.
  `gh api x %A% "a | rm y"`,
  `gh api x "a" %A% "| rm y"`,
  `gh api x ^"a | rm y"`,
];

describe("operators a shell would act on are still split or refused", () => {
  it("in every mode", () => {
    for (const shell of SHELLS) {
      for (const command of ATTACKS) {
        expect(readOnlyCommandDenial(command, { shell }), `${shell}: ${command}`).toBeTruthy();
        expect(readOnlyCommandDenial(command, { shell, allowChecks: true })).toBeTruthy();
      }
    }
    for (const command of ATTACKS) expect(pmDenial(command), command).toBeTruthy();
  });

  it("where cmd may run the command, single quotes, % and ^ protect nothing", () => {
    for (const command of CMD_ATTACKS) {
      expect(readOnlyCommandDenial(command, { shell: "any" }), command).toBeTruthy();
      expect(readOnlyCommandDenial(command), command).toBeTruthy();
    }
  });
});

/**
 * Generated commands: a program and two arguments from pieces that put operators inside and
 * around quotes. Whatever the read-only check allows must run nothing but allowlisted programs as
 * each shell it stands for reads the line: bash by the classifier's POSIX lexer, PowerShell by its
 * PowerShell lexer, and cmd by `cmdPrograms` below.
 */
const PIECES = [
  `"a | rm y"`,
  `'a | rm y'`,
  `"a" | rm y`,
  `'a' | rm y`,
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
  `"a"\nrm y`,
  `\\"| rm y\\"`,
  `\\'| rm y\\'`,
  `\\"| rm y "`,
  `\\'| rm y '`,
  `"`,
  `'`,
  `x`,
  `"|"`,
  `'|'`,
  `"a" "|" rm`,
];
const PROGRAMS = ["gh api x", "ls", "echo"];

/** The programs cmd runs for `line`: `"` toggles quoting, `^` escapes, `& | < >` and line breaks split. */
function cmdPrograms(line: string): string[] {
  const parts: string[] = [];
  let part = "";
  let quoted = false;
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
    } else if (!quoted && /[&|<>]/.test(c)) {
      parts.push(part);
      part = "";
    } else {
      part += c;
    }
  }
  parts.push(part);
  return parts.map((p) => p.trim().split(/\s+/)[0] ?? "").filter(Boolean);
}

/** Every program the lexer of `dialect` finds in `line`, nested ones included. */
function lexedPrograms(line: string, dialect: "posix" | "powershell"): string[] {
  const out: string[] = [];
  const walk = (list: SimpleCommand[]) => {
    for (const cmd of list) {
      if (cmd.words[0]) out.push(cmd.words[0]);
      for (const nested of cmd.nested) walk(nested);
      for (const block of cmd.blocks ?? []) walk(block);
    }
  };
  walk(parseShell(line, dialect, dialect === "posix" ? "posix" : "keep"));
  return out;
}

const runsRm = (programs: string[]) => programs.some((p) => /(^|[\\/])rm$/i.test(p.trim()));

describe("generated commands", () => {
  it("never allow a line any of its shells would run another program from", () => {
    let allowed = 0;
    for (const program of PROGRAMS) {
      for (const a of PIECES) {
        for (const b of PIECES) {
          const line = `${program} ${a} ${b}`;
          for (const shell of ["posix", "powershell", "any"] as const) {
            if (readOnlyCommandDenial(line, { shell }) !== undefined) continue;
            allowed += 1;
            if (shell !== "powershell") {
              expect(runsRm(lexedPrograms(line, "posix")), `${shell} (bash): ${line}`).toBe(false);
            }
            if (shell !== "posix") {
              expect(
                runsRm(lexedPrograms(line, "powershell")),
                `${shell} (PowerShell): ${line}`,
              ).toBe(false);
            }
            if (shell === "any") {
              expect(runsRm(cmdPrograms(line)), `any (cmd): ${line}`).toBe(false);
              // cmd expands `%NAME%` before splitting, to anything: a line holding one may be
              // allowed only as upstream's split already allows it (an unquoted `%` is upstream's).
              if (line.includes("%")) {
                expect(readOnlyCommandDenial(line), `any (cmd %): ${line}`).toBeUndefined();
              }
            }
          }
        }
      }
    }
    // The generator reaches allowed lines, or the check above proves nothing.
    expect(allowed).toBeGreaterThan(50);
  });

  it("a shell only ever allows more when an operator sits inside quotes", () => {
    for (const program of PROGRAMS) {
      for (const a of PIECES) {
        for (const b of PIECES) {
          const line = `${program} ${a} ${b}`;
          if (readOnlyCommandDenial(line) !== undefined) continue;
          // Allowed by upstream's split: still allowed, unless refused for an escape in quotes.
          for (const shell of ["posix", "powershell", "any"] as const) {
            const reason = readOnlyCommandDenial(line, { shell });
            if (reason !== undefined)
              expect(reason, `${shell}: ${line}`).toMatch(/^Escaped or doubled/);
          }
        }
      }
    }
  });
});
