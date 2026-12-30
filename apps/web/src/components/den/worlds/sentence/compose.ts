import { answersKey } from "../../model/answer-guard";
import { wholeText } from "../../model/documents";
import type { DenNeed, DenWork } from "../../model/engine";
import type { Director } from "./director";
import { livingSentence } from "./grammar/sentence";
import { asideStatement } from "./grammar/shared";
import { shorten, tidy } from "./grammar/titles";
import { finish, textOf } from "./grammar/tokens";
import type { SentenceView } from "./grammar/view";
import { isAsked, isLoading, isReply, openNeeds } from "./needs";
import { askPage, type Page, stopPage, talkPage } from "./pages";
import { draftWords, fitsPage } from "./reply";

/**
 * Which page is due, from the state of the factory, the conversation and what the person is doing.
 * It only reads; `director.ts` decides when the page may turn.
 */
export const THINKING = "thinking";
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export class Composer {
  /** Where the links of the reply on the page lead, by phrase. */
  links: ReadonlyMap<string, string> = new Map();
  /** The reply the page was last laid out for: another one chooses its size again. */
  private laidOutFor: string | null = null;

  constructor(private readonly director: Director) {}

  /** The question on the page, or behind the draft that answers it. */
  get asking(): DenNeed | null {
    const { aside, recalled } = this.director;
    const { state } = this;
    const isDue = (need: DenNeed) =>
      !isLoading(need) && !aside.has(need.id) && (recalled.has(need.id) || isAsked(state, need));
    return openNeeds(state).find(isDue) ?? null;
  }
  get waiting(): number {
    return openNeeds(this.state).filter((need) => need.kind !== "stop").length;
  }
  private get state() {
    return this.director.engine.state;
  }

  page(): Page {
    const { asking } = this;
    const { draft, talk, moments, isPast } = this.director;
    if (isPast)
      return {
        ...this.besides(this.waiting),
        kind: "past",
        main: [],
        caret: null,
        max: 100,
      };
    if (asking?.kind === "stop" && !draft) return this.askingPage(asking);
    if (draft) {
      // While you type an answer, its question is what waits at the edge, also when all stands still.
      // One that already waited while you talked about something else isn't named above your words.
      const isNamed = asking && asking.id !== this.director.passed;
      const beside = isNamed && { edge: this.askingPage(asking).main, beside: asking };
      const besides = {
        ...this.besides(this.waiting),
        ...(beside && { ...beside, stopAt: "foot" as const }),
      };
      if (!fitsPage(draft.text))
        return { ...besides, kind: "field", main: [], caret: null, max: 100 };
      return {
        ...besides,
        kind: "draft",
        main: draftWords(draft.text, draft.selection),
        flow: "running",
        tail: 0.16,
        max: 132,
        caret: { at: "draft", index: draft.caret },
      };
    }
    if (moments.page) return moments.page;
    if (talk.isOn) return this.talkingPage();
    if (asking) return this.askingPage(asking);
    return this.sentencePage();
  }

  /** The small line at the top, only when it is news; and where the full stop waits meanwhile. */
  private besides(waiting: number): Pick<Page, "edge" | "stopAt" | "mass" | "pressable"> {
    const { state } = this;
    if (state.stopped) {
      const edge = livingSentence(state, this.view({ opened: null, aside: 0 }));
      return { edge, stopAt: "edge", mass: 1.5 };
    }
    if (!waiting) return { stopAt: "foot" };
    const pressable = (phrase: string) => (phrase === "aside" ? true : null);
    return { edge: finish(asideStatement(waiting), "n"), stopAt: "foot", pressable };
  }

  private askingPage(need: DenNeed): Page {
    const { state } = this;
    const { aside, engine } = this.director;
    const isStop = need.kind === "stop";
    const after = openNeeds(state).filter(
      (other) => other.id !== need.id && other.kind !== "stop" && !aside.has(other.id),
    );
    const work = need.workId ? engine.work(need.workId) : undefined;
    const number = work?.number ? ` #${work.number}` : "";
    const about = work ? `${work.projectName}${number}, ${shorten(tidy(work.title))}` : null;
    const at = state.messages.findLastIndex((message) => message.need?.id === need.id);
    const asked = state.messages[at];
    const said = asked && !asked.streaming ? asked.text : null;
    const before = state.messages[at - 1];
    // The page of an approval says itself who asks.
    const asks = need.asker && need.kind !== "approval" ? `${need.asker} asks` : null;
    // Whom one talks to often explains first and then asks: the question alone would cover that.
    const isTheirs = !work && !need.asker && before !== undefined && isReply(before);
    const page = isStop
      ? stopPage(need, state.today.inFlight)
      : askPage(need, {
          who: work?.projectName ?? need.asker ?? state.partner,
          about: about ?? asks,
          said,
          before: isTheirs ? wholeText(before) : null,
          more: after.length,
        });
    const stopped = state.stopped ? this.besides(0) : { stopAt: "main" as const };
    return { ...stopped, ...page, kind: "ask", caret: { at: "end" }, max: 190, tail: 0.3 };
  }

  private talkingPage(): Page {
    const { you, den: answer, isThinking, streamedId } = this.director.talk;
    // An answer without a word yet is still thinking.
    const den = answer?.text ? answer : null;
    const { links, ...page } = talkPage(you, den);
    this.links = links;
    const isStarting = den?.streaming === true && this.laidOutFor !== den.id;
    this.laidOutFor = den?.id ?? null;
    const { main } = page;
    const last = main.at(-1);
    // While it thinks, your full stop becomes an ellipsis that breathes.
    if (!den && isThinking && last) {
      main[main.length - 1] = { ...last, text: last.text.replace(/\.$/, "") };
      main.push({ text: "…", key: THINKING, glued: true, live: [THINKING] });
    }
    const isWhole = den !== null && !den.streaming && !page.body && main.length > 0;
    // A reply ends with the one full stop there is.
    if (isWhole && last)
      main[main.length - 1] = { ...last, text: last.text.replace(/([^.])\.$/, "$1") };
    const besides = this.besides(this.waiting);
    return {
      ...besides,
      ...page,
      pressable: (phrase) => page.pressable?.(phrase) ?? besides.pressable?.(phrase) ?? null,
      stopAt: isWhole && besides.stopAt === "foot" ? "main" : besides.stopAt,
      kind: "talk",
      max: 132,
      tail: 0.5,
      // A reply that was read as it was written keeps its lines when it is complete.
      flow: den && (den.streaming || den.id === streamedId) ? "running" : "balanced",
      expected: den?.streaming ? 90 : 0,
      isNew: isStarting,
      caret: isWhole ? { at: "end" } : null,
    };
  }

  private sentencePage(): Page {
    const { state } = this;
    const { opened, moments } = this.director;
    const { stopped } = state;
    const id = opened?.id ?? null;
    const reason =
      id === "resting"
        ? state.projects.find((project) => project.pausedReason)?.pausedReason
        : null;
    // Nobody has to be there: in a dark factory the caret waits outside the sentence.
    const isOutside = state.factory === "dark" && state.projects.length > 0;
    return {
      kind: "sentence",
      main: livingSentence(state, this.view({})),
      stopAt: "main",
      mass: stopped ? 1.95 : 1,
      detail: stopped ? moments.lastWord : reason,
      caret: { at: isOutside ? "foot" : "end" },
      max: stopped && !id && !this.waiting ? 330 : id ? 132 : 196,
      tail: 0.5,
      openedId: id,
      pressable: (phrase) =>
        /^(g:|p:|more:|(mine|scout|resting|stopped|aside)$)/.test(phrase) ? true : null,
    };
  }
  private view(change: Partial<SentenceView>): SentenceView {
    const { opened, moments } = this.director;
    return {
      opened,
      news: moments.news,
      fresh: moments.isFresh,
      found: moments.found,
      aside: this.waiting,
      askedFor: (work) => this.askedFor(work),
      clock: (at) => clock.format(at),
      ...change,
    };
  }
  /** Your own words for it, when that message asked for this and nothing else. */
  askedFor(work: DenWork): string | null {
    const { messages, works } = this.state;
    const { fromMessage } = work;
    if (
      !fromMessage ||
      works.some((other) => other.id !== work.id && other.fromMessage === fromMessage)
    )
      return null;
    return messages.find((message) => message.id === fromMessage)?.text ?? null;
  }

  /** Two pages with the same signature look the same. */
  sign(page: Page): string {
    const { factory, offline } = this.state;
    const { main, edge, need, beside, ...rest } = page;
    const marks = main
      .map(({ rule, tone, live }) => `${rule ?? ""}${tone ?? ""}${live ? "." : ""}`)
      .join();
    const texts = [
      textOf(main),
      marks,
      edge ? textOf(edge) : "",
      need ? answersKey(need) : "",
      beside?.id ?? "",
    ];
    // Functions are left out by JSON, and say nothing about how it looks.
    return JSON.stringify([texts, rest, factory, offline]);
  }
}
