import { HARDEN_RESTRICTED_NETWORK_NOTICE } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxesPage } from "@/components/harden/sandboxes/page";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi } from "@/lib/api/mock/harden-sandboxes";
import { renderWithClient } from "./utils";

/**
 * Vercel Sandbox on Settings › Sandboxes (phase C7), over the mock client with made-up values:
 * off, set up, connected with its plan, the regions and sizes, the runner image's preparation
 * with its progress, the restricted network's notice, and a live sandbox with its cost.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
beforeEach(() => vi.clearAllMocks());

function page() {
  const client = { ...createMockClient(), hardenSandboxes: mockHardenSandboxesApi() };
  renderWithClient(<SandboxesPage />, client, { withRouter: true });
  return client;
}
const vercel = async () => within(await screen.findByTestId("sandbox-backend-vercel-sandbox"));

async function setCredential(card: ReturnType<typeof within>, key: string, value: string) {
  const row = within(card.getByTestId(`sandbox-credential-${key}`));
  fireEvent.click(row.getByTestId("sandbox-credential-set"));
  fireEvent.change(await screen.findByTestId("sandbox-credential-value"), {
    target: { value },
  });
  fireEvent.click(screen.getByTestId("sandbox-credential-save"));
  await waitFor(() =>
    expect(row.getByTestId("sandbox-credential-set").textContent).toBe("Replace…"),
  );
}

describe("Vercel Sandbox", () => {
  it("is off until turned on, and offers every priced region and its sizes", async () => {
    page();
    const card = await vercel();
    await waitFor(() => expect(card.getByText("Off")).toBeTruthy());
    const regions = card.getByTestId("sandbox-region") as HTMLSelectElement;
    // The provider's default, then the 19 regions with a price.
    expect(regions.options).toHaveLength(20);
    expect([...regions.options].map((o) => o.value)).toContain("fra1");
    const sizes = card.getByTestId("sandbox-size") as HTMLSelectElement;
    expect([...sizes.options].map((o) => o.textContent)).toEqual([
      "Smallest that fits",
      "1 vCPU · 2 GB",
      "2 vCPU · 4 GB",
      "4 vCPU · 8 GB",
      "8 vCPU · 16 GB",
    ]);
    expect(card.getByTestId("sandbox-network-notice").textContent).toContain(
      HARDEN_RESTRICTED_NETWORK_NOTICE,
    );
  });

  it("is set up with its token, team and project, connects, shows its plan and prepares its image", async () => {
    const client = page();
    const card = await vercel();
    fireEvent.click(card.getByTestId("sandbox-enabled"));
    await waitFor(() => expect(card.getByText(/isn't set up|Not set up/i)).toBeTruthy());
    await setCredential(card, "harden.vercel.token", "vcp_mock_token");
    await setCredential(card, "harden.vercel.team-id", "team_mock");
    await setCredential(card, "harden.vercel.project-id", "prj_mock");
    await waitFor(() =>
      expect(card.getByTestId("sandbox-checked").textContent).toContain(
        "Pro plan: runs up to 24 h",
      ),
    );
    expect(card.getByTestId("sandbox-snapshot-latest").textContent).toBe("Not prepared yet");
    fireEvent.click(card.getByTestId("sandbox-prepare"));
    await waitFor(() =>
      expect(card.getByTestId("sandbox-prepare-progress").textContent).toContain(
        "vercel/sandbox/node:24",
      ),
    );
    expect(card.getByTestId("sandbox-prepare").textContent).toBe("Preparing…");
    // The page polls every 2 s while it runs; the mock moves one step per poll. Its end, asked
    // directly (no real timers here): the snapshot is listed with its size.
    let status = await client.hardenSandboxes.prepareStatus("vercel-sandbox");
    for (let i = 0; i < 20 && status.state === "running"; i++) {
      status = await client.hardenSandboxes.prepareStatus("vercel-sandbox");
    }
    expect(status).toMatchObject({ state: "done", image: "snap_mock_runner" });
    const settings = await client.hardenSandboxes.settings();
    expect(
      settings.backends.find((b) => b.backend === "vercel-sandbox")?.snapshots[0],
    ).toMatchObject({ region: "iad1", sizeBytes: 1_480_000_000 });
  });

  it("lists its live sandbox with its usage and estimated cost", async () => {
    page();
    await screen.findByText("Tidy the README");
    const row = screen
      .getAllByTestId("sandbox-row")
      .find((r) => r.textContent?.includes("Tidy the README"));
    expect(row?.textContent).toContain("Vercel Sandbox");
    expect(row?.textContent).toContain("$0.04");
  });
});
