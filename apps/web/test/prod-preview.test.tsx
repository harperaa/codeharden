import type {
  ProdPreviewPlan,
  ProdPreviewState,
  StartProdPreviewRequest,
} from "@codeden/contracts";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProdPreviewConfirmDialog } from "@/components/harden/prod-preview/confirm-dialog";
import { PROD_PREVIEW_ABOUT, ProdPreviewControl } from "@/components/harden/prod-preview/control";
import { ProdPreviewInstanceSettings } from "@/components/harden/prod-preview/instance-settings";
import { ProdPreviewCredentialsSetting } from "@/components/harden/prod-preview/settings-row";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const text = (id: string) => screen.getByTestId(id).textContent ?? "";
const disabled = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;

type StepName = "home" | "install" | "build" | "start";
const step = (name: StepName, status: ProdPreviewState["steps"][number]["status"], over = {}) => ({
  name,
  command: name,
  status,
  startedAt: status === "waiting" ? null : "2026-12-01T10:00:00.000Z",
  endedAt: status === "running" || status === "waiting" ? null : "2026-12-01T10:00:05.000Z",
  exitCode: null,
  ...over,
});

const base: ProdPreviewState = {
  sessionId: "s1",
  projectId: "p1",
  status: "off",
  steps: [],
  homeMode: null,
  credentials: false,
  port: null,
  url: null,
  version: null,
  branch: null,
  head: null,
  startedAt: null,
  message: null,
  logTail: [],
  keptHome: null,
  offered: true,
  unavailable: null,
  remote: false,
};

/** The control's parts, placed as the Dev preview strip places them: the row, then below it. */
function Control() {
  return (
    <ProdPreviewControl sessionId="s1">
      {(parts) =>
        parts && (
          <>
            <div>{parts.inline}</div>
            {parts.below}
          </>
        )
      }
    </ProdPreviewControl>
  );
}

function withState(state: Partial<ProdPreviewState>) {
  const client = createMockClient();
  client.prodPreview.state = async () => ({ ...base, ...state });
  return client;
}

describe("the Prod preview strip", () => {
  it("shows nothing for a project that isn't this app's repository", async () => {
    const client = withState({ offered: false });
    const spy = vi.spyOn(client.prodPreview, "state");
    renderWithClient(<Control />, client);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByTestId("prod-preview-control")).toBeNull();
  });

  it("is off and disabled with the reason when it can't start here", async () => {
    renderWithClient(
      <Control />,
      withState({ unavailable: "Prod previews are started on the computer running the app." }),
    );
    await screen.findByTestId("prod-preview-blocked");
    expect(text("prod-preview-blocked")).toMatch(/computer running/);
    expect(disabled("prod-preview-switch")).toBe(true);
    // The disabled switch's label takes the keyboard focus and gives the reason alone.
    const trigger = screen.getByTestId("prod-preview-switch").parentElement as HTMLElement;
    act(() => trigger.focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Prod previews are started on the computer running the app.",
    );
  });

  it("says what it is on the help icon after its label", async () => {
    renderWithClient(<Control />, withState({}));
    const help = await screen.findByRole("button", { name: "What is Prod preview?" });
    act(() => help.focus());
    expect((await screen.findByRole("tooltip")).textContent).toBe(PROD_PREVIEW_ABOUT);
    expect(PROD_PREVIEW_ABOUT).toMatch(/^Builds this session's branch of \S+ as the real package/);
    // Its own home and port are what it has; the code it runs isn't held back from your files.
    expect(PROD_PREVIEW_ABOUT).toMatch(/its own home folder and port/);
    expect(PROD_PREVIEW_ABOUT).not.toMatch(/without touching|your data/);
  });

  it("shows the step under way while it builds", async () => {
    renderWithClient(
      <Control />,
      withState({
        status: "building",
        homeMode: "empty",
        steps: [
          step("home", "done"),
          step("install", "done"),
          step("build", "running"),
          step("start", "waiting"),
        ],
      }),
    );
    const status = await screen.findByTestId("prod-preview-status");
    expect(status.getAttribute("data-status")).toBe("building");
    expect(text("prod-preview-step")).toMatch(/Build/);
    expect(screen.queryByTestId("prod-preview-open")).toBeNull();
  });

  it("offers Open, the version, the port and the home when it runs", async () => {
    renderWithClient(
      <Control />,
      withState({
        status: "running",
        homeMode: "copy",
        credentials: true,
        port: 43300,
        url: "http://127.0.0.1:43300",
        version: "2026.1201.1000 (from source)",
        head: HEAD,
      }),
    );
    await screen.findByTestId("prod-preview-open");
    expect(disabled("prod-preview-open")).toBe(false);
    expect(text("prod-preview-facts")).toBe(
      `2026.1201.1000 (from source) · commit ${HEAD.slice(0, 12)} · port 43300 · copy with your credentials`,
    );
  });

  it("can't be opened from another device", async () => {
    renderWithClient(
      <Control />,
      withState({ status: "running", port: 43300, url: "http://127.0.0.1:43300", remote: true }),
    );
    await screen.findByTestId("prod-preview-open");
    expect(disabled("prod-preview-open")).toBe(true);
  });

  it("shows the failing step's message and output", async () => {
    renderWithClient(
      <Control />,
      withState({
        status: "failed",
        message: "Build failed with exit code 2.",
        logTail: ["error TS2322: nope"],
        steps: [
          step("home", "done"),
          step("install", "done"),
          step("build", "failed", { exitCode: 2 }),
          step("start", "skipped"),
        ],
      }),
    );
    await screen.findByTestId("prod-preview-message");
    expect(text("prod-preview-message")).toBe("Build failed with exit code 2.");
    expect(text("prod-preview-tail")).toMatch(/error TS2322/);
  });
});

