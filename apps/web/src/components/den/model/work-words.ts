import type { DenWork } from "./engine";
import { plural } from "./words";

/** Where a piece of work is, in plain words. */
const WHERE: Partial<Record<DenWork["step"], string>> = {
  intake: "being sorted",
  queued: "waiting for a free agent",
  analyze: "being planned",
  reproduce: "being reproduced",
  implement: "being built",
  review: "in review",
  merge: "waiting for its checks before the merge",
};

/** One piece of work in one plain sentence, for the hidden list and for worlds that say it. */
export function describeWork(work: DenWork): string {
  const number = work.number ? `#${work.number}, ` : "";
  const name = `${work.title} (${number}${work.projectName})`;
  const where = WHERE[work.step] ?? "in progress";
  switch (work.state) {
    case "done":
      return `${name} has shipped.`;
    case "dropped":
      return `${name} was dropped.`;
    case "failed":
      return work.attempts
        ? `${name} stopped after ${plural(work.attempts, "round")} of review.`
        : `${name} stopped.`;
    case "needs":
      return `${name} waits for you: ${work.need?.question ?? "it has a question"}`;
    case "halted":
      return `${name} stands still while the factory is stopped.`;
    default:
      return `${name} is ${where}${work.attempts ? `, on round ${work.attempts + 1}` : ""}.`;
  }
}
