import { describe, expect, it } from "vitest";
import {
  SkillCopyPreview,
  SkillCopyRequest,
  SkillCopyResponse,
  SkillCopyTarget,
} from "../src/index";

const source = { root: "home", path: ".claude/skills/deploy/SKILL.md" };
const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value));

describe("skill copy contracts", () => {
  it("round-trips the requests and answers", () => {
    const request = {
      source,
      target: { provider: "codex", scope: "project", projectId: "p1" },
      digest: "abc",
    };
    expect(SkillCopyRequest.parse(roundTrip(request))).toEqual(request);
    const preview = {
      from: "/home/you/.claude/skills/deploy",
      to: "/repo/.agents/skills/deploy",
      files: [{ path: "SKILL.md", sizeBytes: 12 }],
      totalBytes: 12,
      skippedGit: true,
      otherAgentKeys: [{ key: "allowed-tools", provider: "claude" }],
      digest: "abc",
    };
    expect(SkillCopyPreview.parse(roundTrip(preview))).toEqual(preview);
    const response = { skill: source, to: "/repo/.agents/skills/deploy", fileCount: 1 };
    expect(SkillCopyResponse.parse(roundTrip(response))).toEqual(response);
  });

  it("needs a project for a project copy, and only agents and scopes that exist", () => {
    const ok = (target: unknown) => SkillCopyTarget.safeParse({ source, target }).success;
    expect(ok({ provider: "claude", scope: "user" })).toBe(true);
    expect(ok({ provider: "claude", scope: "project" })).toBe(false);
    expect(ok({ provider: "claude", scope: "local" })).toBe(false);
    expect(ok({ provider: "opencode", scope: "user" })).toBe(false);
  });

  it("copies only with the digest of a preview", () => {
    const target = { provider: "codex", scope: "user" };
    expect(SkillCopyRequest.safeParse({ source, target }).success).toBe(false);
    expect(SkillCopyRequest.safeParse({ source, target, digest: "" }).success).toBe(false);
  });
});
