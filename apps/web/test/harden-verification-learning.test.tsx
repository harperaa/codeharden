import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LearningSection } from "@/components/harden/verification/page/learning-section";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockLearningApi } from "@/lib/api/mock/harden-verification-learning";
import { renderWithClient } from "./utils";

/** The Verification page's lessons and proposals (`docs/codeharden-verification-page.md`). */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

function setup() {
  const learning = mockLearningApi();
  const spies = {
    verificationLearning: vi.fn(learning.verificationLearning),
    verificationLessonAction: vi.fn(learning.verificationLessonAction),
    verificationProposalAction: vi.fn(learning.verificationProposalAction),
  };
  const client = createMockClient();
  const dashboard = { ...client.dashboard, ...spies };
  renderWithClient(<LearningSection projectId="p1" />, { ...client, dashboard } as CodeDenClient);
  return spies;
}

describe("Lessons and proposals", () => {
  it("shows each lesson's place in briefs and its effect, and the factory's flag", async () => {
    setup();
    const section = await screen.findByTestId("verification-learning");
    expect(section.textContent).toContain("in briefs · reduces its cause (2.0 → 0.4 per 10 runs)");
    expect(section.textContent).toContain("listed, enters briefs");
    expect(section.textContent).toContain("no effect: recorded again after it entered briefs");
    expect(section.textContent).toContain("Corrections, 30 days: missing tests 4");
  });

  it("says a carried-over lesson isn't promoted, not that it enters briefs on a date", async () => {
    setup();
    const section = await screen.findByTestId("verification-learning");
    const row = within(section)
      .getByText("Name the migration after the table it changes.")
      .closest("li") as HTMLElement;
    expect(row.textContent).toContain("listed, carried over: not promoted automatically");
    expect(row.textContent).not.toContain("enters briefs");
  });

  it("shows the issue text File issue would open before the click", async () => {
    const spies = setup();
    const list = await screen.findByTestId("verification-proposals");
    const preview = within(list).getByTestId("proposal-text") as HTMLDetailsElement;
    expect(preview.open).toBe(false);
    fireEvent.click(within(preview).getByText("Issue text File issue would open"));
    expect(preview.open).toBe(true);
    expect(preview.textContent).toContain("- #44 `apps/web/src/search/filters.ts`");
    expect(spies.verificationProposalAction).not.toHaveBeenCalled();
  });

  it("retires a lesson and forgets a flagged factory lesson on a click", async () => {
    const spies = setup();
    await screen.findByTestId("verification-learning");
    fireEvent.click(screen.getAllByRole("button", { name: "Retire" })[0] as HTMLElement);
    await waitFor(() =>
      expect(spies.verificationLessonAction).toHaveBeenCalledWith("p1", "l1", "retire"),
    );
    await screen.findByRole("button", { name: "Restore" });
    const forget = screen.getByRole("button", { name: "Forget" }) as HTMLButtonElement;
    await waitFor(() => expect(forget.disabled).toBe(false));
    fireEvent.click(forget);
    await waitFor(() =>
      expect(spies.verificationLessonAction).toHaveBeenCalledWith("p1", "f1", "forget"),
    );
  });

  it("files a proposal only on a click, and dismisses one only with a reason", async () => {
    const spies = setup();
    const list = await screen.findByTestId("verification-proposals");
    expect(spies.verificationProposalAction).not.toHaveBeenCalled();
    fireEvent.click(within(list).getByRole("button", { name: "Dismiss…" }));
    const submit = within(list).getByRole("button", { name: "Dismiss" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(list).getByLabelText("Why it is dismissed"), {
      target: { value: "  " },
    });
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(list).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(list).getByRole("button", { name: "File issue" }));
    await waitFor(() =>
      expect(spies.verificationProposalAction).toHaveBeenCalledWith(
        "p1",
        "p1-prop-1",
        "file",
        undefined,
      ),
    );
    await waitFor(() => expect(list.textContent).toContain("filed as #321"));
  });
});
