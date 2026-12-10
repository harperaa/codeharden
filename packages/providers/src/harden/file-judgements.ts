import type { RiskAssessment } from "../policy/assessment";
import {
  classifyGlob as globWithin,
  classifyRead as readWithin,
  classifyWrite as writeWithin,
} from "../policy/harden-preview-guard";
import { judgedFile } from "../policy/harden-scan";
import type { RiskContext } from "../policy/targets";

/**
 * A file tool's path judged with a length and work limit of its own (§11.2): a path or pattern
 * longer than the classifier reads, one that takes too much reading, or one whose reading fails
 * asks with the weight of CodeDen's own files, and never ends in an error (`judgedFile`). Each
 * judgement covers both of the preview guard's readings (`../policy/harden-preview-guard`, the
 * session's home and, inside a prod preview, the starting app's). This module is CodeHarden's:
 * `../policy/risk` exports these in place of the preview guard's own, which they call.
 */

/** Classify a file write or edit (`../policy/targets`' `classifyWrite`), bounded. */
export function classifyWrite(target: string, ctx: RiskContext): RiskAssessment {
  return judgedFile([target], () => writeWithin(target, ctx));
}

/** Classify a file read (`../policy/targets`' `classifyRead`), bounded. */
export function classifyRead(target: string, ctx: RiskContext): RiskAssessment {
  return judgedFile([target], () => readWithin(target, ctx));
}

/** Classify a file-name search (`../policy/targets`' `classifyGlob`), bounded. */
export function classifyGlob(
  pattern: string,
  base: string | undefined,
  ctx: RiskContext,
): RiskAssessment {
  return judgedFile([pattern, base ?? ""], () => globWithin(pattern, base, ctx));
}
