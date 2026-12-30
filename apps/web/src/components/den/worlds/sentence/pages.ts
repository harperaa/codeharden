import { isApproval } from "../../model/answer-guard";
import type { DenLink, DenMessage, DenNeed, DenOption, DenWork } from "../../model/engine";
import { cardinal } from "./grammar/numbers";
import { shippedPhrase } from "./grammar/titles";
import { Clause, finish, type Token, wordsOf } from "./grammar/tokens";
import { fitsPage, readReply, yourWords } from "./reply";

/** What the page says, before it is laid out. */
export interface Page {
  kind: "sentence" | "talk" | "ask" | "draft" | "field" | "past" | "shipped" | "failed";
  /** The text at full scale. */
  main: Token[];
  /** One small line at the top: only what is news while something else has the page. */
  edge?: Token[];
  /** At a reading size below: a detail, choices that are too long for the page, or a long reply. */
  detail?: string | null;
  /** The detail is a command or a change to approve: every space in it counts. */
  isCode?: boolean;
  /** The question on the page, and whether its answers stand below it as a list. */
  need?: DenNeed;
  isList?: boolean;
  /** The question named above a draft. */
  beside?: DenNeed;
  body?: { text: string; isMarkdown: boolean; isStreaming: boolean; links?: DenLink[] } | null;
  /** Where the full stop is: after the text, after the line at the edge, or waiting at the foot. */
  stopAt: "main" | "edge" | "foot";
  /** How much heavier the full stop is than usual. */
  mass?: number;
  caret: { at: "end" | "foot" } | { at: "draft"; index: number } | null;
  /** The largest size in px on a desktop screen, and room in em after the last word. */
  max: number;
  tail?: number;
  flow?: "balanced" | "running" | "kept";
  expected?: number;
  /** Another text than the one before it, so its size is chosen again. */
  isNew?: boolean;
  /** Phrases that are buttons: what each is called, or null for the words themselves. */
  pressable?: (phrase: string) => string | true | null;
  openedId?: string | null;
}

/** Choices are words in the question while they are few and short; otherwise a list below it. */
const LONGEST_LABEL = 30;
const LONGEST_QUESTION = 170;

/**
 * A question with its choices inside it: words you pick up. `who` asks, and `about`: which work it
 * is of, or whose question. `said`:
 * how the conversation asked it, which names the work where the question alone ("Try again?")
 * doesn't. `before`: what they said right before they asked. `more`: how many questions wait after
 * it.
 *
 * An approval is never put this way: an agent wrote what it asks for, and must not be able to
 * write a sentence around the words that allow it. It is said in this page's own words, and
 * everything of the agent's stands below, apart from the buttons.
 */
export function askPage(
  need: DenNeed,
  {
    who,
    about,
    said,
    before = null,
    more,
  }: {
    who: string;
    about: string | null;
    said: string | null;
    before?: string | null;
    more: number;
  },
): Pick<Page, "main" | "detail" | "isCode" | "need" | "isList" | "pressable"> {
  const isBetter = (text: string) =>
    text.endsWith("?") && text.length > need.question.length && text.length <= LONGEST_QUESTION;
  // What is being approved stands there word for word: not even a full stop is added to it.
  const isExact = need.kind === "approval";
  const isBySaid = !isExact && said !== null && isBetter(said);
  const asked = isBySaid ? said : need.question;
  // As it is written: `read__all__keys` is a name. Only its full stop is the page's own.
  const whole = asked
    .replace(/\s+/g, " ")
    .trim()
    .replace(/([^.])\.$/, "$1");
  const question = whole.length <= LONGEST_QUESTION ? whole : lastQuestion(whole);
  const { options } = need;
  const total = options.reduce((sum, option) => sum + option.label.length, 0);
  const isList =
    isApproval(need) ||
    // One choice beside the person's own words is a way out, not the answer.
    (need.freeText && options.length === 1) ||
    options.length > 3 ||
    options.some((option) => option.hint || option.label.length > LONGEST_LABEL) ||
    question.length + total > LONGEST_QUESTION + 40;
  const clause = new Clause();
  if (isExact) clause.say(`${who} asks for your approval`);
  else if (isList || !options.length) clause.say(question);
  else if (!isOwnQuestion(need) || !sayInside(clause, question, options)) {
    clause.say(question);
    if (!/[.?!…]$/.test(question)) clause.end(".");
    options.forEach((option, i) => {
      const isLast = i === options.length - 1;
      if (i && isLast) clause.say("or");
      choice(clause, option, i ? lowerFirst(option.label) : option.label);
      // The last one ends with the full stop itself.
      clause.end(isLast ? "" : ",");
    });
  }
  const rest = more
    ? `${more === 1 ? "One more question" : `${capital(cardinal(more))} more questions`} after this one.`
    : null;
  const isCut = question !== whole;
  const detail = need.detail?.trim() ?? null;
  // The facts of an approval come first; what the agent calls it is only that, and says so.
  const title = detail?.includes(asked) ? null : `The agent calls this: ${asked.trim()}`;
  const parts = (
    isExact
      ? [detail, title, about, rest]
      : [before, isBySaid ? null : about, isCut ? asked.trim() : null, detail, rest]
  )
    .filter((part) => !!part)
    .map((part) => {
      const isOpenEnded = /[\p{L}\p{N})]$/u.test(part ?? "");
      return isOpenEnded && !(isExact && part !== about) ? `${part}.` : `${part}`;
    });
  const isText = parts.some((part) => part.includes("\n") || part.length > 200);
  const labels = new Map(options.map((option) => [`o:${option.id}`, option.label]));
  return {
    main: finish(clause, "q"),
    detail: parts.join(isText || isExact ? "\n\n" : " ") || null,
    isCode: isExact,
    need,
    isList,
    pressable: (phrase) => (isList ? null : (labels.get(phrase) ?? null)),
  };
}

