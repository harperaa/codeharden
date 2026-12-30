import { resolve } from "node:path";
import {
  isFactoryMode,
  TUTORIAL_MOVED_ON,
  type Tutorial,
  type TutorialAnswer,
  tutorialSpeaker,
} from "@codeden/contracts";
import type { EventStore } from "../../../events/store";
import { conflict, errorMessage, ServiceError } from "../../errors";
import type { GithubService } from "../../github/github-service";
import type { FactoryPreviews } from "../../preview/preview";
import type { ProjectService } from "../../projects/project-service";
import { TYPE_LABEL } from "../classify";
import type { FactoryContext } from "../context";
import type { FactoryService } from "../factory-service";
import { FACTORY_LABEL } from "../intake";
import { type FactorySetupService, visionVersion } from "../setup-guide";
import { APP_DESCRIPTION, appFiles, goalsOf, LIMITS, startsTheApp, TUNING, withGoal } from "./app";
import { costOf, type EndingDeps, removeProject } from "./ending";
import { readFacts, stoppedAlong } from "./facts";
import { darkSince, filedIssue, lastAsk, moved, problem, projectOf, stopSince } from "./machine";
import type { OnGithub } from "./on-github";
import { RepositoryStep, type RepositoryStepDeps } from "./repository";
import {
  hasOwnLimits,
  isAsOffered,
  isTuningUntouched,
  keptLimits,
  limitsOf,
  offeredLimits,
} from "./settings";
import type { WorkRecord } from "./work-record";

/**
 * What the tutorial's steps do (§13): each through the service that owns it, with that service's
 * own rules. A step that fails says why and stops there, and only the person's next answer tries
 * it again.
 */

export interface TutorialStepsDeps extends EndingDeps, RepositoryStepDeps {
  store: Pick<EventStore, "append">;
  setup: RepositoryStepDeps["setup"] &
    Pick<FactorySetupService, "createApp" | "state" | "writeVision" | "commit">;
  service: Pick<
    FactoryService,
    "vision" | "setMode" | "setKillSwitch" | "resetBudget" | "resume" | "soon"
  >;
  /** The factory's own state (`FactoryService.ctx`). */
  factory: FactoryContext;
  projects: Pick<ProjectService, "get" | "list" | "archive">;
  github: OnGithub & Pick<GithubService, "createIssue" | "listIssues">;
  previews: Pick<FactoryPreviews, "status" | "act">;
  now?: () => Date;
}

const NOTHING_KNOWN = { issue: null, item: null, darkSince: null, stopSince: null };

export class TutorialSteps {
  private readonly repository: RepositoryStep;

  constructor(
    private readonly deps: TutorialStepsDeps,
    private readonly save: (t: Tutorial) => Tutorial,
    private readonly record: Pick<WorkRecord, "markedIssue">,
  ) {
    this.repository = new RepositoryStep(deps);
  }

