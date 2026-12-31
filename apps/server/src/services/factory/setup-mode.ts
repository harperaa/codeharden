import {
  type AutonomyMode,
  type FactoryLimits,
  isFactoryMode,
  type ModelPrice,
  type Project,
  type SwitchModeResult,
} from "@codeden/contracts";
import { conflict } from "../errors";
import type { ProjectService } from "../projects/project-service";
import { assertCanEnter } from "./controls";
import type { FactoryService } from "./factory-service";
import { type AgreementDeps, Agreements, type AskingTurn, type Proposal } from "./setup-agreement";
import { quoted, quotedFolder } from "./setup-card";
import { unpricedProviders } from "./setup-prices";
import { workerName, workersOf } from "./who-works";

/**
 * Switching a project's autonomy mode for an agent (§10.1), with the checks of the mode dialog. An
 * agent may read a stranger's issue in the very turn the user started, so its word is not enough
 * for anything that lets the project do more by itself: leaving manual mode (its schedules and
 * event triggers run again), a factory mode, a scout, merging without anyone, or a bigger budget.
 * For those CodeDen asks the person, saying exactly what will be on, and only their own yes to
 * that switches it. Less of any of it needs no question.
 */

export interface SetupModeDeps extends AgreementDeps {
  projects: Pick<ProjectService, "get">;
  factory: Pick<FactoryService, "ctx" | "setMode">;
  /** The user's own model prices. */
  prices: () => ModelPrice[];
}

export interface ModeRequest {
  mode: AutonomyMode;
  /** A limit left out keeps the project's own. */
  dailyBudget?: FactoryLimits["dailyBudget"];
  autoMerge?: boolean;
}

/** What a factory does by itself: everything the question says and the yes covers. */
interface Running {
  mode: AutonomyMode;
  autoMerge: boolean;
  budget: FactoryLimits["dailyBudget"];
  agents: number;
  mergesPerDay: number;
}

interface ModeChange {
  project: Project;
  from: Running;
  to: Running;
  limits: FactoryLimits;
}

/** `$10`, `1,000,000 tokens`, or both. */
function money({ usd, tokens }: Running["budget"]): string {
  const dollars = usd === undefined ? [] : [`$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`];
  const counted = tokens === undefined ? [] : [`${tokens.toLocaleString("en-US")} tokens`];
  return [...dollars, ...counted].join(" or ") || "no limit";
}

const nameOf = (mode: AutonomyMode) =>
  mode === "dark_factory" ? "dark factory" : "software factory";

/** The change a request makes to a project as it is now. */
function changeOf(project: Project, req: ModeRequest): ModeChange {
  const saved = project.factoryLimits;
  const running = isFactoryMode(project.autonomyMode);
  const limits: FactoryLimits = {
    ...saved,
    dailyBudget: { ...saved.dailyBudget, ...req.dailyBudget },
    // On only when it was asked for now or is on already, never because it was once on.
    autoMerge: req.autoMerge ?? (running && saved.autoMerge),
  };
  const as = (mode: AutonomyMode, l: FactoryLimits): Running => ({
    mode,
    autoMerge: isFactoryMode(mode) && l.autoMerge,
    budget: l.dailyBudget,
    agents: l.maxConcurrentSessions,
    mergesPerDay: l.maxMergesPerDay,
  });
  return { project, from: as(project.autonomyMode, saved), to: as(req.mode, limits), limits };
}

/** Whether the project would do more by itself than it does now. */
function doesMore({ from, to }: ModeChange): boolean {
  if (from.mode === "manual" && to.mode !== "manual") return true;
  if (!isFactoryMode(to.mode)) return false;
  if (!isFactoryMode(from.mode)) return true;
  const spends = (["usd", "tokens"] as const).some((unit) => {
    const [before, after] = [from.budget[unit], to.budget[unit]];
    return before !== undefined && (after === undefined || after > before);
  });
  const scouts = to.mode === "dark_factory" && from.mode !== "dark_factory";
  return scouts || spends || (to.autoMerge && !from.autoMerge);
}

const AGAIN = "Its schedules and event triggers, paused in manual mode, run again.";

/** Out of manual mode, without a factory. */
function assisted(name: string): { ask: string; yes: string } {
  return {
    ask: `Take the project ${name} out of manual mode, to assisted? ${AGAIN} The project manager and automations start work by themselves, which no daily budget of a factory covers. You merge every pull request.`,
    yes: "Switch to assisted: schedules and triggers run again",
  };
}

/** That dollars don't see the work of these; a token budget does. */
function uncounted(providers: string[], { budget }: Running): string[] {
  if (providers.length === 0 || budget.usd === undefined || budget.tokens !== undefined) return [];
  const names = providers.map((name) => quoted(name, 40)).join(" and ");
  return [
    `CodeDen has no price for the model ${names} would use here, so unless the cost is reported with the work, it counts as $0 and this budget doesn't stop it. A token budget does: set one in the factory's settings.`,
  ];
}

/** Who builds, reviews and scouts, by name. */
export interface Crew {
  builder: string;
  /** Null while nobody can review; the builder's own agent then does. */
  reviewer: string | null;
  scout: string | null;
}

const listed = (words: string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? "");

/** Who does the work, and where that is chosen: nobody should find out afterwards. */
function crewLine({ builder, reviewer, scout }: Crew, isDark: boolean): string {
  const jobs = new Map<string, string[]>([[builder, ["builds"]]]);
  const does = (who: string | null, job: string) => {
    if (who) jobs.set(who, [...(jobs.get(who) ?? []), job]);
  };
  does(reviewer, "reviews");
  if (isDark) does(scout, "scouts");
  const by = [...jobs].map(([who, what]) => `${who} ${listed(what)}`);
  return `${listed(by)}; you can choose other agents and models in Settings under Providers, or for this project alone in its factory settings.`;
}

