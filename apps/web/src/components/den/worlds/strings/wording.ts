import type { DenState, DenWork } from "../../model/engine";
import { plural, words } from "../../model/words";

/** The few things this world says itself. All of them only repeat what the state says. */

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

const STEP: Partial<Record<DenWork["step"], string>> = {
  intake: "Being sorted",
  queued: "Waiting for a free agent",
  analyze: "Being planned",
  reproduce: "Being reproduced",
  implement: "Being built",
  review: "In review",
  merge: "Waiting for its checks",
};

function happening(work: DenWork): string {
  switch (work.state) {
    case "done":
      return work.finishedAt ? `Shipped at ${clock.format(work.finishedAt)}` : "Shipped";
    case "needs":
      return "Waiting on your answer";
    case "failed":
      return work.need ? "Stopped, and waiting on you" : "Stopped";
    case "halted":
      return "Standing still";
    case "waiting":
      return STEP[work.step] ?? "Waiting";
    default:
      return work.doing ?? STEP[work.step] ?? "In progress";
  }
}

/** Under a title: which one it is and what is happening to it. */
export function detailOf(work: DenWork): string {
  const name = work.number ? `#${work.number}, ${work.projectName}` : work.projectName;
  return `${name}. ${happening(work)}`;
}

/** What stands in the opening before anyone has said anything. */
export function greeting(state: DenState): string {
  const { merged, working, needsYou } = state.today;
  if (!state.projects.length)
    return "There is no factory yet. Say what you would like to build, and we'll start there.";
  if (state.stopped) return "The factory is stopped. Nothing moves until you start it again.";
  const shipped = merged
    ? `${plural(merged, "change")} shipped today`
    : "nothing has shipped yet today";
  const agents = working
    ? `${plural(working, "agent")} ${working === 1 ? "is" : "are"} working`
    : "no agent is working";
  const waiting = needsYou
    ? `${words(needsYou)} ${needsYou === 1 ? "piece of work waits" : "pieces of work wait"} on you`
    : "nothing waits on you";
  const sentence = `${shipped}, ${agents}, and ${waiting}.`;
  return `${sentence[0]?.toUpperCase()}${sentence.slice(1)}`;
}
