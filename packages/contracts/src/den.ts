import { z } from "zod";
import { GitHubIssueRef, GitHubPrRef, Id, Timestamp } from "./common";
import { AutonomyMode, FactoryLoopState } from "./factory";
import { FactoryItemSource, FactoryItemStage, KillSwitchMode } from "./factory-api";
import { FactoryNeedKind } from "./factory-needs-you";
import { DiscoveryArea, PipelineStep, WorkType } from "./factory-pipeline";

/**
 * The Den (§13): the full-screen view for people who run factories. You talk to a project's
 * manager, or to the orchestrator about all of them, and the factories' work is drawn around that
 * conversation as one of several worlds.
 * It reads `GET /api/den`, which combines every factory project, so the view never assembles
 * them itself.
 */

/** The worlds the Den can be drawn as. All show the same facts and take the same actions. */
export const DEN_WORLDS = ["lights", "exposure", "sentence", "strings"] as const;
export const DenWorldId = z.enum(DEN_WORLDS);
export type DenWorldId = z.infer<typeof DenWorldId>;

/** Which view `/` opens: the full app, or the Den. */
export const HomeView = z.enum(["full", "den"]);
export type HomeView = z.infer<typeof HomeView>;

/** One stay of a piece of work in a pipeline step today; `to` is null while it is still there. */
export const DenStay = z.object({
  step: PipelineStep,
  from: Timestamp,
  to: Timestamp.nullable(),
  /** Whether an agent worked in it, or it only waited (for an agent, checks or a person). */
  worked: z.boolean(),
});
export type DenStay = z.infer<typeof DenStay>;

/** A piece of work of any factory project: everything in flight, and what finished today. */
export const DenItem = z.object({
  id: Id,
  projectId: Id,
  title: z.string(),
  type: WorkType.nullable(),
  stage: FactoryItemStage,
  step: PipelineStep,
  source: FactoryItemSource,
  issue: GitHubIssueRef.nullable(),
  pr: GitHubPrRef.nullable(),
  /**
   * The user's message this work came from (the orchestrator's chat), when it was asked for
   * there: its item id in that transcript and when it was sent. Null for all other work.
   */
  askedFor: z.object({ sessionId: Id, itemId: Id, at: Timestamp }).nullable().default(null),
  /** Rounds of revision so far. */
  attempts: z.int().nonnegative(),
  /** The session working on it right now, or whose question waits for an answer; else null. */
  activeSessionId: Id.nullable(),
  /** Whether that session is in a turn now, rather than waiting on a person or stopped. */
  working: z.boolean(),
  /** What a person has to do for it (`factoryNeed`), with its short label; null when nothing. */
  need: z.object({ kind: FactoryNeedKind, label: z.string() }).nullable(),
  reason: z.string().nullable(),
  createdAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  /** Its stays in the pipeline's steps, oldest first, clipped to today. */
  trail: z.array(DenStay),
});
export type DenItem = z.infer<typeof DenItem>;

/** A factory project as the Den shows it. */
export const DenProject = z.object({
  id: Id,
  name: z.string(),
  mode: AutonomyMode,
  loopState: FactoryLoopState,
  /** Its own kill switch; `DenSnapshot.stopped` covers the global one. */
  killSwitch: z.boolean(),
  /** Stopped, or finishing its work and then stopping, because the Den's stop said so. */
  stoppedInDen: z.boolean(),
  /** Stopped because its last drain ended by itself: the work that was in flight is done. */
  drained: z.boolean(),
  /** Sessions still at work although the project was stopped, because they couldn't be. */
  stillRunning: z.array(Id),
  pausedReason: z.string().nullable(),
  /** The scout while it is really looking, with the areas under review; null otherwise. */
  scout: z
    .object({
      phase: z.enum(["planning", "reviewing", "filing"]),
      areas: z.array(DiscoveryArea),
      findings: z.int().nonnegative(),
    })
    .nullable(),
  mergedToday: z.int().nonnegative().default(0),
  spendToday: z.object({ tokens: z.int().nonnegative(), usd: z.number().nonnegative() }),
  dailyBudget: z.object({
    tokens: z.int().positive().optional(),
    usd: z.number().positive().optional(),
  }),
});
export type DenProject = z.infer<typeof DenProject>;

