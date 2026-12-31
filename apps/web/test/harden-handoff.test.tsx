import { HARDEN_HANDOFF_TEXT, type Session } from "@codeden/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RunsOnSessionPicker } from "@/components/harden/sandboxes/runs-on-picker";
import type { CodeDenClient } from "@/lib/api";
import { ApiRequestError } from "@/lib/api/http";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

/**
 * Cloud sandboxes phase C10 in the UI: "Continue on …" in a running session's picker, its dialog
 * (what happens, what isn't a move, what is lost), the question about uncommitted changes, the
 * wait for a running turn, and the old session read-only with its link. The mock client.
 */
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

const SESSION = {
  id: "s-checkout",
  projectId: "p-storefront",
  role: "agent",
  title: "Fix the flaky checkout test",
  purpose: "Fix the flaky checkout test",
  branch: "codeden/fix-checkout-test",
} as Session;

type Api = CodeDenClient["hardenSandboxes"];

function render(over: Partial<Api> = {}, session: Session = SESSION) {
  const client = createMockClient();
  renderWithClient(
    <RunsOnSessionPicker session={session} />,
    { ...client, hardenSandboxes: { ...client.hardenSandboxes, ...over } },
    { withRouter: true },
  );
}

async function openMenu() {
  fireEvent.keyDown(await screen.findByTestId("runs-on-trigger"), { key: "Enter" });
}

