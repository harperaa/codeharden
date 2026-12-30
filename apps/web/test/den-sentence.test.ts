import type { DenItem, DenProject, PipelineStep } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { emptyState } from "@/components/den/model/empty-state";
import type { DenNeed, DenState, DenWork, WorkState } from "@/components/den/model/engine";
import { livingSentence } from "@/components/den/worlds/sentence/grammar/sentence";
import { textOf } from "@/components/den/worlds/sentence/grammar/tokens";
import { PLAIN_VIEW, type SentenceView } from "@/components/den/worlds/sentence/grammar/view";

/** The sentence is all some people read of their factories, so what it says has to be true. */
function works(count: number, step: PipelineStep, state: WorkState, more: Partial<DenWork> = {}) {
  return Array.from(
    { length: count },
    (_, i): DenWork => ({
      id: `${step}-${state}-${more.source ?? "issue"}-${i}`,
      number: i + 1,
      title: "Rate limits for public endpoints",
      type: "feature",
      projectId: "p",
      projectName: "Storefront",
      source: "issue",
      fromMessage: null,
      step,
      state,
      place: 0,
      attempts: 0,
      need: null,
      doing: null,
      seed: 0,
      createdAt: 0,
      finishedAt: state === "done" ? i : null,
      trail: [],
      raw: {} as DenItem,
      ...more,
    }),
  );
}

function say(
  factory: DenState["factory"],
  all: DenWork[],
  { view = {}, ...change }: Partial<DenState> & { view?: Partial<SentenceView> } = {},
): string {
  const state: DenState = {
    ...emptyState(),
    factory,
    projects: [
      { id: "p", name: "Storefront", loopState: "building", killSwitch: false },
    ] as DenProject[],
    works: all,
    ...change,
  };
  state.today = { ...state.today, merged: all.filter((work) => work.state === "done").length };
  return `${textOf(livingSentence(state, { ...PLAIN_VIEW, ...view }))}.`;
}
const need: DenNeed = {
  id: "n",
  kind: "answer",
  workId: null,
  question: "Which one?",
  detail: null,
  options: [],
  freeText: true,
};

/** Only the counts and what waits: how the sentence is worded is nobody's contract. */
describe("the living sentence", () => {
  const busy = (needs: number) => [
    ...works(18, "implement", "working"),
    ...works(12, "analyze", "working"),
    ...works(10, "review", "working"),
    ...works(104, "done", "done"),
    ...works(needs, "implement", "needs", { need }),
  ];

  it("counts everything in flight and everything that shipped", () => {
    expect(say("dark", busy(0))).toMatch(/\bforty\b.*\bhundred and four\b/i);
    expect(say("dark", busy(0), { view: { opened: { id: "g:all" } } })).toMatch(
      /\btwelve\b.*\beighteen\b.*\bten\b/i,
    );
  });

  it("never leaves out what waits for the person, whatever else it has to say", () => {
    expect(say("software", busy(2))).toMatch(/\btwo\b[^.]* need you/i);
    expect(say("software", busy(0))).not.toMatch(/\b(one|two)\b[^.]* needs? you/i);
    for (const factory of ["dark", "software"] as const)
      for (const state of [{}, { stopped: true }, { draining: true }]) {
        const waiting = say(factory, busy(2), { ...state, view: { aside: 2 } });
        expect(waiting).toMatch(/\btwo\b[^.]* waiting for you/i);
      }
  });
});
