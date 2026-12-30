import type { DenState } from "../../../model/engine";
import { darkOpened, darkStatement } from "./dark";
import { agentsList, doingList, mineClause } from "./lists";
import { cardinal, plural } from "./numbers";
import {
  asideStatement,
  newsStatement,
  restingStatement,
  shippedOpened,
  shippedStatement,
} from "./shared";
import { softwareOpened, softwareStatement, youStatement } from "./software";
import { isAboutYours, type Survey, survey } from "./survey";
import { Clause, finish, join, type Token } from "./tokens";
import { ids, type SentenceView } from "./view";

/**
 * The living sentence: what matters most in the factory now, in one or two short statements. In a
 * software factory the subject is what people asked for, and it is addressed to you. In a dark
 * factory the subject is the factory itself. The rest unfolds when a phrase is touched. Every
 * number is counted from the state at the moment it is said.
 */

/** The scope of its words, and the key of the number of what shipped. */
const SCOPE = "w";
export const SHIPPED_KEY = `${SCOPE}/n:done`;

export function livingSentence(state: DenState, view: SentenceView): Token[] {
  const now = survey(state);
  return finish(statements(say(state, now, view)), SCOPE);
}

function say(state: DenState, now: Survey, view: SentenceView): Clause[] {
  if (state.stopped)
    return [stopped(now, view), ...(view.aside ? [asideStatement(view.aside)] : [])];
  if (now.isEmpty)
    return [
      new Clause().say("there is no factory here yet"),
      new Clause().say("tell me what you want to build"),
    ];
  const opened = open(state, now, view);
  if (opened) return opened;
  const isDark = state.factory === "dark";
  const aside = view.aside ? [asideStatement(view.aside)] : [];
  if (state.draining) return [...aside, draining(state, now, view)];
  const news = newsStatement(now, view);
  if (news) return [...aside, news];

  const said = isDark ? darkStatement(state, now, view) : softwareStatement(now, view);
  const out = [...aside, said];
  if (now.resting.length) out.push(restingStatement(now, state.projects.length));
  if (view.aside) return out;
  // Said after what is being worked on, in the place of a number that can wait.
  if (now.mine && !isAboutYours(now)) out.push(mineClause(now.mine, view));
  else if (now.merged) out.push(shippedStatement(now, nounOf(said)));
  else if (!now.working.length && !now.mine)
    out.push(new Clause().say("nothing has shipped yet today"));
  if (!isDark) out.push(youStatement(now));
  return out;
}

/** What `view.opened` opens into, or null when it no longer means anything (its work moved on). */
function open(state: DenState, now: Survey, view: SentenceView): Clause[] | null {
  const id = view.opened?.id;
  if (!id) return null;
  if (id === "resting" && now.resting.length) return [restingStatement(now, state.projects.length)];
  if ((id === "g:done" || id === "g:own") && now.merged) return shippedOpened(now, view);
  if (id === "g:flight" && state.draining) return [draining(state, now, view)];
  if (id === "mine" && now.mine) {
    const others = now.working.length + now.checking.length;
    const more = new Clause("g:all")
      .slot("n:all", cardinal(others), { bind: true })
      .say(`more ${plural(others, "change is", "changes are")}`)
      .work("under way", ids(now.working));
    return [mineClause(now.mine, view), ...(others ? [more] : [])];
  }
  const clause =
    state.factory === "dark" ? darkOpened(state, now, view) : softwareOpened(now, view);
  return clause && [clause];
}

/** Nothing new starts; what is in flight is finished first. */
function draining(state: DenState, now: Survey, view: SentenceView): Clause {
  const works = [...(now.mine ? [now.mine] : []), ...now.working, ...now.checking];
  const isDark = state.factory === "dark";
  if (!works.length) return new Clause().say("nothing is left to finish, and everything stops");
  const then = new Clause().say(isDark ? "then it stops" : "then everything stops");
  const factory = new Clause("factory").say("the factory is");
  if (view.opened?.id === "g:flight")
    return join([
      isDark
        ? factory.add(doingList(works, view, { id: "flight", doing: "finishing" }))
        : agentsList(works, view, { id: "flight", done: "finished" }),
      then,
    ]);
  const count = (clause: Clause, noun: string) =>
    clause
      .slot("n:flight", cardinal(works.length), { bind: true })
      .slot("c:flight", plural(works.length, noun));
  const flight = new Clause("g:flight");
  if (isDark)
    return join([factory.add(count(flight.work("finishing", ids(works)), "change")), then]);
  count(flight, "thing").slot("v:flight", plural(works.length, "is", "are"));
  return join([flight.say("being").work("finished", ids(works)), then]);
}

function stopped(now: Survey, view: SentenceView): Clause {
  const clause = new Clause("stopped").slot("stopped", "stopped", {
    from: "stop",
    hair: !view.aside,
  });
  if (view.opened?.id !== "stopped") return clause;
  const held = now.held.length;
  const parts: Clause[] = [];
  if (held)
    parts.push(
      new Clause("stopped").say(
        `${cardinal(held)} ${plural(held, "change")} ${plural(held, "stands", "stand")} still`,
      ),
    );
  if (now.merged)
    parts.push(
      new Clause("stopped").say(
        `${cardinal(now.merged)} ${held ? "" : plural(now.merged, "change")} shipped today`,
      ),
    );
  return parts.length
    ? clause
        .end(",")
        .say("with")
        .add(join(parts, { loose: true }))
    : clause;
}

/** Whether the statement has already said what is being counted. */
const nounOf = (clause: Clause): string =>
  clause.tokens.some((token) => token.key?.startsWith("c:")) ? "said" : "";

/** Statements one after the other. The last one has no full stop here: that one is the switch. */
function statements(clauses: Clause[]): Clause {
  const out = new Clause();
  clauses.forEach((clause, i) => {
    if (i) {
      out.end(".");
      clause.capitalise();
    }
    out.add(clause);
  });
  return out;
}
