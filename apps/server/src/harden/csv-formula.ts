/**
 * Hardening for the usage report's CSV export (the fork's call site in
 * `services/usage/report.ts`, before upstream's own quoting).
 *
 * A spreadsheet reads a cell that starts with `=`, `+`, `-` or `@` as a formula, and some
 * also after a leading tab or carriage return. Text in the export (a project, model or
 * automation name) can start that way, so such a text cell gets a leading single quote, which
 * spreadsheets show as text and don't evaluate. Numbers are left as they are, and so is text
 * that is a plain decimal number (the cost column is written with `toFixed`), so a negative
 * value still reads as a number.
 */

/** The first characters that make a spreadsheet treat a cell as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** A plain decimal number, such as `-0.500000` or `12`: never a formula. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/** The cell as it is, or prefixed with `'` when it is text a spreadsheet would run. */
export function hardenCsvCell<T extends string | number | null>(value: T): T | string {
  if (typeof value !== "string") return value;
  if (!FORMULA_START.test(value) || PLAIN_NUMBER.test(value)) return value;
  return `'${value}`;
}
