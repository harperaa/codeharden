import type { DashboardApi } from "../harden-dashboard-api";

/**
 * The mock client's Dashboard, loaded on first use. The scenario is also what the Dev preview's
 * demo data shows (`components/harden/dashboard/demo-view.tsx`, loaded on demand): imported
 * statically here, the bundler would put it in a chunk shared with the entry even though builds
 * drop the mock client, and every first load would fetch it. Behind `import()` on both paths it
 * stays in a chunk of its own.
 */
export function lazyMockDashboardApi(): DashboardApi {
  let loaded: Promise<DashboardApi> | null = null;
  const api = () => {
    loaded ??= Promise.all([
      import("./harden-dashboard"),
      import("./harden-dashboard-scenario"),
    ]).then(([m, s]) => m.mockDashboardApi(s.dashboardScenario(s.dashboardVariantFromUrl())));
    return loaded;
  };
  return {
    verificationLearning: async (projectId) => (await api()).verificationLearning(projectId),
    verificationLessonAction: async (projectId, lessonId, action) =>
      (await api()).verificationLessonAction(projectId, lessonId, action),
    verificationProposalAction: async (projectId, proposalId, action, reason) =>
      (await api()).verificationProposalAction(projectId, proposalId, action, reason),
    verificationShared: async () => (await api()).verificationShared(),
    verificationConfirmGlobal: async (candidate, text) =>
      (await api()).verificationConfirmGlobal(candidate, text),
    verificationGlobalAction: async (id, action, projectId) =>
      (await api()).verificationGlobalAction(id, action, projectId),
    verificationSharedDecision: async (projectId, proposalId, body) =>
      (await api()).verificationSharedDecision(projectId, proposalId, body),
    rollup: async () => (await api()).rollup(),
    count: async () => (await api()).count(),
    history: async (days) => (await api()).history(days),
    act: async (req) => (await api()).act(req),
    refresh: async (itemId) => (await api()).refresh(itemId),
    settings: async () => (await api()).settings(),
    setSettings: async (settings) => (await api()).setSettings(settings),
    verificationMode: async (projectId) => (await api()).verificationMode(projectId),
    setVerificationMode: async (projectId, mode) =>
      (await api()).setVerificationMode(projectId, mode),
    setVerificationReviewByClass: async (projectId, byClass) =>
      (await api()).setVerificationReviewByClass(projectId, byClass),
    setVerificationLocalTests: async (projectId, localTests) =>
      (await api()).setVerificationLocalTests(projectId, localTests),
    verificationPage: async (days) => (await api()).verificationPage(days),
    verificationActiveCount: async () => (await api()).verificationActiveCount(),
    verificationPrRuns: async (projectId, prNumber) =>
      (await api()).verificationPrRuns(projectId, prNumber),
    verificationPrChecks: async (projectId, prNumber) =>
      (await api()).verificationPrChecks(projectId, prNumber),
    verificationAccept: async (req) => (await api()).verificationAccept(req),
    verificationAllowSize: async (projectId, prNumber, reason) =>
      (await api()).verificationAllowSize(projectId, prNumber, reason),
    verificationEscape: async (req) => (await api()).verificationEscape(req),
    verificationVerify: async (projectId, prNumber) =>
      (await api()).verificationVerify(projectId, prNumber),
    verificationDecideEscape: async (id, d) => (await api()).verificationDecideEscape(id, d),
    verificationOutsideTools: async (projectId) =>
      (await api()).verificationOutsideTools(projectId),
    verificationConfirmTools: async (projectId, names) =>
      (await api()).verificationConfirmTools(projectId, names),
    verificationConfirmFinding: async (id) => (await api()).verificationConfirmFinding(id),
  };
}
