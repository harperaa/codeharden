import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LearningSection } from "@/components/harden/verification/page/learning-section";
import { SharedSection } from "@/components/harden/verification/page/shared-section";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockLearningApi } from "@/lib/api/mock/harden-verification-learning";
import { renderWithClient } from "./utils";

/** Lessons and checks across projects on the Verification page (phase 6). */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

function setup(node: React.ReactElement) {
  const learning = mockLearningApi();
  const spies = {
    verificationLearning: vi.fn(learning.verificationLearning),
    verificationShared: vi.fn(learning.verificationShared),
    verificationConfirmGlobal: vi.fn(learning.verificationConfirmGlobal),
    verificationGlobalAction: vi.fn(learning.verificationGlobalAction),
    verificationSharedDecision: vi.fn(learning.verificationSharedDecision),
  };
  const client = createMockClient();
  const dashboard = { ...client.dashboard, ...spies };
  renderWithClient(node, { ...client, dashboard } as CodeDenClient);
  return spies;
}

describe("Shared across projects", () => {
  it("uses a lesson in all projects only after a person confirms its text", async () => {
    const spies = setup(<SharedSection />);
    const candidate = await screen.findByTestId("shared-candidate");
    expect(spies.verificationConfirmGlobal).not.toHaveBeenCalled();
    fireEvent.click(within(candidate).getByRole("button", { name: "Use in all projects…" }));
    const text = within(candidate).getByLabelText("The lesson's text for every project");
    expect((text as HTMLInputElement).value).toBe("Add a test beside every new hook.");
    fireEvent.change(text, { target: { value: "Add a test beside each new hook." } });
    fireEvent.click(within(candidate).getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(spies.verificationConfirmGlobal).toHaveBeenCalledWith(
        "lesson:l1",
        "Add a test beside each new hook.",
      ),
    );
    const shared = await screen.findByTestId("verification-shared");
    expect(shared.textContent).toContain("adopted by 1 project, improved in 1");
  });

  it("retires a global lesson in one project", async () => {
    const spies = setup(<SharedSection />);
    // The mock keeps this file's earlier confirmation: pick the lesson it started with.
    const lesson = (await screen.findAllByTestId("shared-lesson")).find((l) =>
      l.textContent?.includes("Run the type check before pushing."),
    ) as HTMLElement;
    fireEvent.click(within(lesson).getAllByRole("button", { name: "Retire" })[0] as HTMLElement);
    await waitFor(() =>
      expect(spies.verificationGlobalAction).toHaveBeenCalledWith(
        "global-1",
        "retire",
        "p-storefront",
      ),
    );
  });

  it("shows another project's check with its source; a decline needs a reason", async () => {
    const spies = setup(<LearningSection projectId="p-notes" />);
    const row = await screen.findByTestId("incoming-check");
    expect(row.textContent).toContain("from Storefront");
    fireEvent.click(within(row).getByRole("button", { name: "Decline…" }));
    const submit = within(row).getByRole("button", { name: "Decline" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(row).getByLabelText("Why this project declines it"), {
      target: { value: "No front end here." },
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(spies.verificationSharedDecision).toHaveBeenCalledWith("p-notes", "shared-1", {
        decision: "decline",
        reason: "No front end here.",
      }),
    );
    await waitFor(() => expect(row.textContent).toContain("declined: No front end here."));
  });
});
