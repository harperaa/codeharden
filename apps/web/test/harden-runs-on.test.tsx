import type {
  HardenPlacement,
  HardenPlacements,
  HardenSessionPlace,
  Session,
  StartSessionResponse,
} from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePlacementDraft } from "@/components/harden/sandboxes/placement-draft";
import { RunsOnSessionPicker } from "@/components/harden/sandboxes/runs-on-picker";
import { SandboxChip } from "@/components/harden/sandboxes/sandbox-chip";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import {
  MOCK_PLACE_DOCKER,
  MOCK_PLACE_HERE,
  mockCloudPlace,
  mockLockedPlacements,
  mockPlacements,
  mockSessionHere,
  mockSessionPlace,
} from "@/lib/api/mock/harden-placements";
import { mockHardenSandboxesApi, mockSandboxBackendInfo } from "@/lib/api/mock/harden-sandboxes";
import { NewSessionPage } from "@/routes/new-session";
import { useComposerStore } from "@/stores/composer";
import { useNewSessionStore } from "@/stores/new-session";
import { renderWithClient } from "./utils";

/**
 * The "Runs on" picker (cloud sandboxes phase C3, design §8), over the mock client with fixed
 * answers: the New session draft choosing where its session runs, every reason in §8.1 a place
 * can't be chosen (disabled, with its fix link), a running session's place and the choice for
 * the next ones, the orchestrator's and PMs' lock, the header chip, and the phone-width layout.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

const PROJECT = "p-storefront";
const CLOUD = mockCloudPlace(mockSandboxBackendInfo());
const EVERYWHERE = [MOCK_PLACE_HERE, MOCK_PLACE_DOCKER, CLOUD];

type Api = CodeDenClient["hardenSandboxes"];
type Start = CodeDenClient["startSession"];

function clientWith(api: Partial<Api>, over: Partial<CodeDenClient> = {}): CodeDenClient {
  const client = createMockClient();
  return { ...client, ...over, hardenSandboxes: { ...mockHardenSandboxesApi(), ...api } };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useComposerStore.setState({ drafts: {} });
  useNewSessionStore.setState({ drafts: {}, firstMessages: {} });
  usePlacementDraft.setState({ choices: {}, shown: {} });
});

async function openDraft(client: CodeDenClient) {
  renderWithClient(<NewSessionPage projectId={PROJECT} />, client, { withRouter: true });
  await screen.findByTestId("new-session");
  return screen.getByRole("combobox", { name: "Message" }) as HTMLTextAreaElement;
}

async function openMenu() {
  fireEvent.keyDown(await screen.findByTestId("runs-on-trigger"), { key: "Enter" });
  return screen.findByTestId("runs-on-menu");
}
const place = (backend: string) => within(screen.getByTestId(`runs-on-place-${backend}`));

describe("a New session draft", () => {
  it("starts where the server's default says, and lists every place with what it costs", async () => {
    const placements = vi.fn<Api["placements"]>(async () => mockPlacements(EVERYWHERE));
    await openDraft(clientWith({ placements }));
    expect((await screen.findByTestId("runs-on-trigger")).textContent).toContain("This computer");
    expect(placements).toHaveBeenCalledWith(expect.objectContaining({ projectId: PROJECT }));

    const menu = await openMenu();
    expect(within(menu).getByText("Where this session runs")).toBeTruthy();
    expect(place("docker").getByText("2 vCPU · 4 GB")).toBeTruthy();
    const cloud = place(CLOUD.backend);
    expect(cloud.getByText("iad1 · 2 vCPU, 4 GB")).toBeTruthy();
    expect(cloud.getByText("≈ $0.21 an hour while working")).toBeTruthy();
    expect(
      cloud.getByText(
        "Web access: GitHub, package registries and provider APIs only (data can still be sent through them)",
      ),
    ).toBeTruthy();
    expect(within(menu).getByTestId("runs-on-notice").textContent).toContain(
      "personal agent settings (user memory, skills, MCP servers, hooks) don't come along",
    );
  });

  it("starts its session in the place chosen, then the next draft is back at the default", async () => {
    const start = vi.fn<Start>(
      async (): Promise<StartSessionResponse> => ({ status: "started", sessionId: "s-new" }),
    );
    const client = clientWith(
      { placements: async () => mockPlacements(EVERYWHERE) },
      { startSession: start },
    );
    const box = await openDraft(client);
    await openMenu();
    fireEvent.click(place(CLOUD.backend).getByRole("menuitem"));
    await waitFor(() =>
      expect(screen.getByTestId("runs-on-trigger").textContent).toContain("Scripted sandboxes"),
    );

    fireEvent.change(box, { target: { value: "Fix the login redirect" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]?.[0]).toMatchObject({ hardenPlacement: CLOUD.backend });
    // Started: the draft's choice is forgotten, so the next one starts at the default.
    expect(usePlacementDraft.getState().choices[PROJECT]).toBeUndefined();
  });

  it("sends the default it shows when nothing was chosen", async () => {
    const start = vi.fn<Start>(async () => ({ status: "started", sessionId: "s-new" }));
    const client = clientWith(
      { placements: async () => mockPlacements(EVERYWHERE, { defaultBackend: CLOUD.backend }) },
      { startSession: start },
    );
    const box = await openDraft(client);
    await waitFor(() =>
      expect(screen.getByTestId("runs-on-trigger").textContent).toContain("Scripted sandboxes"),
    );
    fireEvent.change(box, { target: { value: "Go" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]?.[0]).toMatchObject({ hardenPlacement: CLOUD.backend });
  });
});

/** The reasons of §8.1, each as the server sends it. */
const UNAVAILABLE: [string, Partial<HardenPlacement>, string | null][] = [
  [
    "Docker isn't running",
    {
      ...MOCK_PLACE_DOCKER,
      code: "daemon_down",
      reason: "Docker isn't running",
      fix: "Start Docker Desktop",
    },
    null,
  ],
  [
    "a cloud backend that is turned off",
    {
      code: "turned_off",
      reason: "Scripted sandboxes is turned off",
      fix: "Turn it on in Settings › Sandboxes",
      fixPage: "sandboxes",
    },
    "/settings/sandboxes",
  ],
  [
    "a cloud backend that isn't set up",
    {
      code: "not_configured",
      reason: "Scripted sandboxes isn't set up: Test token isn't set",
      fix: "Set it in Settings › Sandboxes",
      fixPage: "sandboxes",
    },
    "/settings/sandboxes",
  ],
  [
    "a cloud backend whose credentials were refused",
    {
      code: "signed_out",
      reason: "The test token was refused",
      fix: "Replace the test token",
      fixPage: "sandboxes",
    },
    "/settings/sandboxes",
  ],
  [
    "a project that isn't on GitHub",
    {
      code: "unsupported_project",
      reason:
        "Cloud sandboxes need a GitHub project: each sandbox clones the repository from GitHub",
    },
    null,
  ],
  [
    "a provider with no sign-in for sandboxes",
    { code: "needs_credentials", reason: "Codex has no sign-in for sandboxes yet" },
    null,
  ],
];

