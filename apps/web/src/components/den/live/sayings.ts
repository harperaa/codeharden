import {
  type DenProject,
  type DenResumeResult,
  type DenStopResult,
  type ErrorInfo,
  type InboxItem,
  isBudgetPause,
  withoutBidi,
} from "@codeden/contracts";
import type { DenLink, DenState } from "../model/engine";
import { list, plural, words } from "../model/words";

/**
 * What the Den says by itself, without the orchestrator: plain sentences made only from what is
 * true right now. They are shown and never sent to a model.
 */

/** Something the Den says, with the way on in it. */
export interface Said {
  text: string;
  links: DenLink[];
}

export const only = (text: string): Said => ({ text: withoutBidi(text), links: [] });

/** The last time `said` has these `words`, they lead to `href`. */
function leading(said: string, words: string, href: string): Said {
  const text = withoutBidi(said);
  const start = text.lastIndexOf(words);
  return { text, links: start < 0 ? [] : [{ start, end: start + words.length, href }] };
}

/** Several things said in one go. */
export function together(...said: readonly Said[]): Said {
  const all: Said = { text: "", links: [] };
  for (const { text, links } of said) {
    const at = all.text ? all.text.length + 1 : 0;
    all.text = all.text ? `${all.text} ${text}` : text;
    all.links.push(...links.map((l) => ({ ...l, start: l.start + at, end: l.end + at })));
  }
  return all;
}

const factoryPage = (projectId: string) => `/projects/${projectId}?tab=factory`;

/** A factory that paused by itself, and why. */
export type Paused = DenResumeResult["paused"][number];

export const pausedOf = (projects: readonly DenProject[]): Paused[] =>
  projects.flatMap(({ id, name, loopState, pausedReason: reason }) =>
    loopState === "paused" && reason ? [{ id, name, reason }] : [],
  );

/** Whether only the person can end the pause: one for the daily budget ends by itself. */
export const waitsForPerson = ({ reason }: Paused): boolean => !isBudgetPause(reason);

/** That a factory is paused, and what ends it. */
export function pausedLine(paused: Paused, is = "is"): Said {
  const { id, name, reason } = paused;
  if (!waitsForPerson(paused))
    return leading(
      `${name} has used up its budget for today, so new work waits until tomorrow. Its page has the figures.`,
      "Its page",
      factoryPage(id),
    );
  return leading(
    `${name} ${is} paused: ${reason.replace(/[.\s]+$/, "")}. You can resume it on its page.`,
    "its page",
    factoryPage(id),
  );
}

/** What the person's own sessions ask, which the Den only tells of, and the way there. */
export function elsewhereLine(waiting: readonly InboxItem[]): Said {
  const [first] = waiting;
  const one = waiting.length === 1 ? first : undefined;
  const place = one?.sessionId ? "one of your own sessions" : "your inbox";
  const words = one
    ? `${one.kind === "approval" ? "An approval" : "A question"} waits for you in ${place}.`
    : `${plural(waiting.length, "thing waits", "things wait")} for you in ${place}.`;
  const sentence = `${words[0]?.toUpperCase()}${words.slice(1)}`;
  return leading(sentence, place, one?.sessionId ? `/sessions/${one.sessionId}` : "/inbox");
}

/**
 * How things stand, for an opening without a conversation from the last while. `isMoreElsewhere`:
 * something waits for the person that the Den doesn't ask about. It begins with a greeting, or with
 * where they have just gone.
 */
export function statusLine(
  state: DenState,
  isMoreElsewhere = false,
  opener = greeting(state.now),
): string {
  const { merged, working, needsYou, queued } = state.today;
  const shipped =
    merged > 0
      ? `${words(merged, true)} ${merged === 1 ? "change" : "changes"} shipped today`
      : null;
  if (state.stopped)
    return `The factory is stopped.${shipped ? ` ${shipped}.` : ""} Nothing moves until you start it again.`;
  const agents =
    working > 0
      ? `${plural(working, "agent is", "agents are")} working`
      : "no agents are working right now";
  // A pause that waits for the person has its own line, right after this one.
  const pauses = pausedOf(state.projects).filter(waitsForPerson).length;
  const asked = needsYou - pauses;
  const waiting =
    asked > 0
      ? `${plural(asked, "thing waits", "things wait")} for you`
      : isMoreElsewhere
        ? "nothing here is waiting on you"
        : "nothing is waiting on you";
  const sentence = list([
    ...(shipped ? [shipped] : []),
    agents,
    ...(asked > 0 || pauses === 0 ? [waiting] : []),
  ]);
  const next = working === 0 && queued > 0 ? ` ${words(queued, true)} waiting to start.` : "";
  return `${opener}. ${sentence[0]?.toUpperCase()}${sentence.slice(1)}.${next}`;
}

