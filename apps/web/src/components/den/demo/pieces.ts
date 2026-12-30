import type { DenItem, DenProject, FactoryItemStage, PipelineStep } from "@codeden/contracts";
import { seedOf } from "../model/emitter";
import { type DenWork, PLACE, type WorkState } from "../model/engine";
import { type FileLine, type OpeningWork, PROJECTS } from "./story";

/** The example's work: a `DenWork` as the worlds see it, plus what only the script needs. */
export interface Piece {
  work: DenWork;
  /** Seconds of work time at which its agent's next tool call comes. */
  nextAct: number;
  /** It finds its own way to main instead of following the script (a person started it). */
  pilot: boolean;
  /** How it was before everything stopped, to go back to on resume. */
  held: "working" | "checking" | null;
}

const AGENT_STEPS: ReadonlySet<PipelineStep> = new Set([
  "analyze",
  "reproduce",
  "implement",
  "review",
]);

export function stateIn(step: PipelineStep): WorkState {
  if (AGENT_STEPS.has(step)) return "working";
  if (step === "merge") return "checking";
  return step === "done" ? "done" : "waiting";
}

function stageOf(step: PipelineStep, state: WorkState): FactoryItemStage {
  if (state === "failed") return "failed";
  if (state === "dropped") return "rejected";
  if (step === "done") return "merged";
  if (step === "queued") return "backlog";
  return step === "review" || step === "merge" ? "verifying" : "building";
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The record the server would send for it, so a world that reads `raw` finds the same facts. */
export function rawItem(work: Omit<DenWork, "raw">): DenItem {
  const url = `https://example.com/${work.projectId}/${work.number}`;
  const working = work.state === "working";
  return {
    id: work.id,
    projectId: work.projectId,
    title: work.title,
    type: work.type,
    stage: stageOf(work.step, work.state),
    step: work.step,
    source: work.source === "scout" ? "discovery" : "issue",
    issue: work.number ? { number: work.number, url } : null,
    pr: null,
    askedFor: work.fromMessage
      ? { sessionId: "example", itemId: work.fromMessage, at: iso(work.createdAt) }
      : null,
    attempts: work.attempts,
    activeSessionId: working ? `${work.id}-agent` : null,
    working,
    need:
      work.need && (work.need.kind === "answer" || work.need.kind === "retry")
        ? { kind: work.need.kind, label: work.need.question }
        : null,
    reason: null,
    createdAt: iso(work.createdAt),
    finishedAt: work.finishedAt === null ? null : iso(work.finishedAt),
    trail: work.trail.map((t) => ({
      step: t.step,
      from: iso(t.from),
      to: t.to === null ? null : iso(t.to),
      worked: t.state === "working",
    })),
  };
}

function makePiece(work: Omit<DenWork, "raw">, nextAct: number, pilot: boolean): Piece {
  return { work: { ...work, raw: rawItem(work) }, nextAct, pilot, held: null };
}

/** A piece of work that was already there when the day opened. */
export function openingPiece(
  from: OpeningWork,
  { dayStart, software, nextAct }: { dayStart: number; software: boolean; nextAct: number },
): Piece {
  const at = (minute: number) => dayStart + minute * 60_000;
  const project = PROJECTS.find((p) => from.id.startsWith(p.id)) ?? PROJECTS[0];
  return makePiece(
    {
      id: from.id,
      number: from.number,
      title: from.title,
      type: from.type,
      projectId: project.id,
      projectName: project.name,
      source: software ? "issue" : from.source,
      fromMessage: null,
      step: from.step,
      state: from.state,
      place: PLACE[from.step],
      attempts: from.attempts,
      need: null,
      doing: null,
      seed: seedOf(from.id),
      createdAt: at(from.createdAt),
      finishedAt: from.finishedAt === null ? null : at(from.finishedAt),
      trail: from.trail.map((t) => ({
        step: t.step,
        state: t.state,
        worked: t.state === "working" || t.state === "checking",
        from: at(t.from),
        to: t.to === null ? null : at(t.to),
      })),
    },
    nextAct,
    false,
  );
}

/** A piece of work filed during the day; the engine puts it in the queue. */
export function filedPiece(
  line: Omit<FileLine, "type" | "fromTag">,
  project: DenProject,
  fromMessage: string | null,
  now: number,
  pilot: boolean,
): Piece {
  return makePiece(
    {
      id: line.id,
      number: line.number,
      title: line.title,
      type: line.workType,
      projectId: project.id,
      projectName: project.name,
      source: line.source,
      fromMessage,
      step: "queued",
      state: "waiting",
      place: PLACE.queued,
      attempts: 0,
      need: null,
      doing: null,
      seed: seedOf(line.id),
      createdAt: now,
      finishedAt: null,
      trail: [],
    },
    0,
    pilot,
  );
}
