/**
 * Reading what a workflow file writes: GitHub's path and branch filter patterns, and job names
 * with `${{ }}` parts (`ci-filters.ts`, `track/checks.ts`). Pure. No regular expression is built
 * from a file's text, and what one file may hold is bounded (`WORKFLOW_LIMITS`): over a bound it
 * is `Unreadable`, which callers show as "couldn't be read", never as nothing being required.
 */

/** A workflow, or a part of it, that can't be read with certainty. */
export class Unreadable extends Error {}

/**
 * What is read of a repository's workflow files. This repository's own have room to grow under
 * both sizes (a test fails before they reach them). `ci-reader.ts` bounds the time it all may take.
 */
export const WORKFLOW_LIMITS = {
  fileChars: 128 * 1024,
  /** All of one commit's files together. */
  totalChars: 256 * 1024,
  jobsPerFile: 200,
  jobs: 500,
  nameChars: 300,
  patternsPerFilter: 200,
  patternChars: 256,
  /** Steps of matching patterns against paths for one answer (`Work`). */
  steps: 20_000_000,
} as const;

/** The matching one answer may do; past it the answer is that the filters can't be judged. */
export class Work {
  constructor(private left: number = WORKFLOW_LIMITS.steps) {}
  spend(steps: number): void {
    this.left -= steps;
    if (this.left < 0) throw new Unreadable("too many patterns for this change");
  }
}

/**
 * How `**` followed by `/` is read: one folder or more (narrow), or none too (broad). GitHub may
 * read it either way, so callers ask both.
 */
export type Mode = "narrow" | "broad";

/** One step of a pattern: characters it takes, or (`test` null) a choice to jump ahead. */
interface Token {
  test: ((c: string) => boolean) | null;
  /** May take no character. */
  optional: boolean;
  /** May take more than one. */
  many: boolean;
  /** For a choice: how many tokens on from here is the other way. */
  jump: number;
}

const take = (test: Token["test"], optional = false, many = false): Token => ({
  test,
  optional,
  many,
  jump: 1,
});
const anyChar = () => true;
const inName = (c: string) => c !== "/";
const isAlnum = (c: string | undefined): c is string => c !== undefined && /^[a-zA-Z0-9]$/.test(c);

/** `[abc]`, `[a-z0-9]`: the letters and digits it lists. */
function setOf(body: string): (c: string) => boolean {
  const ranges: Array<[string, string]> = [];
  let i = 0;
  while (i < body.length) {
    const from = body[i];
    if (!isAlnum(from)) throw new Unreadable("character set");
    if (body[i + 1] === "-") {
      const to = body[i + 2];
      if (!isAlnum(to) || to < from) throw new Unreadable("character set");
      ranges.push([from, to]);
      i += 3;
    } else {
      ranges.push([from, from]);
      i += 1;
    }
  }
  if (ranges.length === 0) throw new Unreadable("character set");
  return (c) => ranges.some(([from, to]) => c >= from && c <= to);
}

function tokensOf(pattern: string, mode: Mode): Token[] {
  const bad = () => new Unreadable("filter pattern");
  if (pattern === "" || pattern.endsWith("/")) throw bad();
  if (pattern.length > WORKFLOW_LIMITS.patternChars) throw bad();
  const out: Token[] = [];
  /** The last token is one character `?` and `+` may follow. */
  let atom = false;
  let i = 0;
  const one = (test: (c: string) => boolean, length: number) => {
    out.push(take(test));
    atom = true;
    i += length;
  };
  while (i < pattern.length) {
    const c = pattern[i] as string;
    if (c === "\\") {
      const next = pattern[i + 1];
      if (next === undefined) throw bad();
      one((x) => x === next, 2);
    } else if (c === "*") {
      if (pattern[i + 1] !== "*") {
        out.push(take(inName, true, true));
        i += 1;
      } else if (pattern[i + 2] === "/") {
        if (mode === "broad") out.push({ test: null, optional: true, many: false, jump: 3 });
        out.push(
          take(anyChar, true, true),
          take((x) => x === "/"),
        );
        i += 3;
      } else {
        out.push(take(anyChar, true, true));
        i += 2;
      }
      atom = false;
    } else if (c === "?" || c === "+") {
      const last = out.at(-1);
      if (!atom || !last) throw bad();
      if (c === "?") last.optional = true;
      else last.many = true;
      atom = false;
      i += 1;
    } else if (c === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end < 0) throw bad();
      one(setOf(pattern.slice(i + 1, end)), end + 1 - i);
    } else if (c === "]" || c === "!") {
      // `!` only negates at the start (taken off by the caller); elsewhere it is unclear.
      throw bad();
    } else {
      one((x) => x === c, 1);
    }
  }
  return out;
}

