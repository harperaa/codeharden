import { type RiskAssessment, SAFE } from "../policy/assessment";
import { quotedSpans } from "../policy/harden-scan";

/**
 * CodeHarden (#235): an interpreter's inline script (`python3 - <<'EOF'`, `node -e "…"`) that
 * writes files and names a path outside the worktree in a string literal. Upstream takes every such
 * literal for a path the script writes. Most are not: agents edit files of the worktree with such
 * scripts, and the literal is text they put into one. So a literal that is only mentioned is an
 * ordinary risk, which only Auto asks about; it says that the script mentions the path.
 *
 * A literal keeps upstream's verdict, which Full asks about, when the script itself uses it as a
 * file to change: handed to a call that writes (`open('/x', 'w')`, `writeFileSync('/x', …)`,
 * `Path('/x').write_text(…)`), kept in a name such a call uses (`p = '/x'` … `open(p, 'w')`), or
 * anywhere in a script that deletes or moves something. What every level guards keeps its verdict.
 *
 * A path inside a longer literal (`s = '''const home = "/home/me"'''`) is only text, so nobody is
 * asked about it, unless the script also runs text as code or as a command.
 */

/** Calls that delete or move: which literal they use is not looked for. */
const REMOVES =
  /\b(?:remove|removedirs|unlink|rmdir|rmtree|remove_tree|rm_rf|rm_r|truncate|rename)\w*\b|\.rm(?:Sync)?\s*\(|\bos\.replace\b|\bshutil\.move\b|\bFile\.delete\b|\bFileUtils\.(?:rm|mv|remove)\w*|\bdelete\b/i;
/** A call that writes the file it is handed first, right before the literal. */
const WRITES_FIRST =
  /(?:writeFile|appendFile|createWriteStream|mkdir|makedirs|symlink|file_put_contents|touch|chmod|chown|File\.write|copy|cp)\w*\s*\(\s*(?:[\w.]+\s*,\s*)?[rbuRBU]{0,2}$/i;
/** `open` and its kin right before the literal (`Path(…).open`, Perl's `open F, '>', '/x'`). */
const OPENS = /\bopen\w*\s*\(?[^;()\n]*$/i;
/** After the literal, a mode that writes: `, 'w')`, `, mode="a"`. */
const MODE = /^\s*,\s*(?:mode\s*=\s*)?["'][^"'\n]*[wax+>][^"'\n]*["']/i;
/** After the literal, a write on the path it makes: `').write_text(`, `").open('w')`. */
const THEN_WRITES =
  /^\s*\)*\s*(?:\/\s*[\w.'"]+\s*\)*\s*)?\.(?:write|touch|mkdir|symlink|chmod|open|append)\w*\s*\(/i;
/** The second and later words of a copy: its destination. */
const COPIES_TO = /(?:copy|cp|symlink|link)\w*\s*\([^()\n;]*,\s*[rbuRBU]{0,2}$/i;
/** `name = ` right before the literal, maybe through a call that makes a path of it. */
const NAMED = /([A-Za-z_$][\w$]*)\s*=\s*(?:[\w.]+\(\s*)?[rbuRBU]{0,2}$/;
/** Any call that writes, on the line a name is used on (`opensForWriting` for `open`). */
const WRITING =
  /\b(?:write|append|create|mkdir|makedirs|symlink|touch|chmod|chown|copy|cp|file_put)\w*\s*\(/i;

/** What runs text as code or as a command, so a path inside a literal may be used after all. */
const RUNS_TEXT =
  /\b(?:exec|eval|compile|system|popen|spawn|subprocess|child_process|Function|qx|IO\.popen|vm)\w*|`/i;
/** A name handed alone to a call that writes it as text: `f.write(s)`, `writeFile('a', s)`. */
const CONTENT =
  /\.write(?:_text|_bytes|lines)?\(\s*[A-Za-z_$][\w$]*\s*\)|(?:write|append)File(?:Sync)?\(\s*(?:"[^"\n]*"|'[^'\n]*')\s*,\s*[A-Za-z_$][\w$]*\s*[,)]/g;

/** What a text is searched for and what it gets instead. */
const REPLACES = /\.replace(?:All)?\([^()\n]*\)/g;

const NAME_CHARS = /[.*+?^${}()|[\]\\]/g;

const QUOTES = "\"'`";

/** True when `line` opens something and a quoted text after that may be a mode that writes. */
function opensForWriting(line: string): boolean {
  const at = line.search(/\bopen/i);
  if (at < 0) return false;
  // Between two quotes, of either kind: what is before the first and after the last isn't.
  const quoted = line.slice(at).split(/["']/).slice(1, -1);
  return quoted.some((text) => /[wax+>]/i.test(text));
}

/** What a script does, read once however many paths it names. */
interface Script {
  code: string;
  removes: boolean;
  runsText: boolean;
  /** The names on its lines that write, except those that are only the text written. */
  writing: ReadonlySet<string>;
  spans: readonly { index: number; body: string }[];
}

let last: Script | undefined;

function read(code: string): Script {
  if (last?.code === code) return last;
  const writing = new Set<string>();
  for (const line of code.split(/[\n;]/)) {
    if (!WRITING.test(line) && !opensForWriting(line)) continue;
    const used = line.replace(CONTENT, " ").replace(REPLACES, ".text()");
    for (const [name] of used.matchAll(/[\w$]+/g)) writing.add(name);
  }
  const spans = quotedSpans(code, QUOTES, false);
  last = { code, removes: REMOVES.test(code), runsText: RUNS_TEXT.test(code), writing, spans };
  return last;
}

/** Every place `target` stands in quotes of its own in `code`, inside a longer literal too. */
function literalsOf(code: string, target: string): { index: number; body: string }[] {
  const written = target.replace(NAME_CHARS, "\\$&").replace(/\\\\|\//g, "\\\\*$&");
  const literal = new RegExp(`(["'\`])((?:\\+?>>?\\s*)?${written})\\1`, "g");
  return [...code.matchAll(literal)].map((m) => ({ index: m.index, body: m[2] as string }));
}

/** True when the script uses the literal `target` as a file it writes, deletes or moves. */
function changes({ code, removes, writing }: Script, target: string): boolean {
  if (removes) return true;
  return literalsOf(code, target).some(({ index, body }) => {
    const text = body.replace(/\\([\\/"'])/g, "$1");
    // Perl's `open(F, '>/x')`: the literal holds its own mode.
    if (text !== target) return true;
    const before = code.slice(Math.max(0, index - 200), index);
    const after = code.slice(index + body.length + 2, index + body.length + 202);
    if (WRITES_FIRST.test(before) || COPIES_TO.test(before) || THEN_WRITES.test(after)) return true;
    if (OPENS.test(before) && (MODE.test(after) || /["']\s*\+?>/.test(before))) return true;
    const name = NAMED.exec(before)?.[1];
    return name !== undefined && writing.has(name);
  });
}

/** True when `target` stands in quotes of its own inside a longer literal of the script. */
function isQuotedText({ code, runsText, spans }: Script, target: string): boolean {
  if (runsText) return false;
  const own = literalsOf(code, target);
  return (
    own.length > 0 &&
    own.every(({ index, body }) =>
      spans.some((s) => s.index < index && index + body.length + 2 < s.index + s.body.length + 2),
    )
  );
}

/**
 * The verdict on `target`, a literal of the inline script `code`, from the one given for writing
 * it (`write`): as it is for a file the script changes, else as an ordinary risk, with a reason
 * that says what was seen.
 */
export function inlineScriptWrite(
  target: string,
  write: RiskAssessment,
  code: string,
): RiskAssessment {
  if (!write.risky || write.reason !== `Writes ${target}, outside the worktree`) return write;
  const reason = `Runs an inline script that writes files and mentions ${target}, outside the worktree`;
  const guarded = write.codeden || write.always || write.action !== "outside_worktree";
  if (guarded) return { ...write, reason };
  const script = read(code);
  if (changes(script, target)) return { ...write, reason };
  if (isQuotedText(script, target)) return SAFE;
  return { risky: true, action: "other", reason };
}