  /** The person's answer, in the step that asked for it. */
  answer(t: Tutorial, answer: TutorialAnswer): Promise<Tutorial> {
    const on = (step: Tutorial["step"], run: () => Promise<Tutorial>) => {
      if (t.step !== step)
        throw conflict("That isn't what the tutorial asks now.", TUTORIAL_MOVED_ON);
      return this.during(t, run);
    };
    switch (answer.do) {
      case "add_goal":
        return on("vision", () => this.addGoal(t, answer.goal));
      case "keep_vision":
        return on("vision", () => this.keepVision(t));
      case "propose":
        return on("repository", () => this.repository.want(t, answer, { fresh: false }));
      case "create_repository":
        return on("repository", () => this.repository.create(t, answer.proposal));
      case "use_repository":
        return on("repository", () => this.repository.use(t, answer.repository));
      case "keep_local":
        return on("repository", () => this.repository.keepHere(t));
      case "ask":
        return on("ask", async () =>
          moved(t, this.now(), [{ kind: "asked", text: answer.text }], { step: "change" }),
        );
      case "looked":
        return on("look", async () => {
          const isDark = this.deps.projects.get(projectOf(t)).autonomyMode === "dark_factory";
          // Nobody is asked to do what they have done already.
          return isDark
            ? moved(t, this.now(), [{ kind: "looked" }, { kind: "dark_on", how: "before" }], {
                step: "scout",
              })
            : moved(t, this.now(), [{ kind: "looked" }], { step: "dark" });
        });
      case "go_dark":
        return on("dark", async () => {
          await this.switchMode(t, "dark_factory");
          return moved(t, this.now(), [{ kind: "dark_on", how: "guide" }], { step: "scout" });
        });
      case "skip_dark":
        return on("dark", async () => {
          const { others } = readFacts(this.deps, projectOf(t), NOTHING_KNOWN).project;
          return moved(t, this.now(), [{ kind: "dark_skipped" }], {
            step: "stop",
            others: others.running,
          });
        });
      case "leave_stopped":
        return on("stopped", () => this.leaveStopped(t, answer.startOthers === true));
      case "shown_around":
        return on("leave", async () =>
          moved(t, this.now(), [{ kind: "shown_around" }], {
            step: "end",
            cost: await costOf(this.deps, projectOf(t), t.createdAt),
          }),
        );
      case "finish":
        return on("end", () => this.finish(t, answer.choice));
      case "more_budget":
        return this.during(t, async () => {
          await this.deps.service.resetBudget(projectOf(t));
          return { ...t, problem: null };
        });
      case "settings":
        if (t.problem?.kind !== "own_settings")
          throw conflict("That isn't what the tutorial asks now.", TUTORIAL_MOVED_ON);
        return on("switch_on", () => this.switchOn(t, answer.choice));
      case "start_factory":
        // Only as the answer to being told that it was stopped somewhere else.
        if (t.problem?.kind !== "stopped_elsewhere")
          throw conflict("That isn't what the tutorial asks now.", TUTORIAL_MOVED_ON);
        return this.during(t, async () => {
          await this.deps.service.setKillSwitch(projectOf(t), false);
          return { ...t, problem: null };
        });
      case "check":
      case "start_app":
        return this.during(t, () => this.tryAgain(t));
      case "agree":
      case "decline":
      case "start_over":
      case "leave":
        throw conflict("That isn't what the tutorial asks now.", TUTORIAL_MOVED_ON);
    }
  }

  /**
   * What the step does by itself, once: a failure waits for the person (`problem`). `fresh`: they
   * asked for another try.
   */
  async carryOut(t: Tutorial, fresh: boolean): Promise<Tutorial> {
    if (t.problem && !(fresh && t.problem.kind === "app")) return t;
    if (t.step === "ready") return this.during(t, () => this.makeApp(t));
    if (t.step === "switch_on" && !t.moments.some((m) => m.kind === "factory_on"))
      return this.during(t, () => this.switchOn(t));
    if (t.step === "change" && !filedIssue(t)) return this.during(t, () => this.file(t), "issue");
    // Also after a restart, when it isn't running any more.
    if (t.projectId && t.appUrl === null) await this.runApp(t, fresh);
    return t;
  }

  /**
   * Runs a step's work, with the tutorial `busy` meanwhile for other devices. A refusal becomes
   * what stands in the way; an answer to something that changed since goes back as an error.
   */
  private async during(
    t: Tutorial,
    run: () => Promise<Tutorial>,
    kind: "setup" | "issue" = "setup",
  ): Promise<Tutorial> {
    this.save({ ...t, busy: true });
    try {
      return this.save({ ...(await run()), busy: false });
    } catch (error) {
      if (error instanceof ServiceError && error.code === TUTORIAL_MOVED_ON) {
        this.save({ ...t, busy: false });
        throw error;
      }
      return this.save({ ...t, busy: false, problem: problem(kind, errorMessage(error)) });
    }
  }

  // ---------------------------------------------------------------- setting up

  private async makeApp(t: Tutorial): Promise<Tutorial> {
    const { name, folder } = t.offer;
    const agreed = t.moments.findLast((m) => m.kind === "agreed")?.at ?? t.createdAt;
    // A server that stopped right after making it finds it again. Never an earlier project whose
    // folder is gone: this one isn't in it.
    const made = this.deps.projects
      .list()
      .find((p) => resolve(p.path) === resolve(folder) && p.createdAt >= agreed);
    const project =
      made ??
      (await this.deps.setup.createApp({
        name,
        description: APP_DESCRIPTION,
        files: appFiles(),
      }));
    const goals = goalsOf(this.deps.service.vision(project.id).contents);
    return moved(t, this.now(), [{ kind: "app_made" }], {
      step: "vision",
      projectId: project.id,
      goals,
    });
  }