/** What `patternMatcher` answers with: whether the pattern covers the whole value. */
export type Matcher = (value: string) => boolean;

/**
 * A GitHub filter pattern over a whole path or branch: `*` any run of characters but `/`, `**`
 * any run, `?` and `+` the preceding character zero-or-one and one-or-more times, `[...]` one
 * listed letter or digit (ranges of them), `\` an escape. Anything else is refused. It walks the
 * value once, keeping every place in the pattern it may be at, so its work is at most the
 * pattern's length times the value's.
 */
export function patternMatcher(pattern: string, mode: Mode, work: Work = new Work()): Matcher {
  const tokens = tokensOf(pattern, mode);
  const end = tokens.length;
  return (value) => {
    // The value's own length counts too.
    work.spend(value.length);
    if (/[\r\n\u2028\u2029]/.test(value)) throw new Unreadable("a name with a line break");
    let now = new Uint8Array(end + 1);
    let next = new Uint8Array(end + 1);
    now[0] = 1;
    // The places in use are between `low` and `high`; none is left once `low` passes `high`.
    let low = 0;
    let high = 0;
    const settle = (places: Uint8Array) => {
      for (let p = low; p <= high && p < end; p += 1) {
        if (!places[p]) continue;
        const t = tokens[p] as Token;
        if (!t.optional) continue;
        places[p + 1] = 1;
        places[p + t.jump] = 1;
        high = Math.max(high, p + t.jump, p + 1);
      }
    };
    settle(now);
    for (let at = 0; at < value.length; at += 1) {
      const c = value[at] as string;
      work.spend(high - low + 1);
      let from = end + 1;
      let to = -1;
      for (let p = low; p <= high && p < end; p += 1) {
        const t = tokens[p] as Token;
        if (!now[p] || !t.test?.(c)) continue;
        next[p + 1] = 1;
        to = Math.max(to, p + 1);
        if (t.many) next[p] = 1;
        from = Math.min(from, t.many ? p : p + 1);
      }
      now.fill(0, low, high + 1);
      [now, next] = [next, now];
      low = from;
      high = to;
      if (low > high) return false;
      settle(now);
    }
    return now[end] === 1;
  };
}

/** The text around a name's `${{ }}` parts: one entry when it has none. */
export function fixedParts(name: string): string[] {
  const parts: string[] = [];
  let at = 0;
  for (;;) {
    const open = name.indexOf("${{", at);
    const close = open < 0 ? -1 : name.indexOf("}}", open + 3);
    if (close < 0) break;
    parts.push(name.slice(at, open));
    at = close + 2;
  }
  parts.push(name.slice(at));
  return parts;
}

/** Whether a reported name is the job a workflow file writes as `template`. */
export function templateMatcher(template: string): Matcher {
  const parts = fixedParts(template);
  const first = parts[0] as string;
  const last = parts.at(-1) as string;
  const middle = parts.slice(1, -1);
  return (name) => {
    if (name === template) return true;
    if (parts.length === 1 || !name.startsWith(first)) return false;
    let at = first.length;
    for (const part of middle) {
      const found = name.indexOf(part, at);
      if (found < 0) return false;
      at = found + part.length;
    }
    return name.length - last.length >= at && name.endsWith(last);
  };
}
