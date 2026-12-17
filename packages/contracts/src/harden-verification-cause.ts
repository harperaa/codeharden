import { z } from "zod";

/**
 * Why a check failed (`docs/codeharden-verification-design.md` §3.3, "Causes"), set by code
 * wherever code can tell. In a file of its own so the record's parts (proposals, the learning
 * loop) can name it without importing the record union itself.
 */
export const VerificationCause = z.enum([
  "protected_path",
  "oversize",
  "missing_test_results",
  "missing_ui_evidence",
  "type_error",
  "lint",
  "test_failure",
  "build",
  "ci_other",
  "ci_not_started",
  "criterion_unmet",
  "vision",
  "missing_tests",
  "security_concern",
  "vulnerable_dependency",
  "defect",
  "docs_mismatch",
  "reviewer_stalled",
  "provider_unavailable",
  "github_error",
  "conflict",
  "ci_stuck",
  "ci_unconfirmed",
  "no_safe_place",
  "other",
]);
export type VerificationCause = z.infer<typeof VerificationCause>;
