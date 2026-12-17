import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appliedText } from "@/components/harden/sandboxes/applied-text";
import { LiveSandboxesSection } from "@/components/harden/sandboxes/live-section";
import { ProviderSignInSection } from "@/components/harden/sandboxes/provider-sign-in";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockProxyState } from "@/lib/api/mock/harden-proxy";
import { mockHardenSandboxesApi } from "@/lib/api/mock/harden-sandboxes";
import {
  type MockSignInState,
  mockSignInApi,
  mockSignInState,
} from "@/lib/api/mock/harden-sign-in";
import { renderWithClient } from "./utils";

/**
 * Credentials at the provider's proxy on the Sandboxes page (cloud sandboxes phase C8), over the
 * mock client: the key delivery choice in each state (offered, not confirmed yet, not offered,
 * another device), what switching says, and the runner log view. Fake values only.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
beforeEach(() => vi.clearAllMocks());

type Api = CodeDenClient["hardenSandboxes"];
const at = new Date().toISOString();
const stored = (...keys: string[]) => new Map(keys.map((k) => [k, { at, works: true }]));

function clientWith(state: MockSignInState, api: Partial<Api> = {}): CodeDenClient {
  const client = createMockClient();
  return {
    ...client,
    hardenSandboxes: { ...mockHardenSandboxesApi(), ...mockSignInApi(state), ...api },
  };
}
const section = (state: MockSignInState) =>
  renderWithClient(<ProviderSignInSection />, clientWith(state), { withRouter: true });
const provider = async (id: string) => within(await screen.findByTestId(`sign-in-provider-${id}`));

describe("key delivery per provider", () => {
  it("offers the proxy for a confirmed CLI's key, says what it means, and switches", async () => {
    const state = mockSignInState({ stored: stored("codex:api-key") });
    section(state);
    const codex = await provider("codex");
    const box = codex.getByTestId("key-delivery");
    expect(box.dataset.state).toBe("available");
    expect(box.textContent).toContain(
      "stored in the sandbox's network policy at Vercel Sandbox while the sandbox exists",
    );
    expect(box.textContent).toContain("can't read the key");
    expect((codex.getByTestId("key-delivery-link") as HTMLInputElement).checked).toBe(true);
    const proxy = codex.getByTestId("key-delivery-proxy") as HTMLInputElement;
    expect(proxy.disabled).toBe(false);
    fireEvent.click(proxy);
    await waitFor(() => expect(state.proxy.delivery.get("codex")).toBe("proxy"));
    expect(toast.success).toHaveBeenCalledWith("Codex: key delivery changed", expect.anything());
  });

  it("shows a CLI the live check hasn't confirmed as not confirmed yet, disabled", async () => {
    const state = mockSignInState({
      stored: stored("claude:api-key"),
      proxy: mockProxyState({ unconfirmed: new Set(["claude:api-key"]) }),
    });
    section(state);
    const claude = await provider("claude");
    expect(claude.getByTestId("key-delivery").dataset.state).toBe("not_confirmed");
    expect(claude.getByTestId("key-delivery-unconfirmed").textContent).toBe("not confirmed yet");
    expect((claude.getByTestId("key-delivery-proxy") as HTMLInputElement).disabled).toBe(true);
  });

  it("keeps a subscription token over the link, and hides the choice where nothing can inject", async () => {
    section(mockSignInState({ stored: stored("claude:subscription-token") }));
    expect((await provider("claude")).getByTestId("key-delivery-not-offered").textContent).toBe(
      "Key delivery: over the link. A subscription token always goes over the link.",
    );
    section(
      mockSignInState({
        stored: stored("codex:api-key"),
        proxy: mockProxyState({ injectors: [] }),
      }),
    );
    const rows = await screen.findAllByTestId("sign-in-provider-codex");
    expect(within(rows.at(-1) as HTMLElement).queryByTestId("key-delivery")).toBeNull();
  });

  it("another device sees the choice but can't change it", async () => {
    section(mockSignInState({ stored: stored("codex:api-key"), remote: true }));
    const codex = await provider("codex");
    expect((codex.getByTestId("key-delivery-proxy") as HTMLInputElement).disabled).toBe(true);
    expect((codex.getByTestId("key-delivery-link") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("the runner log", () => {
  it("opens on demand for a running cloud sandbox, redacted", async () => {
    const api = mockHardenSandboxesApi();
    const read = vi.spyOn(api, "runnerLog");
    const client = { ...createMockClient(), hardenSandboxes: api };
    renderWithClient(<LiveSandboxesSection />, client, { withRouter: true });
    const rows = await screen.findAllByTestId("sandbox-row");
    const vercel = rows.find((r) => r.dataset.name === "ch-5b1e2a90-c3d4e5") as HTMLElement;
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(within(vercel).getByTestId("sandbox-log"));
    const lines = await within(vercel).findByTestId("runner-log-lines");
    await waitFor(() => expect(lines.textContent).toContain("OPENAI_API_KEY=[redacted]"));
    expect(within(vercel).getByTestId("runner-log-meta").textContent).toContain("1 secret hidden");
    // The scripted backend keeps no runner log: no button.
    const scripted = rows.filter((r) => r !== vercel);
    for (const row of scripted) expect(within(row).queryByTestId("sandbox-log")).toBeNull();
  });
});

describe("what a change applied", () => {
  it("says it in a sentence", () => {
    expect(appliedText({ running: 2, stopped: 1, failed: [] })).toBe(
      "Applied to 2 running sandboxes now, saved for 1 stopped sandbox.",
    );
    expect(
      appliedText({ running: 0, stopped: 0, failed: [{ name: "x", reason: "no", stopped: true }] }),
    ).toBe("1 couldn't be changed (1 stopped so none keeps the old policy).");
    expect(appliedText({ running: 0, stopped: 0, failed: [] })).toBeNull();
  });
});