  private async addGoal(t: Tutorial, goal: string): Promise<Tutorial> {
    const id = projectOf(t);
    const { contents } = this.deps.service.vision(id);
    const { vision } = await this.deps.setup.writeVision(id, {
      contents: withGoal(contents, goal),
      basedOn: visionVersion(contents),
    });
    return moved(t, this.now(), [{ kind: "goal_added", goal }], {
      goals: goalsOf(vision.contents),
      problem: null,
    });
  }

  private async keepVision(t: Tutorial): Promise<Tutorial> {
    const { git } = await this.deps.setup.state(projectOf(t));
    if (git.commits === 0) await this.deps.setup.commit(projectOf(t));
    const kept = moved(t, this.now(), [{ kind: "vision_kept" }], { step: "repository" });
    return this.repository.offer(kept);
  }

  // ---------------------------------------------------------------- the factory and the app

  /**
   * With the offer's settings, which their yes was to. What they have set themselves, also before
   * it was a factory, is changed only when they choose the offer's (`settings.ts`).
   */
  private async switchOn(t: Tutorial, choice?: "keep" | "offered"): Promise<Tutorial> {
    const project = this.deps.projects.get(projectOf(t));
    const { factoryLimits: own, autonomyMode } = project;
    const isTheirs = hasOwnLimits(project);
    if (isTheirs && !choice && !isAsOffered(project)) {
      const limits = limitsOf({ factoryLimits: keptLimits(own) });
      return { ...t, limits, problem: problem("own_settings") };
    }
    const limits = !isTheirs ? LIMITS : choice === "offered" ? offeredLimits(own) : keptLimits(own);
    const isOn = isFactoryMode(autonomyMode);
    const tuning = this.deps.factory.store.loop(project.id)?.tuning;
    if (!isOn || limits !== own)
      await this.deps.service.setMode(project.id, {
        mode: isOn ? autonomyMode : "software_factory",
        limits,
        ...(!isOn && isTuningUntouched(tuning) ? { tuning: TUNING } : {}),
      });
    const on = { ...t, problem: null };
    await this.runApp(on, false);
    const now = this.deps.projects.get(project.id);
    const said = { kind: "factory_on" as const, limits: limitsOf(now), own: !isAsOffered(now) };
    return moved(on, this.now(), [said], { limits: said.limits });
  }

  /** On again as it was, after someone switched it off. */
  private async switchBack(t: Tutorial): Promise<void> {
    if (isFactoryMode(this.deps.projects.get(projectOf(t)).autonomyMode)) return;
    await this.switchMode(t, darkSince(t) ? "dark_factory" : "software_factory");
  }

  /** The mode alone, through the checks every switch goes through: the settings stay theirs. */
  private async switchMode(t: Tutorial, mode: "software_factory" | "dark_factory"): Promise<void> {
    const { id, autonomyMode, factoryLimits } = this.deps.projects.get(projectOf(t));
    if (autonomyMode !== mode) await this.deps.service.setMode(id, { mode, limits: factoryLimits });
  }

  /**
   * Starts the app on this computer, as the offer said. Only with the command it was made with:
   * another one (someone changed it) is for the person to look at first (`facts.ts` says so).
   * One that failed is started again only when they ask (`again`), and one they stopped only when
   * they start it.
   */
  private async runApp(t: Tutorial, again: boolean): Promise<void> {
    if (t.appStopped) return;
    const id = projectOf(t);
    if (!isFactoryMode(this.deps.projects.get(id).autonomyMode)) return;
    const { phase, plan } = this.deps.previews.status(id);
    try {
      if (phase === "ready" && plan && startsTheApp(plan))
        await this.deps.previews.act(id, { action: "start", planId: plan.id });
      else if (phase === "idle" || (phase === "failed" && again))
        await this.deps.previews.act(id, { action: "prepare" });
    } catch (error) {
      // It is still busy with the last one, or moved on just now: the next look tries again.
      const soon = error instanceof ServiceError && error.code.startsWith("preview_");
      if (!soon) throw error;
    }
  }

