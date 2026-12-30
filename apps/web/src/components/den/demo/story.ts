import type { DiscoveryArea, PipelineStep, WorkType } from "@codeden/contracts";
import type { ActivityKind, DenNeed, DenWork, WorkState } from "../model/engine";

/**
 * One invented day in three example factories: what the scripted engine plays (`engine.ts`).
 * Times in `SCRIPT` are seconds of the show. The clock on the wall (minutes since midnight)
 * follows `CLOCK`: the scenes run slowly and the hours between them sweep past.
 */
export const PROJECTS = [
  { id: "sf", name: "Storefront", mode: "dark_factory", budgetUsd: 30, spentUsd: 6.8 },
  { id: "at", name: "Atlas API", mode: "software_factory", budgetUsd: 20, spentUsd: 4.1 },
  { id: "fn", name: "Fieldnotes", mode: "dark_factory", budgetUsd: 15, spentUsd: 3.3 },
] as const;

/** [second of the show, minute of the day]. */
export const CLOCK: [number, number][] = [
  [0, 400],
  [30, 425],
  [36, 605],
  [84, 650],
  [88, 684],
  [116, 700],
  [121, 790],
  [140, 796],
  [146, 938],
  [176, 950],
  [181, 1085],
  [214, 1095],
  [219, 1290],
  [100_000, 1390],
];

export const DEMO_SCENES = [
  { id: "quiet", at: 0, title: "A quiet morning" },
  { id: "busy", at: 36, title: "A busy hour" },
  { id: "needs", at: 88, title: "Something needs you" },
  { id: "merge", at: 121, title: "A merge" },
  { id: "failure", at: 146, title: "A failure" },
  { id: "stop", at: 181, title: "The kill switch" },
  { id: "night", at: 219, title: "Evening" },
] as const;
export type DemoSceneId = (typeof DEMO_SCENES)[number]["id"];

/** One stay in a step, in minutes of the day. */
interface Stay {
  step: PipelineStep;
  state: WorkState;
  from: number;
  to: number | null;
}

/** Work that is already there when the day opens. */
export interface OpeningWork {
  id: string;
  number: number;
  type: WorkType;
  title: string;
  source: DenWork["source"];
  step: PipelineStep;
  state: WorkState;
  attempts: number;
  createdAt: number;
  finishedAt: number | null;
  trail: Stay[];
}

/** Shipped overnight, in minutes: filed, taken, first step ended, built, reviewed, merged. */
type Night = [
  id: string,
  type: WorkType,
  title: string,
  filed: number,
  taken: number,
  firstDone: number | null,
  built: number,
  reviewed: number | null,
  merged: number,
  revised?: boolean,
];
const NIGHT: Night[] = [
  ["fn-33", "docs", "Explain offline sync", 12, 20, null, 48, null, 60],
  ["sf-139", "feature", "Product search with filters", 3, 5, 28, 84, 118, 130],
  ["sf-141", "feature", "Saved addresses at checkout", 30, 40, 66, 128, 188, 205, true],
  ["at-81", "bug", "Health check times out under load", 62, 70, 92, 138, 166, 175],
  ["sf-144", "bug", "Sticky cart bar covers the footer", 86, 90, 99, 120, 134, 140],
  ["fn-36", "bug", "Notes lose their order after a sync", 120, 135, 160, 205, 258, 270, true],
  ["sf-147", "bug", "Footer links point to the old site", 181, 185, 191, 208, 224, 230],
  ["at-84", "feature", "Cursor paging for orders", 190, 200, 231, 296, 334, 345],
  ["fn-38", "feature", "Export a notebook as Markdown", 236, 250, 275, 338, 371, 380],
];

const numberOf = (id: string) => Number(id.split("-")[1]);

