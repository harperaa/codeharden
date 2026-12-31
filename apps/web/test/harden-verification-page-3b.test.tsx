import type { VerificationPage as Page } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VerificationPage } from "@/components/harden/verification/page/page";
import { useVerificationView } from "@/components/harden/verification/page/view-state";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { verificationScenario } from "@/lib/api/mock/harden-verification-scenario";
import { renderWithClient } from "./utils";

/** The Verification page's phase 3b headings (`docs/codeharden-verification-page.md`). */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

function clientWith(extra: Partial<CodeDenClient["dashboard"]> = {}) {
  const client = createMockClient();
  const rich = verificationScenario("rich");
  const verificationPage = vi.fn(async (days: 7 | 30 | 90) => rich.page(days) as Page);
  const dashboard = { ...client.dashboard, verificationPage, ...extra };
  return { ...client, dashboard } as CodeDenClient;
}

describe("Verification page, phase 3b", () => {
  // Blocks start folded; these tests read inside them.
  beforeEach(() => {
    useVerificationView.setState({
      folded: { "p-storefront": false, "p-billing": false, "p-notes": false },
    });
  });

  it("shows waiting, process, classes, origins and outside review", async () => {
    renderWithClient(<VerificationPage />, clientWith(), { withRouter: true });
    const all = await screen.findByTestId("verification-all-3b");
    expect(all.textContent).toContain("Waiting on you");
    expect(all.textContent).toContain("CI on docs-only pushes");
    expect(all.textContent).toContain("Factory vs verification");
    expect((await screen.findByTestId("verification-process")).textContent).toContain(
      "approval wait",
    );
    expect(screen.getByTestId("verification-classes").textContent).toContain("sensitive");
    expect(screen.getByTestId("verification-origins").textContent).toContain("Factory:");
    expect(screen.getAllByTestId("verification-outside")[0]?.textContent).toContain(
      "possibly addressed",
    );
  });

  it("dismisses a fix-forward candidate with the reason, only once one is given", async () => {
    const decide = vi.fn(async (id: string) => {
      const e = verificationScenario("rich")
        .page(30)
        .projects.flatMap((p) => p.escapeCandidates)
        .find((x) => x.id === id);
      return { ...(e as NonNullable<typeof e>), state: "dismissed" as const, dismissedReason: "x" };
    });
    renderWithClient(<VerificationPage />, clientWith({ verificationDecideEscape: decide }), {
      withRouter: true,
    });
    const list = await screen.findByTestId("verification-candidates");
    fireEvent.click(within(list).getByRole("button", { name: "Dismiss…" }));
    const dialog = await screen.findByTestId("verification-candidate");
    const send = within(dialog).getByRole("button", { name: "Dismiss" });
    expect(send).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByLabelText("Why it isn't a fix"), {
      target: { value: " A follow-up " },
    });
    fireEvent.click(send);
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith("esc-ff-118", {
        decision: "dismiss",
        reason: "A follow-up",
        shouldHaveCaught: "unknown",
      }),
    );
  });

  it("confirms the ticked outside tools", async () => {
    const confirm = vi.fn(async (projectId: string) => ({
      projectId,
      mode: true,
      chosen: true,
      active: true,
      blocked: null,
      record: null,
      reviewByClass: {},
      localTests: { test: null, testRelated: null, confirmedAt: null },
    }));
    const tools = vi.fn(async () => ({
      confirmed: ["greptile-apps[bot]"],
      seen: ["CodeQL", "greptile-apps[bot]"],
    }));
    renderWithClient(
      <VerificationPage />,
      clientWith({ verificationConfirmTools: confirm, verificationOutsideTools: tools }),
      { withRouter: true },
    );
    const outside = (await screen.findAllByTestId("verification-outside"))[0] as HTMLElement;
    fireEvent.click(within(outside).getByRole("button", { name: "Confirm tools…" }));
    const dialog = await screen.findByTestId("verification-tools");
    fireEvent.click(await within(dialog).findByLabelText("CodeQL"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith("p-storefront", ["greptile-apps[bot]", "CodeQL"]),
    );
  });

  it("sets the reviewer per change class, sensitive always the factory's", async () => {
    const stored = { ordinary: { model: "deep-model", effort: null } };
    const mode = vi.fn(async (projectId: string) => ({
      projectId,
      mode: true,
      chosen: true,
      active: true,
      blocked: null,
      record: null,
      reviewByClass: stored,
      localTests: { test: null, testRelated: null, confirmedAt: null },
    }));
    const save = vi.fn(async (projectId: string, reviewByClass: typeof stored) => ({
      ...(await mode(projectId)),
      reviewByClass,
    }));
    renderWithClient(
      <VerificationPage />,
      clientWith({ verificationMode: mode, setVerificationReviewByClass: save }),
      { withRouter: true },
    );
    const row = (await screen.findAllByTestId("verification-reviewers"))[0] as HTMLElement;
    await waitFor(() => expect(row.textContent).toContain("ordinary: deep-model"));
    expect(row.textContent).toContain("sensitive: factory's");
    fireEvent.click(within(row).getByRole("button", { name: "Set reviewers…" }));
    const dialog = await screen.findByTestId("verification-reviewer-dialog");
    fireEvent.change(within(dialog).getByLabelText("docs only model"), {
      target: { value: "light-model" },
    });
    fireEvent.change(within(dialog).getByLabelText("docs only effort"), {
      target: { value: "low" },
    });
    // No sensitive row: that class always keeps the factory's reviewer.
    expect(within(dialog).queryByLabelText("sensitive model")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("p-storefront", {
        docs_only: { model: "light-model", effort: "low" },
        ordinary: { model: "deep-model", effort: null },
      }),
    );
  });

  it("confirms the local test commands; the Vitest suggestion only fills the form", async () => {
    const off = { test: null, testRelated: null, confirmedAt: null };
    const mode = vi.fn(async (projectId: string) => ({
      projectId,
      mode: true,
      chosen: true,
      active: true,
      blocked: null,
      record: null,
      reviewByClass: {},
      localTests: off,
    }));
    const save = vi.fn(
      async (
        projectId: string,
        localTests: { test: string | null; testRelated: string | null },
      ) => ({
        ...(await mode(projectId)),
        localTests: { ...localTests, confirmedAt: "2026-12-17T10:00:00.000Z" },
      }),
    );
    renderWithClient(
      <VerificationPage />,
      clientWith({ verificationMode: mode, setVerificationLocalTests: save }),
      { withRouter: true },
    );
    const row = (await screen.findAllByTestId("verification-local-tests"))[0] as HTMLElement;
    await waitFor(() => expect(row.textContent).toContain("off"));
    fireEvent.click(within(row).getByRole("button", { name: "Set commands…" }));
    const dialog = await screen.findByTestId("verification-local-tests-dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Fill in the Vitest suggestion" }));
    expect(save).not.toHaveBeenCalled();
    // Shell syntax can't be confirmed: nothing runs a shell.
    fireEvent.change(within(dialog).getByLabelText("Whole suite command"), {
      target: { value: "pnpm test && rm -r x" },
    });
    expect(within(dialog).getByRole("button", { name: "Confirm" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.change(within(dialog).getByLabelText("Whole suite command"), {
      target: { value: "pnpm exec vitest run" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("p-storefront", {
        test: "pnpm exec vitest run",
        testRelated: "pnpm exec vitest related --run {files}",
      }),
    );
  });
});
