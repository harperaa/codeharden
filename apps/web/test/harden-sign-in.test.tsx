import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectProtection } from "@/components/harden/sandboxes/branch-protection";
import { SandboxesPage } from "@/components/harden/sandboxes/page";
import { usePlacementDraft } from "@/components/harden/sandboxes/placement-draft";
import { ProviderSignInSection } from "@/components/harden/sandboxes/provider-sign-in";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import {
  MOCK_PLACE_DOCKER,
  MOCK_PLACE_HERE,
  mockCloudPlace,
  mockPlacements,
} from "@/lib/api/mock/harden-placements";
import { mockHardenSandboxesApi, mockSandboxBackendInfo } from "@/lib/api/mock/harden-sandboxes";
import {
  type MockSignInState,
  mockProtection,
  mockSignInApi,
  mockSignInState,
} from "@/lib/api/mock/harden-sign-in";
import { NewSessionPage } from "@/routes/new-session";
import { useComposerStore } from "@/stores/composer";
import { useNewSessionStore } from "@/stores/new-session";
import { renderWithClient } from "./utils";

/**
 * Provider sign-in for sandboxes and the default branch's protection (cloud sandboxes phase
 * C6), over the mock client: the section in each state, the picker's "no sign-in" reason with
 * its link, the warnings before a sandbox session starts, and the install-scripts switch.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useComposerStore.setState({ drafts: {} });
  useNewSessionStore.setState({ drafts: {}, firstMessages: {} });
  usePlacementDraft.setState({ choices: {}, shown: {} });
});

type Api = CodeDenClient["hardenSandboxes"];
const DAY = 24 * 60 * 60_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

function clientWith(state: MockSignInState, api: Partial<Api> = {}): CodeDenClient {
  const client = createMockClient();
  return {
    ...client,
    hardenSandboxes: { ...mockHardenSandboxesApi(), ...mockSignInApi(state), ...api },
  };
}
const section = (state: MockSignInState, api: Partial<Api> = {}) =>
  renderWithClient(<ProviderSignInSection />, clientWith(state, api), { withRouter: true });
const provider = async (id: string) => within(await screen.findByTestId(`sign-in-provider-${id}`));

describe("the sign-in section", () => {
  it("with nothing stored, says Claude Code has no sign-in and offers the token's steps", async () => {
    section(mockSignInState());
    const claude = await provider("claude");
    expect(claude.getByTestId("sign-in-status").textContent).toBe(
      "Claude Code has no sign-in for sandboxes yet",
    );
    expect(claude.getAllByTestId("sign-in-set").map((b) => b.textContent)).toEqual([
      "Set…",
      "Set…",
    ]);
    fireEvent.click(claude.getByTestId("sign-in-make"));
    const dialog = await screen.findByTestId("sign-in-make-dialog");
    expect(dialog.textContent).toContain("claude setup-token");
    expect(dialog.textContent).toContain("the app reads it from this terminal");
    // Nothing runs until the person asks for the terminal.
    expect(within(dialog).getByTestId("sign-in-make-run")).toBeTruthy();
  });

  it("uses the subscription token by default, shows its expiry, and offers the API key instead", async () => {
    const stored = new Map([
      ["claude:subscription-token", { at: ago(10), works: true }],
      ["claude:api-key", { at: ago(2), works: true }],
    ]);
    section(mockSignInState({ stored }));
    const claude = await provider("claude");
    expect(claude.getByTestId("sign-in-status").textContent).toBe(
      "Sessions in sandboxes sign in with: Subscription token.",
    );
    const token = within(claude.getByTestId("sign-in-option-claude-subscription-token"));
    expect(token.getByText("used in sandboxes")).toBeTruthy();
    expect(token.getByTestId("sign-in-option-state").textContent).toMatch(
      /expires .*CLAUDE_CODE_OAUTH_TOKEN/,
    );
    fireEvent.change(claude.getByTestId("sign-in-use"), { target: { value: "api-key" } });
    await waitFor(() =>
      expect(claude.getByTestId("sign-in-status").textContent).toBe(
        "Sessions in sandboxes sign in with: Anthropic API key.",
      ),
    );
  });

  it("reminds a month before the token expires", async () => {
    const stored = new Map([["claude:subscription-token", { at: ago(345), works: true }]]);
    section(mockSignInState({ stored }));
    const token = within(
      (await provider("claude")).getByTestId("sign-in-option-claude-subscription-token"),
    );
    expect(token.getByTestId("sign-in-option-state").textContent).toContain("make a new one");
  });

  it("from another device shows what is stored but can't change it", async () => {
    const stored = new Map([["codex:api-key", { at: ago(1), works: true }]]);
    section(mockSignInState({ stored, remote: true }));
    const codex = await provider("codex");
    expect((codex.getByTestId("sign-in-set") as HTMLButtonElement).disabled).toBe(true);
    expect((codex.getByTestId("sign-in-remove") as HTMLButtonElement).disabled).toBe(true);
    // A test makes a sandbox: this computer only (review fixes 2).
    expect((codex.getByTestId("sign-in-test") as HTMLButtonElement).disabled).toBe(true);
    expect(codex.getByTestId("sign-in-status").textContent).toBe(
      "Sessions in sandboxes sign in with: OpenAI API key.",
    );
  });

  it("after a removal names the sandboxes still holding it and stops them", async () => {
    const holders = new Map([
      ["claude", [{ backend: "fake-sandbox", name: "ch-1a2b", sessionId: "s-checkout" }]],
    ]);
    section(mockSignInState({ holders }));
    const claude = await provider("claude");
    expect(claude.getByTestId("sign-in-holders").textContent).toContain(
      "1 running sandbox still hold the removed credential in memory until they stop.",
    );
    fireEvent.click(claude.getByTestId("sign-in-stop-holders"));
    await waitFor(() => expect(claude.queryByTestId("sign-in-holders")).toBeNull());
    expect(toast.success).toHaveBeenCalledWith("1 sandbox stopped");
  });

  it("tests in a throwaway sandbox and shows what the CLI said", async () => {
    const stored = new Map([["codex:api-key", { at: ago(1), works: false }]]);
    section(mockSignInState({ stored }));
    const codex = await provider("codex");
    fireEvent.click(codex.getByTestId("sign-in-test"));
    await waitFor(() =>
      expect(codex.getByTestId("sign-in-last-test").textContent).toContain("✗ Not signed in"),
    );
  });
});

describe("the picker", () => {
  const PROJECT = "p-storefront";
  const cloud = mockCloudPlace(mockSandboxBackendInfo());
  async function openDraft(api: Partial<Api>) {
    renderWithClient(<NewSessionPage projectId={PROJECT} />, clientWith(mockSignInState(), api), {
      withRouter: true,
    });
    fireEvent.keyDown(await screen.findByTestId("runs-on-trigger"), { key: "Enter" });
    return screen.findByTestId("runs-on-menu");
  }

  it("shows a provider without a sign-in as the reason, with the link to add one", async () => {
    const refused = {
      ...cloud,
      available: false,
      code: "needs_credentials" as const,
      reason: "Claude Code has no sign-in for sandboxes yet",
      fix: "Add one under Settings › Sandboxes › Provider sign-in",
      fixPage: "sandboxes" as const,
    };
    await openDraft({
      placements: async () => mockPlacements([MOCK_PLACE_HERE, MOCK_PLACE_DOCKER, refused]),
    });
    const row = within(screen.getByTestId(`runs-on-place-${cloud.backend}`));
    expect(row.getByText("Claude Code has no sign-in for sandboxes yet")).toBeTruthy();
    const link = row.getByTestId(`runs-on-fix-${cloud.backend}`);
    expect(link.textContent).toBe("Add one under Settings › Sandboxes › Provider sign-in");
    expect(link.getAttribute("href")).toBe("/settings/sandboxes");
  });

  it("warns before a sandbox session starts on an unprotected branch and where signatures are required", async () => {
    const protection = mockProtection({ protected: false, signaturesRequired: true });
    const menu = await openDraft({
      placements: async () =>
        mockPlacements([MOCK_PLACE_HERE, cloud], { defaultBackend: cloud.backend, protection }),
    });
    const warnings = within(menu).getByTestId("branch-protection-warnings").textContent;
    expect(warnings).toContain("Default branch not protected");
    expect(warnings).toContain("requires signed commits");
    expect(screen.getByTestId("runs-on-trigger").dataset.signaturesWarning).toBe("true");
  });
});

describe("the default branch's protection", () => {
  it("shows the warning for an unprotected default branch, and nothing to warn when protected", async () => {
    const state = mockSignInState();
    const { unmount } = renderWithClient(
      <ProjectProtection projectId="p-storefront" />,
      clientWith(state),
    );
    expect((await screen.findByTestId("branch-protection-warnings")).textContent).toContain(
      "Branch protection is the real boundary",
    );
    unmount();
    state.protection.set("p-storefront", mockProtection({ protected: true }));
    renderWithClient(<ProjectProtection projectId="p-storefront" />, clientWith(state));
    expect((await screen.findByTestId("project-protection")).textContent).toContain(
      "main is protected on GitHub",
    );
  });

  it("is on the Sandboxes page beside each project's install-scripts switch", async () => {
    renderWithClient(<SandboxesPage />, clientWith(mockSignInState()), { withRouter: true });
    const projects = await screen.findByTestId("sandbox-projects");
    expect(projects.textContent).toContain("the dev preview's prepare step included");
    expect(
      (await within(projects).findByTestId("branch-protection-warnings")).textContent,
    ).toContain("Default branch not protected");
    expect(await screen.findByTestId("sandbox-sign-in")).toBeTruthy();
  });
});