function greeting(now: number): string {
  const hour = new Date(now).getHours();
  if (hour < 5 || hour >= 18) return "Good evening";
  return hour < 12 ? "Good morning" : "Good afternoon";
}

/** The one factory that is meant, while there are others. */
export interface OnlyOne {
  name: string;
  /** Whether others go on. */
  othersRun: boolean;
}

export function whichStop(inFlight: number, one: OnlyOne | null = null): string {
  const where = one ? ` in ${withoutBidi(one.name)}` : "";
  if (inFlight === 0)
    return `Nothing is in flight${where} right now. Shall I stop ${one ? "it" : "the factory"}?`;
  const pieces = inFlight === 1 ? "one piece" : `${words(inFlight)} pieces`;
  return `Shall I let the ${pieces} of work in flight${where} finish first, or stop right now?`;
}

/** What the kill switches answered, or that nobody did, so nobody knows what they did. */
export type StopResult = DenStopResult & { unreachable: boolean };
export type ResumeResult = DenResumeResult & { unreachable: boolean };

export function stoppedLine(result: StopResult, one: OnlyOne | null = null): Said {
  const { halted, inFlight, draining, failed, stillRunning, unreachable } = result;
  if (unreachable)
    return only(
      "I can't reach CodeDen right now, so the factory may still be running. Try again once it is back.",
    );
  if (failed.length > 0)
    return only(
      `${list(failed)} didn't stop. Try again, or use the kill switch on its page: open the cog, then Its page.`,
    );
  if (draining)
    return only(
      `Nothing new will start${one ? ` in ${one.name}` : ""}. I'll stop ${one ? "it " : ""}when the ${words(inFlight)} in flight ${inFlight === 1 ? "is" : "are"} done.${carryOn(one)}`,
    );
  if (stillRunning.length > 0) return exceptLine(stillRunning);
  const stopped = `${one ? one.name : "Everything"} has stopped.`;
  if (halted === 0) return only(`${stopped}${carryOn(one)}`);
  const agents = halted === 1 ? "One agent was" : `${words(halted, true)} agents were`;
  return only(
    `${stopped} ${agents} at work; what they were building goes back to the queue, and open pull requests stay open.${carryOn(one)}`,
  );
}

/** Said, because "stop" sounds like all of them. */
const carryOn = (one: OnlyOne | null): string =>
  one?.othersRun ? " Your other factories carry on." : "";

/** Said at once: what came of it follows when the last agent is gone. */
export const STOPPING = "Nothing new will start, and the agents at work are being stopped.";

/** Where agents are still at work although everything was told to stop. */
export type StillRunning = DenStopResult["stillRunning"];

/** Nothing when a project wasn't told to stop, or when the last agent has stopped. */
export function stillRunningIn(projects: readonly DenProject[]): StillRunning {
  const isRunning = (p: DenProject) =>
    p.loopState !== "stopped" && !p.killSwitch && p.stillRunning.length === 0;
  if (projects.some(isRunning)) return [];
  return projects.flatMap(({ id, name, stillRunning: sessions }) =>
    sessions.length > 0 ? [{ id, name, sessions }] : [],
  );
}

/** A stop that is under way, for whoever comes in the middle of it. */
export function toGoLine(running: StillRunning): string {
  const agents = running.reduce((sum, { sessions }) => sum + sessions.length, 0);
  return `Everything is being stopped, with ${plural(agents, "agent")} to go.`;
}

