import type { HardenProviderSignIn } from "@codeden/contracts";
import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProjectProtection } from "@/components/harden/sandboxes/branch-protection";
import { KeyDeliveryRow } from "@/components/harden/sandboxes/key-delivery";
import { SandboxLimitsSection } from "@/components/harden/sandboxes/limits-section";
import { SandboxesPage } from "@/components/harden/sandboxes/page";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi, mockLiveSandbox } from "@/lib/api/mock/harden-sandboxes";
import { mockProtection } from "@/lib/api/mock/harden-sign-in";
import { renderWithClient } from "./utils";

/**
 * The final review's C8 findings on the page: a sandbox that must stop, one known by its label
 * only and an unreadable book are shown (I-B, minor 7); key delivery says a key at the proxy can
 * still be used and when the swap was seen (minors 3, 4); the project's protection has a line on
 * other branches and tags, and the limits name the push window as it is (I-A).
 */

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));

type Api = CodeDenClient["hardenSandboxes"];
const clientWith = (api: Partial<Api>) => {
  const client = createMockClient();
  return { ...client, hardenSandboxes: { ...mockHardenSandboxesApi(), ...api } };
};

describe("the live list (I-B, minor 7)", () => {
  it("shows a sandbox that must stop, one known by its label only, and an unreadable book", async () => {
    const since = "2026-11-29T10:00:00.000Z";
    const sandboxes = async () => ({
      remote: false,
      sandboxes: [
        mockLiveSandbox({
          name: "ch-held",
          mustStop: {
            reason: "A credential rule at Vercel Sandbox's proxy couldn't be confirmed removed",
            since,
            attempts: 2,
          },
        }),
        mockLiveSandbox({ name: "ch-label-only", suspect: true }),
      ],
      problems: [],
      unreadableBooks: [{ backendLabel: "Vercel Sandbox", since }],
    });
    renderWithClient(<SandboxesPage />, clientWith({ sandboxes }), { withRouter: true });
    const rows = await screen.findAllByTestId("sandbox-row");
    const held = within(rows.find((r) => r.dataset.name === "ch-held") as HTMLElement);
    expect(held.getByTestId("sandbox-row-must-stop").textContent).toMatch(
      /Must stop: A credential rule .* couldn't be confirmed removed\. Its stop isn't confirmed yet \(tried 2 times; tried again every minute\)/,
    );
    const suspect = within(rows.find((r) => r.dataset.name === "ch-label-only") as HTMLElement);
    expect(suspect.getByTestId("sandbox-row-suspect").textContent).toMatch(/label only/);
    expect(screen.getByTestId("sandbox-live-unreadable-book").textContent).toMatch(
      /Vercel Sandbox: the list of sandboxes this install made couldn't be read/,
    );
  });
});

describe("key delivery at the proxy (minors 3 and 4)", () => {
  const provider = (swapSeenAt: string | null) =>
    ({
      provider: "claude",
      label: "Claude Code",
      delivery: {
        mode: "proxy",
        proxy: "available",
        reason: null,
        note: "Checked with Claude Code 2.1.332: it trusts the proxy's certificate. Confirmed that requests go through the proxy, not that the key is swapped in; when a turn first gets an answer after the key was laid there, the page shows it.",
        backends: ["Vercel Sandbox"],
        swapSeenAt,
      },
    }) as unknown as HardenProviderSignIn;

  it("says the key can still be used, and that the swap waits for a real turn", () => {
    renderWithClient(
      <KeyDeliveryRow provider={provider(null)} remote={false} />,
      createMockClient(),
    );
    const row = screen.getByTestId("key-delivery");
    expect(row.textContent).toMatch(/can't read the key,\s*but it can still use it/);
    expect(screen.getByTestId("key-delivery-reason").textContent).toMatch(
      /go through the proxy, not that the key is swapped in/,
    );
    expect(screen.queryByTestId("key-delivery-swap-seen")).toBeNull();
  });

  it("shows when a turn got an answer after the key was laid, as a sign, not proof (minor 6)", () => {
    renderWithClient(
      <KeyDeliveryRow provider={provider("2026-11-29T10:00:00.000Z")} remote={false} />,
      createMockClient(),
    );
    const seen = screen.getByTestId("key-delivery-swap-seen").textContent ?? "";
    expect(seen).toMatch(/A turn got an answer after the key was laid at the proxy/);
    expect(seen).toMatch(
      /as the sandbox's runner reported it: a good sign the swap works, not proof/,
    );
    expect(seen).not.toMatch(/seen working/);
  });
});

describe("the push window on the page (I-A)", () => {
  it("the project's protection has a line on other branches and tags", async () => {
    const client = clientWith({ protection: async () => mockProtection() });
    renderWithClient(<ProjectProtection projectId="p-storefront" />, client);
    const line = await screen.findByTestId("project-protection-other-refs");
    expect(line.textContent).toMatch(
      /Other branches: not protected by a ruleset\. Tags: not protected by a ruleset\./,
    );
    expect(line.textContent).toMatch(/any branch or tag of this repository/);
  });

  it("the limits say what the rule limits and what it doesn't, never 'only the own branch'", () => {
    renderWithClient(<SandboxLimitsSection />, createMockClient());
    const text = screen.getByTestId("sandbox-limits").textContent ?? "";
    expect(text).toMatch(/the GitHub token works for any ref of the repository/);
    // The watch is detection after the fact, with its blind spots named (the fixes' review, F2).
    expect(text).toMatch(/holds the session when its own pushes don't explain a change/);
    expect(text).toMatch(/That is detection after the fact: it misses a change undone/);
    expect(text).toMatch(/an agent can always get the longest window: 5 minutes/);
    expect(text).toMatch(/a GitHub outage or rate limit refuses sandbox pushes/);
    expect(text).toMatch(/until a person on this computer lifts it/);
    expect(text).not.toMatch(/anything but the session's own branch changed/);
    expect(text).toMatch(/Rulesets on every branch and tag/);
    expect(text).toMatch(/can't be read, but it can be used/);
    expect(text).not.toMatch(/a few seconds later/);
  });
});
