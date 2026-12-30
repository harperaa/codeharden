import { Fragment, useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { Markdown } from "@/components/thread/markdown";
import { answersKey } from "../../model/answer-guard";
import { DOCUMENT, takeDocuments, wholeText } from "../../model/documents";
import type { DenEngine, DenMessage, DenNeed, DenOption } from "../../model/engine";
import { linkedNodes } from "../../model/links";
import { AnswerSet } from "../../talk/answer-set";
import { withoutHtml } from "../../talk/as-text";
import { DocumentCard } from "../../talk/document-card";
import { OnError } from "../../talk/on-error";
import type { Page } from "./pages";
import { drawChoice } from "./reading-area";

/**
 * What is read rather than said: long replies with their paragraphs, lists and code, and what was
 * said earlier. It uses the app's own markdown and its link rules, so an address is always shown
 * before it opens. The rest of this world draws its own type; only this part is React.
 */
export interface Reader {
  /** A long reply below its first sentence; null when there is none. */
  showBody(body: Page["body"]): void;
  showLog(isOpen: boolean): void;
  /** The start of the conversation is on screen: more of it is fetched and put before it. */
  showEarlier(): void;
  destroy(): void;
}
interface Shown {
  body: NonNullable<Page["body"]> | null;
  isLogOpen: boolean;
  messages: DenMessage[];
  /** Whom they are with. */
  partner: string;
  /** How many of them the open conversation shows, counted from the last. */
  count: number;
  /** Changes with every message, whose fields change in place. */
  turn: number;
}

type Choose = (need: DenNeed, option: DenOption) => Promise<void>;
type OpenLink = (href: string) => void;

/** Read out as they arrive; the whole conversation is there once it is opened. */
const SPOKEN = 12;
const PAGE = 80;
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export function createReader({
  into,
  body,
  log,
  engine,
  choose,
  openLink,
}: {
  into: HTMLElement;
  body: HTMLElement;
  log: HTMLElement;
  engine: DenEngine;
  choose: Choose;
  openLink: OpenLink;
}): Reader {
  let shown: Shown = {
    body: null,
    isLogOpen: false,
    messages: engine.state.messages,
    partner: engine.state.partner,
    count: PAGE,
    turn: 0,
  };
  const listeners = new Set<() => void>();
  const update = (change: Partial<Shown>) => {
    shown = { ...shown, ...change };
    for (const listen of listeners) listen();
  };
  const store = {
    get: () => shown,
    subscribe: (listen: () => void) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
  };
  const refresh = () => {
    const { messages, partner } = engine.state;
    update({ messages, partner, turn: shown.turn + 1 });
  };
  const offs = [
    engine.on("message", refresh),
    engine.on("said", refresh),
    engine.on("answered", refresh),
    engine.on("reset", refresh),
    engine.on("earlier", ({ messages }) => {
      // What is being read stays where it is while more comes in above it.
      const below = log.scrollHeight - log.scrollTop;
      update({ messages: engine.state.messages, count: shown.count + messages.length });
      requestAnimationFrame(() => {
        log.scrollTop = log.scrollHeight - below;
      });
    }),
  ];
  const host = document.createElement("div");
  into.append(host);
  const root = createRoot(host);
  root.render(<Shows store={store} body={body} log={log} choose={choose} openLink={openLink} />);

  return {
    showBody(next) {
      const { body } = shown;
      const isSame = next?.text === body?.text && next?.isStreaming === body?.isStreaming;
      if (!isSame) update({ body: next ?? null });
    },
    showLog: (isLogOpen) => update({ isLogOpen, count: PAGE }),
    showEarlier() {
      const { messages, count } = shown;
      if (count < messages.length) {
        const below = log.scrollHeight - log.scrollTop;
        update({ count: count + PAGE });
        requestAnimationFrame(() => {
          log.scrollTop = log.scrollHeight - below;
        });
      } else if (engine.state.earlier) engine.loadEarlier();
    },
    destroy() {
      for (const off of offs) off();
      listeners.clear();
      // The world is taken down inside an effect of the app's own React, which must finish first.
      setTimeout(() => root.unmount(), 0);
    },
  };
}

function Shows({
  store,
  body,
  log,
  choose,
  openLink,
}: {
  store: { get: () => Shown; subscribe: (listen: () => void) => () => void };
  body: HTMLElement;
  log: HTMLElement;
  choose: Choose;
  openLink: OpenLink;
}) {
  const shown = useSyncExternalStore(store.subscribe, store.get);
  return (
    <>
      {shown.body &&
        createPortal(
          shown.body.links ? (
            <Linked message={shown.body} openLink={openLink} />
          ) : (
            <Text {...shown.body} />
          ),
          body,
        )}
      {createPortal(<Earlier shown={shown} choose={choose} openLink={openLink} />, log)}
    </>
  );
}

/** What was said, in the same voices. Closed, the last of it is there for screen readers. */
function Earlier({
  shown,
  choose,
  openLink,
}: {
  shown: Shown;
  choose: Choose;
  openLink: OpenLink;
}) {
  const { isLogOpen, messages, count, partner } = shown;
  const complete = messages.filter((message) => !message.streaming && message.text);
  return complete.slice(isLogOpen ? -count : -SPOKEN).map((message) => (
    <article key={message.id} data-from={message.from}>
      <span className="sr-only">{speakerOf(message, partner)}</span>
      {isLogOpen && message.links && message.markdown === undefined ? (
        <Linked message={message} openLink={openLink} />
      ) : isLogOpen ? (
        <Text text={message.markdown ?? message.text} isMarkdown={message.markdown !== undefined} />
      ) : (
        <p>{wholeText(message)}</p>
      )}
      <time dateTime={new Date(message.at).toISOString()}>{clock.format(message.at)}</time>
      {isLogOpen && message.need && message.answered === null && (
        <Answers need={message.need} choose={choose} />
      )}
    </article>
  ));
}

/** Who says it, for those who don't see whose voice it is set in. */
function speakerOf({ from, markdown }: DenMessage, partner: string): string {
  if (from === "you") return "You said:";
  return markdown === undefined ? "The Den:" : `${partner[0]?.toUpperCase()}${partner.slice(1)}:`;
}

/** What CodeDen says itself, with the way on in its words. */
function Linked({
  message,
  openLink,
}: {
  message: Pick<DenMessage, "text" | "links">;
  openLink: OpenLink;
}) {
  const place = useRef<HTMLParagraphElement>(null);
  const open = useEffectEvent(openLink);
  useEffect(() => {
    place.current?.replaceChildren(...linkedNodes(message, (href) => open(href)));
  }, [message]);
  return <p ref={place} className="sentence-linked" />;
}

/** A question that is still open is answered here too, with everything that belongs to it. */
function Answers({ need, choose }: { need: DenNeed; choose: Choose }) {
  const detail = useRef<HTMLParagraphElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const now = useEffectEvent(choose);
  const latest = useEffectEvent(() => need);
  const key = `${answersKey(need)} ${need.detail}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is what the need says
  useEffect(() => {
    if (!group.current) return;
    const answers = new AnswerSet({
      group: group.current,
      draw: drawChoice,
      choose: (asked, option) => now(asked, option),
    });
    answers.show(latest(), detail.current);
    const { text } = answers;
    if (text) detail.current?.after(text.more);
    // On screen together with its buttons, or it scrolls and says so.
    const log = group.current.closest(".sentence-log");
    text?.fit((log?.clientHeight ?? 600) * 0.5);
    return () => answers.clear();
  }, [key]);
  const isExact = need.kind === "approval";
  return (
    <>
      {need.detail && (
        <p ref={detail} className="sentence-detail" data-code={isExact}>
          {need.detail}
        </p>
      )}
      <div key={key} ref={group} className="sentence-log-answers" />
    </>
  );
}

/**
 * A longer text. Written as Markdown it keeps its lists, code and links; its images are shown as
 * links, because a picture has no place in a page of type, and nothing in it is read as HTML
 * (`as-text.ts`). If it can't be rendered, its words are still there.
 */
function Text({
  text,
  isMarkdown,
  isStreaming = false,
}: {
  text: string;
  isMarkdown: boolean;
  isStreaming?: boolean;
}) {
  if (!isMarkdown) return <PlainText text={text} />;
  const { rest, documents } = takeDocuments(text, isStreaming);
  return rest.split(DOCUMENT).map((part, i) => {
    const document = documents[i];
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: a message only grows at its end
      <Fragment key={i}>
        {part.trim() && (
          <OnError show={<PlainText text={part} />}>
            <Markdown streaming={isStreaming && !document}>{withoutHtml(part)}</Markdown>
          </OnError>
        )}
        {document && <DocumentCard document={document} />}
      </Fragment>
    );
  });
}

/** Paragraphs and lists the way they were typed. */
function PlainText({ text }: { text: string }) {
  const blocks = text.split(/\n\s*\n/).filter((block) => block.trim());
  return blocks.map((block, i) => {
    const key = `${i}:${block.slice(0, 20)}`;
    const lines = block.split("\n");
    if (!lines.every((line) => /^\s*•/.test(line))) return <p key={key}>{block}</p>;
    return (
      <ul key={key}>
        {lines.map((line) => (
          <li key={line}>{line.replace(/^\s*•\s*/, "")}</li>
        ))}
      </ul>
    );
  });
}
