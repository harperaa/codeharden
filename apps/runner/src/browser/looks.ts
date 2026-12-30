import { UNKNOWN_BROWSER_AGENT } from "@codeden/contracts";
import type { Page } from "playwright-core";
import { CommandError } from "../errors";
import { Departures } from "./departures";
import { type Doc, Documents, PageBusy, sameSite } from "./documents";
import { framePrefixes, Labels, parseRef, refsIn, relabel } from "./refs";
import { type Aim, changed, DOING, siteOf } from "./refusals";

/**
 * The rule for everything an agent sends to the browser (§12.2): **it may only type, click, press
 * or run a script in the document it last looked at.** Pages close themselves, redirect, reuse
 * each other's windows and move the focus into frames of other sites, all between two of an
 * agent's calls, and what the agent sends next was meant for the page it knows.
 *
 * What an agent looked at is its own (helpers share their session's browser), and belongs to this
 * opened browser, a tab and the documents that tab showed, embedded ones too. A result that shows
 * the page renews it: a snapshot, a search of it, a screenshot, and opening an address that led to
 * the site it names. An address in a result doesn't: the agent has not seen what is there.
 *
 * What a new document of the **same site** (scheme, host and port) does:
 * - A **ref** dies with its document, also on a reload. It names one element, and the next
 *   document's numbers mean others.
 * - **Keys, points and scripts** may follow. They name no element, a form's next page or a reload
 *   is what the agent asked for, and the site could have passed what it gets on by itself, so
 *   nothing reaches anybody new.
 *
 * An **embedded** document is only ever itself, in the very page it was seen in: any page can embed
 * any site, and swap what it embeds. Focus that moved to another document isn't the agent's doing.
 *
 * This is what agents know; `acting.ts` holds what they do to it.
 */

/** Who sends a command. Without `agent` it is a session's only one (or an older server's). */
export interface By {
  agent?: string;
  /** Commands of one call: what it reads is only seen when the whole call has answered. */
  batch?: string;
}

/** What an agent was shown of a tab. */
interface Look {
  main: Doc;
  docs: Doc[];
  /** The document its keys go to: the one with the focus when it last looked or acted. */
  keys: Doc;
}

interface Refs {
  tabId: string;
  doc: Doc;
  /** Playwright's own prefix of the document's refs. */
  prefix: string;
  shown: Set<string>;
}

interface View {
  /** Where it last looked or acted: its keys go there unless it names a tab. */
  tabId?: string;
  looks: Map<string, Look>;
  refs: Map<string, Refs>;
  /** What to note once the call it belongs to has answered. */
  later?: { batch: string; notes: (() => void)[] };
}

/** What `Looks` needs of the browser session it guards. */
export interface LooksHost {
  page(tabId?: string): Page;
  tabId(tabId?: string): string;
  listTabs(): { tabId: string; active: boolean }[];
  /** The browser was closed and opened again: ids and refs from before mean nothing here. */
  readonly reopened: boolean;
}

const TABS_KEPT = 50;
/** An element that was in a snapshot a moment ago says at once which document it is in. */
const PLACE_MS = 500;
/** The document with the focus, when the snapshot an agent got marks one of its elements. */
function isMarked(shown: string, { doc, label }: { doc: Doc; label: string }): Doc | undefined {
  const marked = shown.split("\n").filter((line) => line.includes(" [active]"));
  return marked.some((line) => refsIn(line).has(label)) ? doc : undefined;
}

export class Looks {
  private readonly views = new Map<string, View>();
  private readonly labels = new Labels();
  readonly departures = new Departures();
  readonly documents = new Documents();

  constructor(private readonly host: LooksHost) {}

  /** Follow a tab's navigations from its first moment. */
  watch(page: Page): void {
    this.departures.watch(page);
  }

  // ---------------------------------------------------------------- looking

  /**
   * Show an agent `tabId`'s accessibility snapshot: `take` it, with refs that say which document
   * they are from. `tell` then notes the refs in the text the agent really gets.
   */
  async read(
    by: By,
    tabId: string,
    take: (page: Page) => Promise<string>,
  ): Promise<{ text: string; tell: (shown: string) => void }> {
    const page = this.host.page(tabId);
    for (let attempt = 0; ; attempt++) {
      const docs = await this.documents.all(page, true);
      const main = docs[0] as Doc;
      const raw = await take(page);
      const places = await this.places(page, raw, docs);
      if (!(await this.documents.isCurrent(main)) || (places.unknown && attempt < 2)) {
        // A page that went away while it was read is read again: refs must fit what they are from.
        // A frame that keeps changing is shown without refs in the end.
        if (attempt < 4) continue;
        throw new PageBusy();
      }
      // First, so the page itself gets the plain label.
      this.labels.of(tabId, main);
      const labels = new Map([...places.docs].map(([p, doc]) => [p, this.labels.of(tabId, doc)]));
      // Only what the snapshot shows: a page can keep a hidden frame for later.
      const seen = [
        main,
        ...docs.filter((d) => d.embedded && [...places.docs.values()].includes(d)),
      ];
      const focused = await this.documents.withKeyboard(page);
      const active = focused && { doc: focused, label: this.labels.of(tabId, focused) };
      return {
        text: relabel(raw, labels),
        tell: (shown) => {
          const refs = refsIn(shown);
          this.note(by, (view) => {
            // The snapshot marks what has the focus: only an agent that was shown it knows.
            this.remember(view, tabId, main, seen, active && isMarked(shown, active));
            for (const [prefix, doc] of places.docs) {
              const label = labels.get(prefix) as string;
              const was = view.refs.get(label);
              const known = was?.doc === doc ? was.shown : new Set<string>();
              for (const element of refs.get(label) ?? []) known.add(element);
              view.refs.set(label, { tabId, doc, prefix, shown: known });
            }
          });
        },
      };
    }
  }

