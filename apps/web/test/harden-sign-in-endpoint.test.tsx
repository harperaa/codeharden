import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderSignInSection } from "@/components/harden/sandboxes/provider-sign-in";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi } from "@/lib/api/mock/harden-sandboxes";
import {
  type MockSignInState,
  mockSignInApi,
  mockSignInState,
} from "@/lib/api/mock/harden-sign-in";
import { renderWithClient } from "./utils";

/**
 * OpenCode's OpenAI-compatible endpoint on the Sandboxes page, over the mock client: the form
 * refuses a URL a sandbox mustn't be pointed at, saves the rest, and the option is used only once
 * its key is stored too.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
beforeEach(() => vi.clearAllMocks());

function render(state: MockSignInState) {
  const client = createMockClient();
  const withSignIn: CodeDenClient = {
    ...client,
    hardenSandboxes: { ...mockHardenSandboxesApi(), ...mockSignInApi(state) },
  };
  renderWithClient(<ProviderSignInSection />, withSignIn, { withRouter: true });
}

describe("OpenCode's own endpoint", () => {
  it("is set in a form that refuses an http or private URL, and is used once its key is stored too", async () => {
    const state = mockSignInState();
    render(state);
    const row = within(await screen.findByTestId("sign-in-option-opencode-custom-endpoint"));
    expect(row.getByTestId("sign-in-endpoint-state").textContent).toMatch(/Endpoint not set/);

    fireEvent.click(row.getByTestId("sign-in-endpoint-edit"));
    const dialog = within(await screen.findByTestId("sign-in-endpoint-dialog"));
    const type = (id: string, value: string) =>
      fireEvent.change(dialog.getByTestId(id), { target: { value } });
    type("sign-in-endpoint-provider", "acme");
    type("sign-in-endpoint-model", "coder-large");
    type("sign-in-endpoint-url", "http://llm.example.test/v1");
    expect(dialog.getByTestId("sign-in-endpoint-problem").textContent).toMatch(/https/);
    expect(dialog.getByTestId("sign-in-endpoint-save")).toHaveProperty("disabled", true);
    type("sign-in-endpoint-url", "https://169.254.169.254/v1");
    expect(dialog.getByTestId("sign-in-endpoint-problem").textContent).toMatch(/private/);

    type("sign-in-endpoint-url", "https://llm.example.test/v1/");
    type("sign-in-endpoint-models", "coder-small");
    fireEvent.click(dialog.getByTestId("sign-in-endpoint-save"));
    await waitFor(() =>
      expect(
        within(screen.getByTestId("sign-in-option-opencode-custom-endpoint")).getByTestId(
          "sign-in-endpoint-state",
        ).textContent,
      ).toBe("Endpoint: https://llm.example.test/v1 · acme/coder-large (and 1 more model)."),
    );
    // Settings alone aren't a sign-in: its key is still to be stored.
    expect(state.endpoints.get("opencode")?.providerId).toBe("acme");
    const opencode = within(screen.getByTestId("sign-in-provider-opencode"));
    expect(opencode.getByTestId("sign-in-status").textContent).toBe(
      "OpenCode has no sign-in for sandboxes yet",
    );
  });
});
