import { basename } from "node:path";
import {
  VERIFICATION_LOCAL_FILES_PLACEHOLDER,
  VERIFICATION_LOCAL_SHELL_CHARS,
  type VerificationLocalTestKind,
} from "@codeden/contracts";

/**
 * The words a local test job runs (CodeHarden, `docs/codeharden-verification-mode.md`, "Local
 * tests"). The stored command is split into words here, and nothing else: no shell reads it, so
 * no file name is ever part of a command line a shell parses. Pure.
 */

/**
 * Split a confirmed command into words: spaces separate them, and a pair of `"` or `'` keeps
 * spaces inside one word. Shell syntax (`;`, `&`, `|`, `$`, `` ` ``, `\`, redirection) is refused,
 * as the settings refuse it, since nothing here would read it as a shell does.
 */
export function splitTestCommand(command: string): string[] {
  if (VERIFICATION_LOCAL_SHELL_CHARS.test(command)) {
    throw new Error("The test command runs without a shell: shell syntax isn't allowed");
  }
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote) throw new Error("The test command has an unclosed quote");
  if (inWord) words.push(word);
  if (words.length === 0) throw new Error("The test command is empty");
  return words;
}

/** The command runs Vitest (a word is `vitest`): its JSON report can name the failing files. */
export function runsVitest(words: readonly string[]): boolean {
  return words.some((w) => basename(w) === "vitest");
}

/**
 * The program and arguments of one job. `testRelated`'s `{files}` word becomes the files, each
 * its own argument; `test` gets the files after its words (a retry of the failing files alone;
 * none: the whole suite). With `reportFile`, a Vitest command also writes its JSON report there,
 * beside its usual output.
 */
export function testArgv(
  command: string,
  kind: VerificationLocalTestKind,
  files: readonly string[],
  reportFile: string | null,
): { file: string; args: string[] } {
  const words = splitTestCommand(command);
  let out: string[];
  if (kind === "testRelated") {
    if (files.length === 0) throw new Error("The related-tests command needs files");
    if (!words.includes(VERIFICATION_LOCAL_FILES_PLACEHOLDER)) {
      throw new Error("The related-tests command has no {files} word");
    }
    out = words.flatMap((w) => (w === VERIFICATION_LOCAL_FILES_PLACEHOLDER ? [...files] : [w]));
  } else {
    out = [...words, ...files];
  }
  if (reportFile && runsVitest(out)) {
    out.push("--reporter=default", "--reporter=json", `--outputFile.json=${reportFile}`);
  }
  const [file, ...args] = out;
  return { file: file as string, args };
}
