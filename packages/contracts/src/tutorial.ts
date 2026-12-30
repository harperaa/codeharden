import { z } from "zod";
import { Id, Timestamp } from "./common";
import { RepositoryName, RepositoryProposal, RepositoryVisibility } from "./factory-setup";
import { BillingMode } from "./usage";

/**
 * The factory tutorial (§13, the Den): a short, real walk from nothing to a running dark factory
 * with a small to-do app. The server keeps where it is (`Tutorial`) and moves it on only when
 * something really happened or the person answered; the UI turns that into words. What the guide
 * says is CodeDen's own fixed copy, kept as moments here and never as an agent's message.
 */

/**
 * The steps, in order. The ones that wait for the person: `offer`, `vision`, `repository`, `ask`,
 * `look`, `dark`, `stopped`, `leave` and `end`. The others wait for something to happen: `ready` for
 * what is missing on this computer, `switch_on` for the factory and the app to run, `change` for the
 * person's change to be live, `scout` for its first finding, `stop` for the factory to be stopped.
 * `dark` also ends when the person switches the project to a dark factory in its settings.
 * `repository` is their choice of where the app's work is kept: a repository on GitHub, which is
 * recommended and never required, or this computer (§9, Local projects).
 */
export const TUTORIAL_STEPS = [
  "offer",
  "ready",
  "vision",
  "repository",
  "switch_on",
  "ask",
  "change",
  "look",
  "dark",
  "scout",
  "stop",
  "stopped",
  "leave",
  "end",
] as const;
export const TutorialStep = z.enum(TUTORIAL_STEPS);
export type TutorialStep = z.infer<typeof TutorialStep>;

/**
 * `active`: going on. `left`: put aside part way, to be picked up again. `ended`: finished.
 * `declined`: the offer was turned down, so nothing was ever made.
 */
export const TutorialStatus = z.enum(["active", "left", "ended", "declined"]);
export type TutorialStatus = z.infer<typeof TutorialStatus>;

/** What the person is told before anything exists. Their yes covers this and nothing else. */
export const TutorialOffer = z.object({
  /** The app's name, also the project's. */
  name: z.string().min(1),
  /** The new folder on this computer. */
  folder: z.string().min(1),
  /** What the factory may spend in a day, in USD, before it starts nothing new. */
  dailyBudgetUsd: z.number().positive(),
  /** What finishing the work under way can cost on top, roughly. */
  overUsd: z.number().nonnegative().default(3),
  /** The same in tokens: whichever comes first. The dollars don't see agents without a price. */
  dailyTokens: z.int().positive().default(10_000_000),
  /** Which of their agents no price is known for, so only the tokens count. */
  unpriced: z.array(z.string()).default([]),
  /** Roughly how long it takes, in minutes: an estimate, since it depends on their agents. */
  minutes: z.int().positive(),
  minutesUpTo: z.int().positive().default(30),
  /** The person's own agents that would do the work, by name; empty while none is ready. */
  agents: z.array(z.string()),
  /**
   * Who of them builds, reviews and scouts, with the model where one was chosen; null while that
   * isn't known. It follows the settings for as long as the offer stands.
   */
  crew: z
    .object({ builder: z.string(), reviewer: z.string().nullable(), scout: z.string().nullable() })
    .nullable()
    .default(null),
});
export type TutorialOffer = z.infer<typeof TutorialOffer>;

/** The settings the guide speaks of, as the project really has them. */
export const TutorialLimits = z.object({
  /** The daily budget; null for one that isn't set. */
  usd: z.number().nullable(),
  tokens: z.number().nullable(),
  /** Whether what passes review merges by itself. */
  autoMerge: z.boolean(),
});
export type TutorialLimits = z.infer<typeof TutorialLimits>;

/** Something that really happened, or that the person said, when it did. Only ever added to. */
const moment = <K extends string, S extends z.ZodRawShape>(kind: K, shape: S) =>
  z.object({ kind: z.literal(kind), at: Timestamp, ...shape });

