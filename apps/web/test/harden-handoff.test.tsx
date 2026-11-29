import { HARDEN_HANDOFF_TEXT, type Session } from "@codeden/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RunsOnSessionPicker } from "@/components/harden/sandboxes/runs-on-picker";
import type { CodeDenClient } from "@/lib/api";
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

function render(over: Partial<Api> = {}) {
  const client = createMockClient();
  renderWithClient(
    <RunsOnSessionPicker session={SESSION} />,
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

  it("explains first, asks about uncommitted changes, and leaves the session read-only", async () => {
    const mock = createMockClient().hardenSandboxes;
    const startHandoff = vi.fn(mock.startHandoff);
    render({ handoffOptions: mock.handoffOptions, startHandoff });
    await openMenu();
    fireEvent.click(await screen.findByTestId("handoff-target-local"));
    const dialog = await screen.findByTestId("handoff-dialog");
    expect(dialog.textContent).toContain("codeden/fix-checkout-test");
    expect(dialog.textContent).toContain(HARDEN_HANDOFF_TEXT.notAMove);
    expect(dialog.textContent).toContain(HARDEN_HANDOFF_TEXT.lost);
    expect(dialog.textContent).toContain("read-only");
    expect(startHandoff).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("handoff-confirm"));
    const asked = await screen.findByTestId("handoff-uncommitted");
    expect(asked.textContent).toContain("2 uncommitted change(s)");
    expect(asked.textContent).toContain("Nothing has changed yet");
    expect(startHandoff).toHaveBeenLastCalledWith("s-checkout", {
      to: "local",
      uncommitted: "refuse",
    });
    fireEvent.click(screen.getByTestId("handoff-commit"));
    await waitFor(() => expect(screen.queryByTestId("handoff-dialog")).toBeNull());
    expect(startHandoff).toHaveBeenLastCalledWith("s-checkout", {
      to: "local",
      uncommitted: "commit",
    });
    const readOnly = await screen.findByTestId("handoff-read-only");
    expect(readOnly.textContent).toContain("Read-only · continues on This computer");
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