describe("continue on another place", () => {
  it("offers each other place, with the server's reason when it can't be used", async () => {
    render();
    await openMenu();
    const menu = await screen.findByTestId("runs-on-menu");
    expect(menu.textContent).toContain("Continue this session on …");
    const here = within(menu).getByTestId("handoff-target-local");
    expect(here.textContent).toContain("Continue on This computer");
    const docker = within(menu).getByTestId("handoff-target-docker");
    expect(docker.getAttribute("aria-disabled")).toBe("true");
    expect(docker.textContent).toContain("Docker isn't running");
  });

  it("explains first, lists every uncommitted file, and commits only the ticked ones", async () => {
    const mock = createMockClient().hardenSandboxes;
    const startHandoff = vi.fn(mock.startHandoff);
    const handoffChanges = vi.fn(mock.handoffChanges);
    render({ handoffOptions: mock.handoffOptions, handoffChanges, startHandoff });
    await openMenu();
    fireEvent.click(await screen.findByTestId("handoff-target-local"));
    const dialog = await screen.findByTestId("handoff-dialog");
    expect(dialog.textContent).toContain("codeden/fix-checkout-test");
    expect(dialog.textContent).toContain(HARDEN_HANDOFF_TEXT.notAMove);
    expect(dialog.textContent).toContain(HARDEN_HANDOFF_TEXT.lost);
    expect(dialog.textContent).toContain("read-only");
    // Said before anything happens: the sandbox is stopped, and the work comes from an agent there.
    expect((await screen.findByTestId("handoff-stopped")).textContent).toBe(
      HARDEN_HANDOFF_TEXT.sandboxStopped,
    );
    expect(screen.getByTestId("handoff-from-sandbox").textContent).toBe(
      HARDEN_HANDOFF_TEXT.fromSandbox,
    );
    expect(handoffChanges).not.toHaveBeenCalled();
    expect(startHandoff).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("handoff-confirm"));
    const asked = await screen.findByTestId("handoff-uncommitted");
    expect(startHandoff).not.toHaveBeenCalled();
    // It woke to list them: said so, never "nothing has changed".
    expect(screen.getByTestId("handoff-listed-note").textContent).toBe(HARDEN_HANDOFF_TEXT.woke);
    expect(asked.textContent).toContain("3 uncommitted change(s)");
    expect(within(asked).getByTestId("handoff-group-modified").textContent).toContain(
      "src/checkout.test.ts",
    );
    const untracked = within(asked).getByTestId("handoff-group-untracked");
    expect(untracked.textContent).toContain("src/fixtures/cart.json");
    expect(untracked.textContent).toContain("(untracked)");
    // The credential file is left out and named as left out.
    expect(screen.getByTestId("handoff-path-.env")).toHaveProperty("checked", false);
    expect(screen.getByTestId("handoff-path-src/checkout.test.ts")).toHaveProperty("checked", true);
    expect(screen.getByTestId("handoff-left-out").textContent).toContain(".env");
    expect(asked.textContent).toContain(HARDEN_HANDOFF_TEXT.credentialLeftOut);

    fireEvent.click(screen.getByTestId("handoff-commit"));
    await waitFor(() => expect(screen.queryByTestId("handoff-dialog")).toBeNull());
    expect(startHandoff).toHaveBeenLastCalledWith("s-checkout", {
      to: "local",
      uncommitted: "commit",
      fingerprint: "c".repeat(64),
      paths: ["src/checkout.test.ts", "src/fixtures/cart.json"],
      includeCredentials: [],
    });
    const readOnly = await screen.findByTestId("handoff-read-only");
    expect(readOnly.textContent).toContain("Read-only · continues on This computer");
  });

  it("says that an Unrestricted session continues at Full, and only then", async () => {
    render({}, { ...SESSION, autonomy: "unrestricted" });
    await openMenu();
    fireEvent.click(await screen.findByTestId("handoff-target-local"));
    expect((await screen.findByTestId("handoff-full-after")).textContent).toBe(
      HARDEN_HANDOFF_TEXT.fullAfter,
    );
    cleanup();
    render({}, { ...SESSION, autonomy: "full" });
    await openMenu();
    fireEvent.click(await screen.findByTestId("handoff-target-local"));
    await screen.findByTestId("handoff-dialog");
    expect(screen.queryByTestId("handoff-full-after")).toBeNull();
  });

  it("a credential file goes in only with its own tick; a changed tree is listed again", async () => {
    const mock = createMockClient().hardenSandboxes;
    let first = true;
    const startHandoff = vi.fn(async (id: string, req: Parameters<typeof mock.startHandoff>[1]) => {
      if (first) {
        first = false;
        throw new ApiRequestError(409, "changes_changed", HARDEN_HANDOFF_TEXT.changesChanged);
      }
      return mock.startHandoff(id, req);
    });
    const handoffChanges = vi.fn(mock.handoffChanges);
    render({ handoffOptions: mock.handoffOptions, handoffChanges, startHandoff });
    await openMenu();
    fireEvent.click(await screen.findByTestId("handoff-target-local"));
    fireEvent.click(await screen.findByTestId("handoff-confirm"));
    fireEvent.click(await screen.findByTestId("handoff-path-.env"));
    expect(screen.queryByTestId("handoff-left-out")).toBeNull();
    fireEvent.click(screen.getByTestId("handoff-commit"));
    // The files changed under the dialog: it lists again and says why, keeping the ticks.
    await waitFor(() => expect(handoffChanges).toHaveBeenCalledTimes(2));
    expect((await screen.findByTestId("handoff-listed-note")).textContent).toBe(
      HARDEN_HANDOFF_TEXT.changesChanged,
    );
    expect(screen.getByTestId("handoff-path-.env")).toHaveProperty("checked", true);
    fireEvent.click(screen.getByTestId("handoff-commit"));
    await waitFor(() => expect(screen.queryByTestId("handoff-dialog")).toBeNull());
    expect(startHandoff).toHaveBeenLastCalledWith(
      "s-checkout",
      expect.objectContaining({
        paths: ["src/checkout.test.ts", "src/fixtures/cart.json", ".env"],
        includeCredentials: [".env"],
      }),
    );
  });

  it("waits for a running turn, and says why a session can't continue at all", async () => {
    const mock = createMockClient().hardenSandboxes;
    render({
      handoffOptions: async (id) => ({ ...(await mock.handoffOptions(id)), turnRunning: true }),
    });
    await openMenu();
    fireEvent.click(await screen.findByTestId("handoff-target-local"));
    expect((await screen.findByTestId("handoff-waiting")).textContent).toContain("turn is running");
    expect(screen.getByTestId("handoff-confirm")).toHaveProperty("disabled", true);
  });

  it("a project not on GitHub: the reason, and no place to choose", async () => {
    const mock = createMockClient().hardenSandboxes;
    render({
      handoffOptions: async (id) => ({
        ...(await mock.handoffOptions(id)),
        blocked: HARDEN_HANDOFF_TEXT.notGithub,
        targets: [],
      }),
    });
    await openMenu();
    expect((await screen.findByTestId("handoff-blocked")).textContent).toBe(
      HARDEN_HANDOFF_TEXT.notGithub,
    );
    expect(screen.queryByTestId("handoff-target-local")).toBeNull();
  });
});