  /** Show an agent a picture of a tab. */
  async picture<T>(by: By, tabId: string, take: () => Promise<T>): Promise<T> {
    const page = this.host.page(tabId);
    const docs = await this.documents.all(page, true);
    const plain = await Promise.all(docs.map((doc) => this.documents.isPlain(doc, docs)));
    const taken = await take();
    // Of a page that left meanwhile the picture may show either: it proves nothing.
    const main = docs[0] as Doc;
    if (await this.documents.isCurrent(main)) {
      const seen = docs.filter((_, i) => plain[i]);
      this.note(by, (view) => this.remember(view, tabId, main, seen));
    }
    return taken;
  }

  /**
   * An agent opened `url` in a tab. It knows the page when that is the site it asked for; one that
   * redirected it elsewhere has to be looked at first.
   */
  async opened(by: By, tabId: string, url: string): Promise<void> {
    const view = this.view(by);
    view.tabId = tabId;
    view.looks.delete(tabId);
    const page = this.host.page(tabId);
    const main = await this.documents.current(page.mainFrame()).catch(() => null);
    if (!main) return;
    const asked = URL.canParse(url) ? new URL(url) : null;
    const there = main.origin === null ? main.url === asked?.href : main.origin === asked?.origin;
    if (there) this.remember(view, tabId, main, [main]);
  }

  /** An agent went to a tab without looking at it (switched to it, went back in it). */
  went(by: By, tabId: string): void {
    this.view(by).tabId = tabId;
  }

  /** An agent closed a tab itself. Another one than its own leaves it where it is. */
  closed(by: By, tabId: string): void {
    const view = this.view(by);
    view.looks.delete(tabId);
    if (view.tabId === tabId) view.tabId = undefined;
  }

  /** The tab an agent's keys go to now, if it has one: it can be closed already. */
  tabOf(by: By): string | undefined {
    return this.view(by).tabId;
  }

  /**
   * An agent's action on a tab is over. A tab that closed is one it hears about in the result, so
   * its keys then go to the tab in front again.
   */
  acted(by: By, tabId: string, closed: boolean): void {
    const view = this.view(by);
    if (!closed) {
      view.tabId = tabId;
      return;
    }
    view.looks.delete(tabId);
    this.note(by, (v) => {
      if (v.tabId === tabId) v.tabId = undefined;
    });
  }

  // ---------------------------------------------------------------- acting

  /** The tab for input that names no element: the one given, else where the agent is. */
  tabForInput(by: By, tabId: string | undefined): string {
    const view = this.view(by);
    if (by.agent === UNKNOWN_BROWSER_AGENT) {
      throw new CommandError(
        "agent_unclear",
        "Several agents share this browser and this call doesn't say which one sent it, so it could reach a page another one opened. Nothing was sent. Act on an element by its ref from your own browser_snapshot instead (browser_type with submit: true presses Enter).",
      );
    }
    const id = tabId ?? view.tabId;
    const tabs = this.host.listTabs();
    if (id === undefined) return this.host.tabId();
    if (tabs.some((t) => t.tabId === id)) return id;
    const front = tabs.find((t) => t.active)?.tabId;
    throw new CommandError(
      "tab_closed",
      `Tab ${id}${tabId ? "" : ", where you last worked,"} has closed, so nothing was sent. ${front ? `Tab ${front} is in front now: read it with browser_snapshot first.` : "Open a page with browser_navigate."}`,
    );
  }

  /** The tab a ref is in. A `tabId` given with it must be that tab. */
  tabForRef(ref: string, tabId?: string): string {
    const own = parseRef(ref).tabId;
    if (tabId !== undefined && tabId !== own) {
      throw new CommandError(
        "wrong_tab",
        `${ref} is in tab ${own}, not in ${tabId}, so nothing was done. Take a browser_snapshot of ${tabId} and use a ref from it.`,
      );
    }
    if (!this.host.listTabs().some((t) => t.tabId === own)) {
      throw new CommandError(
        "stale_ref",
        `${ref} is in tab ${own}, which has closed. Take a new browser_snapshot and use a ref from it.`,
      );
    }
    return own;
  }

