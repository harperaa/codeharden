import type { VerificationModeView } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VerificationModeSwitch } from "@/components/harden/verification/mode-switch";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { snapshotKey } from "@/lib/queries";
import { renderWithClient } from "./utils";

/** The PM strip's Verification mode switch: the server's answer, a person's switch, blocked off a factory. */
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const view = (over: Partial<VerificationModeView> = {}): VerificationModeView => ({
  projectId: "p1",
  mode: false,
  chosen: true,
  active: false,
  blocked: null,
  record: null,
  reviewByClass: {},
  localTests: { test: null, testRelated: null, confirmedAt: null },
  ...over,
});

function clientWith(first: VerificationModeView) {
  const client = createMockClient();
  // Remembers what was set, as the server does: a refetch after a switch reads the new state.
  let current = first;
  const set = vi.fn(async (_id: string, mode: boolean) => {
    current = view({ ...current, mode, active: mode && current.blocked === null });
    return current;
  });
  const dashboard = {
    ...client.dashboard,
    verificationMode: async () => current,
    setVerificationMode: set,
  };
  return { client: { ...client, dashboard } as CodeDenClient, set };
}

describe("Verification mode switch", () => {
  it("is off by default and switches on through the settings call", async () => {
    const { client, set } = clientWith(view());
    renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const sw = await screen.findByTestId("verification-mode-switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", true));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
  });

  const why = "Verification mode works only while the project is a software or dark factory.";

  it("is disabled with a short note and the full reason while the project isn't a factory", async () => {
    const { client, set } = clientWith(view({ blocked: why }));
    renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const sw = await screen.findByTestId("verification-mode-switch");
    expect(sw).toHaveProperty("disabled", true);
    const note = screen.getByTestId("verification-mode-note");
    expect(note.textContent).toBe("Only in software or dark factory mode");
    expect(note.className).not.toMatch(/\btruncate\b/);
    expect(screen.getByTestId("verification-mode").getAttribute("title")).toBe(why);
    fireEvent.click(sw);
    expect(set).not.toHaveBeenCalled();
  });

  it("shows a stored 'on' outside a factory as off, and still lets a click turn it off", async () => {
    const { client, set } = clientWith(view({ mode: true, blocked: why }));
    renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const sw = await screen.findByTestId("verification-mode-switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw).toHaveProperty("disabled", false);
    expect(screen.getByTestId("verification-mode").getAttribute("title")).toMatch(
      /still switched on/,
    );
    fireEvent.click(sw);
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", false));
    expect(set).not.toHaveBeenCalledWith("p1", true);
  });

  it("marks the project's answer stale for every autonomy after a switch", async () => {
    const { client, set } = clientWith(view());
    const { queryClient } = renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const other = ["harden-verification-mode", "p1", "dark_factory"];
    queryClient.setQueryData(other, view());
    fireEvent.click(await screen.findByTestId("verification-mode-switch"));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", true));
    await waitFor(() => expect(queryClient.getQueryState(other)?.isInvalidated).toBe(true));
  });

  it("asks the server again when the project's autonomy changes in the live snapshot", async () => {
    const { client } = clientWith(view({ blocked: why }));
    const ask = vi.fn(async () => view({ blocked: why }));
    client.dashboard.verificationMode = ask;
    const { queryClient } = renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    await screen.findByTestId("verification-mode-switch");
    const snapshot = await client.getSnapshot();
    const project = snapshot.projects[0];
    if (!project) throw new Error("the mock snapshot has no project");
    const asked = ask.mock.calls.length;
    queryClient.setQueryData(snapshotKey, {
      ...snapshot,
      projects: [{ ...project, id: "p1", autonomyMode: "software_factory" }],
    });
    await waitFor(() => expect(ask.mock.calls.length).toBeGreaterThan(asked));
  });

  it("says that a factory whose work is kept on this computer isn't on GitHub", async () => {
    const { client } = clientWith(view({ mode: true, chosen: false, blocked: "Not on GitHub." }));
    const { queryClient } = renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const snapshot = await client.getSnapshot();
    const local = {
      ...snapshot.projects[0],
      id: "p1",
      kind: "local",
      autonomyMode: "dark_factory",
    };
    queryClient.setQueryData(snapshotKey, { ...snapshot, projects: [local] });
    await waitFor(() =>
      expect(screen.getByTestId("verification-mode-note").textContent).toBe(
        "Only in projects on GitHub",
      ),
    );
    expect(screen.getByTestId("verification-mode-switch").getAttribute("aria-checked")).toBe(
      "false",
    );
  });
});
