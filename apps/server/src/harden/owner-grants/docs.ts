import { redactSecrets } from "@codeden/contracts";
import { ToolError } from "../../mcp/define";

/** A JSON object as a route takes or answers it. */
export type Doc = Record<string, unknown>;

export function isDoc(value: unknown): value is Doc {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Names that reach an object's prototype; never a setting's. */
const NOT_A_KEY = new Set(["__proto__", "constructor", "prototype"]);

/** Refuse such a name anywhere in a change, before anything reads it. */
export function assertPlainKeys(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  for (const [key, inner] of Object.entries(value)) {
    if (NOT_A_KEY.has(key)) throw new ToolError(`"${key}" isn't a setting.`);
    assertPlainKeys(inner);
  }
}

/**
 * `change` over `now`: objects are merged, everything else (lists too) replaces. With
 * `nullRemoves`, a null takes the key away (an optional limit, which has no "none" of its own).
 */
export function merged(now: Doc, change: Doc, nullRemoves = false): Doc {
  const out: Doc = { ...now };
  for (const [key, value] of Object.entries(change)) {
    if (value === null && nullRemoves) delete out[key];
    else if (isDoc(value) && isDoc(out[key])) out[key] = merged(out[key], value, nullRemoves);
    else out[key] = value;
  }
  return out;
}

/** The value at a dotted path's parts; undefined when there is none. */
export function at(doc: unknown, ...path: string[]): unknown {
  let value = doc;
  for (const key of path) {
    if (!isDoc(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

/** Every value `change` sets, with its path: lists and empty objects count as one value. */
export function leaves(change: Doc, under: string[] = []): { path: string[]; value: unknown }[] {
  return Object.entries(change).flatMap(([key, value]) => {
    const path = [...under, key];
    return isDoc(value) && Object.keys(value).length > 0 ? leaves(value, path) : [{ path, value }];
  });
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const VALUE_MAX = 2000;

/** A value for the owner to read, secrets out: whole, or, for a file's text, how long it is. */
export function shownValue(value: unknown): string {
  if (value === undefined) return "not set";
  const text = redactSecrets(typeof value === "string" ? value : JSON.stringify(value)).trim();
  if (text.length <= VALUE_MAX) return text;
  return `${text.slice(0, VALUE_MAX)}… (the first ${VALUE_MAX} of ${text.length} characters)`;
}

/** A list that changed, by what came and went, so nothing in a long one is missed. */
function listChange(was: unknown, is: unknown): string | null {
  if (!Array.isArray(was) || !Array.isArray(is)) return null;
  const without = (a: unknown[], b: unknown[]) => a.filter((x) => !b.some((y) => same(x, y)));
  const [added, removed] = [without(is, was), without(was, is)];
  if (added.length + removed.length === 0) return null;
  return [
    ...(added.length > 0 ? [`added ${shownValue(added)}`] : []),
    ...(removed.length > 0 ? [`removed ${shownValue(removed)}`] : []),
  ].join(", ");
}

const LINES_MAX = 100;

/** `limits.maxMergesPerDay: 5 → 20`, one line per value that changed, and what didn't take. */
export function changeLines(
  change: Doc,
  before: unknown,
  after: unknown,
): { lines: string[]; notApplied: string[] } {
  const lines: string[] = [];
  const notApplied: string[] = [];
  for (const { path, value } of leaves(change)) {
    const was = at(before, ...path);
    const is = at(after, ...path);
    const name = path.join(".");
    if (!same(was, is)) {
      lines.push(`${name}: ${listChange(was, is) ?? `${shownValue(was)} → ${shownValue(is)}`}`);
    } else if (!same(is ?? null, value)) notApplied.push(name);
  }
  return { lines: clipLines(lines), notApplied };
}

/** What was sent, for an action without a before and after. */
export function sentLines(change: Doc): string[] {
  return clipLines(leaves(change).map((l) => `${l.path.join(".")}: ${shownValue(l.value)}`));
}

function clipLines(lines: string[]): string[] {
  if (lines.length <= LINES_MAX) return lines;
  return [...lines.slice(0, LINES_MAX - 1), `and ${lines.length - LINES_MAX + 1} more`];
}
