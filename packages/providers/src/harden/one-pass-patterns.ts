/**
 * Patterns that read their text in one pass. This module is CodeHarden's: upstream's
 * `processes/rows.ts`, `processes/programs.ts` and `antigravity/models.ts` name these in place of
 * patterns of their own that find the same text. Each starts a match only where a run begins, so
 * the time it takes grows with the length of the text and no faster.
 */

/** The slashes a path ends in. */
export const TRAILING_SLASHES = /(?<!\/)\/+$/;

/** The bundle (`Foo.app`) of a path that ends in its `Contents/MacOS/` folder. */
export const BUNDLE_NAME = /(?:^|\/)([^/]+\.app)\/Contents\/MacOS\/$/;

/** The version a program's name ends in: `3.12` of `python3.12`, `-18` of `clang-18`. */
export const NAME_VERSION = /(?:-|(?<![\d.]))[\d.]+$/;

/** The level a model's label ends in, with the space before it: ` (High)`. */
export const LABEL_LEVEL = /(?<!\s)\s*\([^()]*\)$/;

const MODEL_LINE = /^([A-Za-z0-9][\w.:/-]*)\t+(?!\t)(.+)$/;

/** The id and the name in a line `<id><tab><name>`; undefined for a line without both. */
export function modelLine(line: string): { id: string; name: string } | undefined {
  const [, id, name] = MODEL_LINE.exec(line.trimEnd()) ?? [];
  return id && name ? { id, name } : undefined;
}
