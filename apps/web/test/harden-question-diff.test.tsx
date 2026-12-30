import type { InboxItem, ItemOf } from "@codeden/contracts";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { requestNeed } from "@/components/den/live/needs";
import { QuestionCard } from "@/components/thread/cards/question-card";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const LINES = ["@@ -1,1 +1,2 @@", " # Vision", "+- A goal"];
const asked: ItemOf<"user_question"> = {
  id: "q",
  kind: "user_question",
  status: "in_progress",
  requestId: "r",
  questions: [
    {
      id: "q1",
      question: "Save this vision?",
      options: [{ label: "Save this vision" }, { label: "Don't save it" }],
      multiSelect: false,
      allowFreeText: true,
      hardenDiff: LINES.join("\n"),
    },
  ],
};

describe("a question about changed lines", () => {
  it("shows every line on the card, while it waits and once it is answered", () => {
    const { unmount } = renderWithClient(
      <QuestionCard item={asked} sessionId="s1" />,
      createMockClient(),
    );
    const shown = () =>
      [...screen.getByLabelText("Changed lines").children].map((line) => line.textContent);
    expect(shown()).toEqual(LINES);
    unmount();
    const answered = { ...asked, status: "completed" as const, answers: { q1: ["Don't save it"] } };
    renderWithClient(<QuestionCard item={answered} sessionId="s1" />, createMockClient());
    expect(shown()).toEqual(LINES);
  });

  it("is answered on its page, not from the Den's conversation", () => {
    const inbox = {
      id: "i",
      sessionId: "s1",
      title: "A question",
      createdAt: "2026-12-28T10:00:00Z",
    };
    const need = requestNeed(
      { inbox: inbox as InboxItem, item: asked, plan: null, failed: false },
      { name: "The orchestrator", itself: true },
      "answer",
      null,
    );
    expect(need.options.map((o) => o.id)).toEqual(["open"]);
    expect(need.write).toBeNull();
  });
});
