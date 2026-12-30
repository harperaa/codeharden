/**
 * Reading a page's accessibility snapshot in parts (§12.2). The runner always takes the whole
 * snapshot, so every ref on the page stays valid, and cuts the text here: one element's part, a
 * number of levels, what fits a size, or what matches a search. Folded parts say how much they
 * hold, and their refs are how an agent asks for the rest.
 */

/** One line of a snapshot (`- button "Save" [ref=e12]`) and what is nested under it. */
export interface AriaNode {
  /** The line without its indentation. */
  line: string;
  children: AriaNode[];
  /** Characters of the node with everything under it, at no indentation. */
  size: number;
  /** Every line of the node, itself included. */
  rows: number;
  /** The same without properties (`- /url: ...`): what a fold note counts. */
  lines: number;
  /** Lines left out under it already. */
  folded: number;
}

/** Longest single line; a page can put a whole document in one text node. */
const MAX_LINE = 2_000;
const INDENT = 2;
/** Room for ` # 12,345 lines folded` after a node, or on a line of its own. */
const NOTE_CHARS = 28;
/**
 * When siblings that don't fit would get less than this each, they are a long list: the first
 * items whole tell more than a scrap of every one.
 */
const MIN_SHARE = 300;

const isProperty = (line: string) => line.startsWith("- /");
const count = (n: number) => n.toLocaleString("en-US");
const lines = (n: number) => `${count(n)} line${n === 1 ? "" : "s"}`;

/** A line cut to `MAX_LINE`, keeping its ref (`[ref=e12]`), which comes after the name. */
function clipLine(line: string): string {
  if (line.length <= MAX_LINE) return line;
  const ref = /" (?=\[)/.exec(line)?.index ?? -1;
  if (ref < MAX_LINE) return `${line.slice(0, MAX_LINE)}…`;
  return `${line.slice(0, MAX_LINE / 2)}…${line.slice(ref, ref + MAX_LINE / 2)}`;
}

function node(line: string): AriaNode {
  return { line, children: [], size: 0, rows: 0, lines: 0, folded: 0 };
}

/** Sizes and line counts of a node, from what is under it now. */
function measure(n: AriaNode): AriaNode {
  n.size = n.line.length + 1;
  n.rows = 1;
  n.lines = isProperty(n.line) ? 0 : 1;
  for (const child of n.children) {
    n.size += sizeAt(child, 1);
    n.rows += child.rows;
    n.lines += child.lines;
  }
  return n;
}

/** Characters of a node printed `level` levels in. */
const sizeAt = (n: AriaNode, level: number) => n.size + level * INDENT * n.rows;

function measureAll(n: AriaNode): AriaNode {
  n.children.forEach(measureAll);
  return measure(n);
}

/** Parse a snapshot (two spaces per level) into its top nodes. */
export function parseSnapshot(text: string): AriaNode[] {
  const roots: AriaNode[] = [];
  const path: { depth: number; node: AriaNode }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimStart();
    if (line === "") continue;
    const depth = (raw.length - line.length) / INDENT;
    while (path.length > 0 && (path.at(-1)?.depth ?? 0) >= depth) path.pop();
    const added = node(clipLine(line));
    (path.at(-1)?.node.children ?? roots).push(added);
    path.push({ depth, node: added });
  }
  return roots.map(measureAll);
}

/** The node with `ref`, or undefined when the page has none. */
export function findRef(roots: readonly AriaNode[], ref: string): AriaNode | undefined {
  for (const n of roots) {
    if (n.line.includes(`[ref=${ref}]`)) return n;
    const inside = findRef(n.children, ref);
    if (inside) return inside;
  }
  return undefined;
}

/** Copies of `roots` with only the first `depth` levels; deeper ones are counted as folded. */
export function limitDepth(roots: readonly AriaNode[], depth: number): AriaNode[] {
  return roots.map((n) => {
    const children =
      depth > 1 ? limitDepth(n.children, depth - 1) : n.children.filter(isLeafProperty);
    const folded = depth > 1 ? n.folded : n.folded + n.lines - (isProperty(n.line) ? 0 : 1);
    return measure({ ...n, children, folded });
  });
}

const isLeafProperty = (n: AriaNode) => isProperty(n.line);

/** A node's own line, with what is folded under it. */
function ownLine(n: AriaNode, folded: number): string {
  if (folded > 0) return `${n.line} # ${lines(folded)} folded`;
  return n.children.length > 0 ? n.line : n.line.replace(/:$/, "");
}

/**
 * The snapshot in at most about `maxChars`. When it doesn't fit, small parts stay whole and the
 * big ones are folded: siblings share the room evenly, those that need less first, and a long
 * list shows its first items whole.
 */
export function printWithin(roots: readonly AriaNode[], maxChars: number): string {
  const out: string[] = [];
  printAll(roots, share(roots, 0, maxChars), 0, out);
  return out.join("\n");
}

