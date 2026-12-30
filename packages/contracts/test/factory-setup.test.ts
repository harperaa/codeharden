import { describe, expect, it } from "vitest";
import {
  CreateRepositoryResult,
  EventEnvelope,
  FactoryLimits,
  FactorySetupState,
  RepositoryName,
  RepositoryOwner,
  RepositoryProposal,
  SwitchModeResult,
} from "../src";

describe("setting up a factory", () => {
  it("round-trips the state, the proposal and what came of it", () => {
    const state = FactorySetupState.parse({
      projectId: "p-1",
      name: "To-do",
      path: "/work/to-do",
      git: {
        isRepo: true,
        branch: "main",
        commits: 1,
        uncommittedFiles: 0,
        identity: { name: "Ada", email: "ada@example.com" },
      },
      github: {
        connected: false,
        login: null,
        repository: null,
        message: "GitHub CLI is not logged in.",
        signInCommand: "gh auth login",
      },
      vision: { exists: true, path: ".codeden/VISION.md", committed: true },
      mode: "assisted",
      dailyBudget: {},
      autoMerge: false,
      stopped: false,
      devServer: { command: "npm run dev", port: null },
      missing: ["github_login", "repository", "mode"],
      next: "github_login",
    });
    expect(FactorySetupState.parse(JSON.parse(JSON.stringify(state)))).toEqual(state);

    const proposal = RepositoryProposal.parse({
      projectId: "p-1",
      owner: "octo",
      name: "to-do",
      visibility: "private",
      branch: "main",
      commit: "a".repeat(40),
      commits: 1,
      files: 3,
    });
    expect(RepositoryProposal.parse(JSON.parse(JSON.stringify(proposal)))).toEqual(proposal);
    for (const result of [
      {
        status: "created",
        isNew: true,
        repository: "octo/to-do",
        url: "https://github.com/octo/to-do",
        visibility: "private",
        branch: "main",
        commits: 1,
      },
      { status: "declined", answer: "Call it tasks" },
      { status: "pending" },
    ]) {
      expect(CreateRepositoryResult.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
    }
    // Kept in the event log, before and after GitHub answered.
    const startedAt = "2026-12-24T10:00:00.000Z";
    const started = { projectId: "p-1", owner: "octo", name: "to-do", visibility: "private" };
    for (const repository of [
      { ...started, githubId: null, startedAt, settledAt: null },
      { ...started, githubId: 1_234_567_890, startedAt, settledAt: startedAt },
    ]) {
      const event = EventEnvelope.parse({
        seq: 1,
        type: "factory.repository.updated",
        sessionId: null,
        ts: startedAt,
        payload: { repository },
      });
      expect(event.payload).toEqual({ repository });
    }
    const limits = FactoryLimits.parse({ dailyBudget: { usd: 10 } });
    for (const result of [
      { status: "switched", mode: "software_factory", limits },
      { status: "declined", answer: null },
      { status: "pending" },
    ]) {
      expect(SwitchModeResult.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
    }
  });

  it("takes only names GitHub keeps as they are, so the name agreed to is the one created", () => {
    for (const name of ["to-do", "My_App.2"])
      expect(RepositoryName.safeParse(name).success).toBe(true);
    for (const name of ["", "to do", "octo/to-do", "..", "to-do.git", "a\nb"]) {
      expect(RepositoryName.safeParse(name).success, JSON.stringify(name)).toBe(false);
    }
    expect(RepositoryOwner.safeParse("octo-org").success).toBe(true);
    for (const owner of ["-octo", "octo/x", ""]) {
      expect(RepositoryOwner.safeParse(owner).success, owner).toBe(false);
    }
  });
});