describe("a place that can't be chosen", () => {
  it.each(UNAVAILABLE)(
    "%s is listed, disabled, with the reason and its fix",
    async (_, over, href) => {
      const unavailable: HardenPlacement = { ...CLOUD, ...over, available: false };
      const placements = EVERYWHERE.map((p) =>
        p.backend === unavailable.backend ? unavailable : p,
      );
      await openDraft(clientWith({ placements: async () => mockPlacements(placements) }));
      await openMenu();
      const row = place(unavailable.backend);
      const item = row.getAllByRole("menuitem")[0];
      expect(item?.getAttribute("aria-disabled")).toBe("true");
      expect(item?.textContent).toContain(unavailable.reason);
      if (href) {
        const link = screen.getByTestId(`runs-on-fix-${unavailable.backend}`);
        expect(link.getAttribute("href")).toBe(href);
        expect(link.textContent).toContain(unavailable.fix);
      } else {
        expect(screen.queryByTestId(`runs-on-fix-${unavailable.backend}`)).toBeNull();
        if (unavailable.fix) expect(row.getByText(unavailable.fix)).toBeTruthy();
      }
    },
  );

  it("is said when it is the default, and the draft can still choose another", async () => {
    const off: HardenPlacement = { ...CLOUD, ...UNAVAILABLE[1]?.[1], available: false };
    await openDraft(
      clientWith({
        placements: async () =>
          mockPlacements([MOCK_PLACE_HERE, off], { defaultBackend: off.backend }),
      }),
    );
    await openMenu();
    expect(screen.getByTestId("runs-on-current-unavailable").textContent).toContain(
      "Scripted sandboxes can't be used now",
    );
    fireEvent.click(place("local").getByRole("menuitem"));
    expect(usePlacementDraft.getState().choices[PROJECT]).toBe("local");
  });

  it("at its cap can still be chosen: the start waits for one to stop", async () => {
    const capped: HardenPlacement = {
      ...CLOUD,
      code: "cap_reached",
      reason: "Cap reached (4 running); it will wait for one to stop",
    };
    await openDraft(
      clientWith({ placements: async () => mockPlacements([MOCK_PLACE_HERE, capped]) }),
    );
    await openMenu();
    const item = place(capped.backend).getByRole("menuitem");
    expect(item.getAttribute("aria-disabled")).toBeNull();
    expect(item.textContent).toContain("it will wait for one to stop");
  });
});

const SESSION = {
  id: "s-checkout",
  projectId: PROJECT,
  role: "agent",
} as Session;