  /** The person's words as an issue of theirs, where the app is kept, for the factory to take on. */
  private async file(t: Tutorial): Promise<Tutorial> {
    const projectId = projectOf(t);
    const ask = lastAsk(t);
    if (!ask) return t;
    const mark = `<!-- codeden:tutorial ${ask.id} -->`;
    // Looked for every time: an earlier try may have filed it, and been cut off right after.
    const issue =
      (await this.record.markedIssue(projectId, mark)) ??
      (await this.deps.github.createIssue(projectId, {
        title: titleOf(ask.text),
        body: `${ask.text}\n\n_Asked for in CodeDen._\n${mark}`,
        // Its type is said here, so no model has to work it out.
        labels: [FACTORY_LABEL, TYPE_LABEL.feature],
      }));
    const askedFor = { sessionId: tutorialSpeaker(t.id), itemId: ask.id, at: ask.at };
    this.deps.store.append([
      {
        type: "factory.request.recorded",
        sessionId: null,
        payload: { request: { projectId, issueNumber: issue.number, askedFor } },
      },
    ]);
    this.deps.service.soon(projectId);
    return moved(t, this.now(), [{ kind: "filed", number: issue.number, url: issue.url }]);
  }

  /** The way on after something stood in the way: what that was decides what is tried. */
  private async tryAgain(t: Tutorial): Promise<Tutorial> {
    const id = t.projectId;
    // They chose GitHub, and say that they have signed in.
    if (t.step === "repository" && t.problem?.kind === "github")
      return this.repository.want(t, {}, { fresh: true });
    if (id && t.problem?.kind === "paused") await this.deps.service.resume(id);
    if (id && t.problem?.kind === "switched_off") await this.switchBack(t);
    // Not only looked for: started again from what is merged now.
    if (id && t.problem?.kind === "app_behind")
      await this.deps.previews.act(id, { action: "refresh" });
    // The rest is done by its step, which looks afresh.
    return { ...t, problem: null };
  }

  /** Their own factories stopped along with it: said, and started again when they want that. */
  private async leaveStopped(t: Tutorial, startOthers: boolean): Promise<Tutorial> {
    const along = stoppedAlong(this.deps.factory, projectOf(t), stopSince(t));
    if (startOthers) for (const { id } of along) await this.deps.service.setKillSwitch(id, false);
    const others = along.length === 0 ? null : startOthers ? "started" : "stopped";
    return moved(t, this.now(), [{ kind: "left_stopped", others }], { step: "leave" });
  }

  private async finish(
    t: Tutorial,
    choice: Extract<TutorialAnswer, { do: "finish" }>["choice"],
  ): Promise<Tutorial> {
    const id = projectOf(t);
    const { killSwitch } = this.deps.projects.get(id);
    // Also when it was switched off in the full app: they want it running.
    if (choice === "keep") await this.switchBack(t);
    if (choice === "keep" && killSwitch) await this.deps.service.setKillSwitch(id, false);
    // The Den's own stop, which "go" there takes back.
    if (choice === "stop" && !killSwitch)
      await this.deps.service.setKillSwitch(id, true, { inDen: true });
    const cost = await costOf(this.deps, id, t.createdAt);
    const now = choice === "remove" ? null : this.standing(id);
    const appLeft = choice === "remove" && (await removeProject(this.deps, id));
    return moved(t, this.now(), [{ kind: "finished", choice, now, appLeft }], {
      status: "ended",
      cost,
      problem: null,
    });
  }

  /** How the factory is left, whatever was chosen: also when the switch for all of them is on. */
  private standing(id: string): "dark" | "software" | "stopped" {
    const { killSwitch, autonomyMode } = this.deps.projects.get(id);
    const isStopped = killSwitch || this.deps.factory.settings.get().factory.killSwitch;
    if (isStopped || !isFactoryMode(autonomyMode)) return "stopped";
    return autonomyMode === "dark_factory" ? "dark" : "software";
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}

/** An issue's title from the person's words: the first line, cut at a word. */
function titleOf(text: string): string {
  const line =
    text
      .split(/\r?\n/)[0]
      ?.trim()
      .replace(/[.\s]+$/, "") ?? text;
  const cut = line.length > 80 ? `${line.slice(0, 77).replace(/\s+\S*$/, "")}...` : line;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}
