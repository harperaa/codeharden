import {
  type VerificationGlobalLessonAction,
  VerificationLearningView,
  type VerificationLessonAction,
  type VerificationProposalAction,
  type VerificationSharedCheckDecisionBody,
  VerificationSharedView,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/**
 * The learning loop's calls on the Verification page (`docs/codeharden-verification-page.md`,
 * "Lessons and proposals" and "Shared across projects"). Each action answers with the view as it
 * is after it.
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
  /** The "All projects" block's Shared lines (phase 6). */
  verificationShared(): Promise<VerificationSharedView>;
  /** Use a lesson in all projects, with the text the person confirmed (this computer only). */
  verificationConfirmGlobal(candidate: string, text: string): Promise<VerificationSharedView>;
  /** Retire or restore a global lesson in one project, or withdraw it (this computer only). */
  verificationGlobalAction(
    id: string,
    action: VerificationGlobalLessonAction,
    projectId?: string,
  ): Promise<VerificationSharedView>;
  /** Record the project's decision on a shared check (this computer only). */
  verificationSharedDecision(
    projectId: string,
    proposalId: string,
    body: VerificationSharedCheckDecisionBody,
  ): Promise<VerificationLearningView>;
}

export function httpLearningApi(http: Fetcher, base: string): LearningApi {
  const project = (id: string) => `${base}/projects/${encodeURIComponent(id)}`;
  const parse = (v: unknown) => VerificationLearningView.parse(v);
  const parseShared = (v: unknown) => VerificationSharedView.parse(v);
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
    verificationShared: () => http.get(`${base}/shared`, parseShared),
    verificationConfirmGlobal: (candidate, text) =>
      http.post(`${base}/shared/lessons`, { candidate, text }, parseShared),
    verificationGlobalAction: (id, action, projectId) =>
      http.post(
        `${base}/shared/lessons/${encodeURIComponent(id)}/${action}`,
        projectId ? { projectId } : {},
        parseShared,
      ),
    verificationSharedDecision: (projectId, proposalId, body) =>
      http.post(
        `${project(projectId)}/shared-checks/${encodeURIComponent(proposalId)}/decision`,
        body,
        parse,
      ),
  };
}
