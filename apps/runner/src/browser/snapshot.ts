import type { BrowserDialog } from "@codeden/contracts";
import { CommandError } from "../errors";
import {
  type AriaNode,
  type AriaQuery,
  findRef,
  limitDepth,
  parseSnapshot,
  printWithin,
  search,
} from "./aria-tree";
import { failureReason } from "./failure";
import type { By } from "./looks";
import { shownRef } from "./refs";
import type { BrowserSession } from "./session";

/**
 * Most characters of a snapshot an agent gets at once: about 10,000 tokens, and below the size
 * at which agents' tools put a result in a file instead of showing it.
 */
export const MAX_SNAPSHOT_CHARS = 40_000;
/** Matches `find` shows unless asked for more. */
const DEFAULT_MATCHES = 20;

interface PageText {
  tabId: string;
  url: string;
  title: string;
  /** The page is paused under this dialog, so there is nothing to read. */
  dialog?: BrowserDialog;
}

/** The whole accessibility tree of a tab, or the dialog that pauses its page. */
async function read(
  session: BrowserSession,
  by: By,
  tabId: string | undefined,
): Promise<PageText & { chars: number; roots: AriaNode[]; tell: (shown: string) => void }> {
  const id = session.tabId(tabId);
  const page = session.page(id);
  const dialog = session.dialogs.get(id);
  if (dialog) {
    return {
      tabId: id,
      url: page.url(),
      title: session.tab(id).title,
      chars: 0,
      roots: [],
      tell: () => undefined,
      dialog,
    };
  }
  const { text, tell } = await session.looks
    .read(by, id, (p) => p.ariaSnapshot({ mode: "ai", timeout: session.timeoutMs }))
    .catch((error: unknown) => {
      if (error instanceof CommandError) throw error;
      throw new CommandError("action_failed", `Could not read the page: ${failureReason(error)}.`);
    });
  return {
    tabId: id,
    url: page.url(),
    title: await session.readTitle(id),
    chars: text.length,
    roots: parseSnapshot(text),
    tell,
  };
}

export interface SnapshotResult extends PageText {
  snapshot: string;
  /** Parts are folded because the page didn't fit `MAX_SNAPSHOT_CHARS`. */
  truncated: boolean;
  /** Characters of the page's whole snapshot. */
  chars: number;
}

/**
 * Accessibility snapshot of a tab in YAML, with `[ref=eN]` element refs (`[ref=t2eN]` outside the
 * first tab, see `refs.ts`) that stay stable for unchanged elements across snapshots: the whole
 * page, the element behind `ref`, or its first `depth` levels. A page too big for one result has
 * its big parts folded (`printWithin`). Refs resolve against the latest snapshot, which always
 * covers the whole page, so refs outside a part an agent asked for keep working.
 */
export async function snapshot(
  session: BrowserSession,
  by: By,
  opts: { tabId?: string; ref?: string; depth?: number } = {},
): Promise<SnapshotResult> {
  const { ref } = opts;
  if (ref !== undefined) {
    session.looks.tabForRef(ref, opts.tabId);
    await session.looks.docOf(by, ref);
  }
  const tabId = ref === undefined ? opts.tabId : session.looks.tabForRef(ref);
  const { roots, tell, ...page } = await read(session, by, tabId);
  if (page.dialog) return { ...page, snapshot: "", truncated: false };
  let nodes = roots;
  if (ref !== undefined) {
    const node = findRef(roots, shownRef(ref));
    if (!node) {
      throw new CommandError(
        "stale_ref",
        `${ref} is not on the page now. Take a browser_snapshot without a ref, or search with browser_find.`,
      );
    }
    nodes = [node];
  }
  if (opts.depth !== undefined) nodes = limitDepth(nodes, opts.depth);
  const size = nodes.reduce((sum, n) => sum + n.size, 0);
  const shown = printWithin(nodes, MAX_SNAPSHOT_CHARS);
  tell(shown);
  return {
    ...page,
    snapshot: shown,
    truncated: size > MAX_SNAPSHOT_CHARS,
  };
}

export interface FindResult extends PageText {
  /** The matches with the elements that contain them, in the snapshot's format. */
  snapshot: string;
  /** How many elements match, and how many of them are shown. */
  matches: number;
  shown: number;
}

/** Search the whole page's snapshot, folded parts included, for elements by text and role. */
export async function find(
  session: BrowserSession,
  by: By,
  query: AriaQuery & { tabId?: string; maxResults?: number },
): Promise<FindResult> {
  const { roots, chars: _chars, tell, ...page } = await read(session, by, query.tabId);
  if (page.dialog) return { ...page, snapshot: "", matches: 0, shown: 0 };
  const { text, matches, shown } = search(roots, query, query.maxResults ?? DEFAULT_MATCHES);
  const found = printWithin(parseSnapshot(text), MAX_SNAPSHOT_CHARS);
  tell(found);
  return { ...page, snapshot: found, matches, shown };
}
