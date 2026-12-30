import type { DenState, DenWork } from "../../../model/engine";
import { doingList, mineClause, titleList } from "./lists";
import { cardinal, plural } from "./numbers";
import { type Group, isAboutYours, type Survey } from "./survey";
import { Clause, join } from "./tokens";
import { ids, type SentenceView } from "./view";

/** What the scout looks for, in words nobody has to look up. */
const AREAS: Record<string, string> = {
  features: "missing features",
  ux: "rough edges",
  performance: "slow spots",
  tech_debt: "code to tidy up",
  test_gaps: "missing tests",
  security: "weak spots",
  bugs: "bugs",
  docs: "gaps in the docs",
};

/** Counts said one after the other: the noun only when it changes, "another" after a single one. */
class Counter {
  private noun = "";
  private isLone = false;
  add(clause: Clause, id: string, n: number, noun: string): Clause {
    const isSame = noun === this.noun;
    const isAnother = n === 1 && isSame && this.isLone;
    clause.slot(`n:${id}`, isAnother ? "another" : cardinal(n), { bind: !isSame });
    if (!isSame) clause.slot(`c:${id}`, plural(n, noun));
    this.isLone = n === 1 && !isAnother;
    this.noun = noun;
    return clause;
  }
}
const theFactory = (does: Clause) => new Clause("factory").say("the factory").add(does);
const is = (doing: Clause[]) => new Clause("factory").say("is").add(join(doing, { loose: true }));

const doingGroup = (count: Counter, group: Group) =>
  count.add(
    new Clause(`g:${group.id}`).work(group.doing, ids(group.works)),
    group.id,
    group.works.length,
    group.noun,
  );

/** The dark factory: its subject is the factory itself, and nobody else is mentioned. */
export function darkStatement(state: DenState, now: Survey, view: SentenceView): Clause {
  if (view.found) return foundStatement(view.found);
  if (now.mine && isAboutYours(now)) return mineClause(now.mine, view);
  const count = new Counter();
  const doing =
    now.groups.length > 2
      ? [
          count.add(
            new Clause("g:all").work("working on", ids(now.working)),
            "all",
            now.working.length,
            "change",
          ),
        ]
      : now.groups.map((group) => doingGroup(count, group));
  const scout = state.projects.find((project) => project.scout);
  if (scout && doing.length < 2)
    doing.push(new Clause("scout").say(`looking over ${scout.name}`, { thin: true }));
  if (doing.length) return theFactory(is(doing));
  if (now.checking.length)
    return theFactory(
      is([
        count.add(
          new Clause("g:check").say("waiting for the last checks on"),
          "check",
          now.checking.length,
          "change",
        ),
      ]),
    );
  const has = (id: string, works: DenWork[], how: string) =>
    theFactory(count.add(new Clause(id).say("has"), id.slice(2), works.length, "change").say(how));
  if (now.waiting.length) return has("g:wait", now.waiting, "waiting");
  if (now.held.length) return has("g:held", now.held, "on hold");
  return theFactory(new Clause().say("is still"));
}

/** What a phrase of the dark sentence opens into. */
export function darkOpened(state: DenState, now: Survey, view: SentenceView): Clause | null {
  const id = view.opened?.id;
  const count = new Counter();
  if (id === "g:all") {
    const doing = now.groups.map((group) => doingGroup(count, group));
    if (now.checking.length)
      doing.push(
        count.add(
          new Clause("g:check").say("waiting for the last checks on"),
          "check",
          now.checking.length,
          "change",
        ),
      );
    const does = doing.length ? [is(doing)] : [];
    if (now.waiting.length)
      does.push(
        count
          .add(new Clause("g:wait").say("has"), "wait", now.waiting.length, "change")
          .say("waiting"),
      );
    return does.length ? theFactory(join(does)) : null;
  }
  const group = now.groups.find((one) => id === `g:${one.id}`);
  if (group) return theFactory(is([doingList(group.works, view, group)]));
  if (id === "g:check" && now.checking.length)
    return theFactory(
      is([
        new Clause("g:check")
          .say("waiting for the last checks on")
          .add(titleList(now.checking, view, "check")),
      ]),
    );
  if (id === "g:wait" && now.waiting.length)
    return theFactory(
      new Clause("g:wait")
        .say("will get to")
        .add(titleList(now.waiting, view, "wait"))
        .say("as soon as an agent is free"),
    );
  if (id === "g:held" && now.held.length)
    return theFactory(
      new Clause("g:held")
        .say("has put")
        .add(titleList(now.held, view, "held"))
        .say("on hold"),
    );
  const scout = state.projects.find((project) => project.scout);
  return id === "scout" && scout ? theFactory(is([scoutClause(scout)])) : null;
}

function foundStatement({ count, projectName }: { count: number; projectName: string }): Clause {
  const thin = { thin: true };
  return new Clause("scout")
    .say("the factory has just found", thin)
    .slot("n:found", count === 1 ? "something" : cardinal(count), thin)
    .say(`${count === 1 ? "" : "things"} to improve in ${projectName}`, thin);
}

function scoutClause({ name, scout }: DenState["projects"][number]): Clause {
  const clause = new Clause("scout");
  const areas = [
    ...new Set((scout?.areas ?? []).map((area) => AREAS[area] ?? area.replace(/_/g, " "))),
  ];
  if (scout?.phase === "filing") return clause.say(`writing down what it found in ${name}`);
  if (scout?.phase === "planning" || !areas.length)
    return clause.say(`choosing where to look in ${name}`);
  const first = areas.slice(0, 4);
  const list = first.length > 1 ? `${first.slice(0, -1).join(", ")} and ${first.at(-1)}` : first[0];
  return clause.say(`looking over ${name} for ${list}`);
}
