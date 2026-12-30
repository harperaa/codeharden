import type { DenWork } from "../../../model/engine";
import { cardinal, plural } from "./numbers";
import type { Group } from "./survey";
import { doingTo, nounPhrase, shippedPhrase, whereabouts } from "./titles";
import { Clause, join } from "./tokens";
import { ids, type SentenceView } from "./view";

/**
 * Work by name. Up to four things are named at once; more are first told apart by project, then
 * named a few at a time, so forty pieces of work read as easily as three.
 */
const NAMED = 4;

/** One piece of work: what leads into it, its title, its number. */
function workClause(work: DenWork, view: SentenceView, lead?: (clause: Clause) => void): Clause {
  const clause = new Clause(`i:${work.id}`);
  const phrase = (work.state === "done" ? shippedPhrase : nounPhrase)(work, view.askedFor(work));
  lead?.(clause);
  return clause.say(phrase.lead).say(phrase.own).mark(work.number);
}

function named(
  works: DenWork[],
  view: SentenceView,
  id: string,
  one: (work: DenWork, index: number) => Clause,
): { clauses: Clause[]; byProject: boolean } {
  const { projectId, from = 0 } = view.opened ?? {};
  const projects = [...new Map(works.map((work) => [work.projectId, work.projectName]))];
  if (!projectId && works.length > NAMED && projects.length > 1) {
    const clauses = projects.map(([project, name]) => {
      const count = works.filter((work) => work.projectId === project).length;
      return new Clause(`p:${id}:${project}`)
        .slot(`n:${id}:${project}`, cardinal(count))
        .say(`for ${name}`);
    });
    return { clauses, byProject: true };
  }
  const all = projectId ? works.filter((work) => work.projectId === projectId) : works;
  const start = from < all.length ? from : 0;
  const clauses = all.slice(start, start + NAMED).map(one);
  const left = all.length - clauses.length;
  if (left > 0) clauses.push(moreClause(id, start + NAMED, left));
  return { clauses, byProject: false };
}
const moreClause = (id: string, from: number, left: number) =>
  new Clause(`more:${id}:${from}`).slot(`n:more:${id}`, cardinal(left)).say("more");

/** "running the tests for dark mode and writing code for a way to show delivery dates". */
export function doingList(
  works: DenWork[],
  view: SentenceView,
  group: Pick<Group, "id" | "doing">,
): Clause {
  const { clauses, byProject } = named(works, view, group.id, (work) =>
    workClause(work, view, (clause) => clause.work(doingTo(work), [work.id])),
  );
  const list = join(clauses, { loose: true });
  return byProject ? new Clause(`g:${group.id}`).work(group.doing, ids(works)).add(list) : list;
}

/** "an agent is running the tests for dark mode and one is writing code for …". */
export function agentsList(
  works: DenWork[],
  view: SentenceView,
  group: Pick<Group, "id" | "done">,
): Clause {
  const { clauses, byProject } = named(works, view, group.id, (work, index) =>
    workClause(work, view, (clause) =>
      clause.say(index ? "one is" : "an agent is").work(doingTo(work), [work.id]),
    ),
  );
  const list = join(clauses, { loose: true });
  if (!byProject) return list;
  return list.add(
    new Clause(`g:${group.id}`)
      .say(`${plural(works.length, "is", "are")} being`)
      .work(group.done, ids(works)),
  );
}

/** Work no agent is on, by name. */
export const titleList = (works: DenWork[], view: SentenceView, id: string): Clause =>
  join(named(works, view, id, (work) => workClause(work, view)).clauses, { loose: true });

/** The latest of what shipped, by name; the rest stays a number that opens further. */
export function shippedList(works: DenWork[], view: SentenceView, id: string): Clause {
  const size = NAMED - 1;
  const start = (view.opened?.from ?? 0) < works.length ? (view.opened?.from ?? 0) : 0;
  const page = works.slice(start, start + size);
  const lead = start ? "Before that" : page.length === 1 ? "The latest is" : "The latest are";
  const clause = new Clause(`l:${id}`).say(start ? "Earlier came" : lead);
  clause.add(
    join(
      page.map((work) => workClause(work, view)),
      { loose: true },
    ),
  );
  const left = works.length - start - page.length;
  if (left > 0)
    clause
      .end(",")
      .say("and before that")
      .add(moreClause(id, start + size, left));
  return clause;
}

/** What you asked for last, in your own words, and where it is. */
export function mineClause(work: DenWork, view: SentenceView): Clause {
  const live = work.state === "working" ? [work.id] : [];
  const phrase = nounPhrase(work, view.askedFor(work));
  const clause = new Clause("mine").say(phrase.lead).work(phrase.own, live);
  const verb = whereabouts(work).split(" ");
  verb.forEach((word, i) => {
    clause.slot(`mine${i}`, word, live.length && i === verb.length - 1 ? { live } : {});
  });
  if (view.opened?.id !== "mine") return clause;
  clause.mark(work.number).say(`in ${work.projectName} since ${view.clock(work.createdAt)}`);
  if (work.state === "working" && work.doing)
    clause
      .end(",")
      .say("with an agent")
      .work(doingTo(work).replace(/ (for|on|in|to help with)$/, ""), live);
  return clause;
}
