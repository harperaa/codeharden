import type { PipelineStep } from "@codeden/contracts";
import type { DenOption } from "../model/engine";
import { words } from "../model/words";
import type { Day } from "./day";
import type { Piece } from "./pieces";
import { findItsOwnWay } from "./way";

/** Stopping the example's factories in the two steps of the real switch, and starting them again. */

/**
 * The steps in which work has its pull request. Like the real switch, stopping keeps those, and
 * what was still being built goes back to the queue and starts over.
 */
const HAS_PULL_REQUEST: ReadonlySet<PipelineStep> = new Set(["review", "merge"]);

const STOP_OPTIONS: DenOption[] = [
  { id: "drain", label: "Finish, then stop", primary: true },
  { id: "now", label: "Stop now" },
];

export function askWhichStop(day: Day): void {
  if (day.state.stopped || day.asking("stop")) return;
  const n = day.state.today.inFlight;
  const pieces = n === 1 ? "one piece" : `${words(n)} pieces`;
  const question = `Shall I let the ${pieces} of work in flight finish first, or stop right now?`;
  day.say(question, {
    id: `stop-${day.nextId()}`,
    kind: "stop",
    workId: null,
    question,
    detail: null,
    options: STOP_OPTIONS,
    freeText: false,
  });
}

export function halt(day: Day, how: "drain" | "now", by: { byHand: boolean; said?: string }): void {
  if (day.state.stopped) return;
  if (by.byHand) {
    day.inCharge = "you";
    day.frozen = true;
  }
  const asked = day.asking("stop");
  if (asked) {
    asked.answered = how === "now" ? "Stop now" : "Finish, then stop";
    day.hear(by.said ?? asked.answered);
    day.emitter.emit("answered", { message: asked });
  }
  if (how === "now") {
    stopEverything(day, asked ? 0.7 : 0.3);
    return;
  }
  day.state.draining = true;
  day.emitter.emit("draining", {});
  for (const piece of day.busy()) findItsOwnWay(day, piece);
  const n = day.state.today.inFlight;
  const last = `the ${words(n)} in flight ${n === 1 ? "is" : "are"} done`;
  day.replySoon(0.6, () => `Nothing new will start. I'll stop when ${last}.`);
}

export function stopEverything(day: Day, delay: number): void {
  const n = day.state.today.working;
  for (const piece of day.busy()) {
    piece.held = piece.work.state === "checking" ? "checking" : "working";
    day.mark(piece, piece.work.step, "halted");
  }
  for (const project of day.state.projects) project.scout = null;
  day.state.stopped = true;
  day.state.draining = false;
  day.emitter.emit("stopped", {});
  const agents = n === 1 ? "One agent was" : `${words(n, true)} agents were`;
  day.replySoon(delay, () =>
    n
      ? `Everything has stopped. ${agents} at work; what they were building goes back to the queue, and open pull requests stay open.`
      : "Everything has stopped. Nothing was left half done.",
  );
}

export function carryOn(day: Day, byHand: boolean): void {
  if (!day.state.stopped && !day.state.draining) return;
  if (byHand) day.inCharge = "you";
  day.state.stopped = false;
  day.state.draining = false;
  day.frozen = false;
  const startsOver: Piece[] = [];
  for (const piece of day.pieces) {
    if (piece.work.state !== "halted") continue;
    if (HAS_PULL_REQUEST.has(piece.work.step))
      day.mark(piece, piece.work.step, piece.held ?? "working");
    else startsOver.push(piece);
  }
  day.emitter.emit("resumed", {});
  for (const piece of startsOver) {
    const { work } = piece;
    const from = work.step;
    day.mark(piece, "queued", "waiting");
    if (from !== "queued") day.emitter.emit("step", { work, from, to: "queued", revised: true });
    findItsOwnWay(day, piece);
  }
  day.replySoon(0.7, () => {
    const n = day.state.today.working;
    const over = startsOver.length > 0;
    if (!n)
      return over
        ? "Running again. What was being built starts over."
        : "Running again. I'll start on the next piece of work.";
    const agents = n === 1 ? "One agent is" : `${words(n, true)} agents are`;
    return `Running again. ${agents} at work${over ? ", and what was being built starts over" : ""}.`;
  });
}
