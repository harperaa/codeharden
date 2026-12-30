import { VERCEL_SETUP_GUIDE } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxesPage } from "@/components/harden/sandboxes/page";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi } from "@/lib/api/mock/harden-sandboxes";
import { renderWithClient } from "./utils";

/**
 * The Vercel Sandbox card's setup guide and its "where" fields, over the mock client: the guide
 * is open while the backend isn't set up and folds behind "Setup guide" once it is; the team and
 * project fields say what they are for, and warn (and the change is refused) while a sandbox of
 * this install is under the current project.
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
}

async function setUp(card: ReturnType<typeof within>) {
  for (const [key, value] of [
    ["harden.vercel.token", "vcp_mock_token"],
    ["harden.vercel.team-id", "team_mock"],
    ["harden.vercel.project-id", "prj_mock"],
  ] as const) {
    await setCredential(card, key, value);
    const row = within(card.getByTestId(`sandbox-credential-${key}`));
    await waitFor(() =>
      expect(row.getByTestId("sandbox-credential-set").textContent).toBe("Replace…"),
    );
  }
}

describe("the Vercel Sandbox setup guide", () => {
  it("is open while the backend isn't set up: a dedicated project first, then the ids, the token and the checks", async () => {
    page();
    const card = await vercel();
    const guide = within(card.getByTestId("sandbox-setup-guide"));
    const steps = guide.getAllByTestId("sandbox-setup-step");
    expect(steps).toHaveLength(5);
    expect(steps[0]?.textContent).toContain("Make a Vercel project only for");
    expect(steps[0]?.textContent).toContain("created and billed there");
    expect(guide.getByTestId("sandbox-setup-command").textContent).toBe(
      VERCEL_SETUP_GUIDE.steps[0]?.command,
    );
    expect(guide.getByTestId("sandbox-setup-command").textContent).toMatch(
      /^npx vercel project create [a-z0-9._-]+-sandboxes --scope <your-team>$/,
    );
    expect(steps[1]?.textContent).toContain("Settings › General › Project ID");
    expect(steps[2]?.textContent).toContain("Settings › General › Team ID");
    expect(steps[3]?.textContent).toContain("vercel.com/account/tokens");
    expect(steps[4]?.textContent).toContain("Prepare now");
    for (const link of guide.getAllByTestId("sandbox-setup-link")) {
      expect(link.getAttribute("href")).toMatch(/^https:\/\/vercel\.com\/docs\//);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
    // Each field says what it is for, not only where it is.
    expect(card.getByTestId("sandbox-credential-harden.vercel.project-id")).toBeTruthy();
    expect(
      card.getByText(/every sandbox and runner image of this install is made in/),
    ).toBeTruthy();
    expect(card.getByText(/the sandboxes run in and are billed to/)).toBeTruthy();
  });

  it("folds behind a Setup guide link once the backend is set up", async () => {
    page();
    const card = await vercel();
    await setUp(card);
    const guide = within(card.getByTestId("sandbox-setup-guide"));
    await waitFor(() => expect(guide.queryByTestId("sandbox-setup-steps")).toBeNull());
    const toggle = guide.getByTestId("sandbox-setup-guide-toggle");
    expect(toggle.textContent).toBe("Setup guide");
    fireEvent.click(toggle);
    expect(guide.getAllByTestId("sandbox-setup-step")).toHaveLength(5);
    expect(toggle.textContent).toBe("Hide setup guide");
  });

  it("warns on the Project ID while a sandbox is under it, and the change is refused", async () => {
    page();
    const card = await vercel();
    await setUp(card);
    // A credential's whole row: its label and help, and its buttons.
    const rowOf = (key: string) =>
      within(
        card.getByTestId(`sandbox-credential-${key}`).parentElement?.parentElement as HTMLElement,
      );
    const project = rowOf("harden.vercel.project-id");
    await waitFor(() =>
      expect(project.getByTestId("sandbox-credential-scope-notice").textContent).toContain(
        "Changing the Project ID moves this backend",
      ),
    );
    expect(project.getByTestId("sandbox-credential-scope-notice").textContent).toContain(
      "1 sandbox of this install is there",
    );
    expect(
      rowOf("harden.vercel.team-id").getByTestId("sandbox-credential-scope-notice").textContent,
    ).toContain("Changing the Team ID moves this backend");
    // The token says nothing of the kind: it doesn't decide where sandboxes are made.
    expect(
      rowOf("harden.vercel.token").queryByTestId("sandbox-credential-scope-notice"),
    ).toBeNull();

    fireEvent.click(project.getByTestId("sandbox-credential-set"));
    expect((await screen.findByTestId("sandbox-credential-notice")).textContent).toContain(
      "delete it in Live sandboxes first",
    );
    fireEvent.change(screen.getByTestId("sandbox-credential-value"), {
      target: { value: "prj_dedicated" },
    });
    fireEvent.click(screen.getByTestId("sandbox-credential-save"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Not saved", {
        description: expect.stringContaining("Delete them first in Live sandboxes"),
      }),
    );
  });
});

/** Every control's test id that the card's optional panel holds on the Vercel card. */
const OPTIONAL_CONTROLS = [
  "sandbox-region",
  "sandbox-size",
  "sandbox-waiting-stop",
  "sandbox-spend",
  "sandbox-network",
  "sandbox-extra-hosts",
  "sandbox-network-notice",
  "sandbox-public-links",
];
const OPTIONAL_LABELS = [
  "Run cap in minutes",
  "Sandboxes at once",
  "Stop when idle after minutes",
  "Monthly spending cap in dollars",
  "Hourly cost warning in dollars",
];
const REQUIRED_CONTROLS = [
  "sandbox-credential-harden.vercel.token",
  "sandbox-credential-harden.vercel.team-id",
  "sandbox-credential-harden.vercel.project-id",
  "sandbox-enabled",
  "sandbox-test",
  "sandbox-required-sign-in",
  "sandbox-prepare",
];