export const TutorialMoment = z.discriminatedUnion("kind", [
  /**
   * The person started over. What the earlier try had made stays where it is, named here; each is
   * null when there is none. `stopped`: its factory was on, and is switched off now. `appLeft`:
   * something of its app wouldn't stop.
   */
  moment("started_over", {
    folder: z.string().nullable(),
    repository: z.string().nullable(),
    stopped: z.boolean(),
    appLeft: z.boolean().default(false),
  }),
  moment("offered", {}),
  moment("agreed", {}),
  /** The app's folder is there, with its vision. */
  moment("app_made", {}),
  moment("goal_added", { goal: z.string() }),
  moment("vision_kept", {}),
  /** The person said yes to exactly this repository, and it exists with the first commit. */
  moment("repository_created", {
    repository: z.string(),
    url: z.url(),
    visibility: RepositoryVisibility,
  }),
  /** It was on GitHub already, connected in the full app; the person said yes to working there. */
  moment("repository_connected", { repository: z.string(), url: z.url() }),
  /** The person keeps the app's work on this computer, without GitHub: nothing was created there. */
  moment("kept_local", {}),
  /** The factory is on for this project. `own`: with settings the person chose themselves. */
  moment("factory_on", {
    limits: TutorialLimits.nullable().default(null),
    own: z.boolean().default(false),
  }),
  /** The app runs on this computer for the first time. */
  moment("app_running", {}),
  moment("asked", { text: z.string() }),
  moment("filed", { number: z.int().positive(), url: z.url() }),
  /** `item`: the factory's own id for it, which stays when the project moves to GitHub later. */
  moment("picked_up", { item: Id.nullable().default(null) }),
  /** Its agent has a plan and writes the change. */
  moment("building", {}),
  moment("reviewing", { number: z.int().positive(), url: z.url() }),
  /** The review asked for changes, or a check failed. */
  moment("sent_back", {}),
  moment("merged", { number: z.int().positive(), url: z.url() }),
  /** The running app has the change. */
  moment("live", {}),
  /** The change won't be built, with the reason of the agent or the person who said so. */
  moment("dropped", { reason: z.string().nullable() }),
  /** They have had a look at their change in the app. */
  moment("looked", {}),
  /**
   * It is a dark factory now. `how`: the guide switched it for them, they did it themselves in the
   * settings when they were asked, or they had done so before the guide came to it.
   */
  moment("dark_on", { how: z.enum(["guide", "settings", "before"]).default("guide") }),
  moment("dark_skipped", {}),
  /** Switched back to a software factory before its scout had found anything. */
  moment("dark_off", {}),
  /** Its scout is switched off in the settings, so there is no first find to wait for. */
  moment("scout_off", {}),
  moment("scouting", {}),
  moment("found", { title: z.string(), number: z.int().positive(), url: z.url() }),
  /** The scout's first round ended without an issue; `note` says why when it was cut short. */
  moment("found_nothing", { note: z.string().nullable() }),
  /** Where it was stopped, and which of their own factories the Den's stop stopped with it. */
  moment("stopped", {
    where: z.enum(["in_den", "elsewhere", "everywhere"]).default("in_den"),
    others: z.array(z.string()).default([]),
  }),
  moment("resumed", {}),
  /** `others`: what became of their own factories, when the Den's stop had stopped those too. */
  moment("left_stopped", { others: z.enum(["started", "stopped"]).nullable().default(null) }),
  moment("shown_around", {}),
  /** `now`: how the factory stands after it; null when it was removed. `appLeft`: as above. */
  moment("finished", {
    choice: z.enum(["keep", "stop", "remove", "real"]),
    now: z.enum(["dark", "software", "stopped"]).nullable().default(null),
    appLeft: z.boolean().default(false),
  }),
  /** Someone removed the project from CodeDen, in the full app, which ends the tutorial. */
  moment("removed", {}),
]);
export type TutorialMoment = z.infer<typeof TutorialMoment>;
export type TutorialMomentKind = TutorialMoment["kind"];

