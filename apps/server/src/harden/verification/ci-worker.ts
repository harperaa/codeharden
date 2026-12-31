import { parentPort } from "node:worker_threads";
import {
  type ExpectedJobs,
  expectedJobs,
  type FilterInput,
  notApplicableChecks,
  type WorkflowFile,
} from "./ci-filters";

/**
 * The thread that reads workflow files (`ci-reader.ts` starts it, asks it one question at a time
 * and ends it when one takes too long). An entry of its own in the CLI's and the desktop app's
 * bundles (`workflow-reader.js`). It holds nothing but what it has read of the files.
 */

export type WorkflowQuestion =
  | {
      about: "expected";
      files: readonly WorkflowFile[];
      event: "pull_request" | "push";
      change: Omit<FilterInput, "names" | "refs">;
    }
  | { about: "not_applicable"; input: FilterInput };

export type WorkflowAnswer = ExpectedJobs | string[];

export function answerTo(q: WorkflowQuestion): WorkflowAnswer {
  return q.about === "expected"
    ? expectedJobs(q.files, q.event, q.change)
    : notApplicableChecks(q.input);
}

if (parentPort) {
  const port = parentPort;
  port.on("message", (q: WorkflowQuestion) => port.postMessage(answerTo(q)));
  port.postMessage("ready");
}