function shippedOvernight(night: Night): OpeningWork {
  const [id, type, title, filed, taken, firstDone, built, reviewed, merged, revised] = night;
  const trail: Stay[] = [{ step: "queued", state: "waiting", from: filed, to: taken }];
  let at = taken;
  const add = (step: PipelineStep, state: WorkState, to: number) => {
    trail.push({ step, state, from: at, to });
    at = to;
  };
  if (firstDone) add(type === "bug" ? "reproduce" : "analyze", "working", firstDone);
  if (revised) {
    // Built once, sent back by the review, and built again.
    const first = at + (built - at) * 0.55;
    add("implement", "working", first);
    add("review", "working", first + (built - first) * 0.4);
  }
  add("implement", "working", built);
  if (reviewed) add("review", "working", reviewed);
  add("merge", "checking", merged);
  return {
    id,
    number: numberOf(id),
    type,
    title,
    source: id.startsWith("at") ? "issue" : "scout",
    step: "done",
    state: "done",
    attempts: revised ? 1 : 0,
    createdAt: filed,
    finishedAt: merged,
    trail,
  };
}

export const OPENING: OpeningWork[] = [
  ...NIGHT.map(shippedOvernight),
  {
    id: "sf-148",
    number: 148,
    type: "bug",
    title: "Keep the cart when a session expires",
    source: "issue",
    step: "review",
    state: "working",
    attempts: 0,
    createdAt: 318,
    finishedAt: null,
    trail: [
      { step: "queued", state: "waiting", from: 318, to: 322 },
      { step: "reproduce", state: "working", from: 322, to: 340 },
      { step: "implement", state: "working", from: 340, to: 391 },
      { step: "review", state: "working", from: 391, to: null },
    ],
  },
  {
    id: "fn-41",
    number: 41,
    type: "docs",
    title: "Document the export format",
    source: "scout",
    step: "implement",
    state: "working",
    attempts: 0,
    createdAt: 384,
    finishedAt: null,
    trail: [
      { step: "queued", state: "waiting", from: 384, to: 388 },
      { step: "implement", state: "working", from: 388, to: null },
    ],
  },
  {
    id: "at-88",
    number: 88,
    type: "feature",
    title: "Rate limits for public endpoints",
    source: "issue",
    step: "queued",
    state: "waiting",
    attempts: 0,
    createdAt: 395,
    finishedAt: null,
    trail: [{ step: "queued", state: "waiting", from: 395, to: null }],
  },
];

export const HELLO =
  "Good morning. Nine changes shipped overnight, two agents are still working, and nothing is waiting on you.";

/** What a script line asks the person, without the id the engine gives it. */
export type StoryNeed = Pick<DenNeed, "kind" | "question" | "detail" | "options">;

export interface FileLine {
  type: "file";
  id: string;
  number: number;
  workType: WorkType;
  title: string;
  source: DenWork["source"];
  /** The spoken line it came from (`SayLine.tag`). */
  fromTag?: string;
}

/** Everything the script can make happen. `t`: seconds of the show. */
export type ScriptLine = { t: number } & (
  | FileLine
  | { type: "step"; id: string; to: PipelineStep }
  | { type: "merged"; id: string }
  | { type: "need"; id: string; need: StoryNeed; text: string }
  | { type: "failed"; id: string; attempts: number; need: StoryNeed; text: string }
  | {
      type: "scout";
      project: string;
      phase: "planning" | "reviewing" | "filing" | null;
      areas?: DiscoveryArea[];
    }
  | { type: "found"; project: string }
  | { type: "say"; text: string; tag?: string }
  | { type: "reply"; text: string; needs?: string }
  | { type: "answer"; id: string; option: string }
  | { type: "askStop" }
  | { type: "stop"; how: "drain" | "now" }
  | { type: "resume" }
);

