import type { VerificationPage as Page } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VerificationPage } from "@/components/harden/verification/page/page";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { verificationScenario } from "@/lib/api/mock/harden-verification-scenario";
import { renderWithClient } from "./utils";

/** The Verification page (`docs/codeharden-verification-page.md`) in each of its states. */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

function clientWith(page: () => Promise<Page>, extra: Partial<CodeDenClient["dashboard"]> = {}) {
  const client = createMockClient();
  const verificationPage = vi.fn(page);
  const dashboard = { ...client.dashboard, verificationPage, ...extra };
  return { client: { ...client, dashboard } as CodeDenClient, verificationPage };
}

describe("Verification page", () => {
  it("shows a loading state while the page is asked for", () => {
    const { client } = clientWith(() => new Promise<Page>(() => undefined));
    renderWithClient(<VerificationPage />, client, { withRouter: true });
    return waitFor(() => expect(screen.getByTestId("verification-loading")).toBeTruthy());
  });

  it("shows the error with a way to try again", async () => {
    const { client, verificationPage } = clientWith(() =>
      Promise.reject(new Error("The server is unreachable")),
    );
    renderWithClient(<VerificationPage />, client, { withRouter: true });
    const state = await screen.findByTestId("verification-state");
    expect(state.textContent).toContain("couldn't be loaded");
    expect(state.textContent).toContain("The server is unreachable");
    fireEvent.click(within(state).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(verificationPage).toHaveBeenCalledTimes(2));
  });

  it("says nothing was verified yet when no project has a run", async () => {
    const empty = verificationScenario("empty");
    const { client } = clientWith(async () => empty.page(30));
    renderWithClient(<VerificationPage />, client, { withRouter: true });
    const state = await screen.findByTestId("verification-state");
    expect(state.textContent).toContain("Nothing verified yet");
  });

  it("shows all projects, each project's figures and open items, and asks again per window", async () => {
    const rich = verificationScenario("rich");
    const { client, verificationPage } = clientWith(async (...args: unknown[]) =>
      rich.page((args[0] as 7 | 30 | 90) ?? 30),
    );
    renderWithClient(<VerificationPage />, client, { withRouter: true });
    const all = await screen.findByTestId("verification-all");
    expect(all.textContent).toContain("First pass");
    expect(all.textContent).toContain("Cost per verified");
    const projects = screen.getAllByTestId("verification-project");
    expect(projects.length).toBe(3);
    const open = within(projects[0] as HTMLElement).getByTestId("verification-open");
    expect(open.textContent).toContain("#131");
    expect(open.textContent).toContain("needs you");
    expect(open.textContent).toContain("protected path");
    expect(verificationPage).toHaveBeenLastCalledWith(30);
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    await waitFor(() => expect(verificationPage).toHaveBeenLastCalledWith(7));
  });

  it("accepts an open item with a reason, through the accept call", async () => {
    const rich = verificationScenario("open");
    const accept = vi.fn(async () => ({
      id: "ov",
      projectId: "p-storefront",
      origin: "verification" as const,
      prNumber: 131,
      headSha: "a".repeat(40),
      kind: "accept" as const,
      checks: [],
      reason: "Read it",
      at: new Date().toISOString(),
    }));
    const { client } = clientWith(async () => rich.page(30), { verificationAccept: accept });
    renderWithClient(<VerificationPage />, client, { withRouter: true });
    fireEvent.click(await screen.findByRole("button", { name: "Accept…" }));
    const dialog = await screen.findByTestId("verification-accept");
    const confirm = within(dialog).getByRole("button", { name: "Accept" });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByLabelText("Why you accept it"), {
      target: { value: "Read it" },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(accept).toHaveBeenCalledWith({
        projectId: "p-storefront",
        prNumber: 131,
        headSha: "a".repeat(40),
        reason: "Read it",
      }),
    );
  });
});
