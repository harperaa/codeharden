import type {
  DenItem,
  DenProject,
  FactoryNeedKind,
  PipelineStep,
  WorkType,
} from "@codeden/contracts";
import type { DenDocument } from "./documents";

/**
 * What a world of the Den draws from (§13). There are two engines behind this one interface: the
 * live one (`live/`: the server's `GET /api/den`, live agent activity and the
 * orchestrator's chat) and the scripted one of the introduction (`demo/`). A world never knows
 * which it has, never fetches, and never invents a change: everything it animates is an event
 * from here or the person's own hand.
 */

/** How a piece of work is now. `checking`: no agent, its checks or the merge are awaited. */
export type WorkState =
  | "waiting"
  | "working"
  | "checking"
  | "needs"
  | "failed"
  | "halted"
  | "done"
  | "dropped";

export interface DenWork {
  id: string;
  /** The issue's number, or the pull request's; null when it has neither yet. */
  number: number | null;
  title: string;
  type: WorkType | null;
  projectId: string;
  projectName: string;
  /** Who it came from: the dark factory itself, an issue, or a sentence typed in this chat. */
  source: "scout" | "issue" | "you";
  /** The chat message it came from, when `source` is `you`. */
  fromMessage: string | null;
  step: PipelineStep;
  state: WorkState;
  /** How far along the way to main its step is, 0..1 (`PLACE`): a position, not a percentage done. */
  place: number;
  attempts: number;
  need: DenNeed | null;
  /** What its agent does right now, redacted and short; null when nothing is known. */
  doing: string | null;
  /** Stable 0..1 from its id, for layout that must not jump. */
  seed: number;
  createdAt: number;
  finishedAt: number | null;
  /**
   * Its day, in epoch milliseconds, oldest first. `state` is how it was during the stay; for the
   * one it is still in, how it is now. `worked`: an agent has worked in it, whatever it is now.
   */
  trail: {
    step: PipelineStep;
    state: WorkState;
    worked: boolean;
    from: number;
    to: number | null;
  }[];
  raw: DenItem;
}

/** One way to answer something, a real button in every world. */
export interface DenOption {
  id: string;
  label: string;
  primary?: boolean;
  /** Said after the label where there is room (an option's own explanation). */
  hint?: string;
  /** It opens the Den's window (the pull request, the whole plan) instead of settling the need. */
  opens?: boolean;
}

/** Something that waits on the person: of a piece of work, or of the orchestrator itself. */
export interface DenNeed {
  id: string;
  kind: FactoryNeedKind | "question" | "approval" | "stop";
  workId: string | null;
  /**
   * Whose it is, for a question the conversation's own agent doesn't ask: "Save a cart (#164)", or
   * "The project manager of Loam". Always shown with an approval.
   */
  asker?: string | null;
  /**
   * The question in plain words, then what helps to decide it. An approval's `detail` is what is
   * being approved, so show all of it, with its line breaks.
   */
  question: string;
  detail: string | null;
  options: DenOption[];
  /** Whether typing an answer in your own words settles it too. */
  freeText: boolean;
  /** What the message field says while it is asked; without it, that own words answer it too. */
  hint?: string;
  /** Whatever is typed is for it, also what was begun before it came up: nothing else is open. */
  takesAll?: boolean;
}

/** A link in a message: the words from `start` to `end` of its text lead to `href`. */
export interface DenLink {
  start: number;
  end: number;
  href: string;
}

export interface DenMessage {
  id: string;
  from: "you" | "den";
  /** What has arrived so far. While `streaming`, more follows: never lay out from the final text. */
  text: string;
  /** Where the links in `text` are, in order; absent when there are none (`model/links.ts`). */
  links?: readonly DenLink[];
  /** The same as it was written, for a world that shows lists, code and links as such. */
  markdown?: string;
  /** The texts of their own in it, in order; `DOCUMENT` holds their places in `text`. */
  documents?: readonly DenDocument[];
  streaming: boolean;
  at: number;
  /** What it asks, shown with its options until `answered` says how it was settled. */
  need: DenNeed | null;
  answered: string | null;
  /** Said by the tutorial's guide: CodeDen's own fixed words, never an agent's. */
  guide?: boolean;
}

