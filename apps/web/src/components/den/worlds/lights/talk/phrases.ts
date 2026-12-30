import type { DenState, DenWork } from "../../../model/engine";
import { list, plural, words } from "../../../model/words";

const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** When the person asked for it, in the words of the sentence under a shipped title. */
export function askedAt(work: DenWork, state: DenState): string {
  const message = state.messages.find((m) => m.id === work.fromMessage);
  const at = message?.at ?? work.createdAt;
  if (at >= state.dayStart) return `You asked for this at ${timeOf(at)}`;
  const day = new Date(at).toLocaleDateString([], { weekday: "long" });
  return `You asked for this on ${day}`;
}

const DOING: Partial<Record<DenWork["step"], string>> = {
  intake: "being sorted",
  queued: "waiting for a free agent",
  analyze: "being planned",
  reproduce: "being reproduced",
  implement: "being built",
  review: "in review",
  merge: "waiting for its checks",
};

/** What is happening to a piece of work, in a few words, for whoever points at it. */
export function happening(work: DenWork): string {
  if (work.state === "failed") return work.need ? "stopped, waiting for you" : "stopped";
  if (work.need) return "waiting for your answer";
  if (work.state === "halted") return "standing still";
  const doing = work.doing ? work.doing.charAt(0).toLowerCase() + work.doing.slice(1) : null;
  const now = doing ?? DOING[work.step] ?? "in progress";
  return work.attempts ? `${now}, round ${words(work.attempts + 1)}` : now;
}

/** `happening`, after its number when it has one. */
export function labelLine(work: DenWork): string {
  return work.number ? `#${work.number}, ${happening(work)}` : happening(work);
}

/**
 * How things stand, for a person who has just come in or hasn't spoken for a while. Only what is
 * true now, so it is written again whenever that changes.
 */
export function standing(state: DenState): string {
  const { projects, today } = state;
  if (!projects.length)
    return "The hall is ready. No factory works here yet. Say what you would like to build.";
  if (state.stopped) {
    const { inFlight } = today;
    if (!inFlight) return "Everything stands still. Nothing was left half done.";
    const waits = inFlight === 1 ? "waits" : "wait";
    const amount = `${words(inFlight, true)} ${inFlight === 1 ? "piece" : "pieces"} of work`;
    return `Everything stands still. ${amount} ${waits} for you to say go.`;
  }
  const facts: string[] = [];
  if (today.merged) facts.push(`${plural(today.merged, "change")} shipped today`);
  if (today.working)
    facts.push(`${plural(today.working, "agent")} ${today.working === 1 ? "is" : "are"} working`);
  if (today.queued)
    facts.push(
      `${plural(today.queued, "piece")} of work ${today.queued === 1 ? "waits" : "wait"} for an agent`,
    );
  if (today.checking)
    facts.push(
      `${plural(today.checking, "piece")} of work ${today.checking === 1 ? "waits" : "wait"} for ${today.checking === 1 ? "its" : "their"} checks`,
    );
  if (today.needsYou)
    facts.push(
      `${plural(today.needsYou, "thing")} ${today.needsYou === 1 ? "waits" : "wait"} for you`,
    );
  if (!facts.length)
    return `Nothing is on the line today. Say what ${projects.length === 1 ? (projects[0]?.name ?? "it") : "a project"} should do next.`;
  const sentence = `${list(facts)}.`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