function factory(
  { from, to, project }: ModeChange,
  name: string,
  { unpriced, crew }: Told,
): { ask: string; yes: string } {
  const running = isFactoryMode(from.mode);
  const kind = nameOf(to.mode);
  const isLocal = project.kind === "local";
  const issues = isLocal ? "issues" : "GitHub issues";
  const does =
    to.mode === "dark_factory"
      ? `A scout looks for work by itself, from the project's vision, and agents build and review it along with your ${issues}, up to ${to.agents} at once.`
      : `Agents build and review your ${issues} by themselves, up to ${to.agents} at once.`;
  const merging = to.autoMerge
    ? `What passes every check merges by itself, up to ${to.mergesPerDay} a day; protected areas still wait for you.`
    : "You merge every pull request.";
  const now = running
    ? [
        `Now it is a ${nameOf(from.mode)}, ${from.autoMerge ? "it merges by itself" : "you merge"}, and its daily budget is ${money(from.budget)}.`,
      ]
    : [];
  return {
    ask: [
      running
        ? `Change how the factory of the project ${name} runs, to a ${kind}?`
        : `Turn on the ${kind} for the project ${name}?`,
      does,
      ...(crew ? [crewLine(crew, to.mode === "dark_factory")] : []),
      merging,
      ...(isLocal
        ? [
            "The project isn't on GitHub, so all of this stays on this computer; you can connect GitHub later.",
          ]
        : []),
      `Its daily budget is ${money(to.budget)}. Once that is spent it starts nothing new until the next day; work under way is finished, so a day can cost more.`,
      ...uncounted(unpriced, to),
      ...(from.mode === "manual" ? [AGAIN] : []),
      ...now,
    ].join(" "),
    yes: `${running ? "Change" : "Turn on"} the ${kind}: ${to.autoMerge ? "merges by itself" : "you merge"}, ${money(to.budget)} daily budget`,
  };
}

/** What the question tells besides the change. */
interface Told {
  /** `unpricedProviders`. */
  unpriced: string[];
  crew: Crew | null;
}

/** The card the person sees, in the chat and the inbox. */
export function modeQuestion(
  change: ModeChange,
  told: Told = { unpriced: [], crew: null },
): Proposal {
  const { project, from, to } = change;
  const name = quoted(project.name);
  const { ask, yes } = isFactoryMode(to.mode) ? factory(change, name, told) : assisted(name);
  return {
    projectId: project.id,
    // With where it starts from: a yes to going up from here says nothing about later.
    key: JSON.stringify([project.id, from, to]),
    yes,
    question: {
      header: "Project mode",
      question: `${ask} The project's folder is ${quotedFolder(project.path)}.`,
      options: [
        { label: yes, description: "You can switch it back at any time" },
        {
          label: "Not now",
          description:
            "Nothing changes. For another budget, or to merge differently, type it below.",
        },
      ],
      multiSelect: false,
      allowFreeText: true,
    },
  };
}

export class SetupMode {
  private readonly agreements: Agreements;

  constructor(private readonly deps: SetupModeDeps) {
    this.agreements = new Agreements(deps);
  }

  async switch(
    projectId: string,
    req: ModeRequest,
    turn: AskingTurn,
    signal?: AbortSignal,
    /** CodeHarden: the user's own words name this change already (`harden/owner-grants/`). */
    hardenNamed = false,
  ): Promise<SwitchModeResult> {
    const change = await this.agreements.before(projectId, () => this.plan(projectId, req));
    if (hardenNamed || !doesMore(change)) return this.apply(change);
    const proposal = modeQuestion(change, this.tell(change));
    const decided = await this.agreements.decide(proposal, turn, signal, async () => {
      // An answer can take a while: what it would do now has to be what they said yes to.
      const current = this.plan(projectId, req);
      if (modeQuestion(current).key === proposal.key) return this.apply(current);
      throw conflict(
        "The project's mode or limits changed since the question was asked, so nothing was switched. Try again to ask about it as it is now.",
        "mode_changed",
      );
    });
    return decided.status === "done" ? decided.value : decided;
  }

  private tell({ project, to }: ModeChange): Told {
    if (!isFactoryMode(to.mode)) return { unpriced: [], crew: null };
    const { ctx } = this.deps.factory;
    const isDark = to.mode === "dark_factory";
    const { builds, reviewer, scout } = workersOf(ctx, project);
    const builder = workerName(ctx, builds[0]);
    return {
      unpriced: unpricedProviders(ctx, project, isDark, this.deps.prices()),
      crew: builder
        ? { builder, reviewer: workerName(ctx, reviewer), scout: workerName(ctx, scout) }
        : null,
    };
  }

  /** The change, refused before anyone is asked when it can't go ahead. */
  private plan(projectId: string, req: ModeRequest): ModeChange {
    const change = changeOf(this.deps.projects.get(projectId), req);
    if (isFactoryMode(change.to.mode)) {
      assertCanEnter(this.deps.factory.ctx, change.project, {
        limitsSent: true,
        wasFactory: isFactoryMode(change.from.mode),
        limits: change.limits,
      });
    }
    return change;
  }

  private async apply({ project, to, limits }: ModeChange): Promise<SwitchModeResult> {
    const { mode } = to;
    const saved = await this.deps.factory.setMode(
      project.id,
      isFactoryMode(mode) ? { mode, limits } : { mode },
    );
    return { status: "switched", mode: saved.mode, limits: saved.limits };
  }
}
