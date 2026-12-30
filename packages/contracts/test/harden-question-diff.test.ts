import { describe, expect, it } from "vitest";
import { UserQuestion } from "../src";

describe("a question about changed lines", () => {
  it("keeps the lines through a round trip, and needs none", () => {
    const asked = UserQuestion.parse({
      id: "q1",
      question: "Save this?",
      hardenDiff: "@@ -1,1 +1,2 @@\n # Vision\n+- A goal",
    });
    expect(UserQuestion.parse(JSON.parse(JSON.stringify(asked)))).toEqual(asked);
    expect(asked.hardenDiff).toContain("+- A goal");
    expect(UserQuestion.parse({ id: "q2", question: "Why?" }).hardenDiff).toBeUndefined();
  });
});
