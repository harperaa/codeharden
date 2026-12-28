import { expect, it } from "vitest";
import { subagentSummary } from "../src/opencode/items";

it("takes OpenCode's wrapper off a subagent's result", () => {
  expect(subagentSummary('<subagent id="1">\n done \n</subagent>\n')).toBe("done");
  expect(subagentSummary("a </subagent> b </subagent>")).toBe("a </subagent> b");
  expect(subagentSummary("a</subagent>")).toBe("a");
  expect(subagentSummary("a </subagent> b")).toBe("a </subagent> b");
});

it("reads a long result in one pass", () => {
  const long = `a${" ".repeat(100_000)}b`;
  expect(subagentSummary(long)).toBe(long);
});
