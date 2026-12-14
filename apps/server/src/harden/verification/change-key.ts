import { createHash } from "node:crypto";

/**
 * What a preflight keys its answer by (`docs/codeharden-verification-design.md` §3.1, "Preflight",
 * "The same head is the same change"): every changed entry of the diff from the base to the
 * working tree, read from the runner's `git.diff` patch (made with `-M --full-index`), whose
 * extended headers carry the status, both paths, both modes and the blob ids git already has.
 * Nothing is hashed again from file contents: the ids are git's own object ids.
 */

export interface ChangeEntry {
  status: "added" | "modified" | "deleted" | "renamed" | "copied";
  oldPath: string | null;
  newPath: string | null;
  oldMode: string | null;
  newMode: string | null;
  /** The new content's blob id; `deleted` for a deletion, `unchanged` when the content is the base's. */
  blob: string;
  /**
   * The `diff --git` line as git wrote it. Keyed too: under `diff.noprefix` (or a mnemonic
   * prefix) the `a/`/`b/` that the paths are read without may be part of a path, so `x` and
   * `a/x` could read alike; their headers never do.
   */
  header: string;
}

const ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  "\\": 92,
};

/**
 * One C-quoted path as git writes it (a tab, a newline, a quote, a backslash or a byte outside
 * ASCII makes git quote it): `"a\tb"`, `"\303\251"`. Returns the decoded path and where the
 * quoted part ends, or null when it isn't a well-formed quoted path.
 */
function readQuoted(text: string, from = 0): { path: string; end: number } | null {
  if (text[from] !== '"') return null;
  const bytes: number[] = [];
  for (let i = from + 1; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch === '"') return { path: Buffer.from(bytes).toString("utf8"), end: i + 1 };
    if (ch !== "\\") {
      // A whole code point, never half of a surrogate pair: one half alone would encode as the
      // replacement character, and two different emoji would read as the same path.
      const point = String.fromCodePoint(text.codePointAt(i) as number);
      bytes.push(...Buffer.from(point, "utf8"));
      i += point.length - 1;
      continue;
    }
    const next = text[i + 1] ?? "";
    const octal = text.slice(i + 1, i + 4);
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(Number.parseInt(octal, 8));
      i += 3;
    } else if (next in ESCAPES) {
      bytes.push(ESCAPES[next] as number);
      i += 1;
    } else {
      return null;
    }
  }
  return null;
}

/** A path from a header line: git's quoting decoded when it is quoted, else as written. */
const unquote = (path: string): string => {
  const q = readQuoted(path);
  return q && q.end === path.length ? q.path : path;
};

/**
 * The path of an entry whose two sides are the same (a change in place), from its `diff --git`
 * header: `a/<p> b/<p>`, or `"a/<p>" "b/<p>"` when git quoted it. Null when the two differ or
 * the header can't be read.
 */
function samePath(header: string): string | null {
  if (header.startsWith('"')) {
    const a = readQuoted(header);
    const b = a && header[a.end] === " " ? readQuoted(header, a.end + 1) : null;
    if (!a || !b || b.end !== header.length) return null;
    const left = a.path.replace(/^a\//, "");
    return a.path.startsWith("a/") && b.path === `b/${left}` ? left : null;
  }
  const n = (header.length - 5) / 2;
  if (!Number.isInteger(n) || n < 1) return null;
  const path = header.slice(2, 2 + n);
  return header === `a/${path} b/${path}` ? path : null;
}

const stripSide = (path: string): string | null =>
  path === "/dev/null" ? null : unquote(path).replace(/^[ab]\//, "");

/** One entry per `diff --git` section of a unified patch, read from its headers only. */
export function changeEntries(patch: string): ChangeEntry[] {
  const entries: ChangeEntry[] = [];
  for (const section of patch.split(/^diff --git /m).slice(1)) {
    const lines = section.split("\n");
    const first = lines[0] ?? "";
    // Widened casts: the header handlers below assign them, which narrowing doesn't follow.
    let status = "modified" as ChangeEntry["status"];
    let oldPath = null as string | null;
    let newPath = null as string | null;
    let oldMode = null as string | null;
    let newMode = null as string | null;
    let index = null as string | null;
    const headers: Array<[RegExp, (m: string[]) => void]> = [
      [
        /^new file mode (\d+)/,
        (m) => {
          status = "added";
          newMode = m[1] ?? null;
        },
      ],
      [
        /^deleted file mode (\d+)/,
        (m) => {
          status = "deleted";
          oldMode = m[1] ?? null;
        },
      ],
      [/^old mode (\d+)/, (m) => (oldMode = m[1] ?? null)],
      [/^new mode (\d+)/, (m) => (newMode = m[1] ?? null)],
      [
        /^(rename|copy) from (.+)$/,
        (m) => {
          status = m[1] === "rename" ? "renamed" : "copied";
          oldPath = unquote(m[2] ?? "");
        },
      ],
      [/^(?:rename|copy) to (.+)$/, (m) => (newPath = unquote(m[1] ?? ""))],
      [
        /^index [0-9a-f]+\.\.([0-9a-f]+)(?: (\d+))?$/,
        (m) => {
          index = m[1] ?? null;
          if (m[2]) {
            oldMode = m[2];
            newMode = m[2];
          }
        },
      ],
      [/^--- (.+)$/, (m) => (oldPath ??= stripSide(m[1] ?? ""))],
      [/^\+\+\+ (.+)$/, (m) => (newPath ??= stripSide(m[1] ?? ""))],
    ];
    for (const line of lines.slice(1)) {
      // The headers end where the content starts.
      if (/^(@@|Binary files|GIT binary)/.test(line)) break;
      for (const [pattern, take] of headers) {
        const m = line.match(pattern);
        if (m) {
          take([...m]);
          break;
        }
      }
    }
    // A mode-only change has no `---`/`+++` lines: its path is the header's.
    const inPlace = samePath(first);
    if (status !== "added") oldPath ??= inPlace;
    if (status !== "deleted") newPath ??= inPlace;
    // A header that still gave no path is keyed by itself, so two such changes never match.
    if (oldPath === null && newPath === null) newPath = `?${first}`;
    const blob =
      status === "deleted"
        ? "deleted"
        : index && !/^0+$/.test(index)
          ? index
          : // No `index` line: a pure rename or a mode-only change, the base's own content.
            "unchanged";
    entries.push({ status, oldPath, newPath, oldMode, newMode, blob, header: first });
  }
  return entries.sort(
    (a, b) =>
      (a.newPath ?? "").localeCompare(b.newPath ?? "") ||
      (a.oldPath ?? "").localeCompare(b.oldPath ?? ""),
  );
}

/**
 * sha256 over the sorted entries, the base commit the diff was made from and whether the body has
 * a test-results section: a base that moved on gives a new key even for an unchanged branch.
 */
export function changeKey(i: {
  entries: readonly ChangeEntry[];
  baseSha: string;
  hasTestResults: boolean;
}): string {
  const fields = i.entries.map((e) => [
    e.status,
    e.oldPath,
    e.newPath,
    e.oldMode,
    e.newMode,
    e.blob,
    e.header,
  ]);
  return createHash("sha256")
    .update(JSON.stringify({ base: i.baseSha, tests: i.hasTestResults, entries: fields }))
    .digest("hex");
}