const option = (available: boolean, reason: string | null = null, notes: string[] = []) => ({
  available,
  reason,
  notes,
});
const plan = (over: Partial<ProdPreviewPlan> = {}): ProdPreviewPlan => ({
  sessionId: "s1",
  refusal: null,
  commands: [
    { name: "install", command: "pnpm install --frozen-lockfile" },
    { name: "build", command: "pnpm build" },
    { name: "start", command: "node apps/cli/dist/cli.js --home <home> --port <port> --no-open" },
  ],
  cwd: "/w",
  branch: "codeden/feature",
  head: HEAD,
  defaultBranch: "harden",
  baseCommit: BASE,
  baseFrom: "remote",
  baseRepository: "acme/app",
  originMismatch: false,
  repositoryChanged: false,
  projectId: "p1",
  firstRepository: "acme/app",
  changedFiles: 3,
  protectedChanged: [],
  port: 43300,
  home: "/h",
  migrations: "same",
  empty: option(true),
  copy: option(true, null, ["Automations come paused"]),
  kept: option(false, "No home was kept from a previous run."),
  credentials: option(true),
  ...over,
});

/** The dialog; `copyAvailable` (a test seam) on, as these tests check the copy's own UI. */
function dialog(p: ProdPreviewPlan, copyAvailable = true, onConfirmRepository = vi.fn()) {
  const onStart = vi.fn<(req: StartProdPreviewRequest) => void>();
  renderWithClient(
    <ProdPreviewConfirmDialog
      plan={p}
      starting={false}
      onStart={onStart}
      onCancel={() => {}}
      onConfirmRepository={onConfirmRepository}
      copyAvailable={copyAvailable}
    />,
  );
  return onStart;
}

