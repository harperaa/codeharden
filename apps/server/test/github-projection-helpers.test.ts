import type { GitHubRepo, Project } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { githubRepoChanged, isGithubEvent } from "../src/services/github/projection";

const repo: GitHubRepo = {
  owner: "acme",
  repo: "widgets",
  remoteUrl: "https://github.com/acme/widgets.git",
  defaultBranch: "main",
};

function githubProject(github: GitHubRepo): Project {
  return { kind: "github", github } as unknown as Project;
}

const localProject = { kind: "local", github: null } as unknown as Project;

describe("githubRepoChanged", () => {
  it("is false without a stored row", () => {
    expect(githubRepoChanged(undefined, githubProject(repo))).toBe(false);
  });

  it("is false when the next project is local", () => {
    expect(githubRepoChanged({ github: repo }, localProject)).toBe(false);
    expect(githubRepoChanged({ github: null }, localProject)).toBe(false);
  });

  it("is true when a local project becomes a GitHub one", () => {
    expect(githubRepoChanged({ github: null }, githubProject(repo))).toBe(true);
  });

  it("is false for the same repository", () => {
    expect(githubRepoChanged({ github: repo }, githubProject({ ...repo }))).toBe(false);
  });

  it("is false for the same owner and repo in another case", () => {
    expect(
      githubRepoChanged(
        { github: repo },
        githubProject({ ...repo, owner: "ACME", repo: "Widgets" }),
      ),
    ).toBe(false);
  });

  it("is false when only the remote URL or the default branch changed", () => {
    const moved = { ...repo, remoteUrl: "git@github.com:acme/widgets.git" };
    expect(githubRepoChanged({ github: repo }, githubProject(moved))).toBe(false);
    const branch = { ...repo, defaultBranch: "trunk" };
    expect(githubRepoChanged({ github: repo }, githubProject(branch))).toBe(false);
  });

  it("is true for another owner or another repo", () => {
    expect(githubRepoChanged({ github: repo }, githubProject({ ...repo, owner: "other" }))).toBe(
      true,
    );
    expect(githubRepoChanged({ github: repo }, githubProject({ ...repo, repo: "gadgets" }))).toBe(
      true,
    );
  });
});

describe("isGithubEvent", () => {
  it("is true for github.synced, issue.*, pr.* and review.submitted", () => {
    for (const type of [
      "github.synced",
      "issue.upserted",
      "issue.closed",
      "pr.upserted",
      "pr.merged",
      "review.submitted",
    ]) {
      expect(isGithubEvent({ type }), type).toBe(true);
    }
  });

  it("is false for session and project events and look-alikes", () => {
    for (const type of [
      "session.created",
      "project.updated",
      "reviews.submitted",
      "review.requested",
      "issues.upserted",
      "prs.upserted",
      "github.sync",
      "factory.item.updated",
    ]) {
      expect(isGithubEvent({ type }), type).toBe(false);
    }
  });
});
