import {
  HARDEN_HANDOFF_TEXT,
  HARDEN_SECURITY_HOLD_TEXT,
  type HardenHandoffOptions,
  type HardenSecurityHolds,
} from "@codeden/contracts";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HardenComposerLock } from "@/components/harden/sandboxes/composer-lock";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi } from "@/lib/api/mock/harden-sandboxes";
import { renderWithClient } from "./utils";

/**
 * The second verification, N12: a handed-off or held session's composer took typing and refused
 * only on send. Now it is disabled with the reason, and a handed-off one links to the session it
 * continues in. The server's own refusal stays (its tests are the server's).
 */

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));

const ID = "11111111-2222-4333-8444-555555555555";
const NEXT = "99999999-2222-4333-8444-555555555555";
type Api = CodeDenClient["hardenSandboxes"];

const options = (extra: Partial<HardenHandoffOptions> = {}): HardenHandoffOptions => ({
  sessionId: ID,
  blocked: null,
  turnRunning: false,
  inFlight: false,
  branch: "codeden/feature",
  from: null,
  targets: [],
  continuedAs: null,
  continuedFrom: null,
  ...extra,
});
const noHolds: HardenSecurityHolds = { holds: [], unreadable: false, remote: false };

function render(api: Partial<Api>, archivedAt: string | null = null) {
  const client = createMockClient();
  renderWithClient(
    <HardenComposerLock session={{ id: ID, role: "agent", archivedAt }}>
      <textarea aria-label="Message" />
      <button type="button">Send</button>
    </HardenComposerLock>,
    { ...client, hardenSandboxes: { ...mockHardenSandboxesApi(), ...api } },
    { withRouter: true },
  );
}

describe("N12: a composer that can't send is disabled, with the reason", () => {
  it("a handed-off session: disabled, says read-only, links to where it continues", async () => {
    render({
      handoffOptions: async () =>
        options({
          continuedAs: {
            sessionId: NEXT,
            title: "Say hello",
            backend: "local",
            label: "this computer",
            at: "2026-11-29T10:00:00.000Z",
          },
        }),
      securityHolds: async () => noHolds,
    });
    const lock = await screen.findByTestId("harden-composer-lock");
    expect(lock.textContent).toContain(HARDEN_HANDOFF_TEXT.readOnly);
    const link = screen.getByTestId("harden-composer-lock-link");
    expect(link.textContent).toContain("Continue on this computer: Say hello");
    expect(link.getAttribute("href")).toBe(`/sessions/${NEXT}`);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).matches(":disabled")).toBe(
      true,
    );
    expect((screen.getByText("Send") as HTMLButtonElement).matches(":disabled")).toBe(true);
  });

  it("a held session: disabled with the hold's reason", async () => {
    render({
      handoffOptions: async () => options(),
      securityHolds: async () => ({
        ...noHolds,
        holds: [
          {
            sessionId: ID,
            projectId: "p1",
            repo: "acme/app",
            reason: "refs_changed",
            check: "after",
            changes: [],
            moreChanges: 0,
            detail: null,
            stopped: [],
            raisedAt: "2026-11-29T10:00:00.000Z",
          },
        ],
      }),
    });
    const lock = await screen.findByTestId("harden-composer-lock");
    expect(lock.getAttribute("data-held")).toBe("held");
    expect(lock.textContent).toContain(HARDEN_SECURITY_HOLD_TEXT.held);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).matches(":disabled")).toBe(
      true,
    );
  });

  it("a session being handed over: disabled while it runs", async () => {
    render({
      handoffOptions: async () => options({ inFlight: true }),
      securityHolds: async () => noHolds,
    });
    expect((await screen.findByTestId("harden-composer-lock")).textContent).toContain(
      HARDEN_HANDOFF_TEXT.handingOver,
    );
  });

  it("any other session: the composer as it is", async () => {
    const securityHolds = vi.fn(async () => noHolds);
    render({ handoffOptions: async () => options(), securityHolds });
    await waitFor(() => expect(securityHolds).toHaveBeenCalled());
    expect(screen.queryByTestId("harden-composer-lock")).toBeNull();
    expect((await screen.findByLabelText("Message")).matches(":disabled")).toBe(false);
  });
});

const inSandbox = options({ from: { backend: "fake-sandbox", label: "Sandbox", stopped: true } });
const onThisComputer = options({
  from: { backend: "local", label: "This computer", stopped: false },
});

describe("the third verification's nit: what the server refuses for every sandbox session", () => {
  for (const [label, holds, text] of [
    ["the holds file", { ...noHolds, unreadable: true }, HARDEN_SECURITY_HOLD_TEXT.unreadable],
    [
      "the ref checks' record",
      { ...noHolds, refWatchUnreadable: true },
      HARDEN_SECURITY_HOLD_TEXT.refWatchUnreadable,
    ],
  ] as const) {
    it(`${label} can't be read: a sandbox's session is locked, this computer's isn't`, async () => {
      render({ handoffOptions: async () => inSandbox, securityHolds: async () => holds });
      const lock = await screen.findByTestId("harden-composer-lock");
      expect(lock.getAttribute("data-held")).toBe("held");
      expect(lock.textContent).toContain(text);
    });

    it(`${label} can't be read: a session on this computer keeps its composer`, async () => {
      const securityHolds = vi.fn(async () => holds);
      render({ handoffOptions: async () => onThisComputer, securityHolds });
      await waitFor(() => expect(securityHolds).toHaveBeenCalled());
      expect(screen.queryByTestId("harden-composer-lock")).toBeNull();
    });
  }

  it("an archived session whose cloud sandbox is kept: locked, says to unarchive", async () => {
    render(
      { handoffOptions: async () => inSandbox, securityHolds: async () => noHolds },
      "2026-11-30T10:00:00.000Z",
    );
    const lock = await screen.findByTestId("harden-composer-lock");
    expect(lock.textContent).toContain(HARDEN_HANDOFF_TEXT.archivedKept);
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).matches(":disabled")).toBe(
      true,
    );
  });
});