describe("the confirmation, as the app ships (no copy of your setup)", () => {
  it("offers no copy and no credentials, and says why in one line", () => {
    renderWithClient(
      <ProdPreviewConfirmDialog
        plan={plan({ copy: option(false, "isn't available in this version") })}
        starting={false}
        onStart={vi.fn()}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByTestId("prod-preview-home-copy")).toBeNull();
    expect(screen.queryByTestId("prod-preview-credentials")).toBeNull();
    expect(text("prod-preview-copy-unavailable")).toMatch(/isn't available yet/);
    expect(screen.getByTestId("prod-preview-home-empty")).toBeTruthy();
  });

  it("doesn't show the credentials setting", () => {
    renderWithClient(<ProdPreviewCredentialsSetting remote={false} />);
    expect(screen.queryByTestId("prod-preview-credentials-setting")).toBeNull();
  });
});

describe("the confirmation", () => {
  it("starts with an empty home and no credentials by default", () => {
    const onStart = dialog(plan());
    expect(text("prod-preview-branch")).toBe(`codeden/feature @ ${HEAD.slice(0, 12)}`);
    expect(text("prod-preview-changed")).toBe(`3 from harden at ${BASE.slice(0, 12)}`);
    expect(text("prod-preview-repository")).toBe("acme/app");
    expect(screen.queryByTestId("prod-preview-origin-mismatch")).toBeNull();
    expect(text("prod-preview-confirm")).toContain("Uncommitted work in the worktree isn't built");
    expect(screen.queryByTestId("prod-preview-credentials")).toBeNull();
    fireEvent.click(screen.getByTestId("prod-preview-confirm-start"));
    expect(onStart).toHaveBeenCalledWith({
      confirm: true,
      homeMode: "empty",
      credentials: false,
      acknowledgeProtected: false,
      head: HEAD,
      baseCommit: BASE,
    });
  });

  it("disables a home that can't be used, with the reason", () => {
    dialog(plan({ copy: option(false, "The branch is older than your database.") }));
    expect(disabled("prod-preview-home-copy")).toBe(true);
    expect(text("prod-preview-homes")).toContain("The branch is older than your database.");
    expect(disabled("prod-preview-home-kept")).toBe(true);
  });

  it("offers credentials only inside a copy, and refuses them with the reason", () => {
    dialog(plan({ credentials: option(false, "This session was started by the factory.") }));
    fireEvent.click(screen.getByTestId("prod-preview-home-copy"));
    expect(disabled("prod-preview-credentials")).toBe(true);
    expect(text("prod-preview-confirm")).toContain("This session was started by the factory.");
    expect(text("prod-preview-notes")).toContain("Automations come paused");
  });

  it("needs the named acknowledgement for protected files before it starts with credentials", () => {
    const onStart = dialog(plan({ protectedChanged: ["scripts/harden/release.sh"] }));
    fireEvent.click(screen.getByTestId("prod-preview-home-copy"));
    fireEvent.click(screen.getByTestId("prod-preview-credentials"));
    expect(text("prod-preview-credentials-warning")).toMatch(/real and under your account/);
    expect(disabled("prod-preview-confirm-start")).toBe(true);
    expect(text("prod-preview-confirm")).toContain("scripts/harden/release.sh");
    fireEvent.click(screen.getByTestId("prod-preview-acknowledge"));
    fireEvent.click(screen.getByTestId("prod-preview-confirm-start"));
    expect(onStart).toHaveBeenCalledWith({
      confirm: true,
      homeMode: "copy",
      credentials: true,
      acknowledgeProtected: true,
      head: HEAD,
      baseCommit: BASE,
    });
  });

  it("says when the worktree's origin isn't the recorded repository", () => {
    dialog(
      plan({
        originMismatch: true,
        changedFiles: null,
        protectedChanged: null,
        baseCommit: null,
        baseFrom: null,
        credentials: option(false, "This worktree's origin isn't the project's repository"),
      }),
    );
    expect(text("prod-preview-origin-mismatch")).toMatch(/can't be offered/);
    expect(text("prod-preview-changed")).toBe("Unknown");
  });

  it("says when the project's repository isn't its first, and lets a person confirm it", () => {
    const onConfirm = vi.fn();
    dialog(
      plan({
        repositoryChanged: true,
        firstRepository: "acme/first",
        changedFiles: null,
        protectedChanged: null,
      }),
      true,
      onConfirm,
    );
    expect(text("prod-preview-repository-changed")).toMatch(/first recorded with acme\/first/);
    expect(screen.queryByTestId("prod-preview-origin-mismatch")).toBeNull();
    fireEvent.click(screen.getByTestId("prod-preview-confirm-repository"));
    expect(onConfirm).toHaveBeenCalledWith("p1");
  });

  it("can't start when the server refuses", () => {
    dialog(plan({ refusal: "2 prod previews are running already, the most at once." }));
    expect(text("prod-preview-refusal")).toMatch(/most at once/);
    expect(disabled("prod-preview-confirm-start")).toBe(true);
  });
});

describe("inside a prod preview", () => {
  it("shows nothing in an ordinary app", async () => {
    const client = createMockClient();
    const spy = vi.spyOn(client.prodPreview, "instance");
    renderWithClient(<ProdPreviewInstanceSettings />, client);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByTestId("prod-preview-instance")).toBeNull();
  });

  it("lists each project off, and turns one project's automatic work on", async () => {
    const client = createMockClient();
    const projects = [
      { projectId: "p1", name: "One", automatic: false },
      { projectId: "p2", name: "Two", automatic: false },
    ];
    client.prodPreview.instance = async () => ({ preview: true, projects, remote: false });
    const set = vi.fn(async (projectId: string, automatic: boolean) => ({
      preview: true,
      projects: projects.map((p) => (p.projectId === projectId ? { ...p, automatic } : p)),
      remote: false,
    }));
    client.prodPreview.setProjectAutomatic = set;
    renderWithClient(<ProdPreviewInstanceSettings />, client);
    const one = await screen.findByTestId("prod-preview-automatic-p1");
    expect(one.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("prod-preview-automatic-p2").getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(one);
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", true));
    await waitFor(() =>
      expect(screen.getByTestId("prod-preview-automatic-p1").getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
    expect(screen.getByTestId("prod-preview-automatic-p2").getAttribute("aria-checked")).toBe(
      "false",
    );
  });
});
