import type { DenProject, PipelineStep, WorkType } from "@codeden/contracts";
import type { DenNeed, DenState, DenWork } from "../model/engine";
import { sameWords } from "../model/phrases";
import { list, plural, words } from "../model/words";

/**
 * The orchestrator's side of the scripted conversation: plain answers made only from what is true
 * in the example right now. Nothing here reaches a model.
 */

const DOING: Partial<Record<PipelineStep, string>> = {
  queued: "waiting for a free agent",
  analyze: "being planned",
  reproduce: "being reproduced",
  implement: "being built",
  review: "in review",
  merge: "through review and waiting for its checks",
};

/** One piece of work in one sentence. */
function tell(work: DenWork): string {
  const name = `${work.title} (#${work.number}, ${work.projectName})`;
  if (work.state === "done") return `${name} has shipped.`;
  if (work.state === "dropped") return `#${work.number} was dropped.`;
  if (work.state === "failed")
    return `${name} stopped after ${plural(work.attempts, "round")} of review and needs you.`;
  if (work.need) return `${name} is waiting on your answer.`;
  if (work.state === "halted") return `${name} stands still while the factory is stopped.`;
  return `${name} is ${DOING[work.step]}${work.attempts ? `, on round ${work.attempts + 1}` : ""}.`;
}

function status(state: DenState): string {
  const { working, merged } = state.today;
  if (state.stopped)
    return `The factory is stopped. ${words(merged, true)} changes shipped today, and nothing will move until you say go.`;
  const busy = state.projects
    .filter((p) => state.works.some((w) => w.projectId === p.id && w.state === "working"))
    .map((p) => p.name);
  const waiting = state.works.find((w) => w.need);
  return [
    working
      ? `${words(working, true)} ${working === 1 ? "agent is" : "agents are"} working in ${list(busy)}.`
      : "No agents are working right now.",
    `${words(merged, true)} changes have shipped since midnight.`,
    waiting
      ? `${waiting.title} (#${waiting.number}) is waiting on you.`
      : "Nothing is waiting on you.",
  ].join(" ");
}

/** The scripted needs' answers in a person's own words, tried in order. */
const ANSWERS: Record<string, [RegExp, string][]> = {
  retry: [
    [/\b(retry|again|yes|yeah|sure|ok|okay|pin)\b/, "retry"],
    [/\b(drop|dismiss|no|forget|leave)\b/, "dismiss"],
  ],
  answer: [
    [/\bkeys?\b/, "key"],
    [/\b(ip|address|addresses)\b/, "ip"],
    [/^(yes|yeah|sure|ok|okay|your call|you decide|go with)/, "key"],
  ],
};

/** The option of a need that a sentence picks; null when it is about something else. */
export function optionMeant(need: DenNeed, text: string): string | null {
  if (/\?\s*$/.test(text)) return null;
  const exact = need.options.find((o) => sameWords(o.label, text));
  // A short sentence with the option's word in it; a long one is an answer of its own.
  const short = text.trim().split(/\s+/).length <= 6;
  const said = ANSWERS[need.kind]?.find(([word]) => short && word.test(text.toLowerCase()))?.[1];
  const id = exact?.id ?? said;
  return need.options.some((o) => o.id === id) ? (id ?? null) : null;
}

/** What the orchestrator says back to a sentence; null when it asks for new work. */
export function replyTo(text: string, state: DenState): string | null {
  const t = text.toLowerCase();
  const asking =
    /\?\s*$/.test(t) ||
    /^(what|how|why|who|when|which|where|is|are|did|does|do|any|show|tell|status)\b/.test(t);
  const number = /#?(\d{2,3})\b/.exec(t)?.[1];
  const work = number && state.works.find((w) => w.number === Number(number));
  if (work) return tell(work);
  if (/\b(shipped|merged|done today|finished|landed)\b/.test(t)) {
    const done = state.works
      .filter((w) => w.state === "done")
      .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
    const latest = done.slice(0, 3).map((w) => `${lower(w.title)} (#${w.number})`);
    return `${words(done.length, true)} changes since midnight. The latest three: ${list(latest)}.`;
  }
  if (/\b(waiting on me|needs? me|need from me|for me)\b/.test(t)) {
    const waiting = state.works.find((w) => w.need);
    return waiting ? tell(waiting) : "Nothing. The factory has what it needs.";
  }
  if (/\b(cost|spen[dt]|budget|money)\b/.test(t))
    return `$${state.today.spendUsd.toFixed(2)} so far today, of a $${state.today.budgetUsd} budget across three projects.`;
  if (asking || /^(hi|hello|hey|morning|good)\b/.test(t)) return status(state);
  if (t.trim().split(/\s+/).length < 3)
    return "Tell me a little more and I'll hand it to the right project.";
  return null;
}

const lower = (title: string) =>
  /^[A-Z][a-z]/.test(title) ? `${title[0]?.toLowerCase()}${title.slice(1)}` : title;

/** The title of the work a sentence asks for. */
export function titleFrom(text: string): string {
  const asked = text
    .trim()
    .replace(/[.!]+$/, "")
    .replace(
      /^(please|can you|could you|i want to|i'd like to|we need to|let's|let people|allow people to|make it possible to)\s+/i,
      "",
    );
  const title = `${asked[0]?.toUpperCase() ?? ""}${asked.slice(1)}`;
  return title.length > 64 ? `${title.slice(0, title.lastIndexOf(" ", 62))}…` : title;
}

export function typeFrom(text: string): WorkType {
  if (/\b(fix|broken|bug|crash|wrong|slow|fails?|doesn't|error)\b/i.test(text)) return "bug";
  if (/\b(docs?|document|explain|readme|help page)\b/i.test(text)) return "docs";
  return "feature";
}

/** Which of the example's three projects a sentence is about. */
export function projectFrom(text: string, projects: DenProject[]): DenProject {
  const t = text.toLowerCase();
  const named = projects.find((p) => t.includes(p.name.toLowerCase().split(" ")[0] ?? p.name));
  if (named) return named;
  const guess = /\b(api|endpoint|webhook|rate|token)\b/.test(t)
    ? projects[1]
    : /\b(notes?|notebook|reader|sync|markdown)\b/.test(t)
      ? projects[2]
      : projects[0];
  return (guess ?? projects[0]) as DenProject;
}