/** What stands in the way now. The UI names the way on, and always the ways out as well. */
export const TutorialProblemKind = z.enum([
  /** No coding agent is installed and signed in. */
  "agent",
  /** Node.js, which the app's small server runs on, isn't installed. */
  "node",
  /** No Edge or Chrome, which agents take their screenshots with. */
  "browser",
  /**
   * The person wants the app on GitHub, and nobody is signed in there. Keeping it on this computer
   * stays an answer. (Until GitHub was a choice, `ready` waited for this too.)
   */
  "github",
  /** Git doesn't know who the person is, so it can't commit. */
  "git_identity",
  /** The switch that stops every factory is on. */
  "all_stopped",
  /** The app's folder, its commit or its repository couldn't be made, or the mode not switched. */
  "setup",
  /** The app doesn't run on this computer. */
  "app",
  /** The person stopped the app, and this step needs it to run. */
  "app_stopped",
  /** The change is merged, and the running app doesn't have it yet, for longer than usual. */
  "app_behind",
  /** They have set limits for this project themselves, other ones than the offer's. */
  "own_settings",
  /** The issue couldn't be filed. */
  "issue",
  /** The person's change stopped: its build or its review failed, or it waits for them. */
  "work",
  /** An agent failed for a reason outside the change, and the factory tries again by itself. */
  "retrying",
  /** The factory paused itself: its budget is spent, or too much failed in a row. */
  "budget",
  "paused",
  /** No agent can start now, such as at a usage limit. */
  "waiting",
  /** The factory was stopped in the Den, so nothing moves until "go". */
  "stopped",
  /** It was stopped in the full app. That stands, also after "go": they start it here or there. */
  "stopped_elsewhere",
  /** Someone took the project out of its factory mode, in the full app. */
  "switched_off",
]);
export type TutorialProblemKind = z.infer<typeof TutorialProblemKind>;

export const TutorialProblem = z.object({
  kind: TutorialProblemKind,
  /** What went wrong, in the words of whoever refused; null when the kind says it all. */
  detail: z.string().nullable(),
  /** What fixes it on this computer: a command to run in a terminal, a page to read. */
  fix: z
    .object({
      kind: z.enum(["install", "login", "upgrade", "configure"]),
      command: z.string().nullable(),
      url: z.string().nullable(),
    })
    .nullable(),
});
export type TutorialProblem = z.infer<typeof TutorialProblem>;