  /** An agent worked in `doc`: its next keys are for that, wherever the page moves the focus. */
  workedIn(by: By, tabId: string, doc: Doc): void {
    const look = this.view(by).looks.get(tabId);
    if (look) look.keys = doc;
  }

  /** The document a ref is from, which must still be there, and Playwright's name for the element. */
  async docOf(by: By, ref: string): Promise<{ doc: Doc; raw: string }> {
    const { tabId, label, element } = parseRef(ref);
    const known = this.view(by).refs.get(label);
    if (!known?.shown.has(element)) {
      throw new CommandError(
        "stale_ref",
        `${ref} isn't among the elements you were shown of tab ${tabId} as it is now${this.host.reopened ? " (the browser was closed and opened again)" : ""}, so nothing was done. Take a new browser_snapshot and use a ref from it.`,
      );
    }
    if (!(await this.documents.isCurrent(known.doc))) {
      throw await this.changed({ at: "element", ref, doc: known.doc }, tabId, known.doc);
    }
    return { doc: known.doc, raw: `${known.prefix}${element}` };
  }

  /** What an agent knows of a tab as it is now: its page, and the documents embedded in it. */
  async known(by: By, tabId: string, aim: Aim) {
    const page = this.host.page(tabId);
    await this.departures.arrived(page, page.mainFrame());
    const look = this.view(by).looks.get(tabId);
    const main = await this.documents.current(page.mainFrame());
    if (!look) {
      const why = this.host.reopened
        ? "you haven't seen it since the browser was opened again"
        : "you haven't seen it yet";
      const [done, next] = DOING[aim.at];
      throw new CommandError(
        "not_seen",
        `Tab ${tabId} shows ${siteOf(main.url)}, and ${why}, so nothing was ${done}. Read it with browser_snapshot (tabId "${tabId}") first, then ${next}.`,
      );
    }
    if (!sameSite(look.main, main)) throw await this.changed(aim, tabId, look.main);
    // What a page embedded was seen in that page only.
    const embedded = main === look.main ? look.docs.filter((doc) => doc.embedded) : [];
    return { look, main, docs: [main, ...embedded] };
  }

  /** Why what an agent knew can't be acted on any more. */
  changed(aim: Aim, tabId: string, was: Doc, how?: "cut off" | "overtaken") {
    return changed(this.documents, aim, tabId, was, how);
  }

  // ---------------------------------------------------------------- notes

  private view({ agent = "", batch }: By): View {
    let view = this.views.get(agent);
    if (!view) {
      view = { looks: new Map(), refs: new Map() };
      this.views.set(agent, view);
    }
    if (view.later && view.later.batch !== batch) {
      // The call that read this has answered, so by now the agent has seen it.
      const { notes } = view.later;
      view.later = undefined;
      for (const note of notes) note();
    }
    return view;
  }

  /** Note what an agent saw: at once, or for a batch when its whole answer is there. */
  private note(by: By, change: (view: View) => void): void {
    const view = this.view(by);
    if (by.batch === undefined) {
      change(view);
      return;
    }
    view.later ??= { batch: by.batch, notes: [] };
    view.later.notes.push(() => change(view));
  }

  /** `active`: what the agent was shown to have the focus. */
  private remember(view: View, tabId: string, main: Doc, docs: Doc[], active?: Doc | null): void {
    // Without being shown, it goes on where it worked, when that is still in this very page.
    const before = view.looks.get(tabId)?.keys;
    const keys = active ?? (before && docs.includes(before) ? before : main);
    view.tabId = tabId;
    view.looks.delete(tabId);
    view.looks.set(tabId, { main, docs, keys });
    // Refs of documents that are gone say nothing any more, but for the message about them.
    for (const [label, refs] of view.refs) {
      if (refs.tabId === tabId && !docs.includes(refs.doc) && refs.doc.frame.isDetached()) {
        view.refs.delete(label);
      }
    }
    for (const id of view.looks.keys()) {
      if (view.looks.size <= TABS_KEPT) break;
      view.looks.delete(id);
    }
  }

  /**
   * Which document each of Playwright's frame prefixes in a snapshot stands for: one that was
   * there before the snapshot, so it is the one it shows. `unknown`: one went away, or didn't
   * answer, while it was read.
   */
  private async places(page: Page, raw: string, docs: Doc[]) {
    const prefixes = [...framePrefixes(raw)];
    const found = await Promise.all(
      prefixes.map(([, ref]) => this.documents.ofElement(page.getByRef(ref), docs, PLACE_MS)),
    );
    const places = new Map<string, Doc>();
    for (const [i, doc] of found.entries())
      if (doc) places.set((prefixes[i] as [string, string])[0], doc);
    return { docs: places, unknown: places.size < prefixes.length };
  }
}
