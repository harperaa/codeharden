import type { DenState, DenWork } from "../../model/engine";
import { plural, words } from "../../model/words";
import { clockText, type Day, minuteOf } from "./sky/day";

const DOING: Partial<Record<DenWork["step"], string>> = {
  intake: "being sorted",
  queued: "waiting for a free agent",
  analyze: "being planned",
  reproduce: "being reproduced",
  implement: "being built",
  review: "in review",
  merge: "waiting for its checks",
};

/** What stands under a title beside its star: where it is from and how it is, in a few words. */
export function aboutWork(work: DenWork, state: DenState, day: Day): string {
  const at = (time: number) => clockText(day, minuteOf(day, time));
  const name = work.number ? `${work.projectName} #${work.number}` : work.projectName;
  const since = work.trail.at(-1)?.from ?? work.createdAt;
  switch (work.state) {
    case "done": {
      if (work.finishedAt === null) return `${name}, shipped`;
      const asked = askedAt(work, state);
      const shipped = `shipped at ${at(work.finishedAt)}`;
      if (asked === null) return `${name}, ${shipped}`;
      // Asked for on an earlier day, a time alone would say the wrong thing.
      return asked < day.start
        ? `${name}, ${shipped}`
        : `${name}, asked for at ${at(asked)}, ${shipped}`;
    }
    case "dropped":
      return `${name}, dropped`;
    case "failed":
      return work.attempts
        ? `${name}, stopped after ${plural(work.attempts, "round")} of review`
        : `${name}, stopped`;
    case "needs":
      return since < day.start
        ? `${name}, waiting for you`
        : `${name}, waiting for you since ${at(since)}`;
    case "halted":
      return `${name}, standing still`;
    default: {
      const doing =
        work.state === "working" && work.doing ? lowerFirst(work.doing) : DOING[work.step];
      const round = work.attempts ? `, round ${words(work.attempts + 1)}` : "";
      return `${name}, ${doing ?? "in progress"}${round}`;
    }
  }
}

/** When you asked for it, if you did: the time of your sentence, not of the issue it became. */
function askedAt(work: DenWork, state: DenState): number | null {
  if (work.source !== "you") return null;
  const message = state.messages.find(({ id }) => id === work.fromMessage);
  if (message) return message.at;
  const asked = work.raw.askedFor;
  return asked ? Date.parse(asked.at) : work.createdAt;
}

const lowerFirst = (text: string) =>
  /^[A-Z][a-z]/.test(text) ? `${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;

/** What stands at the still point before anyone has said anything. Always true, never a message. */
export function firstWords(state: DenState): string {
  if (state.projects.length === 0) {
    return "None of your projects is a factory yet. You can still ask for anything here.";
  }
  const { merged } = state.today;
  const inFlight = state.works.filter((work) => work.finishedAt === null).length;
  if (merged === 0 && inFlight === 0) {
    return "The sky is still empty today. Say what you need, and it draws its first line.";
  }
  const parts = [];
  if (merged > 0)
    parts.push(
      `${words(merged, true)} ${merged === 1 ? "change has" : "changes have"} shipped today.`,
    );
  if (inFlight > 0)
    parts.push(
      `${words(inFlight, true)} ${inFlight === 1 ? "piece" : "pieces"} of work in flight.`,
    );
  return parts.join(" ");
}