export const Tutorial = z.object({
  id: Id,
  status: TutorialStatus,
  step: TutorialStep,
  offer: TutorialOffer,
  /** The project, from the moment its folder exists. */
  projectId: Id.nullable(),
  /** The vision's goals as they are in its file, to show and to add to. */
  goals: z.array(z.string()),
  /**
   * The repository the person is asked about: they agree to exactly this. Null while GitHub can't be
   * asked what it would be, such as signed out: then they are only asked where to keep the app.
   */
  proposal: RepositoryProposal.nullable(),
  /** The repository the project has already, connected in the full app: asked about instead. */
  connected: z.object({ repository: z.string(), url: z.url() }).nullable().default(null),
  /** Where the app runs on this computer; null while it doesn't. */
  appUrl: z.url().nullable(),
  /** The person stopped the app, so only they start it again. */
  appStopped: z.boolean().default(false),
  /** The person's own factories that ran when stopping became the lesson: the Den stops them too. */
  others: z.array(z.string()).default([]),
  /** The project's settings as they are now; null before it is a factory. */
  limits: TutorialLimits.nullable().default(null),
  /** What everything cost so far, at API prices, once the end is reached. */
  cost: z.object({ usd: z.number().nonnegative(), billing: BillingMode }).nullable(),
  /** Something the server is doing for the person's last answer. */
  busy: z.boolean(),
  problem: TutorialProblem.nullable(),
  moments: z.array(TutorialMoment),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Tutorial = z.infer<typeof Tutorial>;

/** `GET /api/tutorial`: the latest one, or null when there never was one. */
export const TutorialResponse = z.object({ tutorial: Tutorial.nullable() });
export type TutorialResponse = z.infer<typeof TutorialResponse>;

/** A goal the person adds to the vision: one line. */
export const TutorialGoal = z
  .string()
  .trim()
  .min(3)
  .max(200)
  .regex(/^[^\r\n]+$/, "One line, please");

/** The change the person asks for, in their own words. */
export const TutorialAsk = z.string().trim().min(3).max(2_000);

/**
 * Everything a person can answer. Each counts only in the step that asks for it; the last ones,
 * from `check` on, in any.
 */
export const TutorialAnswer = z.discriminatedUnion("do", [
  z.object({ do: z.literal("agree") }),
  z.object({ do: z.literal("decline") }),
  z.object({ do: z.literal("add_goal"), goal: TutorialGoal }),
  z.object({ do: z.literal("keep_vision") }),
  /** They want it on GitHub: what would be created, under another name or visibility if given. */
  z.object({
    do: z.literal("propose"),
    name: RepositoryName.optional(),
    visibility: RepositoryVisibility.optional(),
  }),
  /** Yes to exactly this repository: anything that differs from what would be made is refused. */
  z.object({ do: z.literal("create_repository"), proposal: RepositoryProposal }),
  /** Yes to working in the repository the project is connected to already: this one. */
  z.object({ do: z.literal("use_repository"), repository: z.string().min(1) }),
  /** No repository: the app's issues and pull requests are kept on this computer. */
  z.object({ do: z.literal("keep_local") }),
  z.object({ do: z.literal("ask"), text: TutorialAsk }),
  /** They have seen their change in the app. */
  z.object({ do: z.literal("looked") }),
  z.object({ do: z.literal("go_dark") }),
  z.object({ do: z.literal("skip_dark") }),
  /** `startOthers`: start their own factories again, which stopped along with it. */
  z.object({ do: z.literal("leave_stopped"), startOthers: z.boolean().optional() }),
  z.object({ do: z.literal("shown_around") }),
  z.object({ do: z.literal("finish"), choice: z.enum(["keep", "stop", "remove", "real"]) }),
  /** Look again: the person fixed what stood in the way. */
  z.object({ do: z.literal("check") }),
  /** Let the factory spend today's budget once more. */
  z.object({ do: z.literal("more_budget") }),
  /** Which settings count (`own_settings`): the ones they chose, or the offer's. */
  z.object({ do: z.literal("settings"), choice: z.enum(["keep", "offered"]) }),
  /** Start the factory again, which they stopped in the full app (`stopped_elsewhere`). */
  z.object({ do: z.literal("start_factory") }),
  /** Run the app again after they stopped it. */
  z.object({ do: z.literal("start_app") }),
  /**
   * End this try and make a new offer. What was made stays where it is; its factory is switched
   * off and its app stopped, so nothing the person left goes on.
   */
  z.object({ do: z.literal("start_over") }),
  /** Put the tutorial aside. Nothing is removed. */
  z.object({ do: z.literal("leave") }),
]);
export type TutorialAnswer = z.infer<typeof TutorialAnswer>;

/**
 * `POST /api/tutorial/answer`. Names the step it answers, so a click on another device, or a
 * second one here, never answers a later question.
 */
export const TutorialAnswerRequest = z.object({
  tutorialId: Id,
  step: TutorialStep,
  answer: TutorialAnswer,
});
export type TutorialAnswerRequest = z.infer<typeof TutorialAnswerRequest>;

/** The tutorial moved on since the page was read (409). */
export const TUTORIAL_MOVED_ON = "tutorial_moved_on";

/**
 * Who the person's words in the tutorial belong to where the orchestrator's session is named
 * (`UserRequestRef.sessionId`): they were said to the guide, in no agent's transcript.
 */
export const tutorialSpeaker = (tutorialId: string) => `tutorial:${tutorialId}`;
/** The id of the tutorial's moment at `index`, stable because moments are only ever added. */
export const tutorialMomentId = (tutorialId: string, index: number) =>
  `${tutorialSpeaker(tutorialId)}:${index}`;