/** `GET /api/den`: every factory project's work today, in one answer. */
export const DenSnapshot = z.object({
  /** The server's clock, and the start of its local day: what "today" means here. */
  now: Timestamp,
  dayStart: Timestamp,
  /** Whether nothing runs: every project is stopped, by the global switch or its own, and so is every agent. */
  stopped: z.boolean(),
  /** Whether at least one project finishes its work and then stops. */
  draining: z.boolean(),
  projects: z.array(DenProject),
  items: z.array(DenItem),
  /** Merged today across the projects (also counts items beyond those listed). */
  mergedToday: z.int().nonnegative(),
});
export type DenSnapshot = z.infer<typeof DenSnapshot>;

/**
 * `POST /api/den/stop`: stop every factory project, each by its own kill switch; with `projectId`,
 * only the one the Den shows.
 */
export const DenStopRequest = z.object({ mode: KillSwitchMode, projectId: Id.optional() });
export type DenStopRequest = z.infer<typeof DenStopRequest>;

/** What the kill switches answered, together. */
export const DenStopResult = z.object({
  /** Sessions that were stopped at work. */
  halted: z.int().nonnegative(),
  /** Whether a project finishes its work first, and how many pieces are still in flight there. */
  draining: z.boolean(),
  inFlight: z.int().nonnegative(),
  /** Projects whose switch failed, by name. */
  failed: z.array(z.string()),
  /** Projects where agents are still at work, because they couldn't be stopped. */
  stillRunning: z.array(z.object({ id: Id, name: z.string(), sessions: z.array(Id) })),
});
export type DenStopResult = z.infer<typeof DenStopResult>;

/** `POST /api/den/projects`: a new app of that name, in a folder of its own. */
export const DenNewProjectRequest = z.object({ name: z.string().trim().min(1).max(100) });
export type DenNewProjectRequest = z.infer<typeof DenNewProjectRequest>;

/** What `POST /api/den/projects` made. */
export const DenNewProjectResult = z.object({ id: Id, name: z.string() });
export type DenNewProjectResult = z.infer<typeof DenNewProjectResult>;

/** `POST /api/den/resume`: the same, for one project or all of them. */
export const DenResumeRequest = z.object({ projectId: Id.optional() });
export type DenResumeRequest = z.infer<typeof DenResumeRequest>;

/**
 * `POST /api/den/resume`: starts what the Den's stop stopped. A stop that was made anywhere else,
 * the global switch included, stands.
 */
export const DenResumeResult = z.object({
  /** By name. */
  running: z.array(z.string()),
  /** Released, and still paused for a reason of their own (a budget, failures). */
  paused: z.array(z.object({ id: Id, name: z.string(), reason: z.string() })),
  /** Still stopped: they were told to stop somewhere else, or by the global switch. */
  stayed: z.array(z.object({ id: Id, name: z.string() })),
  /** By name. */
  failed: z.array(z.string()),
});
export type DenResumeResult = z.infer<typeof DenResumeResult>;

/** The Den's settings: on the server, so they follow the user from the desk to the phone. */
export const DenSettings = z.object({
  /** Which view `/` opens. People who already used CodeDen keep the full app. */
  home: HomeView.default("full"),
  world: DenWorldId.default("lights"),
  /** When the one-time invitation was shown or made unnecessary (by opening the Den); null: not yet. */
  invitedAt: Timestamp.nullable().default(null),
  /** When the short introduction inside the Den was finished or closed. */
  introducedAt: Timestamp.nullable().default(null),
  /**
   * Projects that were started in the Den and are no factory yet: it shows them as well, with
   * their project manager, who sets them up. The latest last.
   */
  settingUp: z.array(Id).default([]),
});
export type DenSettings = z.infer<typeof DenSettings>;