function renderSession(
  session: Session,
  sessionPlace: HardenSessionPlace,
  over: Partial<Api> = {},
) {
  const sessionPlacement = vi.fn<Api["sessionPlacement"]>(async () => ({
    place: sessionPlace,
    next: mockPlacements(EVERYWHERE),
    pageDefault: "local",
  }));
  const updateProject = vi.fn<CodeDenClient["updateProject"]>();
  const client = clientWith({ sessionPlacement, ...over });
  updateProject.mockImplementation(
    async (id, patch) =>
      ({
        ...(await client.getSnapshot()).projects.find((p) => p.id === id),
        ...patch,
      }) as never,
  );
  renderWithClient(
    <>
      <SandboxChip session={session} />
      <RunsOnSessionPicker session={session} />
    </>,
    { ...client, updateProject },
    { withRouter: true },
  );
  return { sessionPlacement, updateProject };
}

describe("a running session", () => {
  it("shows where it runs, its run's time left and cost so far, in the picker and the chip", async () => {
    renderSession(SESSION, mockSessionPlace());
    const trigger = await screen.findByTestId("runs-on-trigger");
    expect(trigger.textContent).toContain("Scripted sandboxes");
    expect(trigger.textContent).toMatch(/2[01] h left/);
    const chip = await screen.findByTestId("sandbox-chip");
    // Compute in the chip itself, apart from the token chip beside it.
    expect(chip.textContent).toMatch(
      /^Scripted sandboxes · iad1 · 2[01] h left · ≈ \$0\.31 compute so far$/,
    );
    expect(chip.getAttribute("title")).toContain("an estimate from its run time");
    expect(chip.getAttribute("title")).toContain("Model tokens are counted separately");

    await openMenu();
    const current = screen.getByTestId("runs-on-current").textContent ?? "";
    expect(current).toContain("iad1 · 2 vCPU · 4 GB");
    expect(current).toContain("≈ $0.31 compute so far");
    expect(screen.getByText("Where new sessions start")).toBeTruthy();
  });

  it("choosing another place sets where the project's new sessions start; this one stays", async () => {
    const { updateProject } = renderSession(SESSION, mockSessionPlace());
    await openMenu();
    fireEvent.click(place("docker").getByRole("menuitem"));
    const dialog = await screen.findByTestId("runs-on-next-dialog");
    expect(dialog.textContent).toContain("This session stays on Scripted sandboxes");
    const confirm = within(dialog).getByTestId("runs-on-next-confirm") as HTMLButtonElement;
    // The project comes with the snapshot.
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(updateProject).toHaveBeenCalledWith(PROJECT, { execution: { backend: "docker" } }),
    );
    await waitFor(() => expect(screen.queryByTestId("runs-on-next-dialog")).toBeNull());
  });

  it("on this computer has no chip", async () => {
    renderSession(SESSION, mockSessionHere(SESSION.id));
    expect((await screen.findByTestId("runs-on-trigger")).textContent).toContain("This computer");
    expect(screen.queryByTestId("sandbox-chip")).toBeNull();
  });
});

describe("the orchestrator's and PMs' chats", () => {
  it.each(["pm", "orchestrator"] as const)(
    "%s shows This computer, locked, with the reason",
    async (role) => {
      const { sessionPlacement } = renderSession(
        { ...SESSION, role } as Session,
        mockSessionHere(SESSION.id),
      );
      const locked = await screen.findByTestId("runs-on-locked");
      expect(locked.textContent).toContain("This computer");
      expect(locked.getAttribute("aria-disabled")).toBe("true");
      const reason = document.getElementById(locked.getAttribute("aria-describedby") ?? "");
      expect(reason?.textContent).toBe("The orchestrator and PMs run on this computer");
      expect(screen.queryByTestId("runs-on-trigger")).toBeNull();
      expect(sessionPlacement).not.toHaveBeenCalled();
    },
  );

  it("the mock's list for a PM is locked to this computer too", async () => {
    const list: HardenPlacements = mockLockedPlacements(EVERYWHERE);
    expect(list.placements.filter((p) => p.available).map((p) => p.backend)).toEqual(["local"]);
    const api = mockHardenSandboxesApi();
    expect((await api.placements({ projectId: PROJECT, role: "pm" })).locked).toBe(list.locked);
  });
});

describe("on a phone", () => {
  it("the menu is never wider than the screen and the trigger truncates its name", async () => {
    await openDraft(clientWith({ placements: async () => mockPlacements(EVERYWHERE) }));
    const trigger = await screen.findByTestId("runs-on-trigger");
    expect(trigger.className).toContain("max-w-[13rem]");
    expect(trigger.querySelector(".truncate")).toBeTruthy();
    const menu = await openMenu();
    expect(menu.className).toContain("w-[min(21rem,calc(100vw-1.5rem))]");
  });
});
