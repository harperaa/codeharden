import type { DenWork } from "../../../model/engine";
import { agentsList, mineClause, titleList } from "./lists";
import { cardinal, plural } from "./numbers";
import { type Group, isAboutYours, type Survey } from "./survey";
import { Clause, join } from "./tokens";
import { ids, type SentenceView } from "./view";

/** "three things people asked for are"; after a first one only the count. */
class Subject {
  private noun = "";
  of(clause: Clause, id: string, works: DenWork[], noun = "thing"): Clause {
    const n = works.length;
    const isSame = noun === this.noun;
    clause.slot(`n:${id}`, cardinal(n), { bind: !isSame });
    if (!isSame) {
      clause.slot(`c:${id}`, plural(n, noun));
      // Only said when it is true of every one of them.
      if (works.every((work) => work.source !== "scout"))
        clause
          .say(n === 1 ? "someone" : "people", { person: true })
          .say(noun === "bug" ? "reported" : "asked for");
    }
    this.noun = noun;
    return clause.slot(`v:${id}`, plural(n, "is", "are"));
  }
}
const beingDone = (subject: Subject, group: Group) =>
  subject
    .of(new Clause(`g:${group.id}`), group.id, group.works, group.noun === "bug" ? "bug" : "thing")
    .say("being")
    .work(group.done, ids(group.works));

/** The software factory: its subject is what people asked for. */
export function softwareStatement(now: Survey, view: SentenceView): Clause {
  if (now.mine && isAboutYours(now)) return mineClause(now.mine, view);
  const subject = new Subject();
  const [only] = now.groups;
  if (only && now.groups.length === 1) return beingDone(subject, only);
  if (only)
    return subject.of(new Clause("g:all"), "all", now.working).work("under way", ids(now.working));
  if (now.checking.length)
    return subject
      .of(new Clause("g:check"), "check", now.checking)
      .say(`waiting for ${plural(now.checking.length, "its", "their")} last checks`);
  if (now.waiting.length)
    return subject.of(new Clause("g:wait"), "wait", now.waiting).say("waiting for a free agent");
  if (now.held.length) return subject.of(new Clause("g:held"), "held", now.held).say("on hold");
  return new Clause().say("nothing is being built");
}

/** What a phrase of it opens into: now it says what the agents are doing. */
export function softwareOpened(now: Survey, view: SentenceView): Clause | null {
  const id = view.opened?.id;
  const subject = new Subject();
  if (id === "g:all") {
    const clauses = now.groups.map((group) => beingDone(subject, group));
    if (now.checking.length)
      clauses.push(
        subject
          .of(new Clause("g:check"), "check", now.checking)
          .say(`waiting for ${plural(now.checking.length, "its", "their")} last checks`),
      );
    if (now.waiting.length)
      clauses.push(
        subject.of(new Clause("g:wait"), "wait", now.waiting).say("waiting for a free agent"),
      );
    return clauses.length ? join(clauses) : null;
  }
  const group = now.groups.find((one) => id === `g:${one.id}`);
  if (group) return agentsList(group.works, view, group);
  const named = (works: DenWork[], what: string, how: string) =>
    works.length
      ? new Clause(id)
          .say(what)
          .add(titleList(works, view, (id ?? "").slice(2)))
          .say(how)
      : null;
  if (id === "g:check") return named(now.checking, "the last checks are running on", "");
  if (id === "g:wait") return named(now.waiting, "an agent will get to", "as soon as it is free");
  return id === "g:held" ? named(now.held, "on hold are", "") : null;
}

/**
 * The last word is the person reading, and it is always true whether anything waits on them. "Here":
 * a question of a session of their own is asked in the full app, and this page can't know of it.
 */
export function youStatement({ yours, mine }: Survey): Clause {
  const clause = new Clause("you");
  if (yours)
    clause
      .slot("n:need", cardinal(yours), { bind: true })
      .say(plural(yours, "thing"))
      .slot("v:need", plural(yours, "needs", "need"));
  else
    clause
      .slot("n:need", "nothing")
      .say(mine ? "else here" : "here")
      .slot("v:need", "needs");
  return clause.say("you", { person: true });
}
