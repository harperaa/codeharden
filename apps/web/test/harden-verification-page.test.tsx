import type { VerificationPage as Page } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VerificationPage } from "@/components/harden/verification/page/page";
import { useVerificationView } from "@/components/harden/verification/page/view-state";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockVerificationApi } from "@/lib/api/mock/harden-verification";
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
  // Blocks start folded; these tests read inside them.
  beforeEach(() => {
    useVerificationView.setState({
      folded: { "p-storefront": false, "p-billing": false, "p-notes": false },
    });
  });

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
    // The projects stay, so an escape can still be recorded.
    expect(screen.getAllByTestId("verification-project").length).toBe(
      empty.page(30).projects.length,
    );
    expect(screen.getAllByRole("button", { name: /Record escape/ }).length).toBeGreaterThan(0);
  });

  it("starts the accept dialog empty each time and gives focus back to its opener", async () => {
    const rich = verificationScenario("open");
    const { client } = clientWith(async () => rich.page(30));
    renderWithClient(<VerificationPage />, client, { withRouter: true });
    const opener = await screen.findByRole("button", { name: "Accept…" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByTestId("verification-accept");
    fireEvent.change(within(dialog).getByLabelText("Why you accept it"), {
      target: { value: "Half typed" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("verification-accept")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    fireEvent.click(opener);
    const again = await screen.findByTestId("verification-accept");
    expect(within(again).getByLabelText("Why you accept it")).toHaveProperty("value", "");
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
    // Nothing could judge it: said with its reason, and nobody is asked.
    const second = projects[1] as HTMLElement;
    expect(within(second).getByTestId("verification-open").textContent).toContain(
      "not verified: ci: No CI check reported",
    );
    expect(second.textContent).not.toContain("needs you");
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

  it("allows the size of an oversized pull request only, with a reason, and shows who did", async () => {
    const api = mockVerificationApi("rich");
    const allowSize = vi.fn(api.verificationAllowSize);
    const { client } = clientWith(() => api.verificationPage(30), {
      verificationAllowSize: allowSize,
      verificationPrRuns: api.verificationPrRuns,
    });
    renderWithClient(<VerificationPage />, client, { withRouter: true });
    // One of the open items stopped on its size: only that one has the button.
    fireEvent.click(await screen.findByRole("button", { name: "Allow size…" }));
    const dialog = await screen.findByTestId("verification-allow-size");
    const confirm = within(dialog).getByRole("button", { name: "Allow size" });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByLabelText("Why it may be this large"), {
      target: { value: " A generated client " },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(allowSize).toHaveBeenCalledWith("p-storefront", 129, "A generated client"),
    );
    await waitFor(() => expect(screen.queryByTestId("verification-allow-size")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Allow size…" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "#129" }));
    const allowed = await screen.findByTestId("verification-size-allowed");
    expect(allowed.textContent).toContain("By you");
    expect(allowed.textContent).toContain("up to 6,506 lines in 58 files");
    expect(allowed.textContent).toContain("A generated client");
  });
});

describe("the mock Verification calls", () => {
  it("answer a repeated accept with the first, count actions, and detail each pull request", async () => {
    const api = mockVerificationApi("open");
    const before = await api.verificationPage(30);
    const item = before.projects[0]?.open[0];
    if (!item) throw new Error("no open item");
    const req = { projectId: "p-storefront", prNumber: item.prNumber, headSha: item.headSha };
    const first = await api.verificationAccept({ ...req, reason: "First" });
    expect(await api.verificationAccept({ ...req, reason: "Second" })).toEqual(first);
    await api.verificationEscape({
      projectId: "p-storefront",
      prNumber: 122,
      shouldHaveCaught: "tests",
      cause: "other",
      note: "Broke",
    });
    const after = await api.verificationPage(30);
    const m = after.projects[0]?.measures;
    expect(m?.overrides.accept).toBe((before.projects[0]?.measures.overrides.accept ?? 0) + 1);
    expect(m?.escapes.count).toBe((before.projects[0]?.measures.escapes.count ?? 0) + 1);
    expect(after.all.measures.overrides.accept).toBe(before.all.measures.overrides.accept + 1);
    const runs = await api.verificationPrRuns("p-storefront", item.prNumber);
    expect(runs.runs[0]?.run.headSha).toBe(item.headSha);
    expect(runs.runs[0]?.run.state).toBe(item.state);
  });
});
