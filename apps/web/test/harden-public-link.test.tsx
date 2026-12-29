import {
  type DevPreviewState,
  devPreviewSessionKey,
  HARDEN_PUBLIC_LINK_WARNING,
  type HardenPublicLinkState,
  SECURE_FOUNDATION_NO_DEV_PREVIEW,
  type Session,
} from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DevPreviewBar } from "@/components/harden/dev-preview/bar";
import { DevServerPublicLink, linkEndsIn } from "@/components/harden/dev-preview/public-link";
import { PublicLinksRow } from "@/components/harden/sandboxes/public-links-row";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { makeSession } from "@/lib/api/mock/fixtures/helpers";
import { renderWithClient } from "./utils";

/**
 * Cloud sandboxes phase C9 in the UI: "Make a public link…" on a running sandbox preview, behind
 * a dialog that says what it means; the link shown once with Copy; afterwards only when it was
 * made and "Revoke link". The Dev Servers page shows a link and revokes it; the Sandboxes page's
 * switch is "Not available" where the backend can't open a port. Fake values only.
 */
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ history: { push: vi.fn() }, navigate: vi.fn() }),
  Link: ({ children }: { children: unknown }) => children,
}));

const agent: Session = makeSession({
  id: "s-checkout",
  projectId: "p-storefront",
  role: "agent",
  status: "idle",
  provider: "claude",
  model: "opus",
  purpose: "Checkout",
  workKey: "issue:142",
});

const running: DevPreviewState = {
  key: devPreviewSessionKey(agent.id),
  kind: "session",
  projectId: "p-storefront",
  sessionId: agent.id,
  status: "running",
  enabled: true,
  url: "http://localhost:43100/",
  ports: [43100],
  message: null,
  logTail: [],
  startedAt: new Date().toISOString(),
  configured: true,
  unavailable: null,
  remote: false,
  base: null,
  sandbox: { label: "Scripted sandboxes" },
};

const FAKE_URL =
  "https://sb-fake-41234.example.invalid/?t=FAKE-token-for-a-test-only-000000000000000";

function clientWith(sandboxes: Partial<CodeDenClient["hardenSandboxes"]>): CodeDenClient {
  const client = createMockClient();
  return {
    ...client,
    devPreview: { ...client.devPreview, session: async () => running },
    hardenSandboxes: { ...client.hardenSandboxes, ...sandboxes },
    secureFoundation: {
      ...client.secureFoundation,
      devPreview: async () => SECURE_FOUNDATION_NO_DEV_PREVIEW,
    },
  };
}

const none = (over: Partial<HardenPublicLinkState> = {}): HardenPublicLinkState => ({
  sessionId: agent.id,
  available: true,
  reason: null,
  link: null,
  remote: false,
  maxMinutes: 60,
  ...over,
});
const made = none({
  link: {
    sessionId: agent.id,
    projectId: "p-storefront",
    backend: "fake-sandbox",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 42 * 60_000 + 30_000).toISOString(),
  },
});

