import type { Frame } from "playwright-core";
import { CommandError } from "../errors";
import type { Doc } from "./documents";

/**
 * Element refs as agents see them (§12.2). Every document numbers its elements from `e1`, so a
 * number alone could name something in each of them. A ref therefore says where it is from: the
 * tab (`t2e3`; plain `e3` is the first tab) and, for an embedded frame or another site in the same
 * place, which one (`f1e3`, `t2f4e3`). A label is never used again for another site.
 */

/** The tab whose own page has plain refs, which keeps snapshots short: most sessions have no other. */
const FIRST_TAB = "t1";
const REF = /^(t\d+)?(f\d+)?(e\d+)$/;
/**
 * A snapshot's line up to where an element's own ref is: its role, its name in quotes and its
 * attributes. The text of a page can hold `[ref=e5]` too, and is not one.
 */
const OWN_REF =
  /^(\s*- '?[a-z]+(?: (?:"(?:[^"\\]|\\.)*"|\/(?:[^/\\]|\\.)*\/))?(?: \[(?!ref=)[^\]\n]*\])*) \[ref=((?:f\d+)?)(e\d+)\]/;

export interface Ref {
  tabId: string;
  /** The document it is from: its tab and, but for the tab's first site, a number. */
  label: string;
  /** The element's number in that document. */
  element: string;
}

/** The label of the `n`th place in a tab: 0 is the tab's own page, on the first site it showed. */
const labelOf = (tabId: string, n: number) =>
  `${tabId === FIRST_TAB ? "" : tabId}${n === 0 ? "" : `f${n}`}`;

/** The label each site has in one place. */
type Sites = Map<string, string>;

/** Gives each document its label: the same for one site in one place, never one used before. */
export class Labels {
  /** Per tab: how many were given, and which place and site has which. */
  private readonly tabs = new Map<string, { given: number; of: Map<Frame | "page", Sites> }>();
  private readonly opaque = new WeakMap<Doc, string>();

  of(tabId: string, doc: Doc): string {
    const known = this.opaque.get(doc);
    if (known !== undefined) return known;
    const tab = this.tabs.get(tabId) ?? { given: 0, of: new Map() };
    this.tabs.set(tabId, tab);
    const place = doc.embedded ? doc.frame : "page";
    for (const frame of tab.of.keys()) {
      if (frame !== "page" && frame.isDetached()) tab.of.delete(frame);
    }
    const sites: Sites = tab.of.get(place) ?? new Map();
    tab.of.set(place, sites);
    let label = doc.origin === null ? undefined : sites.get(doc.origin);
    if (label === undefined) {
      label = labelOf(tabId, tab.given++);
      if (doc.origin === null) this.opaque.set(doc, label);
      else sites.set(doc.origin, label);
    }
    return label;
  }
}

export function parseRef(ref: string): Ref {
  const [, tabId = FIRST_TAB, place = "", element] = REF.exec(ref) ?? [];
  if (!element) throw new CommandError("invalid_ref", `Not an element ref: ${ref}`);
  return { tabId, label: `${tabId === FIRST_TAB ? "" : tabId}${place}`, element };
}

/** A ref as the snapshot of its tab shows it (`t1e3` is the plain `e3`). */
export function shownRef(ref: string): string {
  const { label, element } = parseRef(ref);
  return `${label}${element}`;
}

/** Playwright's frame prefixes in a snapshot, each with a ref that carries it. */
export function framePrefixes(snapshot: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of snapshot.split("\n")) {
    const [, , prefix = "", element] = OWN_REF.exec(line) ?? [];
    if (element && !found.has(prefix)) found.set(prefix, `${prefix}${element}`);
  }
  return found;
}

/**
 * The snapshot with each frame prefix replaced by its document's label. A frame without one can't
 * be acted on, so its refs are left out, and what a page wrote to look like a ref is no longer one.
 */
export function relabel(snapshot: string, labels: ReadonlyMap<string, string>): string {
  return snapshot
    .split("\n")
    .map((line) => {
      const [own, before = "", prefix = "", element] = OWN_REF.exec(line) ?? [];
      if (!own || !element) return plain(line);
      const label = labels.get(prefix);
      const ref = label === undefined ? "[no ref: still loading]" : `[ref=${label}${element}]`;
      return `${plain(before)} ${ref}${plain(line.slice(own.length))}`;
    })
    .join("\n");
}

const plain = (text: string) => text.replaceAll("[ref=", "[ref:");

/** The refs in a text an agent gets (`relabel`ed, so all are real), by label. */
export function refsIn(text: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const [, ref = ""] of text.matchAll(/\[ref=((?:t\d+)?(?:f\d+)?e\d+)\]/g)) {
    const { label, element } = parseRef(ref);
    const refs = found.get(label) ?? new Set();
    found.set(label, refs.add(element));
  }
  return found;
}
