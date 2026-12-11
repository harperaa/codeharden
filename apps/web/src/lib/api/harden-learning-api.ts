import {
  VerificationLearningView,
  type VerificationLessonAction,
  type VerificationProposalAction,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/**
 * The learning loop's calls on the Verification page (`docs/codeharden-verification-page.md`,
 * "Lessons and proposals"). Each action answers with the project's view as it is after it.
 */
export interface LearningApi {
  /** One project's lessons, proposals and corrections. */
  verificationLearning(projectId: string): Promise<VerificationLearningView>;
  /** Retire or restore a verification lesson, or forget a factory one (this computer only). */
  verificationLessonAction(
    projectId: string,
    lessonId: string,
    action: VerificationLessonAction,
  ): Promise<VerificationLearningView>;
  /** File a proposal as an issue, or dismiss it with a reason (this computer only). */
  verificationProposalAction(
    projectId: string,
    proposalId: string,
    action: VerificationProposalAction,
    reason?: string,
  ): Promise<VerificationLearningView>;
}

export function httpLearningApi(http: Fetcher, base: string): LearningApi {
  const project = (id: string) => `${base}/projects/${encodeURIComponent(id)}`;
  const parse = (v: unknown) => VerificationLearningView.parse(v);
  return {
    verificationLearning: (projectId) => http.get(`${project(projectId)}/learning`, parse),
    verificationLessonAction: (projectId, lessonId, action) =>
      http.post(
        `${project(projectId)}/lessons/${encodeURIComponent(lessonId)}/${action}`,
        {},
        parse,
      ),
    verificationProposalAction: (projectId, proposalId, action, reason) =>
      http.post(
        `${project(projectId)}/proposals/${encodeURIComponent(proposalId)}/${action}`,
        reason ? { reason } : {},
        parse,
      ),
  };
}
