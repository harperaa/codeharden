import { describe, expect, it } from "vitest";
import { Tutorial, TutorialAnswerRequest } from "../src";

const at = "2026-12-24T10:12:00.000Z";

describe("the factory tutorial", () => {
  it("round-trips a tutorial with what happened so far", () => {
    const tutorial = Tutorial.parse({
      id: "t-1",
      status: "active",
      step: "change",
      offer: {
        name: "Little list",
        folder: "C:\\Users\\ada\\codeden-projects\\little-list",
        dailyBudgetUsd: 5,
        minutes: 20,
        agents: ["Claude Code"],
      },
      projectId: "p-1",
      goals: ["Writing a task down takes a second"],
      proposal: null,
      appUrl: "http://127.0.0.1:4777/",
      cost: { usd: 1.84, billing: "subscription" },
      busy: false,
      problem: {
        kind: "waiting",
        detail: "Waiting: no build provider available until 14:00",
        fix: { kind: "login", command: "gh auth login", url: null },
      },
      moments: [
        { kind: "offered", at },
        { kind: "asked", at, text: "Make it green" },
        { kind: "filed", at, number: 1, url: "https://github.com/ada/little-list/issues/1" },
      ],
      createdAt: at,
      updatedAt: at,
    });
    expect(Tutorial.parse(JSON.parse(JSON.stringify(tutorial)))).toEqual(tutorial);
    // One saved before these were kept.
    expect(tutorial).toMatchObject({ connected: null, appStopped: false });
  });

  it("takes a yes to a repository only with all of what was agreed to", () => {
    const proposal = {
      projectId: "p-1",
      owner: "ada",
      name: "little-list",
      visibility: "private",
      branch: "main",
      commit: "a".repeat(40),
      commits: 1,
      files: 10,
    };
    const yes = (p: object) =>
      TutorialAnswerRequest.safeParse({
        tutorialId: "t-1",
        step: "repository",
        answer: { do: "create_repository", proposal: p },
      }).success;
    expect(yes(proposal)).toBe(true);
    for (const missing of ["owner", "name", "visibility", "commit"])
      expect(yes({ ...proposal, [missing]: undefined }), missing).toBe(false);
  });
});