/** Print the nodes that got a share of the room, and how many lines the others hold. */
function printAll(
  nodes: readonly AriaNode[],
  shares: readonly (number | undefined)[],
  level: number,
  out: string[],
): void {
  const pad = " ".repeat(level * INDENT);
  let left = 0;
  nodes.forEach((n, i) => {
    const room = shares[i];
    if (room === undefined) {
      left += n.lines;
      return;
    }
    const whole = room >= sizeAt(n, level);
    const inside = share(
      n.children,
      level + 1,
      whole ? Number.POSITIVE_INFINITY : room - lineSize(n, level),
    );
    if (whole || inside.some((s) => s !== undefined)) {
      out.push(pad + ownLine(n, n.folded));
      printAll(n.children, inside, level + 1, out);
    } else {
      const under = n.lines - (isProperty(n.line) ? 0 : 1);
      out.push(pad + ownLine(n, n.folded + under));
    }
  });
  if (left > 0) out.push(`${pad}# ${lines(left)} more folded`);
}

/** Characters a node's own line takes, with room for a note. */
const lineSize = (n: AriaNode, level: number) => n.line.length + 1 + level * INDENT + NOTE_CHARS;

/** How many characters each of `nodes` may use; undefined for one there is no room for. */
function share(nodes: readonly AriaNode[], level: number, budget: number): (number | undefined)[] {
  const full = nodes.map((n) => sizeAt(n, level));
  const bySize = full.map((size, i) => ({ size, i })).sort((a, b) => a.size - b.size);
  const shares: (number | undefined)[] = nodes.map(() => undefined);
  let left = budget;
  for (const [k, { size, i }] of bySize.entries()) {
    const even = left / (bySize.length - k);
    if (size > even && even < MIN_SHARE) return inOrder(nodes, level, full, budget);
    const mine = Math.min(size, even);
    shares[i] = mine;
    left -= mine;
  }
  return shares;
}

/** A long list: its first nodes whole while there is room, and a part of the next one. */
function inOrder(
  nodes: readonly AriaNode[],
  level: number,
  full: readonly number[],
  budget: number,
): (number | undefined)[] {
  let left = budget - NOTE_CHARS;
  return nodes.map((n, i) => {
    const mine = Math.min(full[i] ?? 0, left);
    if (mine < Math.min(full[i] ?? 0, lineSize(n, level))) {
      left = 0;
      return undefined;
    }
    left -= mine;
    return mine;
  });
}

export interface AriaQuery {
  /** Text in the node's line (name, value, URL), ignoring case. */
  text?: string;
  /** The node's role, exactly (`button`, `link`, `textbox`). */
  role?: string;
}

/** `button` of `- button "Save" [ref=e12]`. */
const roleOf = (line: string) => /^- ([a-z]+)/.exec(line)?.[1];
/** Says where a match is: anything but an unnamed wrapper. */
const isLandmark = (line: string) => !/^- generic(?! ")/.test(line);

/**
 * The nodes that match `query`, each under the named elements that contain it: at most `max`,
 * with how many match in all.
 */
export function search(
  roots: readonly AriaNode[],
  query: AriaQuery,
  max: number,
): { text: string; matches: number; shown: number } {
  const needle = query.text?.toLowerCase();
  const hasText = (n: AriaNode) => needle === undefined || n.line.toLowerCase().includes(needle);
  const isMatch = (n: AriaNode) =>
    !isProperty(n.line) &&
    (query.role === undefined || roleOf(n.line) === query.role) &&
    // A link's address and a control's text are lines of their own right under it.
    (hasText(n) || n.children.some((c) => isDetail(c) && hasText(c)));
  let matches = 0;
  let shown = 0;
  const visit = (nodes: readonly AriaNode[], level: number): string[] =>
    nodes.flatMap((n) => {
      const matched = isMatch(n);
      if (matched) matches++;
      const show = matched && shown < max;
      if (show) shown++;
      const pad = " ".repeat(level * INDENT);
      const nested = show || isLandmark(n.line) ? level + 1 : level;
      const details = show ? n.children.filter(isDetail) : [];
      const inside = visit(
        n.children.filter((c) => !(show && isDetail(c))),
        nested,
      );
      if (!show && inside.length === 0) return [];
      if (!show && !isLandmark(n.line)) return inside;
      return [
        pad + (n.children.length > 0 ? n.line : n.line.replace(/:$/, "")),
        ...details.map((d) => " ".repeat(nested * INDENT) + d.line),
        ...inside,
      ];
    });
  const text = visit(roots, 0).join("\n");
  return { text, matches, shown };
}

/** A line that belongs to its parent: a property or plain text. */
const isDetail = (n: AriaNode) => isProperty(n.line) || n.line.startsWith("- text:");