describe("a public link on the strip", () => {
  it("asks first, shows the link once with Copy, then only when it was made and Revoke", async () => {
    let current = none();
    const makePublicLink = vi.fn(async () => {
      current = made;
      return { url: FAKE_URL, state: made };
    });
    const revokePublicLink = vi.fn(async () => {
      current = none();
      return current;
    });
    renderWithClient(
      <DevPreviewBar session={agent} />,
      clientWith({ publicLinkState: async () => current, makePublicLink, revokePublicLink }),
    );
    fireEvent.click(await screen.findByTestId("public-link-make"));
    const confirm = await screen.findByTestId("public-link-confirm");
    for (const line of HARDEN_PUBLIC_LINK_WARNING) expect(confirm.textContent).toContain(line);
    // The link's lifetime, and that only use keeps the sandbox running (the final review's I-D).
    expect(within(confirm).getByTestId("public-link-lifetime").textContent).toContain(
      "after 60 minutes at most",
    );
    expect(confirm.textContent).toContain("only use does");
    expect(makePublicLink).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("public-link-confirm-make"));
    const shown = await screen.findByTestId("public-link-shown");
    expect(within(shown).getByTestId("public-link-url").textContent).toBe(FAKE_URL);
    expect(shown.textContent).toContain("isn't shown again");
    expect(within(shown).getByTestId("public-link-copy").textContent).toContain("Copy");

    fireEvent.click(screen.getByTestId("public-link-done"));
    await waitFor(() => expect(screen.queryByTestId("public-link-shown")).toBeNull());
    const after = await screen.findByTestId("public-link");
    expect(after.textContent).toContain("Public link · made");
    expect(within(after).getByTestId("public-link-ends").textContent).toBe("ends in 43 min");
    expect(document.body.textContent).not.toContain("FAKE-token-for-a-test-only");

    fireEvent.click(screen.getByTestId("public-link-revoke"));
    await waitFor(() => expect(revokePublicLink).toHaveBeenCalledWith(agent.id));
    expect(await screen.findByTestId("public-link-make")).toBeTruthy();
  });

  it("offers nothing where a link can't be made, but another device can still revoke one", async () => {
    renderWithClient(
      <DevPreviewBar session={agent} />,
      clientWith({
        publicLinkState: async () =>
          none({ available: false, reason: "Public preview links are off for this backend" }),
      }),
    );
    await screen.findByTestId("dev-preview-switch");
    await waitFor(() => expect(screen.queryByTestId("public-link-make")).toBeNull());
  });

  it("from another device shows the link with Revoke and no way to make one", async () => {
    renderWithClient(
      <DevPreviewBar session={agent} />,
      clientWith({
        publicLinkState: async () =>
          ({
            ...made,
            available: false,
            reason: "Public links are made on this computer only.",
            remote: true,
          }) as HardenPublicLinkState,
      }),
    );
    expect(await screen.findByTestId("public-link-revoke")).toBeTruthy();
    expect(screen.queryByTestId("public-link-make")).toBeNull();
  });
});

describe("elsewhere", () => {
  it("the Dev Servers page shows a preview's link and revokes it", async () => {
    let links = [made.link as NonNullable<HardenPublicLinkState["link"]>];
    const revokePublicLink = vi.fn(async () => {
      links = [];
      return none();
    });
    renderWithClient(
      <DevServerPublicLink sessionId={agent.id} />,
      clientWith({ publicLinks: async () => ({ links }), revokePublicLink }),
    );
    const row = await screen.findByTestId("dev-server-public-link");
    expect(row.textContent).toContain("Public link · made");
    expect(within(row).getByTestId("public-link-ends").textContent).toBe("ends in 43 min");
    fireEvent.click(screen.getByTestId("dev-server-public-link-revoke"));
    await waitFor(() => expect(screen.queryByTestId("dev-server-public-link")).toBeNull());
  });

  it("the countdown reads in minutes, then hours", () => {
    const now = Date.parse("2026-11-29T10:00:00.000Z");
    const at = (ms: number) => new Date(now + ms).toISOString();
    expect(linkEndsIn(at(30_000), now)).toBe("ends in 1 min");
    expect(linkEndsIn(at(59 * 60_000), now)).toBe("ends in 59 min");
    expect(linkEndsIn(at(90 * 60_000), now)).toBe("ends in 1 h 30 min");
    expect(linkEndsIn(at(120 * 60_000), now)).toBe("ends in 2 h");
    expect(linkEndsIn(at(-1), now)).toBe("ends now");
  });

  it("the Sandboxes page: off by default, this computer only, Not available without ports", () => {
    const onChange = vi.fn();
    const row = (over: { max?: number; on?: boolean; remote?: boolean }) => (
      <PublicLinksRow
        label="Scripted"
        max={over.max ?? 2}
        on={over.on ?? false}
        minutes={60}
        remote={over.remote ?? false}
        onChange={onChange}
        onMinutes={vi.fn()}
      />
    );
    const first = renderWithClient(row({ remote: true }));
    expect(screen.getByTestId("sandbox-public-links")).toHaveProperty("disabled", true);
    // The lifetime shows only while links are allowed.
    expect(screen.queryByTestId("sandbox-public-link-minutes")).toBeNull();
    first.unmount();
    const second = renderWithClient(row({ on: true }));
    expect(screen.getByLabelText("Public link lifetime in minutes")).toHaveProperty("value", "60");
    expect(document.body.textContent).toContain("only requests through it do");
    second.unmount();
    renderWithClient(row({ max: 0 }));
    expect(screen.getByTestId("sandbox-public-links-na").textContent).toBe("Not available");
  });
});
