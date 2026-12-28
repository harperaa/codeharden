import { describe, expect, it } from "vitest";
import { RunnerCommand, RunnerCommandResults } from "../src";

/** `harden.git.fetchPr`: verification's outside reviewer of a fork's pull request head. */
describe("harden.git.fetchPr", () => {
  const command = {
    name: "harden.git.fetchPr" as const,
    cwd: "/ws/r1",
    url: "https://github.com/acme/p1.git",
    number: 7,
    sha: "a".repeat(40),
    branch: "codeden/verify-7-abc123",
  };

  it("round-trips the command and its result", () => {
    expect(RunnerCommand.parse(command)).toEqual(command);
    const result = { commit: "a".repeat(40), checkedOut: true, detail: null };
    expect(RunnerCommandResults["harden.git.fetchPr"].parse(result)).toEqual(result);
  });

  it("takes only a full commit id and a positive number, and no credential", () => {
    expect(() => RunnerCommand.parse({ ...command, sha: "main" })).toThrow();
    expect(() => RunnerCommand.parse({ ...command, sha: "A".repeat(40) })).toThrow();
    expect(() => RunnerCommand.parse({ ...command, number: 0 })).toThrow();
    const withToken = { ...command, credential: { scope: "x", username: "u", password: "p" } };
    expect(RunnerCommand.parse(withToken)).not.toHaveProperty("credential");
  });
});