/** What somebody does, as far as a small picture can show it. */
export type DoingAct = ActivityKind | "write" | "ask" | "make" | "crew";

/** What is being done while the person waits, shown for as long as it goes on. */
export interface DenDoing {
  /** Whoever the person talks to, in their turn; or, while they rest, the agents at work. */
  who: "chat" | "agents";
  act: DoingAct;
  /** In a few plain words: "Reading README.md". */
  label: string;
  /** What more is known, where there is room: "Editing board.ts". */
  detail: string | null;
  /** On the engine's clock; null when nobody knows. */
  since: number | null;
}

export interface DenToday {
  merged: number;
  working: number;
  queued: number;
  checking: number;
  needsYou: number;
  inFlight: number;
  spendUsd: number;
  budgetUsd: number | null;
}

export interface DenState {
  /** Epoch milliseconds on the server's clock, and the start of its day. */
  now: number;
  dayStart: number;
  /** `dark` while any project shown is a dark factory: nobody has to be there. */
  factory: "software" | "dark";
  projects: DenProject[];
  works: DenWork[];
  messages: DenMessage[];
  today: DenToday;
  stopped: boolean;
  draining: boolean;
  /**
   * Whom the person talks to, as words in a sentence: "the orchestrator", or "the project manager
   * of Loam". It changes with what is shown, while a world stays mounted.
   */
  partner: string;
  /** They are thinking or writing. */
  speaking: boolean;
  /** What is being done right now; null once it is the person's turn. */
  doing: DenDoing | null;
  /** Whether the conversation has more before its first message here (`loadEarlier`). */
  earlier: boolean;
  /** Whether what is shown may be out of date (no connection to the server). */
  offline: boolean;
}

export type ActivityKind = "read" | "search" | "edit" | "run" | "think";

/**
 * Everything that can happen. `reset`: the state was replaced; show it without playing the past.
 * The state is already changed when an event arrives, and one change can be several events: a
 * retried failure is `settled` and then a `step`. `failed` may carry a need (`work.need`) and
 * comes without a `needs`; `found.count` is how many the scout found just now, while
 * `project.scout.findings` is all of this round.
 */
export interface DenEvents {
  reset: Record<string, never>;
  message: { message: DenMessage };
  delta: { message: DenMessage; delta: string };
  said: { message: DenMessage };
  answered: { message: DenMessage };
  /** Older messages, now at the start of `state.messages`, after `loadEarlier`. */
  earlier: { messages: DenMessage[] };
  filed: { work: DenWork };
  step: { work: DenWork; from: PipelineStep; to: PipelineStep; revised: boolean };
  /** A real tool call of the agent on it. `weight` 0..1: how heavy that kind of work is. */
  activity: { work: DenWork; kind: ActivityKind; label: string; weight: number };
  needs: { work: DenWork };
  settled: { work: DenWork };
  failed: { work: DenWork };
  shipped: { work: DenWork };
  dropped: { work: DenWork };
  scout: { project: DenProject; phase: "planning" | "reviewing" | "filing" | null };
  found: { project: DenProject; count: number };
  factory: { factory: DenState["factory"] };
  draining: Record<string, never>;
  stopped: Record<string, never>;
  resumed: Record<string, never>;
}
export type DenEventName = keyof DenEvents;

/**
 * Whom typed words are for, which only whoever sends them can know: the question the person saw
 * when they wrote them (`DenNeed.id`, one about stopping included), or whoever they talk to, which
 * is called `orchestrator` here also where that is a project manager (`DenState.partner`).
 */
export type Addressee = { need: string } | "orchestrator";

