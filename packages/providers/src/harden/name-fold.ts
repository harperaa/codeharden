/**
 * Names compared the way a case-insensitive file system compares them (§11.2). This module is
 * CodeHarden's. macOS's default volumes and Windows' compare file names without regard to case,
 * and macOS also without regard to how an accented letter is composed (`é` as one character or
 * as `e` and a combining accent): two spellings name one file. `./file-system-names` reads the
 * paths the classifier guards once more in that form; `../policy/paths`' comparisons fold only
 * in that reading (`comparedName`), so every other verdict is made as before.
 */

/** Marks a path context made for the reading in folded form (`./file-system-names`). */
export const FOLDED = Symbol("compared in folded form");

/** A path context, as far as this module reads it. */
interface Marked {
  [FOLDED]?: true;
}

/**
 * `name` as a case- and composition-insensitive file system compares it: decomposed, then
 * upper-cased and lower-cased (so `ſ` and `s`, the Kelvin sign and `k`, `ß` and `ss` meet), then
 * composed. It may join names the file system keeps apart (`ı` and `i`), which only makes the
 * reading that uses it ask more.
 */
export function foldName(name: string): string {
  return name.normalize("NFD").toUpperCase().toLowerCase().normalize("NFC");
}

/** `value` as the path comparisons see it: folded in the folded reading, as it is otherwise. */
export function comparedName(value: string, ctx: object): string {
  return (ctx as Marked)[FOLDED] ? foldName(value) : value;
}
