import { readFileSync } from "node:fs";
import type { Case } from "./cases";
import type { Allowance } from "./compare";
import { generateCases } from "./generate";

/**
 * CodeHarden: the comparison's committed files, read and checked: the hand-written corpus
 * (`./corpus.json`) and the allowances (`./allowances.json`). A malformed entry fails loudly, so a
 * typo can't quietly drop a case or excuse nothing.
 */

const KINDS = new Set(["command", "read", "write", "glob"]);

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), "utf8"));

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The corpus, checked: each case has an id `corpus:…`, a known kind and an input. */
export function parseCorpus(raw: unknown): Case[] {
  if (!Array.isArray(raw)) throw new Error("corpus.json must be a list");
  const ids = new Set<string>();
  return raw.map((entry, i) => {
    const e = entry as Record<string, unknown>;
    if (!isText(e.id) || !e.id.startsWith("corpus:")) throw new Error(`corpus #${i}: id`);
    if (ids.has(e.id)) throw new Error(`corpus: ${e.id} twice`);
    ids.add(e.id);
    if (!KINDS.has(e.kind as string)) throw new Error(`${e.id}: kind`);
    if (!isText(e.input)) throw new Error(`${e.id}: input`);
    if (e.from !== undefined && e.from !== "root" && e.from !== "sub") {
      throw new Error(`${e.id}: from`);
    }
    if (e.links !== undefined && (typeof e.links !== "object" || e.links === null)) {
      throw new Error(`${e.id}: links`);
    }
    return { ...(e as unknown as Case), family: "corpus" };
  });
}

/** The allowances, checked: each names a case, a context and an input, and gives a reason. */
export function parseAllowances(raw: unknown): Allowance[] {
  if (!Array.isArray(raw)) throw new Error("allowances.json must be a list");
  return raw.map((entry, i) => {
    const e = entry as Record<string, unknown>;
    for (const field of ["case", "context", "input", "reason"]) {
      if (!isText(e[field])) throw new Error(`allowance #${i}: ${field} is missing`);
    }
    if ((e.reason as string).trim().length < 10) {
      throw new Error(`allowance #${i}: give a reason a reviewer can judge`);
    }
    return e as unknown as Allowance;
  });
}

/** Every case the check judges: the corpus, then the generated ones. */
export function allCases(): Case[] {
  return [...parseCorpus(readJson("corpus.json")), ...generateCases()];
}

/** The committed allowances. */
export function committedAllowances(): Allowance[] {
  return parseAllowances(readJson("allowances.json"));
}
