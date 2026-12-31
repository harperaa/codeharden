import type { VerificationPage as Page } from "@codeden/contracts";
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VerificationPage } from "@/components/harden/verification/page/page";
import { foldSummary, useVerificationView } from "@/components/harden/verification/page/view-state";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockVerificationApi } from "@/lib/api/mock/harden-verification";
import { verificationScenario } from "@/lib/api/mock/harden-verification-scenario";
import { renderWithClient } from "./utils";

/**
 * Releases, nightly runs, syncs and every check on the Verification page
 * (`docs/codeharden-verification-page.md`).
 */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn() }),
}));

const scenario = () => verificationScenario("releases").page(30);
const project = () => {
  const p = scenario().projects[0];
  if (!p) throw new Error("no project");
  return p;
};

function show(page: Page = scenario()) {
  const client = createMockClient();
  const dashboard = {
    ...client.dashboard,
    ...mockVerificationApi("releases"),
    verificationPage: async () => page,
  };
  renderWithClient(<VerificationPage />, { ...client, dashboard } as CodeDenClient, {
    withRouter: true,
  });
}

describe("followed work on the Verification page", () => {
  beforeEach(() => {
    useVerificationView.setState({ folded: { "p-storefront": false } });
  });

  it("shows each release's state in words, and what to do where it needs you", async () => {
    show();
    const list = await screen.findByTestId("verification-releases");
    const rows = within(list).getAllByTestId("verification-release");
    expect(rows).toHaveLength(3);
    // One of its jobs waits there; nothing on this page approves it.
    expect(rows[0]?.textContent).toContain("waits for approval on GitHub");
    // Its dry run is named for what it was, apart from the release's own state.
    expect(
      within(rows[0] as HTMLElement).getByTestId("verification-release-rehearsal").textContent,
    ).toMatch(/^Rehearsal \(dry run\)\s*passed/);
    expect(screen.getByTestId("verification-releases-read").textContent).toMatch(/^Read from/);
    expect(rows[1]?.textContent).toContain("partly published: npm publish is missing");
    expect(rows[1]?.textContent).toContain("needs you");
    expect(rows[1]?.textContent).toContain("scripts/harden/publish.sh");
    fireEvent.click(within(list.parentElement as HTMLElement).getByText("Show 1 more"));
    const failed = within(list).getAllByTestId("verification-release")[3];
    expect(failed?.textContent).toContain("failed at npm publish");
    // A newer release is out: this one waits for nobody.
    expect(failed?.textContent).not.toContain("needs you");
  });

  it("names what an incomplete release left out, skipped steps too", async () => {
    const page = scenario();
    const [first] = project().releases;
    if (!first) throw new Error("no release");
    const skipped = new Set(["codeql", "npx_start"]);
    const steps = first.steps.map((s) => ({
      ...s,
      state: skipped.has(s.id) ? ("skipped" as const) : ("passed" as const),
    }));
    const releases = [{ ...first, state: "incomplete" as const, steps }];
    show({
      ...page,
      projects: page.projects.map((p) => ({ ...p, releases, releasesReadAt: null })),
    });
    const row = await screen.findByTestId("verification-release");
    expect(row.textContent).toContain("incomplete: CodeQL, Starts with npx skipped");
    expect(screen.getByTestId("verification-releases-read").textContent).toContain(
      "Not read since",
    );
  });

  it("says whether all of a pull request's CI passed", async () => {
    show();
    const list = await screen.findByTestId("verification-prs");
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => /CI passed/.test(r.textContent ?? ""))).toEqual([false, true, false]);
  });

  it("opens a release to every step with its state and job", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "v2026.1229.0915" }));
    const steps = await screen.findByTestId("verification-release-steps");
    const row = within(steps).getByText("npm publish").closest("tr");
    expect(row?.textContent).toContain("missing");
    expect(row?.textContent).toContain("npm doesn't have this version.");
    const link = within(steps).getByRole("link", { name: "CI result" });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/github\.com\//);
    expect(screen.getByTestId("verification-release-checks").textContent).toContain(
      "it runs on pull requests",
    );
  });

  it("shows the syncs with where they stand, and offers nothing to merge", async () => {
    show();
    const list = await screen.findByTestId("verification-syncs");
    const rows = within(list).getAllByTestId("verification-sync");
    expect(rows[1]?.textContent).toContain("the owner decides the merge");
    fireEvent.click(within(rows[1] as HTMLElement).getByRole("button", { name: "#139" }));
    expect(rows[1]?.textContent).toContain("Second sync review: approved");
    expect(within(list).queryByRole("button", { name: /merge/i })).toBeNull();
  });

  it("lists every check of a pull request, a missing one never as a pass", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Every check of #131" }));
    const checks = await screen.findByTestId("verification-pr-checks");
    const row = within(checks).getByText("CI / Build and install").closest("tr");
    expect(row?.textContent).toContain("missing");
    expect(checks.textContent).toContain("path or branch filter");
    expect(checks.textContent).toContain("(attempt 2)");
    expect(screen.getByTestId("verification-runs").textContent).toContain("5 of 9 passed");
  });

  it("shows the nightly runs", async () => {
    show();
    const nightly = await screen.findByTestId("verification-nightlies");
    fireEvent.click(within(nightly).getByRole("button", { name: "Last run" }));
    expect(within(nightly).getByTestId("verification-nightly-jobs").textContent).toContain(
      "Playwright end-to-end",
    );
    expect(nightly.textContent).toContain("failed");
  });

  it("says so when they aren't followed any more", async () => {
    const page = scenario();
    show({ ...page, projects: page.projects.map((p) => ({ ...p, mode: false, active: false })) });
    await screen.findByTestId("verification-releases");
    expect(screen.getByText(/this is what was last read/)).toBeTruthy();
  });

  it("isn't empty when there are releases and no run", async () => {
    const page = verificationScenario("empty").page(30);
    const releases = project().releases;
    show({ ...page, projects: page.projects.map((p, i) => (i === 0 ? { ...p, releases } : p)) });
    await screen.findByTestId("verification-releases");
    expect(screen.queryByText("Nothing verified yet")).toBeNull();
  });
});

describe("the counts", () => {
  const texts = (p: Page["projects"][number]) =>
    Object.fromEntries(foldSummary(p, 30).map((f) => [f.key, f.text]));

  it("include running releases and syncs, and what waits for you", () => {
    // One release and one sync are running; #131, a release and a sync need you.
    expect(texts(project())).toMatchObject({
      inVerification: "2 in verification",
      needsYou: "3 need you",
    });
    // Not followed: what was last read isn't "now".
    expect(texts({ ...project(), active: false })).toMatchObject({
      inVerification: "0 in verification",
      needsYou: "1 needs you",
    });
  });

  it("leave the pull request figures alone", () => {
    const open = verificationScenario("open").page(30).projects[0];
    expect(texts(project()).firstPass).toBe(open && texts(open).firstPass);
    expect(texts(project()).runs).toBe(open && texts(open).runs);
  });

  it("are the badge's too", async () => {
    expect(await mockVerificationApi("releases").verificationActiveCount()).toEqual({
      active: 2,
      releases: 1,
      syncs: 1,
    });
  });
});
