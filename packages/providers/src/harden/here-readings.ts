import type { PathContext } from "../policy/paths";
import type { SimpleCommand } from "../policy/shell";
import type { Scope } from "../policy/shell-builder";
import { variableReadings } from "../policy/variables";
import { expressionWords, hereExpression, hereOf, hereWord } from "./here-forms";

/**
 * One more reading of a command line (§11.2): where the shell is, written as the path it names
 * (`./here-forms`). This module is CodeHarden's: upstream's `shellReadings`
 * (`../policy/shell-readings`) adds `hereReadings` to its readings in one line.
 *
 * The reading is made only when the command line has such a form, and is judged beside the
 * others, the most severe verdict counting, so it only ever adds a question or a refusal: a path
 * built from where the shell is (`$(pwd)/../x`, `"$pwd\..\x"`, `(Get-Location).Path + '\..\x'`) is
 * read where it leads, and the home refusal and the rules for outside the worktree apply to it,
 * while the readings as written still judge what they judged before (`cd $(pwd)/sub` stays inside).
 */

/**
 * The readings of a parse with each form of where the shell is written as its path, for every way
 * its variables may be followed (`variableReadings`); none when the line has no such form.
 * `parse` gives a fresh list each time.
 */
export function hereReadings(
  parse: () => SimpleCommand[],
  ctx: PathContext,
  scope?: Scope,
): SimpleCommand[][] {
  if (!rewriteList(parse(), ctx)) return [];
  const rewritten = () => {
    const list = parse();
    rewriteList(list, ctx);
    return list;
  };
  return variableReadings(rewritten, scope);
}

/** Rewrite every command of `list`, its substitutions and blocks; true when anything changed. */
function rewriteList(list: SimpleCommand[], ctx: PathContext): boolean {
  let changed = false;
  for (const cmd of list) {
    if (rewriteCommand(cmd, ctx)) changed = true;
    for (const inner of [...cmd.nested, ...(cmd.blocks ?? [])]) {
      if (rewriteList(inner, ctx)) changed = true;
    }
  }
  return changed;
}

/** `word` as a PowerShell expression in parentheses that builds a path from where the shell is. */
function expressionWord(word: string, ctx: PathContext): string | undefined {
  const inner = /^\((.*)\)$/s.exec(word)?.[1];
  if (inner === undefined) return undefined;
  return hereOf(inner, ctx) ?? hereExpression(expressionWords(inner), ctx);
}

/**
 * Write the forms of where the shell is in `cmd` as paths: the right-hand side of a PowerShell
 * assignment that builds a path from it (`$p = (Get-Location).Path + '\x'`), and every word,
 * redirect target and here-string word that starts with one. True when anything changed.
 */
function rewriteCommand(cmd: SimpleCommand, ctx: PathContext): boolean {
  const renamed = new Map<string, string>();
  if (cmd.assigned && cmd.words.length > 0) {
    const literal = (word: string) => !cmd.vars?.has(word) && !/^[$(]/.test(word);
    const value = hereExpression(cmd.words, ctx, literal);
    if (value !== undefined) {
      for (const word of cmd.words) cmd.vars?.delete(word);
      cmd.words = [value];
      // A quoted word is a value, not a command PowerShell runs (`../policy/variables`' `psValue`).
      cmd.quoted = new Set([...(cmd.quoted ?? []), value]);
      if (value.includes("$")) cmd.vars = new Set([...(cmd.vars ?? []), value]);
      renamed.set("", value);
    }
  }
  const rewrite = (word: string): string => {
    // A `$` or backtick only counts where the shell expands it (not in single quotes).
    const next =
      (cmd.vars?.has(word) ? hereWord(word, ctx) : undefined) ?? expressionWord(word, ctx);
    if (next === undefined || next === word) return word;
    renamed.set(word, next);
    return next;
  };
  cmd.words = cmd.words.map(rewrite);
  cmd.writes = cmd.writes.map(rewrite);
  if (cmd.input) cmd.input = cmd.input.map(rewrite);
  for (const [from, to] of renamed) {
    if (from === "") continue;
    const live = cmd.vars?.delete(from);
    if (live && /[$`]/.test(to)) cmd.vars?.add(to);
    if (cmd.quoted?.delete(from)) cmd.quoted.add(to);
    cmd.lists?.delete(from);
  }
  return renamed.size > 0;
}