/**
 * The question itself out of a longer text, or what it opens with when it asks without a question
 * mark; all of it is still there, at a reading size.
 */
function lastQuestion(text: string): string {
  const sentences = text.match(/[^.?!]+[.?!]+/g)?.map((sentence) => sentence.trim()) ?? [];
  const fitting = sentences.filter((sentence) => sentence.length <= LONGEST_QUESTION);
  const asked = fitting.findLast((sentence) => sentence.endsWith("?"));
  return asked ?? fitting[0]?.replace(/\.$/, "") ?? "What should it do?";
}

/** A question an agent asks in its own words, with answers in its own words: nothing is allowed. */
const isOwnQuestion = ({ kind }: DenNeed) => kind === "answer" || kind === "question";
/** What may stand between two choices, and after the last one. */
const BETWEEN = /^[\s,]*(?:or\s+)?$/i;
const AFTER = /^[\s,.?!]*$/;

/**
 * Marks the options where the question names them. Only where it ends with exactly these choices,
 * each named once ("per key, or per address?"): anywhere else the words could mean something
 * quite different from the button they would become. False when they can't stand there.
 */
function sayInside(clause: Clause, question: string, options: DenOption[]): boolean {
  const low = question.toLowerCase();
  const spots = options
    .map((option) => ({ option, from: low.indexOf(option.label.toLowerCase()) }))
    .sort((a, b) => a.from - b.from);
  const isClear = spots.every(({ option: { label }, from }, i) => {
    const end = from + label.length;
    const next = spots[i + 1];
    const rest = question.slice(end, next?.from);
    const isOnce = low.indexOf(label.toLowerCase(), from + 1) < 0;
    if (from < 0 || !isOnce) return false;
    return next ? next.from >= end && BETWEEN.test(rest) : AFTER.test(rest);
  });
  if (!isClear) return false;
  let at = 0;
  for (const { option, from } of spots) {
    clause.say(question.slice(at, from));
    at = from + option.label.length;
    choice(clause, option, question.slice(from, at));
    const mark = /^[,.?!]+/.exec(question.slice(at))?.[0];
    if (!mark) continue;
    const last = clause.tokens.at(-1);
    if (last) last.text += mark;
    at += mark.length;
  }
  clause.say(question.slice(at));
  return true;
}
const choice = (clause: Clause, option: DenOption, text: string, more: Partial<Token> = {}) =>
  clause.say(text, { phrase: `o:${option.id}`, rule: "needs", strong: option.primary, ...more });
/** One word alone can be a name: "SQLite, or Postgres". */
const lowerFirst = (text: string) =>
  /^[A-Z][a-z]+\s/.test(text) ? (text[0] ?? "").toLowerCase() + text.slice(1) : text;
const capital = (text: string) => (text[0] ?? "").toUpperCase() + text.slice(1);

/** The question the full stop asks. Its answers are the engine's own. */
export function stopPage(
  need: DenNeed,
  inFlight: number,
): Pick<Page, "main" | "pressable" | "detail" | "need" | "isList"> {
  const drain = need.options.find((option) => option.id === "drain");
  const now = need.options.find((option) => option.id === "now");
  if (!drain || !now) return askPage(need, { who: "", about: null, said: null, more: 0 });
  const clause = new Clause();
  if (inFlight) {
    choice(clause, drain, `Finish the ${inFlight === 1 ? "one" : cardinal(inFlight)} in flight,`);
    clause.say("or");
  }
  const stop = { phrase: `o:${now.id}`, rule: "needs" as const, strong: !inFlight };
  clause.slot("stopped", "stop", stop).say("now?", stop);
  return {
    main: finish(clause, "w"),
    need,
    pressable: (phrase) =>
      need.options.find((option) => `o:${option.id}` === phrase)?.label ?? null,
  };
}

/** What you said and what it answers. */
export function talkPage(
  you: DenMessage | null,
  den: DenMessage | null,
): Pick<Page, "main" | "body" | "pressable"> & { links: ReadonlyMap<string, string> } {
  const asked = you && fitsPage(you.text) ? yourWords(you.id, you.text) : [];
  const long = you && !asked.length && !den ? you.text : null;
  if (!den)
    return {
      main: asked,
      body: long ? { text: long, isMarkdown: false, isStreaming: false } : null,
      links: new Map(),
    };
  const reply = readReply(den);
  // Once the reply is a text of its own, your question has been heard and makes room.
  const both = !reply.body && (you?.text.length ?? 0) + den.text.length <= 300;
  const [first, ...others] = reply.tokens;
  const said = first ? [{ ...first, pause: both && asked.length > 0 }, ...others] : [];
  return {
    main: both ? [...asked, ...said] : said,
    body: reply.body && { ...reply.body, isStreaming: den.streaming },
    links: reply.links,
    pressable: (phrase) => (reply.links.has(phrase) ? true : null),
  };
}

/** Something shipped or failed, for the moment it has the page to itself. */
export function shippedPage(work: DenWork, asked: string | null): Token[] {
  const { lead, own } = shippedPhrase(work, asked);
  const clause = new Clause("shipped").say(lead).say(own, { heavy: true, tone: "done" });
  return finish(clause.say("has shipped"), "w");
}
export function failedPage(title: string, isStruck: boolean): Token[] {
  const words = wordsOf(title);
  const clause = new Clause("failed");
  for (const { text, tight } of words)
    clause.say(text, { tight, rule: isStruck ? "strike" : undefined });
  return finish(clause, "f");
}
