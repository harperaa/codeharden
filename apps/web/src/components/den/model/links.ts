import { parseLocalWorkUrl } from "@codeden/contracts";
import type { DenLink, DenWork } from "./engine";

/** Where a link leads: a page of CodeDen, or an address outside it. */
export type LinkTarget = { kind: "app"; path: string } | { kind: "web"; url: string };

/** What a link in a reply may open; null for anything else, which then is only its words. */
export function linkTarget(href: string): LinkTarget | null {
  if (/^\/(?![/\\])/.test(href)) return { kind: "app", path: href };
  const work = parseLocalWorkUrl(href);
  if (work) {
    const project = encodeURIComponent(work.projectId);
    return { kind: "app", path: `/projects/${project}?tab=github&work=${work.number}` };
  }
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    const url = new URL(href);
    return url.origin === window.location.origin
      ? { kind: "app", path: `${url.pathname}${url.search}${url.hash}` }
      : { kind: "web", url: url.href };
  } catch {
    return null;
  }
}

/** An address in the middle of a text, without the mark that ends the sentence. */
export const BARE_ADDRESS = /(?:https?|codeden):\/\/[^\s<>()]*[^\s<>().,;:!?'"*_`]/;

const REPOSITORY = /^https:\/\/github\.com\/[^/]+\/[^/]+\//i;

/**
 * Whether an address is in a repository of the factories on screen, by their own issues and pull
 * requests. A reply can call a link anything, so every other address is shown before it opens.
 */
export function isOwnRepository(url: string, works: readonly DenWork[]): boolean {
  const repository = REPOSITORY.exec(url)?.[0].toLowerCase();
  return (
    repository !== undefined &&
    works.some(({ raw }) =>
      [raw.issue?.url, raw.pr?.url].some((own) => own?.toLowerCase().startsWith(repository)),
    )
  );
}

/** A link as an element. `open` decides how it opens (`WorldHost.openLink`), also for a middle click. */
export function linkElement(text: string, href: string, open: (href: string) => void) {
  const link = document.createElement("a");
  link.href = href;
  link.rel = "noopener noreferrer";
  link.textContent = text;
  const onPress = (event: MouseEvent) => {
    if (event.button > 1) return;
    event.preventDefault();
    open(href);
  };
  link.addEventListener("click", onPress);
  link.addEventListener("auxclick", onPress);
  return link;
}

/**
 * The stretch of a message's text from `start` to `end` as nodes, with its links as links. Where a
 * world sets words one by one, a link of several words is still one stop for the keyboard and is
 * read out once: its first word carries the whole of it.
 */
export function linkedNodes(
  { text, links = [] }: { text: string; links?: readonly DenLink[] },
  open: (href: string) => void,
  start = 0,
  end = text.length,
): (Text | HTMLAnchorElement)[] {
  const nodes: (Text | HTMLAnchorElement)[] = [];
  let at = start;
  const plain = (to: number) => {
    if (to > at) nodes.push(document.createTextNode(text.slice(at, to)));
  };
  for (const link of links) {
    const from = Math.max(link.start, start);
    const to = Math.min(link.end, end);
    if (from >= to) continue;
    plain(from);
    const element = linkElement(text.slice(from, to), link.href, open);
    if (from > link.start) {
      element.tabIndex = -1;
      element.setAttribute("aria-hidden", "true");
    } else if (to < link.end) {
      element.setAttribute("aria-label", text.slice(link.start, link.end));
    }
    nodes.push(element);
    at = to;
  }
  plain(end);
  return nodes;
}