export interface DenEngine {
  /**
   * What a draft belongs to: another object once another conversation is shown, told of by a
   * `reset`. Without it there is only one.
   */
  readonly room?: object;
  /** The live state; replaced fields, stable identity of `works` entries by id between events. */
  readonly state: DenState;
  on<K extends DenEventName>(name: K, listen: (event: DenEvents[K]) => void): () => void;
  /** Any change of the state at all, for React and for pages that render from it. */
  subscribe(listen: () => void): () => void;
  /** The server's clock now, epoch milliseconds. */
  now(): number;
  work(id: string): DenWork | undefined;
  /**
   * What the person typed, and whom it is for. The engine never guesses that: words for whoever
   * they talk to settle no question, whatever they say, and words for a question that isn't open
   * any more settle nothing. Words for a question that don't answer it (a question back, or
   * anything else where only an option counts) go on to them. Stopping comes before all
   * of this ("stop" always means the factory), whoever the words are for.
   *
   * Rejects with the reason when the words didn't get through, or the question is gone, and takes
   * them back out of the conversation: the world gives them back where they were typed.
   */
  send(text: string, to: Addressee): Promise<void>;
  choose(needId: string, optionId: string): Promise<void>;
  /** Asks this question now, also one that was put off or waits behind another. */
  recall(needId: string): void;
  /** Loads the page of messages before the first one, when a person scrolls back that far. */
  loadEarlier(): void;
  /** Asks here which way to stop: the first of the kill switch's two steps. */
  askStop(): void;
  stop(how: "drain" | "now"): Promise<void>;
  resume(): Promise<void>;
}

/** How far to main each step is, for worlds that show distance. */
export const PLACE: Record<PipelineStep, number> = {
  intake: 0,
  ignored: 0,
  queued: 0.08,
  analyze: 0.25,
  reproduce: 0.25,
  implement: 0.5,
  review: 0.75,
  merge: 0.92,
  done: 1,
  stopped: 0.75,
};

/**
 * What a world is given. It owns everything inside `root` and gives it all back on `destroy`.
 * `root` fills the window and carries `data-world`, `data-theme`, `data-motion` ("full" or
 * "reduced") and `data-factory` ("dark" or "software"), kept up to date: scope every style under
 * `[data-world="…"]`, because a world's stylesheet stays loaded after switching to another.
 * `data-awake` is "true" while the controls show (`awake`). Mark your own controls, such as the one
 * that stops the factory, with `data-control`: the pointer over one keeps them showing, and a
 * finger's first press on a hidden one only shows it. Its
 * one `<textarea>` or text `<input>` is the message field: what is typed there is carried over to
 * the next world (the value is set, then an `input` event is sent).
 */
export interface WorldHost {
  root: HTMLElement;
  engine: DenEngine;
  /**
   * The world is only a small picture of the Den, in setup or on Home: it makes no sound, and
   * nobody can press or type in it. `root` may be shown smaller than it is laid out.
   */
  picture?: boolean;
  /** Read live: both change while a world is on screen (`onTheme`, `onMotion` say when). */
  readonly theme: "light" | "dark";
  readonly reduced: boolean;
  onTheme(listen: () => void): () => void;
  onMotion(listen: () => void): () => void;
  /**
   * Opens a link of a message by the app's rules: a page of CodeDen in the Den's window, the
   * factories' own repositories at once, and any other address after showing where it goes.
   */
  openLink(href: string): void;
  /** Leaves for the full app, because the person asked for that. Nothing else ever does. */
  openFullApp(): void;
  /**
   * The one settings cog. The world, sound, the factories' settings and the way to the full app
   * are all behind it, so a world shows none of them itself. Placed by the world where it belongs,
   * and shown only while `awake`, like the world's own stop control.
   */
  controls: HTMLElement;
  /**
   * Whether the controls show. At rest the Den is only its picture and the conversation; they
   * appear when a person reaches for them (the pointer near an edge or over them, a tap on empty
   * space, keyboard focus), for the first seconds of a first visit, and stay while the cog's panel
   * is open or the factory is stopped. The shell decides; a world only fades with it.
   */
  readonly awake: boolean;
  onAwake(listen: () => void): () => void;
  /** The world's own settings in the cog's panel, such as sound. */
  addSetting(setting: WorldSetting): void;
  /** This world can't go on (an error while drawing): the Den changes to one that can. */
  giveUp(reason: unknown): void;
}
/** An on/off setting of one world, shown as a switch in the cog's panel. */
export interface WorldSetting {
  id: string;
  label: string;
  hint?: string;
  get(): boolean;
  set(on: boolean): void;
}
export interface World {
  /** Puts the keyboard in the message field. */
  focus(): void;
  destroy(): void;
}
/** Each world is one module with this shape, loaded only when it is chosen. */
export type MountWorld = (host: WorldHost) => World;