/** Never "everything has stopped" while an agent works: which ones do, and the way to them. */
export function exceptLine(running: StillRunning): Said {
  const agents = running.map(
    ({ name, sessions }) => `${plural(sessions.length, "agent")} in ${name}`,
  );
  const them = running.length === 1 && running[0]?.sessions.length === 1 ? "it" : "them";
  const { text } = only(
    `Everything has stopped, except ${list(agents)}. I keep trying to stop ${them}, and nothing else starts on the same work.`,
  );
  let from = 0;
  const links = running.map(({ id, sessions }, i): DenLink => {
    const words = withoutBidi(agents[i] ?? "");
    const start = text.indexOf(words, from);
    from = start + words.length;
    const href = sessions.length === 1 ? `/sessions/${sessions[0]}` : factoryPage(id);
    return { start, end: from, href };
  });
  return { text, links };
}

/** After `exceptLine`, once it is true without the exception. */
export const LAST_STOPPED = "The last agent has stopped too, so now everything stands still.";

export const drainedLine = (one: OnlyOne | null): string =>
  `The work in flight is done, and ${one ? one.name : "everything"} has stopped.`;
/** A drain that somebody cut short, somewhere else than here. */
export const cutShortLine = (one: OnlyOne | null): string =>
  `${one ? one.name : "Everything"} has stopped, before the work in flight was done.`;

export function resumedLine(result: ResumeResult): Said {
  const { running, paused, stayed, failed, unreachable } = result;
  if (unreachable)
    return only(
      "I can't reach CodeDen right now, so the factory may still be stopped. Try again once it is back.",
    );
  if (failed.length > 0)
    return only(
      `${list(failed)} didn't start again. Try once more, or look on its page: open the cog, then Its page.`,
    );
  const again =
    running.length > 0
      ? [only(`${list(running)} ${running.length === 1 ? "is" : "are"} running again.`)]
      : [];
  const still = paused.map((p) => pausedLine(p, "stays"));
  // Said, because "go" sounds like all of them.
  const left = stayed.map(({ id, name }) =>
    leading(
      `${name} was told to stop in the full app, so that stands. You can start it again on its page.`,
      "its page",
      factoryPage(id),
    ),
  );
  const all = [...again, ...still, ...left];
  return all.length > 0 ? together(...all) : only("Running again.");
}

/** "15:30", or "Friday 09:00" on another day. */
function clock(iso: string): string {
  const at = new Date(iso);
  const isToday = at.toDateString() === new Date().toDateString();
  const time = { hour: "2-digit", minute: "2-digit", hour12: false } as const;
  return at.toLocaleString([], isToday ? time : { weekday: "long", ...time });
}

const PROVIDERS = "/settings/providers";
/** Why whoever they talk to didn't answer, and what helps. `chat`: the page of that conversation. */
export function failedLine(error: ErrorInfo | null, partner: string, chat: string): Said {
  const failed = `${partner.charAt(0).toUpperCase()}${partner.slice(1)} couldn't answer`;
  switch (error?.kind) {
    case "usage_limit": {
      // By the clock: this stays in the conversation, where "in an hour" would soon be wrong.
      const again = error.retryAt
        ? `It can work again from ${clock(error.retryAt)}. Until then you`
        : "You";
      return leading(
        `${failed}: its agent has reached its usage limit. ${again} can choose another one for it in Settings.`,
        "Settings",
        PROVIDERS,
      );
    }
    case "auth":
      return leading(
        `${failed}: its agent is signed out. Sign it in again on the computer CodeDen runs on, or choose another one for it in Settings, and then say that once more.`,
        "Settings",
        PROVIDERS,
      );
    case "setup":
      return leading(
        `${failed}: its agent has to be updated first. You can do that in Settings.`,
        "Settings",
        PROVIDERS,
      );
    case "context_full":
      return leading(
        `${failed}: this conversation has become too long for its agent. Start a fresh one from the menu of its chat.`,
        "its chat",
        chat,
      );
    case "transient":
      return {
        text: `${failed}: its agent was too busy or lost its connection. Say that once more in a moment.`,
        links: [],
      };
    default: {
      const why = error?.message
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[.\s]+$/, "");
      return leading(
        `${failed}${why ? `. The reason it gave: ${why}` : ""}. Say that once more, or look at its chat.`,
        "its chat",
        chat,
      );
    }
  }
}
