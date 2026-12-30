import type { DiscoveryArea, PipelineStep } from "@codeden/contracts";
import { type DenNeed, PLACE } from "../model/engine";
import type { Day } from "./day";
import { askWhichStop, carryOn, halt } from "./kill-switch";
import { filedPiece, type Piece, stateIn } from "./pieces";
import type { FileLine, ScriptLine, StoryNeed } from "./story";
import { findItsOwnWay } from "./way";

/** Everything that can happen in the example: each a change of the day, and the event for it. */

const STEP_ORDER = Object.keys(PLACE) as PipelineStep[];

/** Performs one line of the script. */
export function perform(day: Day, line: ScriptLine): void {
  switch (line.type) {
    case "file":
      file(day, line, line.fromTag ? (day.tags.get(line.fromTag) ?? null) : null);
      break;
    case "say": {
      const message = day.hear(line.text);
      if (line.tag) day.tags.set(line.tag, message.id);
      break;
    }
    case "reply":
      if (!line.needs || day.piece(line.needs)) day.say(line.text);
      break;
    case "scout":
      look(day, line.project, line.phase, line.areas);
      break;
    case "found":
      found(day, line.project);
      break;
    case "askStop":
      askWhichStop(day);
      break;
    case "stop":
      halt(day, line.how, { byHand: false });
      break;
    case "resume":
      carryOn(day, false);
      break;
    default:
      performOn(day, line);
  }
}

function performOn(
  day: Day,
  line: Extract<ScriptLine, { type: "step" | "merged" | "need" | "failed" | "answer" }>,
): void {
  const piece = day.piece(line.id);
  if (!piece || piece.work.state === "done") return;
  if (line.type === "need") needs(day, piece, line.need, line.text, "needs");
  else if (line.type === "answer") answer(day, piece, line.option, { byHand: false });
  // Work a person started or answered goes its own way; the script no longer moves it.
  else if (piece.pilot) return;
  else if (line.type === "failed") {
    piece.work.attempts = line.attempts;
    needs(day, piece, line.need, line.text, "failed");
  } else if (piece.work.need) return;
  else if (line.type === "step") move(day, piece, line.to);
  else ship(day, piece);
}

export function file(
  day: Day,
  line: Omit<FileLine, "type">,
  message: string | null,
  pilot = false,
): void {
  if (day.piece(line.id) || (line.fromTag && !message)) return;
  const project = day.state.projects.find((p) => line.id.startsWith(`${p.id}-`));
  if (!project) return;
  const source = line.source === "scout" && day.factory === "software" ? "issue" : line.source;
  const piece = filedPiece({ ...line, source }, project, message, day.now(), pilot);
  day.pieces.push(piece);
  day.mark(piece, "queued", "waiting");
  day.emitter.emit("filed", { work: piece.work });
  if (pilot) findItsOwnWay(day, piece);
}

export function move(day: Day, piece: Piece, to: PipelineStep): void {
  const { work } = piece;
  const from = work.step;
  const revised = STEP_ORDER.indexOf(to) < STEP_ORDER.indexOf(from);
  if (revised) work.attempts++;
  day.mark(piece, to, stateIn(to));
  day.emitter.emit("step", { work, from, to, revised });
}

export function ship(day: Day, piece: Piece): void {
  day.mark(piece, "done", "done");
  day.emitter.emit("shipped", { work: piece.work });
}

export function needs(
  day: Day,
  piece: Piece,
  asked: StoryNeed,
  text: string,
  how: "needs" | "failed",
): void {
  const { work } = piece;
  if (work.need || work.state === "done") return;
  const need: DenNeed = {
    ...asked,
    id: `need-${day.nextId()}`,
    workId: work.id,
    freeText: asked.kind === "answer",
  };
  work.need = need;
  day.mark(piece, work.step, how);
  day.emitter.emit(how, { work });
  day.unasked.push({ need, text });
  askNext(day);
}

/** The conversation asks one thing at a time, the oldest first. */
function askNext(day: Day): void {
  if (day.asking("work")) return;
  const next = day.unasked.shift();
  if (next) day.say(next.text, next.need);
}

function look(
  day: Day,
  projectId: string,
  phase: "planning" | "reviewing" | "filing" | null,
  areas?: DiscoveryArea[],
): void {
  const project = day.state.projects.find((p) => p.id === projectId);
  if (!project || day.factory === "software") return;
  const before = project.scout;
  project.scout = phase && {
    phase,
    areas: areas ?? before?.areas ?? [],
    findings: before?.findings ?? 0,
  };
  day.emitter.emit("scout", { project, phase });
}

function found(day: Day, projectId: string): void {
  const project = day.state.projects.find((p) => p.id === projectId);
  if (!project?.scout) return;
  project.scout = { ...project.scout, findings: project.scout.findings + 1 };
  day.emitter.emit("found", { project, count: 1 });
}

/** Settles what a piece of work asked, with one of its options or the person's own words. */
export function answer(
  day: Day,
  piece: Piece,
  choice: string,
  by: { byHand: boolean; said?: string },
): void {
  const { work } = piece;
  const need = work.need;
  if (!need) return;
  if (by.byHand) day.inCharge = "you";
  const option = need.options.find((o) => o.id === choice);
  const label = option?.label ?? choice;
  const asked = day.state.messages.findLast((m) => m.need?.id === need.id);
  if (asked) asked.answered = label;
  day.unasked = day.unasked.filter((u) => u.need !== need);
  work.need = null;
  day.hear(by.said ?? label);
  if (asked) day.emitter.emit("answered", { message: asked });
  if (option?.id === "dismiss") {
    day.mark(piece, work.step, "dropped");
    day.emitter.emit("settled", { work });
    day.emitter.emit("dropped", { work });
    day.replySoon(0.8, () => `Dropped. #${work.number} is closed and nothing of it was merged.`);
  } else if (option?.opens) {
    // A pull request a person merges on its own page: in the example that takes a moment.
    day.mark(piece, "merge", "checking");
    day.emitter.emit("settled", { work });
    day.soon(3, () => ship(day, piece));
  } else {
    const from = work.step;
    if (need.kind === "retry") work.attempts = 0;
    day.mark(piece, "implement", "working");
    day.emitter.emit("settled", { work });
    if (from !== "implement")
      day.emitter.emit("step", { work, from, to: "implement", revised: false });
    day.replySoon(0.8, () =>
      need.kind === "retry"
        ? "Trying again now, with the clock pinned. I'll tell you if it stops again."
        : "Passed on. The agent is already building it that way.",
    );
    if (by.byHand) findItsOwnWay(day, piece);
  }
  day.soon(1.6, () => askNext(day));
}
