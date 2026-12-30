/**
 * What an inline script does with a path it names in a string literal (§11.2, #235). This module is
 * CodeHarden's: `./inline-script-reason` asks it before it changes a verdict.
 *
 * The answer is about the script's text, so it is given only where the text settles it (`TextUse`):
 *
 * - `quoted`: the path stands in quotes inside a longer literal, and that literal is `text`;
 * - `text`: the literal, or the name it is stored in, is only written into a file as its contents
 *   (`f.write('/x')`, `writeFileSync('a', '/x')`) or handed to a replacement of text with both of
 *   its arguments (`s.replace('/x', '/y')`);
 * - `searched`: besides that, it is only looked for in a text or compared (`'/x' in s`).
 *
 * Everything else has no answer: a loop, a second name, a function's argument, a folder to move to,
 * a path joined from parts, a script that runs text as code or as a command, one that defines a
 * `write` or a `replace` of its own. A path a script names several times needs an answer at each.
 *
 * A script is read once, and each path and each name in it is looked up once, however often they
 * are asked about: the work grows with the script's length (`scriptWork`, for the tests).
 */

export type TextUse = "quoted" | "text" | "searched";

/** A string literal: where its quotes open, its text, and where the code goes on after them. */
interface Literal {
  /** Where it starts, its prefix (`r'…'`) included. */
  from: number;
  open: number;
  start: number;
  end: number;
  after: number;
  /** Something in it is filled in when it runs (`f'{x}'`, Ruby's `#{x}`). */
  live: boolean;
}

/** A place a path stands in quotes of its own. */
interface Place {
  open: number;
  end: number;
  /** The literal holds the mode it is opened with too (Perl's `'>/x'`). */
  mode: boolean;
}

interface Script {
  code: string;
  /** Nothing in it is taken for text: it runs text, or defines a call this module reads. */
  closed: boolean;
  literals: readonly Literal[];
  /** By where a literal starts. */
  at: ReadonlyMap<number, number>;
  places: ReadonlyMap<string, Place[]>;
  names: ReadonlyMap<string, number[]>;
  uses: Map<string, TextUse | undefined>;
  stored: Map<string, TextUse | undefined>;
}

/** What runs text as code or as a command, or reaches a name by its text. */
const RUNS_TEXT =
  /\b(?:exec|eval|compile|system|popen|spawn|subprocess|child_process|Function|qx|vm|getattr|globals|locals|vars)\w*/i;