describe("the card's two panels", () => {
  it("lists the required items in the order they are done, the runner image last, each marked", async () => {
    page();
    const card = await vercel();
    const required = within(card.getByTestId("sandbox-required"));
    expect(card.getByText("Required to use Vercel Sandbox")).toBeTruthy();
    const items = () => required.getAllByTestId("sandbox-required-item");
    expect(items().map((i) => i.dataset.item)).toEqual([
      "harden.vercel.token",
      "harden.vercel.team-id",
      "harden.vercel.project-id",
      "on",
      "connection",
      "sign-in",
      "runner-image",
    ]);
    expect(items().every((i) => i.dataset.done === "no")).toBe(true);
    expect(items()[0]?.textContent).toContain("Not done yet");

    await setUp(card);
    fireEvent.click(card.getByTestId("sandbox-enabled"));
    await waitFor(() =>
      expect(items().map((i) => i.dataset.done)).toEqual([
        "yes",
        "yes",
        "yes",
        "yes",
        "yes",
        "no",
        "no",
      ]),
    );
    expect(required.queryByTestId("sandbox-required-ready")).toBeNull();
  });

  it("holds every required control in the required panel and every other one in the optional panel", async () => {
    page();
    const card = await vercel();
    const required = within(card.getByTestId("sandbox-required"));
    const optional = within(card.getByTestId("sandbox-optional"));
    expect(card.getByText("Optional settings")).toBeTruthy();
    for (const id of REQUIRED_CONTROLS) {
      expect(required.getByTestId(id)).toBeTruthy();
      expect(optional.queryByTestId(id)).toBeNull();
    }
    for (const id of OPTIONAL_CONTROLS) {
      expect(optional.getByTestId(id)).toBeTruthy();
      expect(required.queryByTestId(id)).toBeNull();
    }
    for (const label of OPTIONAL_LABELS) expect(optional.getByLabelText(label)).toBeTruthy();
    // Each says its default; the spending cap's is stated, not hidden.
    expect(optional.getByText(/Default: \$20\.00/)).toBeTruthy();
    expect(optional.getByText(/Default: Restricted/)).toBeTruthy();
    expect(optional.getByText(/Default: off/)).toBeTruthy();
  });

  it("gives the scripted backend's card the same panels", async () => {
    page();
    const card = within(await screen.findByTestId("sandbox-backend-fake-sandbox"));
    const required = within(card.getByTestId("sandbox-required"));
    expect(card.getByText("Required to use Scripted sandboxes")).toBeTruthy();
    expect(required.getAllByTestId("sandbox-required-item").map((i) => i.dataset.item)).toEqual([
      "harden.fake-sandbox.token",
      "on",
      "connection",
      "sign-in",
      "runner-image",
    ]);
    // It has no setup guide.
    expect(card.queryByTestId("sandbox-setup-guide")).toBeNull();
    expect(within(card.getByTestId("sandbox-optional")).getByTestId("sandbox-size")).toBeTruthy();
  });
});