const file = (
  t: number,
  id: string,
  workType: WorkType,
  title: string,
  source: DenWork["source"],
  fromTag?: string,
): ScriptLine => ({ t, type: "file", id, number: numberOf(id), workType, title, source, fromTag });
const step = (t: number, id: string, to: PipelineStep): ScriptLine => ({ t, type: "step", id, to });
const merged = (t: number, id: string): ScriptLine => ({ t, type: "merged", id });
const found = (t: number, project: string): ScriptLine => ({ t, type: "found", project });
const scout = (
  t: number,
  project: string,
  phase: "planning" | "reviewing" | "filing" | null,
  areas?: DiscoveryArea[],
): ScriptLine => ({ t, type: "scout", project, phase, areas });

export const SCRIPT: ScriptLine[] = [
  // A quiet morning: two agents finish the night's work.
  step(10, "sf-148", "merge"),
  merged(17, "sf-148"),
  step(24, "fn-41", "merge"),
  merged(30.4, "fn-41"),
  // The hours sweep past; Storefront's scout files work and people add issues.
  scout(30.8, "sf", "planning"),
  scout(31.6, "sf", "reviewing", ["ux", "performance", "docs"]),
  step(32, "at-88", "analyze"),
  found(32.4, "sf"),
  file(32.8, "at-90", "bug", "Refund totals round the wrong way", "issue"),
  found(33.2, "sf"),
  file(33.5, "fn-43", "feature", "Dark mode for the reader", "issue"),
  scout(33.8, "sf", "filing"),
  file(34.2, "sf-155", "feature", "Show delivery dates at checkout", "scout"),
  file(34.7, "sf-156", "bug", "Product pages load slowly on phones", "scout"),
  file(35.2, "sf-158", "docs", "Explain gift cards in the help centre", "scout"),
  scout(35.6, "sf", null),
  file(35.7, "fn-44", "bug", "Search misses words with accents", "issue"),
  // A busy hour.
  step(36.2, "sf-155", "analyze"),
  step(36.8, "sf-156", "reproduce"),
  step(37.3, "at-88", "implement"),
  step(38, "at-90", "reproduce"),
  step(39, "fn-43", "analyze"),
  step(41, "fn-44", "reproduce"),
  step(42.5, "sf-158", "implement"),
  { t: 44, type: "say", text: "Let people save a cart and come back to it later.", tag: "carts" },
  {
    t: 45.2,
    type: "reply",
    text: "On it. I've given that to Storefront as #164. An agent is free, so it starts right away.",
  },
  file(47.4, "sf-164", "feature", "Save a cart and come back to it later", "you", "carts"),
  step(50, "sf-164", "analyze"),
  step(52, "at-90", "implement"),
  step(54, "sf-156", "implement"),
  step(56, "sf-155", "implement"),
  step(58, "sf-158", "merge"),
  step(60, "fn-43", "implement"),
  merged(61.5, "sf-158"),
  step(63, "at-90", "review"),
  step(66, "sf-164", "implement"),
  step(68.5, "at-90", "implement"),
  step(70, "fn-44", "implement"),
  step(74, "at-90", "review"),
  step(76, "sf-156", "review"),
  step(78, "at-90", "merge"),
  merged(81.5, "at-90"),
  step(85, "sf-156", "merge"),
  merged(87, "sf-156"),
  // Something needs you.
  {
    t: 91,
    type: "need",
    id: "at-88",
    need: {
      kind: "answer",
      question: "Should the rate limit count per API key, or per IP address?",
      detail:
        "Keys are fairer to offices that share one address. Public endpoints without a key would fall back to the address.",
      options: [
        { id: "key", label: "Per API key", primary: true },
        { id: "ip", label: "Per IP address" },
      ],
    },
    text: "Atlas API needs a decision before it can go on with rate limits (#88). Should the limit count per API key, or per IP address? I'd go with keys: they're fairer to offices that share one address.",
  },
  step(97, "fn-44", "review"),
  step(102, "sf-155", "review"),
  step(105, "fn-43", "review"),
  { t: 111, type: "answer", id: "at-88", option: "key" },
  step(116.6, "fn-44", "merge"),
  step(117.2, "sf-155", "implement"),
  step(117.6, "at-88", "review"),
  merged(118.4, "fn-44"),
  step(119, "fn-43", "merge"),
  step(119.6, "sf-164", "review"),
  merged(120.5, "fn-43"),
  // A merge: the sentence typed in the morning is now on main.
  step(124, "sf-164", "merge"),
  merged(128, "sf-164"),
  {
    t: 130,
    type: "reply",
    needs: "sf-164",
    text: "Saved carts just shipped. You asked for it at 10:12, so that was three hours from your message to main.",
  },
  step(134, "at-88", "merge"),
  merged(137.5, "at-88"),
  // The afternoon.
  step(140.6, "sf-155", "review"),
  scout(141, "fn", "reviewing", ["ux", "bugs"]),
  file(141.6, "sf-167", "feature", "Remember the last payment method", "issue"),
  step(142.2, "sf-155", "implement"),
  file(142.8, "at-93", "docs", "Describe the new rate limits", "issue"),
  scout(143.2, "fn", "filing"),
  file(143.6, "fn-46", "bug", "Attachments open twice", "scout"),
  scout(143.9, "fn", null),
  step(144, "sf-155", "review"),
  step(144.6, "fn-46", "reproduce"),
  step(145.2, "sf-167", "analyze"),
  step(145.7, "at-93", "implement"),
  // A failure.
  {
    t: 151,
    type: "failed",
    id: "sf-155",
    attempts: 3,
    need: {
      kind: "retry",
      question: "Try delivery dates again with the test clock pinned to UTC?",
      detail: "The date test passes here and fails in time zones west of UTC.",
      options: [
        { id: "retry", label: "Try again", primary: true },
        { id: "dismiss", label: "Drop it" },
      ],
    },
    text: "Delivery dates at checkout (#155) stopped after three rounds of review. Its date test fails in time zones west of UTC. I'd try again with the test clock pinned to UTC. Shall I?",
  },
  step(157, "fn-46", "implement"),
  step(161, "sf-167", "implement"),
  { t: 169, type: "answer", id: "sf-155", option: "retry" },
  step(172, "at-93", "merge"),
  merged(175, "at-93"),
  step(177, "fn-46", "review"),
  step(178, "fn-46", "merge"),
  step(178.6, "sf-155", "review"),
  merged(179.6, "fn-46"),
  step(180.4, "sf-167", "review"),
  // The kill switch.
  { t: 186, type: "say", text: "Stop everything." },
  { t: 187, type: "askStop" },
  { t: 191, type: "stop", how: "now" },
  { t: 205, type: "say", text: "Okay, carry on." },
  { t: 206, type: "resume" },
  // Evening.
  step(214.6, "sf-155", "merge"),
  step(215.2, "sf-167", "merge"),
  merged(216, "sf-155"),
  merged(217, "sf-167"),
  file(217.4, "fn-48", "docs", "List the keyboard shortcuts", "scout"),
  file(217.9, "sf-170", "feature", "Gift wrapping at checkout", "issue"),
  step(218.4, "fn-48", "implement"),
  step(218.8, "sf-170", "analyze"),
];

/** What an agent does with its hands in each step: [kind, words, weight 0..1]. */
export const HANDS: Partial<Record<PipelineStep, [ActivityKind, string, number][]>> = {
  analyze: [
    ["read", "Reading the design notes", 0.3],
    ["search", "Looking for similar code", 0.35],
    ["think", "Writing the spec", 0.2],
  ],
  reproduce: [
    ["run", "Running the failing case", 1],
    ["read", "Reading the bug report", 0.3],
    ["edit", "Writing a test that fails", 0.6],
  ],
  implement: [
    ["edit", "Writing code", 0.65],
    ["edit", "Changing two files", 0.7],
    ["run", "Running the tests", 1],
    ["read", "Checking its own work", 0.3],
    ["search", "Finding every caller", 0.35],
  ],
  review: [
    ["read", "Reading the changes", 0.35],
    ["run", "Running the checks", 1],
    ["think", "Weighing an edge case", 0.2],
  ],
};
