import { HARDEN_SECURITY_HOLD_TEXT, type HardenSecurityHolds } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SecurityHoldsSection } from "@/components/harden/sandboxes/security-holds-section";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi } from "@/lib/api/mock/harden-sandboxes";
import { renderWithClient } from "./utils";

/**
 * Security holds on the Sandboxes page (the fixes' review, F1): a held session is listed with the
 * refs and what was stopped, and only this computer lifts the hold; an unreadable holds file is
 * shown with a repair this computer only can make; with nothing held the section isn't there.
 */

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));

type Api = CodeDenClient["hardenSandboxes"];
const clientWith = (api: Partial<Api>) => {
  const client = createMockClient();
  return { ...client, hardenSandboxes: { ...mockHardenSandboxesApi(), ...api } };
};

const held = (extra: Partial<HardenSecurityHolds> = {}): HardenSecurityHolds => ({
  holds: [
    {
      sessionId: "11111111-2222-4333-8444-555555555555",
      projectId: "p1",
      repo: "acme/app",
      reason: "refs_changed",
      check: "late",
      changes: [{ ref: "refs/heads/main", before: "a".repeat(40), after: "f".repeat(40) }],
      moreChanges: 0,
      detail: null,
      stopped: ["its running turn was interrupted"],
      raisedAt: "2026-11-29T10:00:00.000Z",
    },
  ],
  unreadable: false,
  remote: false,
  ...extra,
});

describe("security holds on the Sandboxes page (F1)", () => {
  it("lists a hold with its refs and what was stopped, and lifts it on this computer", async () => {
    let state = held();
    const liftSecurityHold = vi.fn(async () => {
      state = { ...state, holds: [] };
      return state;
    });
    renderWithClient(
      <SecurityHoldsSection />,
      clientWith({ securityHolds: async () => state, liftSecurityHold }),
      { withRouter: true },
    );
    const row = await screen.findByTestId("sandbox-security-hold");
    expect(row.textContent).toContain("refs/heads/main moved from aaaaaaaaaaaa to ffffffffffff");
    expect(row.textContent).toContain("a few minutes after the push");
    expect(row.textContent).toContain("Stopped: its running turn was interrupted.");
    expect(screen.getByTestId("sandbox-security-holds").textContent).toContain(
      HARDEN_SECURITY_HOLD_TEXT.detection,
    );
    fireEvent.click(screen.getByTestId("sandbox-security-hold-lift"));
    await waitFor(() =>
      expect(liftSecurityHold).toHaveBeenCalledWith("11111111-2222-4333-8444-555555555555"),
    );
    await waitFor(() => expect(screen.queryByTestId("sandbox-security-holds")).toBeNull());
  });

  it("another device sees the hold but can't lift it", async () => {
    renderWithClient(
      <SecurityHoldsSection />,
      clientWith({ securityHolds: async () => held({ remote: true }) }),
      { withRouter: true },
    );
    expect((await screen.findByTestId("sandbox-security-hold-remote")).textContent).toMatch(
      /Only the computer running the app can lift it/,
    );
    expect(screen.queryByTestId("sandbox-security-hold-lift")).toBeNull();
  });

  it("an unreadable holds file holds every sandbox session, with a repair on this computer", async () => {
    const repairSecurityHolds = vi.fn(async () => ({
      holds: [],
      unreadable: false,
      remote: false,
    }));
    renderWithClient(
      <SecurityHoldsSection />,
      clientWith({
        securityHolds: async () => ({ holds: [], unreadable: true, remote: false }),
        repairSecurityHolds,
      }),
      { withRouter: true },
    );
    const notice = await screen.findByTestId("sandbox-security-holds-unreadable");
    expect(notice.textContent).toContain(HARDEN_SECURITY_HOLD_TEXT.unreadable);
    fireEvent.click(screen.getByTestId("sandbox-security-holds-repair"));
    await waitFor(() => expect(repairSecurityHolds).toHaveBeenCalledTimes(1));
  });

  it("an unreadable record of owed ref checks shows the section and its repair (the verification, N1)", async () => {
    const repairSecurityHolds = vi.fn(async () => ({
      holds: [],
      unreadable: false,
      refWatchUnreadable: false,
      remote: false,
    }));
    renderWithClient(
      <SecurityHoldsSection />,
      clientWith({
        securityHolds: async () => ({
          holds: [],
          unreadable: false,
          refWatchUnreadable: true,
          remote: false,
        }),
        repairSecurityHolds,
      }),
      { withRouter: true },
    );
    const notice = await screen.findByTestId("sandbox-security-holds-unreadable");
    expect(notice.getAttribute("data-refs")).toBe("unreadable");
    expect(notice.textContent).toContain(HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable);
    expect(notice.textContent).not.toContain(HARDEN_SECURITY_HOLD_TEXT.unreadable);
    fireEvent.click(screen.getByTestId("sandbox-security-holds-repair"));
    await waitFor(() => expect(repairSecurityHolds).toHaveBeenCalledTimes(1));
  });

  it("nothing held: no section", async () => {
    const securityHolds = vi.fn(async () => ({ holds: [], unreadable: false, remote: false }));
    renderWithClient(<SecurityHoldsSection />, clientWith({ securityHolds }), { withRouter: true });
    await waitFor(() => expect(securityHolds).toHaveBeenCalled());
    expect(screen.queryByTestId("sandbox-security-holds")).toBeNull();
  });
});
