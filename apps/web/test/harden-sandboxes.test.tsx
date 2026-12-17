import type {
  CloudBackendStatus,
  HardenLiveSandbox,
  HardenSandboxBackendInfo,
  HardenSandboxBackendState,
  HardenSandboxesSettingsView,
  HardenSandboxesStatus,
  SetHardenSandboxesSettings,
} from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxesPage } from "@/components/harden/sandboxes/page";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import {
  MOCK_SANDBOX_BACKEND,
  MOCK_SANDBOX_CAPABILITIES,
  mockHardenSandboxesApi,
  mockLiveSandbox,
  mockSandboxBackendInfo,
} from "@/lib/api/mock/harden-sandboxes";
import { renderWithClient } from "./utils";

/**
 * Settings › Sandboxes (cloud sandboxes phase C2), rendered over the mock client with fixed
 * answers: each backend state, the live list empty, busy and with an orphan, another device's
 * view, and Delete's archive rule.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
beforeEach(() => vi.clearAllMocks());

type Api = CodeDenClient["hardenSandboxes"];

function viewWith(
  info: Partial<HardenSandboxBackendInfo> = {},
  over: Partial<HardenSandboxesSettingsView> = {},
): HardenSandboxesSettingsView {
  return {
    remote: false,
    keychain: "keyring",
    defaultBackend: "local",
    defaultChoices: [
      { backend: "local", label: "This computer" },
      { backend: "docker", label: "Docker" },
      { backend: MOCK_SANDBOX_BACKEND, label: "Scripted sandboxes" },
    ],
    backends: [mockSandboxBackendInfo(info)],
    projects: [
      { projectId: "p1", name: "storefront", settings: { network: null, installScripts: null } },
    ],
    ...over,
  };
}

const STATUS: Record<HardenSandboxBackendState, Partial<CloudBackendStatus>> = {
  off: {
    code: "turned_off",
    reason: "Scripted sandboxes is turned off",
    fix: "Turn it on in Settings › Sandboxes",
  },
  not_set_up: {
    code: "not_configured",
    reason: "Scripted sandboxes isn't set up: Test token isn't set",
    fix: "Set it in Settings › Sandboxes",
  },
  signed_out: {
    code: "signed_out",
    reason: "The test token was refused",
    fix: "Replace the test token",
  },
  available: { available: true, code: "ok", reason: null, fix: null, version: "1.2" },
  failed: { code: "detect_failed", reason: "The scripted provider can't be reached", fix: null },
};

function statusWith(state: HardenSandboxBackendState): HardenSandboxesStatus {
  return {
    docker: {
      status: {
        backend: "docker",
        available: false,
        code: "daemon_down",
        version: null,
        reason: "Docker isn't running",
        fix: "Start Docker Desktop",
      },
      limits: { cpus: 2, memoryMb: 4096 },
      networkPolicy: "none",
    },
    backends: [
      {
        backend: MOCK_SANDBOX_BACKEND,
        state,
        status: {
          backend: MOCK_SANDBOX_BACKEND,
          available: false,
          version: null,
          code: "ok",
          reason: null,
          fix: null,
          ...STATUS[state],
        },
        testedAt:
          state === "available" || state === "failed" || state === "signed_out"
            ? new Date().toISOString()
            : null,
      },
    ],
  };
}

function clientWith(api: Partial<Api>) {
  const client = createMockClient();
  return { ...client, hardenSandboxes: { ...mockHardenSandboxesApi(), ...api } };
}
const page = (api: Partial<Api>) =>
  renderWithClient(<SandboxesPage />, clientWith(api), { withRouter: true });
const backend = () => within(screen.getByTestId(`sandbox-backend-${MOCK_SANDBOX_BACKEND}`));
const live =
  (sandboxes: HardenLiveSandbox[], remote = false) =>
  async () => ({
    remote,
    sandboxes,
    problems: [],
  });

describe("a backend's state", () => {
  it.each([
    ["off", "Off", "Scripted sandboxes is turned off. Turn it on in Settings › Sandboxes"],
    [
      "not_set_up",
      "Not set up",
      "Scripted sandboxes isn't set up: Test token isn't set. Set it in Settings › Sandboxes",
    ],
    ["signed_out", "Signed out", "The test token was refused. Replace the test token"],
    ["failed", "Test failed", "The scripted provider can't be reached"],
  ] as const)("%s shows %j with the reason and the fix", async (state, label, reason) => {
    page({
      settings: async () =>
        viewWith({ settings: { ...mockSandboxBackendInfo().settings, enabled: state !== "off" } }),
      status: async () => statusWith(state),
    });
    await waitFor(() =>
      expect(backend().getByTestId("sandbox-state").textContent).toContain(label),
    );
    expect(backend().getByTestId("sandbox-reason").textContent).toBe(reason);
    const test = backend().getByTestId("sandbox-test") as HTMLButtonElement;
    expect(test.disabled).toBe(state === "off" || state === "not_set_up");
  });

  it("available shows the version and when it was checked, and Test asks again", async () => {
    const test = vi.fn(async () => statusWith("available").backends[0] as never);
    page({ settings: async () => viewWith(), status: async () => statusWith("available"), test });
    await waitFor(() =>
      expect(backend().getByTestId("sandbox-state").textContent).toBe("Available· 1.2"),
    );
    expect(backend().queryByTestId("sandbox-reason")).toBeNull();
    expect(backend().getByText(/^Checked just now\./)).toBeTruthy();
    fireEvent.click(backend().getByTestId("sandbox-test"));
    await waitFor(() => expect(test).toHaveBeenCalledWith(MOCK_SANDBOX_BACKEND));
  });

  it("Docker shows upstream's detect, its fixed size, and no network control", async () => {
    page({ settings: async () => viewWith(), status: async () => statusWith("available") });
    const docker = within(await screen.findByTestId("sandbox-docker"));
    await waitFor(() =>
      expect(docker.getByTestId("sandbox-state").textContent).toBe("Not available"),
    );
    expect(docker.getByText("Docker isn't running. Start Docker Desktop")).toBeTruthy();
    expect(docker.getByTestId("sandbox-docker-limits").textContent).toBe("2 vCPU · 4 GB");
    expect(docker.getByTestId("sandbox-network-unavailable").textContent).toBe("Not available");
  });

  it("a backend without network control shows Not available instead of the choice", async () => {
    page({
      settings: async () =>
        viewWith({ capabilities: { ...MOCK_SANDBOX_CAPABILITIES, networkPolicy: "none" } }),
      status: async () => statusWith("available"),
    });
    await screen.findByTestId(`sandbox-backend-${MOCK_SANDBOX_BACKEND}`);
    expect(backend().getByTestId("sandbox-network-unavailable").textContent).toBe("Not available");
    expect(backend().queryByTestId("sandbox-network")).toBeNull();
    expect(backend().queryByTestId("sandbox-extra-hosts")).toBeNull();
  });
});

describe("settings", () => {
  it("a credential is typed once, saved, and never shown back", async () => {
    const setCredential = vi.fn(async () =>
      viewWith({
        credentials: [{ ...mockSandboxBackendInfo().credentials[0], set: true } as never],
      }),
    );
    page({
      settings: async () => viewWith(),
      status: async () => statusWith("not_set_up"),
      setCredential,
    });
    await screen.findByTestId(`sandbox-backend-${MOCK_SANDBOX_BACKEND}`);
    expect(backend().getByTestId("sandbox-credential-state").textContent).toBe("Not set: needed.");
    fireEvent.click(backend().getByTestId("sandbox-credential-set"));
    fireEvent.change(await screen.findByTestId("sandbox-credential-value"), {
      target: { value: "  tok-typed-1  " },
    });
    fireEvent.click(screen.getByTestId("sandbox-credential-save"));
    await waitFor(() =>
      expect(setCredential).toHaveBeenCalledWith("harden.fake-sandbox.token", "tok-typed-1"),
    );
    await waitFor(() =>
      expect(backend().getByTestId("sandbox-credential-state").textContent).toBe(
        "Set, in the keychain.",
      ),
    );
    expect(document.body.textContent).not.toContain("tok-typed-1");
    expect(screen.queryByTestId("sandbox-credential-value")).toBeNull();
  });

  it("an extra host that isn't a plain hostname is named and not saved", async () => {
    const saveSettings = vi.fn(async (_settings: SetHardenSandboxesSettings) => viewWith());
    page({
      settings: async () => viewWith(),
      status: async () => statusWith("available"),
      saveSettings,
    });
    const hosts = await screen.findByTestId("sandbox-extra-hosts");
    fireEvent.change(hosts, { target: { value: "registry.example.com\nhttps://bad.example.com" } });
    fireEvent.blur(hosts);
    expect((await screen.findByTestId("sandbox-extra-hosts-problem")).textContent).toContain(
      '"https://bad.example.com" isn\'t a plain hostname',
    );
    expect(saveSettings).not.toHaveBeenCalled();

    fireEvent.change(hosts, { target: { value: "registry.example.com\nMirror.example.com" } });
    fireEvent.blur(hosts);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    const sent = saveSettings.mock.calls[0]?.[0] as SetHardenSandboxesSettings;
    expect(sent.backends[MOCK_SANDBOX_BACKEND]?.extraHosts).toEqual([
      "registry.example.com",
      "mirror.example.com",
    ]);
  });

  it("quick changes save one at a time, and an earlier answer never brings back older values", async () => {
    const answers: ((view: HardenSandboxesSettingsView) => void)[] = [];
    const saveSettings = vi.fn(
      (_settings: SetHardenSandboxesSettings) =>
        new Promise<HardenSandboxesSettingsView>((resolve) => answers.push(resolve)),
    );
    page({
      settings: async () => viewWith(),
      status: async () => statusWith("available"),
      saveSettings,
    });
    const select = (await screen.findByTestId("sandbox-default")) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "docker" } });
    fireEvent.change(select, { target: { value: MOCK_SANDBOX_BACKEND } });
    // The second change waits for the first save.
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    expect(saveSettings.mock.calls[0]?.[0].defaultBackend).toBe("docker");
    expect(select.value).toBe(MOCK_SANDBOX_BACKEND);

    // The first save's answer arrives after the second change: the page keeps the newer value.
    answers[0]?.(viewWith({}, { defaultBackend: "docker" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2));
    expect(select.value).toBe(MOCK_SANDBOX_BACKEND);
    expect(saveSettings.mock.calls[1]?.[0].defaultBackend).toBe(MOCK_SANDBOX_BACKEND);

    answers[1]?.(viewWith({}, { defaultBackend: MOCK_SANDBOX_BACKEND }));
    await waitFor(() => expect(select.value).toBe(MOCK_SANDBOX_BACKEND));
  });
});

describe("on another device", () => {
  it("credentials, turning a backend on and opening its network are this computer's", async () => {
    page({
      settings: async () =>
        viewWith(
          { settings: { ...mockSandboxBackendInfo().settings, enabled: false } },
          { remote: true },
        ),
      status: async () => statusWith("off"),
      sandboxes: live([mockLiveSandbox()], true),
    });
    await screen.findByTestId(`sandbox-backend-${MOCK_SANDBOX_BACKEND}`);
    expect(screen.getByText(/changed on the computer running the app/)).toBeTruthy();
    expect((backend().getByTestId("sandbox-credential-set") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(backend().getByTestId("sandbox-enabled").hasAttribute("disabled")).toBe(true);
    const open = within(backend().getByTestId("sandbox-network")).getByText("Open internet");
    expect(open.closest("button")?.hasAttribute("disabled")).toBe(true);
    // Stopping and deleting stay open to it.
    const row = within(await screen.findByTestId("sandbox-row"));
    expect((row.getByTestId("sandbox-stop") as HTMLButtonElement).disabled).toBe(false);
    expect((row.getByTestId("sandbox-delete") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the live sandboxes", () => {
  const base = { settings: async () => viewWith(), status: async () => statusWith("available") };

  it("empty: says how a sandbox comes to be", async () => {
    page({ ...base, sandboxes: live([]) });
    expect((await screen.findByTestId("sandbox-live-empty")).textContent).toMatch(
      /gets one of its own/,
    );
  });

  it("busy: each sandbox with its session, state, age, run left and cost; Stop asks before ending a turn", async () => {
    const stop = vi.fn(async () => ({ remote: false, sandboxes: [], problems: [] }));
    page({
      ...base,
      stop,
      sandboxes: live([
        mockLiveSandbox({ busy: true }),
        mockLiveSandbox({
          name: "ch-2",
          sessionId: "s-2",
          sessionTitle: "Add CSV export",
          state: "stopped",
          runExpiresAt: null,
          costUsd: 0.12,
        }),
        mockLiveSandbox({
          backend: "docker",
          backendLabel: "Docker",
          name: "codeden-abc",
          sessionId: "s-3",
          sessionTitle: "Refactor parser",
          createdAt: null,
          runExpiresAt: null,
          costUsd: null,
          costSource: null,
        }),
      ]),
    });
    const rows = await screen.findAllByTestId("sandbox-row");
    expect(rows).toHaveLength(3);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByTestId("sandbox-row-session").textContent).toBe("Fix login redirect");
    expect(first.getByTestId("sandbox-row-busy")).toBeTruthy();
    expect(first.getByTestId("sandbox-row-state").textContent).toBe("Running");
    expect(first.getByText("2 h")).toBeTruthy();
    expect(first.getByText(/^2[01] h \d+ min$|^21 h$/)).toBeTruthy();
    expect(first.getByText("≈ $0.31")).toBeTruthy();
    expect(first.getByTestId("sandbox-open").getAttribute("href")).toBe("/sessions/s-login");
    fireEvent.click(first.getByTestId("sandbox-stop"));
    expect(stop).not.toHaveBeenCalled();
    fireEvent.click(first.getByTestId("sandbox-stop-confirm"));
    await waitFor(() =>
      expect(stop).toHaveBeenCalledWith(MOCK_SANDBOX_BACKEND, "ch-a1b2c3d4-9f0e1d"),
    );

    const second = within(rows[1] as HTMLElement);
    expect((second.getByTestId("sandbox-stop") as HTMLButtonElement).disabled).toBe(true);
    const docker = within(rows[2] as HTMLElement);
    expect(docker.getByText(/^Docker · storefront · codeden-abc$/)).toBeTruthy();
    expect(docker.getAllByText("—")).toHaveLength(3);
  });

  it("orphaned: marked, with nothing to open, and still deletable", async () => {
    page({
      ...base,
      sandboxes: live([
        mockLiveSandbox({
          name: "ch-stray",
          orphan: true,
          sessionId: null,
          sessionTitle: null,
          projectName: null,
        }),
      ]),
    });
    const row = within(await screen.findByTestId("sandbox-row"));
    expect(row.getByTestId("sandbox-row-orphan").textContent).toBe("Orphan");
    expect(row.getByTestId("sandbox-row-session").textContent).toBe("No session");
    expect((row.getByTestId("sandbox-open") as HTMLButtonElement).disabled).toBe(true);
    expect((row.getByTestId("sandbox-delete") as HTMLButtonElement).disabled).toBe(false);
  });

  it("Delete of a sandbox with unpushed work offers Delete anyway with upstream's message", async () => {
    const message =
      "The container's clone has uncommitted changes in 2 files, so the container and its volume were kept";
    const remove = vi.fn(async (_backend: string, _name: string, force: boolean) =>
      force
        ? {
            status: "removed" as const,
            message: "Deleted with the container: uncommitted changes in 2 files",
          }
        : {
            status: "kept_changes" as const,
            message,
            unpushed: { current: "codeden/csv", uncommitted: 2, branches: [], stashes: 0 },
          },
    );
    page({ ...base, remove, sandboxes: live([mockLiveSandbox()]) });
    fireEvent.click(within(await screen.findByTestId("sandbox-row")).getByTestId("sandbox-delete"));
    fireEvent.click(await screen.findByTestId("sandbox-delete-confirm"));
    await waitFor(() =>
      expect(screen.getByTestId("sandbox-delete-message").textContent).toBe(message),
    );
    expect(remove).toHaveBeenLastCalledWith(MOCK_SANDBOX_BACKEND, "ch-a1b2c3d4-9f0e1d", false);
    expect(screen.getByTestId("sandbox-delete-warning").textContent).toBe(
      "Delete anyway deletes this work for good.",
    );
    fireEvent.click(screen.getByTestId("sandbox-delete-anyway"));
    await waitFor(() =>
      expect(remove).toHaveBeenLastCalledWith(MOCK_SANDBOX_BACKEND, "ch-a1b2c3d4-9f0e1d", true),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Sandbox deleted", {
        description: "Deleted with the container: uncommitted changes in 2 files",
      }),
    );
    expect(screen.queryByTestId("sandbox-delete-dialog")).toBeNull();
  });
});
