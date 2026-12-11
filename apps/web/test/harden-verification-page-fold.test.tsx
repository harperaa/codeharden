import type { VerificationPage as Page } from "@codeden/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VerificationPage } from "@/components/harden/verification/page/page";
import {
  foldSummary,
  useVerificationView,
  VERIFICATION_VIEW_STORAGE_KEY,
} from "@/components/harden/verification/page/view-state";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { verificationScenario } from "@/lib/api/mock/harden-verification-scenario";
import { renderWithClient } from "./utils";

/** The Verification page's folds (`docs/codeharden-verification-page.md`): folded by default, kept. */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

function client(): CodeDenClient {
  const base = createMockClient();
  const rich = verificationScenario("rich");
  const verificationPage = vi.fn(async (days: 7 | 30 | 90) => rich.page(days) as Page);
  return { ...base, dashboard: { ...base.dashboard, verificationPage } } as CodeDenClient;
}

const lines = () => screen.getAllByTestId("verification-project-line");
const stored = () =>
  JSON.parse(localStorage.getItem(VERIFICATION_VIEW_STORAGE_KEY) ?? "{}").state?.folded ?? {};

describe("the folded line's summary", () => {
  it("leaves out zeros after the first figure, and says which figures are over the window", () => {
    const empty = verificationScenario("empty").page(7).projects[0];
    if (!empty) throw new Error("no project");
    expect(foldSummary(empty, 7).map((f) => f.text)).toEqual(["0 in verification"]);
    const rich = verificationScenario("rich").page(7).projects[0];
    if (!rich) throw new Error("no project");
    const hints = Object.fromEntries(foldSummary(rich, 7).map((f) => [f.key, f.hint]));
    expect(hints.runs).toContain("last 7 days");
    expect(hints.needsYou).toMatch(/^Now:/);
    expect(hints.inVerification).toMatch(/^Now:/);
  });
});

describe("Verification page folds", () => {
  beforeEach(() => {
    localStorage.clear();
    useVerificationView.setState({ folded: {} });
  });

  it("starts every project folded, with its summary on the line", async () => {
    renderWithClient(<VerificationPage />, client(), { withRouter: true });
    await screen.findByTestId("verification-all");
    expect(lines().length).toBe(3);
    for (const line of lines()) expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("verification-open")).toBeNull();
    const summary = within(lines()[0] as HTMLElement).getByTestId("verification-fold-summary");
    // The pull requests in verification right now come first.
    expect(summary.textContent).toMatch(/^2 in verification · \d+ runs?/);
    expect(
      within(lines()[2] as HTMLElement).getByTestId("verification-fold-summary").textContent,
    ).toMatch(/^0 in verification/);
    expect(summary.textContent).toMatch(/needs? you/);
  });

  it("remembers a project opened, across a fresh page", async () => {
    const view = renderWithClient(<VerificationPage />, client(), { withRouter: true });
    await screen.findByTestId("verification-all");
    fireEvent.click(lines()[0] as HTMLElement);
    expect(lines()[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("verification-open")).toBeTruthy();
    expect(stored()).toEqual({ "p-storefront": false });
    view.unmount();
    cleanup();
    renderWithClient(<VerificationPage />, client(), { withRouter: true });
    await screen.findByTestId("verification-all");
    expect(lines()[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(lines()[1]?.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens and folds every project from the header", async () => {
    renderWithClient(<VerificationPage />, client(), { withRouter: true });
    await screen.findByTestId("verification-all");
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    for (const line of lines()) expect(line.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    for (const line of lines()) expect(line.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(stored()).toEqual({}));
  });
});
