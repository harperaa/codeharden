import type { DenProject } from "@codeden/contracts";
import type { DenState, DenWork } from "../../../model/engine";

/** Agents' work by what is being done, in the order it goes through the factory. */
export interface Group {
  id: string;
  /** "building", and "built" where people asked for it. */
  doing: string;
  done: string;
  noun: "change" | "bug";
  works: DenWork[];
}

const GROUPS: (Omit<Group, "works"> & { holds: (work: DenWork) => boolean })[] = [
  {
    id: "sort",
    doing: "sizing up",
    done: "sized up",
    noun: "change",
    holds: (w) => w.step === "intake",
  },
  {
    id: "plan",
    doing: "planning",
    done: "planned",
    noun: "change",
    holds: (w) => w.step === "analyze",
  },
  {
    id: "bugs",
    doing: "tracking down",
    done: "tracked down",
    noun: "bug",
    holds: (w) => w.step === "reproduce",
  },
  {
    id: "build",
    doing: "building",
    done: "built",
    noun: "change",
    holds: (w) => w.step === "implement",
  },
  {
    id: "review",
    doing: "reviewing",
    done: "reviewed",
    noun: "change",
    holds: (w) => w.step === "review",
  },
  { id: "merge", doing: "merging", done: "merged", noun: "change", holds: () => true },
];

/**
 * Whether the sentence is about what you asked for. While it only waits and agents are at work on
 * something else, that comes first: a busy factory never reads as one that stands still.
 */
export const isAboutYours = ({ mine, working }: Survey): boolean =>
  mine !== null && (mine.state === "working" || working.length === 0);

/** The state of the factory, counted once for one sentence. */
export interface Survey {
  /**
   * What you asked for, still on its way: it gets a clause of its own. The last of those that an
   * agent is on, and otherwise the last of all.
   */
  mine: DenWork | null;
  /** Everything an agent is on, without `mine`. */
  working: DenWork[];
  groups: Group[];
  checking: DenWork[];
  waiting: DenWork[];
  held: DenWork[];
  needs: DenWork[];
  /** Everything that waits on you: those, and factories that only you can start again. */
  yours: number;
  /** Shipped today, the latest first, and how many there are in all (more than are listed). */
  shipped: DenWork[];
  merged: number;
  /** How many of them the factory found itself; null when not all of them are known here. */
  ownIdeas: DenWork[] | null;
  /** Projects that stand still while others run, and why. */
  resting: DenProject[];
  isEmpty: boolean;
}

export const isLive = (work: DenWork) => work.state !== "done" && work.state !== "dropped";
export const waitsForYou = (work: DenWork) =>
  isLive(work) && (work.need !== null || work.state === "needs" || work.state === "failed");

export function survey(state: DenState): Survey {
  const live = state.works.filter(isLive);
  const moving = live.filter((work) => !waitsForYou(work));
  const yours = moving.filter((work) => work.source === "you" && work.state !== "halted");
  const mine = yours.findLast((work) => work.state === "working") ?? yours.at(-1) ?? null;
  const rest = moving.filter((work) => work !== mine);
  const working = rest.filter((work) => work.state === "working");
  const grouped = new Set<DenWork>();
  const groups = GROUPS.map(({ holds, ...group }) => {
    const works = working.filter((work) => !grouped.has(work) && holds(work));
    for (const work of works) grouped.add(work);
    return { ...group, works };
  }).filter((group) => group.works.length > 0);
  const shipped = state.works
    .filter((work) => work.state === "done")
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  const merged = Math.max(state.today.merged, 0);
  const needs = live.filter(waitsForYou);
  return {
    mine,
    working,
    groups,
    checking: rest.filter((work) => work.state === "checking"),
    waiting: rest.filter((work) => work.state === "waiting"),
    held: rest.filter((work) => work.state === "halted"),
    needs,
    yours: Math.max(needs.length, state.today.needsYou),
    shipped,
    merged,
    ownIdeas: shipped.length === merged ? shipped.filter((work) => work.source === "scout") : null,
    resting: state.stopped
      ? []
      : state.projects.filter(
          (p) => p.killSwitch || p.loopState === "paused" || p.loopState === "stopped",
        ),
    isEmpty: state.projects.length === 0,
  };
}
