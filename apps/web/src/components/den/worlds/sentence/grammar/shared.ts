import { shippedList } from "./lists";
import { cardinal, ordinal, plural } from "./numbers";
import type { Survey } from "./survey";
import { shippedPhrase } from "./titles";
import { Clause } from "./tokens";
import type { SentenceView } from "./view";

/** Statements both kinds of factory make. */

export function asideStatement(count: number): Clause {
  const tone = { tone: "needs" as const };
  return new Clause("aside")
    .slot("n:aside", cardinal(count), tone)
    .say(`${plural(count, "question")} ${plural(count, "is", "are")} waiting for you`, tone);
}

/** "Fourteen have shipped today": the noun is only said when the statement before didn't. */
export function shippedStatement(now: Survey, noun: string): Clause {
  const clause = new Clause("g:done").slot("n:done", cardinal(now.merged), {
    pulse: "shipped",
    bind: !noun,
  });
  if (!noun) clause.slot("c:done", plural(now.merged, "change"));
  return clause.slot("v:done", plural(now.merged, "has", "have")).say("shipped today");
}

/** Something has just shipped; for a moment nothing else is said. */
export function newsStatement(now: Survey, view: SentenceView): Clause | null {
  const [first] = view.news;
  if (!first) return null;
  const { lead, own } = shippedPhrase(first, view.askedFor(first));
  const clause = new Clause("news").say(lead);
  clause.say(own, { heavy: true, news: true, tone: view.fresh ? "done" : undefined });
  if (view.news.length > 1) clause.say(`and ${cardinal(view.news.length - 1)} more`);
  return clause
    .say("just shipped, the")
    .slot("n:done", ordinal(now.merged), { pulse: "shipped" })
    .say("today");
}

/** All that shipped today: how many, how many of them nobody had asked for, and the latest by name. */
export function shippedOpened(now: Survey, view: SentenceView): Clause[] {
  const own = now.ownIdeas ?? [];
  if (view.opened?.id === "g:own" && own.length) {
    const count = own.length === 1 ? "one was" : `${cardinal(own.length)} were`;
    const clause = new Clause("g:own").say(
      `of today's ${cardinal(now.merged)}, ${count} the factory's own`,
    );
    return [clause.slot("c:own", plural(own.length, "idea")), shippedList(own, view, "own")];
  }
  const clause = new Clause("g:done")
    .slot("n:done", cardinal(now.merged), { pulse: "shipped", bind: true })
    .slot("c:done", plural(now.merged, "change"))
    .slot("v:done", plural(now.merged, "has", "have"))
    .say("shipped since midnight");
  if (own.length) {
    const ideas = new Clause("g:own");
    if (own.length === now.merged)
      ideas.say(own.length === 1 ? "its own idea" : "all its own ideas");
    else
      ideas
        .slot("n:own", cardinal(own.length))
        .say("of them its own")
        .slot("c:own", plural(own.length, "idea"));
    clause.end(",").add(ideas);
  }
  return now.shipped.length ? [clause, shippedList(now.shipped, view, "done")] : [clause];
}

/** Projects that stand still while the others run. */
export function restingStatement({ resting }: Survey, projectCount: number): Clause {
  const [first] = resting;
  const clause = new Clause("resting");
  if (first && resting.length === 1)
    return clause.say(`${first.name} is ${first.loopState === "paused" ? "paused" : "stopped"}`);
  if (resting.length === projectCount) return clause.say("every project is standing still");
  return clause.slot("n:resting", cardinal(resting.length)).say("projects are standing still");
}