/** A script's own `write`, `append` or `replace`: a function, a method or another name for one. */
const DEFINES =
  /\b(?:def|function|sub)\s+(?:write|append|replace|file_put)|\b(?:write|append|replace)\w*\s*(?:=(?![=>])|:)|\b(?:write|append|replace)\w*\s*\([^()\n]{0,200}\)\s*\{/i;

/** How far before and after a literal or a name the code is read. */
const NEAR = 200;
const PREFIX = /(?<![\w$])[rbuRBUfF]{1,3}$/;
/** What may be filled in inside a literal. */
const FILLED = /[#$@]\{/;
const MODE = /^\+?(?:<|>>?)\s*/;

const NAME = String.raw`[A-Za-z_$][\w$]*`;
/** Right before what is written: a call that writes the text it is handed. */
const WRITE = /\.write(?:_text|_bytes)?\(\s*$/;
/** Right before the file a text is written into. */
const WRITE_FILE = /(?:(?:write|append)File(?:Sync)?|file_put_contents|File\.write)\(\s*$/;
/** The same, with the file as a name. */
const WRITE_FILE_NAMED = new RegExp(`${WRITE_FILE.source.slice(0, -1)}[\\w$.]+\\s*,\\s*$`);
/** An object turned into text, right before what is in it. */
const STRINGIFY = /,\s*JSON\.stringify\([^()\n]*$/;
const REPLACE = /\.(?:replace(?:All)?|g?sub)\(\s*$/;
const REPLACE_NAMED = new RegExp(String.raw`\.(?:replace(?:All)?|g?sub)\(\s*${NAME}\s*,\s*$`);
const SEARCH =
  /(?:\.(?:count|r?index|starts[wW]ith|ends[wW]ith|includes|(?:last)?[iI]ndexOf|r?partition)|(?<!\bFind)\.r?find)\(\s*$/;
const COMPARED = /[=!]==?\s*$/;
const LOOKED_FOR = /^\s*(?:not\s+)?in\s+[A-Za-z_]/;
const BEFORE_LOOKED_FOR = /(?:\b(?:if|elif|while|assert|and|or|not|return)|[=(,])\s*$/;
/** `name = ` as a statement of its own, right before a literal. */
const STORES = new RegExp(
  String.raw`(?:^|[\n;{}])[ \t]*(?:(?:const|let|var|my|our)\s+)?(${NAME})\s*=\s*$`,
);
const STATEMENT = /(?:^|[\n;{}])[ \t]*(?:(?:const|let|var|my|our)\s+)?$/;
/** The end of a statement that the next line doesn't go on with. */
const ENDS = /[ \t]*(?:$|;|\r?\n(?!\s*[.+[|?(&,*%/\-)\]#]))/y;

let work = 0;
let last: Script | undefined;

/** The characters read for the latest script so far. For tests. */
export const scriptWork = (): number => work;

/** The string literals of `code` in order, Python's triple-quoted ones too. */
function literalsOf(code: string): Literal[] {
  const out: Literal[] = [];
  /** By quote: no literal of that kind starts before this index. */
  const broken = new Map<string, number>();
  const add = (open: number, start: number, end: number, after: number) => {
    const prefix = PREFIX.exec(code.slice(Math.max(0, open - 4), open))?.[0] ?? "";
    const live = /f/i.test(prefix) || FILLED.test(code.slice(start, end));
    out.push({ from: open - prefix.length, open, start, end, after, live });
    return after;
  };
  for (let i = 0; i < code.length; ) {
    const quote = code[i] as string;
    if (quote !== '"' && quote !== "'" && quote !== "`") {
      i += 1;
      continue;
    }
    const triple = quote.repeat(3);
    if (quote !== "`" && code.startsWith(triple, i) && i >= (broken.get(triple) ?? 0)) {
      const end = code.indexOf(triple, i + 3);
      work += (end < 0 ? code.length : end) - i;
      if (end >= 0) {
        i = add(i, i + 3, end, end + 3);
        continue;
      }
      broken.set(triple, code.length);
    }
    if (i < (broken.get(quote) ?? 0)) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < code.length && code[j] !== quote && code[j] !== "\n") j += code[j] === "\\" ? 2 : 1;
    work += j - i;
    if (code[j] === quote) i = add(i, i + 1, j, j + 1);
    else {
      broken.set(quote, j);
      i += 1;
    }
  }
  return out;
}

/** Every text that stands between two quotes of a kind on one line, inside a longer literal too. */
function placesOf(code: string): Map<string, Place[]> {
  const out = new Map<string, Place[]>();
  for (const quote of ['"', "'", "`"]) {
    for (let open = code.indexOf(quote); open >= 0; ) {
      const next = code.indexOf(quote, open + 1);
      if (next < 0) break;
      const body = code.slice(open + 1, next);
      work += body.length;
      if (body && !body.includes("\n")) {
        // A quote inside a longer literal may be escaped, and so may the separators.
        const text = body.replace(/\\$/, "").replace(/\\([\\/"'])/g, "$1");
        const path = text.replace(MODE, "").trim();
        const places = out.get(path) ?? [];
        places.push({ open, end: next, mode: path !== text.trim() });
        out.set(path, places);
      }
      open = next;
    }
  }
  return out;
}

/** Where each name stands, except in literals nothing is filled into. */
function namesOf(code: string, literals: readonly Literal[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  let k = 0;
  for (const match of code.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const at = match.index;
    while (k < literals.length && (literals[k] as Literal).after <= at) k += 1;
    const inside = literals[k];
    const [name] = match;
    // Perl and PHP fill `$name` into a text.
    if (inside && inside.start <= at && !inside.live && !name.startsWith("$")) continue;
    const places = out.get(name) ?? [];
    places.push(at);
    out.set(name, places);
  }
  return out;
}

/** `code` without the text of its literals, for what only counts outside them. */
function withoutText(code: string, literals: readonly Literal[]): string {
  const out: string[] = [];
  let from = 0;
  for (const { start, end } of literals) {
    out.push(code.slice(from, start));
    from = end;
  }
  return out.join("") + code.slice(from);
}

function read(code: string): Script {
  if (last?.code === code) return last;
  work = code.length;
  const literals = literalsOf(code);
  const bare = withoutText(code, literals);
  // A backtick runs a command in Perl, Ruby and PHP; in another literal it is a character.
  const closed = RUNS_TEXT.test(code) || bare.includes("`") || DEFINES.test(bare);
  last = {
    code,
    closed,
    literals,
    at: new Map(literals.map((literal, k) => [literal.from, k])),
    places: placesOf(code),
    names: namesOf(code, literals),
    uses: new Map(),
    stored: new Map(),
  };
  return last;
}

const before = (code: string, at: number): string => {
  work += NEAR;
  // Cut short, it starts with a character no pattern takes for the start of the script.
  return at > NEAR ? `\0${code.slice(at - NEAR, at)}` : code.slice(0, at);
};
const after = (code: string, at: number): string => code.slice(at, at + NEAR);

function endsStatement(code: string, at: number): boolean {
  ENDS.lastIndex = at;
  return ENDS.test(code);
}

/** The less certain of two answers: none, then `searched`, then `text`. */
const least = (a: TextUse | undefined, b: TextUse | undefined): TextUse | undefined =>
  a === undefined || b === undefined
    ? undefined
    : a === "searched" || b === "searched"
      ? "searched"
      : "text";

/** What the script does with the literal at `k`. */
function literalUse(script: Script, k: number): TextUse | undefined {
  const { code, literals } = script;
  const literal = literals[k] as Literal;
  if (literal.live) return undefined;
  const lead = before(code, literal.from);
  const rest = after(code, literal.after);
  // Another string's end or a word right before it: `f'…'` and tagged forms aren't plain text.
  if (/[\w$"'`]$/.test(lead)) return undefined;
  if (WRITE.test(lead) && /^\s*\)/.test(rest)) return "text";
  const ends = /^\s*[,)]/.test(rest);
  if (ends && WRITE_FILE_NAMED.test(lead)) return "text";
  if (REPLACE.test(lead) && /^\s*,/.test(rest)) return "text";
  if (ends && REPLACE_NAMED.test(lead)) return "text";
  const first = literals[k - 1];
  if (first && literal.from - first.after < NEAR) {
    const between = code.slice(first.after, literal.from);
    if (/^\s*,/.test(between)) {
      const call = before(code, first.from);
      if (ends && /^\s*,\s*$/.test(between) && (WRITE_FILE.test(call) || REPLACE.test(call))) {
        return "text";
      }
      const object = STRINGIFY.test(between) && /^[^()\n]*\)\s*[,)]/.test(rest);
      if (object && WRITE_FILE.test(call)) return "text";
    }
  }
  if (ends && SEARCH.test(lead)) return "searched";
  if (LOOKED_FOR.test(rest) && BEFORE_LOOKED_FOR.test(lead)) return "searched";
  if (COMPARED.test(lead)) return "searched";
  const name = STORES.exec(lead)?.[1];
  return name && endsStatement(code, literal.after) ? nameUse(script, name) : undefined;
}

/** What the script does with a text stored in `name`: an answer needs one at each place it stands. */
function nameUse(script: Script, name: string): TextUse | undefined {
  const { stored, names } = script;
  if (stored.has(name)) return stored.get(name);
  stored.set(name, undefined);
  let use: TextUse | undefined = "text";
  // `${x}` and `@x` are other ways to write Perl's and PHP's `$x`.
  if (name.startsWith("$") && names.has(name.slice(1))) use = undefined;
  for (const at of names.get(name) ?? []) {
    if (use === undefined) break;
    use = least(use, namePlaceUse(script, name, at));
  }
  stored.set(name, use);
  return use;
}

function namePlaceUse({ code, at: starts, literals }: Script, name: string, at: number) {
  const lead = before(code, at);
  const rest = after(code, at + name.length);
  if (/[.\w$@%&]$/.test(lead)) return undefined;
  if (WRITE.test(lead) && /^\s*\)/.test(rest)) return "text";
  const ends = /^\s*[,)]/.test(rest);
  if (REPLACE.test(lead) && /^\s*,/.test(rest)) return "text";
  if (ends && (WRITE_FILE_NAMED.test(lead) || REPLACE_NAMED.test(lead))) return "text";
  if (ends && SECOND.test(lead)) return "text";
  const given = /^\s*=(?!=)\s*/.exec(rest);
  if (given && STATEMENT.test(lead)) {
    const value = at + name.length + given[0].length;
    const literal = literals[starts.get(value) ?? -1];
    if (literal) return literal.live || !endsStatement(code, literal.after) ? undefined : "text";
    return ownReplace(code, name, value) ? "text" : undefined;
  }
  // `s = s.replace(…)`: the name on the right.
  const target = new RegExp(
    `(?:^|[\\n;{}])[ \\t]*(?:(?:const|let|var|my|our)\\s+)?${escaped(name)}\\s*=\\s*$`,
  );
  if (target.test(lead) && ownReplace(code, name, at)) return "text";
  if (ends && SEARCH.test(lead)) return "searched";
  if (LOOKED_FOR.test(rest) && BEFORE_LOOKED_FOR.test(lead)) return "searched";
  return undefined;
}

/** The second argument of a write or a replacement whose first is a plain literal. */
const SECOND =
  /(?:(?:write|append)File(?:Sync)?|file_put_contents|File\.write|\.(?:replace(?:All)?|g?sub))\(\s*(?:"[^"\n]*"|'[^'\n]*')\s*,\s*$/;

const escaped = (name: string): string => name.replace(/\$/g, "\\$&");

/** True when `name.replace(…)` at `at` is the whole value of a statement. */
function ownReplace(code: string, name: string, at: number): boolean {
  const rest = after(code, at);
  if (!rest.startsWith(`${name}.`)) return false;
  const call = /^\.replace(?:All)?\([^()\n]*\)/.exec(rest.slice(name.length));
  return call !== null && endsStatement(code, at + name.length + call[0].length);
}

/** The literal that holds `place` and more, or the one that is it. */
function literalAt(literals: readonly Literal[], place: Place): number {
  let low = 0;
  let high = literals.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const { open, after: end } = literals[middle] as Literal;
    if (end <= place.open) low = middle + 1;
    else if (open > place.open) high = middle - 1;
    else return middle;
  }
  return -1;
}

/** What the inline script `code` does with the path `target`, or undefined when it can't be told. */
export function scriptTextUse(code: string, target: string): TextUse | undefined {
  const script = read(code);
  if (script.closed) return undefined;
  const path = target.trim();
  if (script.uses.has(path)) return script.uses.get(path);
  let use: TextUse | undefined = "text";
  let quoted = true;
  const places = script.places.get(path) ?? [];
  if (places.length === 0) use = undefined;
  /** Each literal is looked at once, however often it names the path. */
  const seen = new Set<number>();
  for (const place of places) {
    const k = literalAt(script.literals, place);
    const literal = script.literals[k];
    if (place.mode || !literal || place.end >= literal.after) use = undefined;
    if (use === undefined) break;
    if (literal && place.open < literal.start) quoted = false;
    if (seen.has(k)) continue;
    seen.add(k);
    use = least(use, literalUse(script, k));
  }
  const found = use === "text" && quoted ? "quoted" : use;
  script.uses.set(path, found);
  return found;
}
