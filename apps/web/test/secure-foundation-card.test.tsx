import {
  type Project,
  SECURE_FOUNDATION_WORK_KEY,
  type Session,
  type Snapshot,
} from "@codeden/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readSecureFoundationCard,
  SECURE_FOUNDATION_CARD_STORAGE_KEY,
} from "@/components/harden/secure-foundation/card-state";
import { SecureFoundationStatus } from "@/components/harden/secure-foundation/status";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

/** Collapse, dismiss and restore of the project page's Secure Foundation setup card. */

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

type Setup = {
  id?: string;
  progress?: string;
  status?: Session["status"];
};

async function clientFor(
  opts: { project?: Partial<Project>; setup?: Setup | false } = {},
): Promise<CodeDenClient> {
  const client = createMockClient();
  const snapshot = await client.getSnapshot();
  const project = {
    ...(snapshot.projects[0] as Project),
    autonomyMode: "manual" as const,
    ...opts.project,
  } as Project;
  const setup = opts.setup === false ? null : (opts.setup ?? {});
  const session = setup
    ? ({
        ...(snapshot.sessions[0] as Session),
        id: setup.id ?? "s-setup",
        projectId: project.id,
        workKey: SECURE_FOUNDATION_WORK_KEY,
        status: setup.status ?? "running",
        progress: {
          text: setup.progress ?? "Secure Foundation: running at http://localhost:3000",
          at: "",
        },
        archivedAt: null,
      } as Session)
    : null;
  const world: Snapshot = {
    ...snapshot,
    projects: [project],
    sessions: session ? [session] : [],
  };
  return {
    ...client,
    getSnapshot: async () => world,
    secureFoundation: {
      ...client.secureFoundation,
      quiet: async () => ({ quiet: false }),
    },
  };
}

async function show(client: CodeDenClient, projectId?: string) {
  const snapshot = await client.getSnapshot();
  const id = projectId ?? (snapshot.projects[0] as Project).id;
  return renderWithClient(<SecureFoundationStatus projectId={id} />, client, {
    withRouter: true,
  });
}

describe("the Secure Foundation setup card's fold", () => {
  it("collapses to the header with the title, phase and app URL, then expands again", async () => {
    await show(await clientFor());
    const card = await screen.findByTestId("secure-foundation-status");
    expect(within(card).getByText(/The URL only works while/)).toBeTruthy();
    fireEvent.click(within(card).getByTestId("secure-foundation-collapse"));
    expect(card.getAttribute("data-collapsed")).toBe("true");
    expect(within(card).getByText("Secure Foundation setup")).toBeTruthy();
    expect(within(card).getByText(/Running/)).toBeTruthy();
    expect(within(card).getByText("http://localhost:3000")).toBeTruthy();
    expect(within(card).queryByText(/The URL only works while/)).toBeNull();
    expect(within(card).queryByText("Open the setup session →")).toBeNull();
    expect(
      within(card).getByTestId("secure-foundation-collapse").getAttribute("aria-expanded"),
    ).toBe("false");
    fireEvent.click(within(card).getByTestId("secure-foundation-collapse"));
    expect(card.getAttribute("data-collapsed")).toBeNull();
    expect(within(card).getByText(/The URL only works while/)).toBeTruthy();
    expect(within(card).getByText("Open the setup session →")).toBeTruthy();
  });

  it("dismisses the card, leaves a restore control, and brings the card back expanded", async () => {
    const client = await clientFor();
    const stop = vi.spyOn(client, "stopSession");
    await show(client);
    const card = await screen.findByTestId("secure-foundation-status");
    fireEvent.click(within(card).getByTestId("secure-foundation-collapse"));
    fireEvent.click(screen.getByTestId("secure-foundation-dismiss"));
    expect(screen.queryByTestId("secure-foundation-status")).toBeNull();
    const restore = screen.getByTestId("secure-foundation-restore");
    expect(restore.textContent).toBe("Secure Foundation setup");
    expect(stop).not.toHaveBeenCalled();
    fireEvent.click(restore);
    const again = await screen.findByTestId("secure-foundation-status");
    expect(again.getAttribute("data-collapsed")).toBeNull();
    expect(within(again).getByText(/The URL only works while/)).toBeTruthy();
  });

  it("remembers collapse and dismiss for that project across a remount", async () => {
    const client = await clientFor();
    const snapshot = await client.getSnapshot();
    const projectId = (snapshot.projects[0] as Project).id;
    const first = await show(client);
    fireEvent.click(
      within(await screen.findByTestId("secure-foundation-status")).getByTestId(
        "secure-foundation-collapse",
      ),
    );
    expect(readSecureFoundationCard(projectId).collapsed).toBe(true);
    first.unmount();
    cleanup();
    await show(client);
    const collapsed = await screen.findByTestId("secure-foundation-status");
    expect(collapsed.getAttribute("data-collapsed")).toBe("true");
    fireEvent.click(within(collapsed).getByTestId("secure-foundation-dismiss"));
    expect(readSecureFoundationCard(projectId).dismissed).toBe(true);
    cleanup();
    await show(client);
    expect(await screen.findByTestId("secure-foundation-restore")).toBeTruthy();
    expect(screen.queryByTestId("secure-foundation-status")).toBeNull();
    expect(localStorage.getItem(SECURE_FOUNDATION_CARD_STORAGE_KEY)).toContain(projectId);
  });

  it("keeps another project's card independent", async () => {
    const client = createMockClient();
    const snapshot = await client.getSnapshot();
    const a = {
      ...(snapshot.projects[0] as Project),
      autonomyMode: "manual" as const,
    } as Project;
    const b = {
      ...(snapshot.projects[1] as Project),
      id: "p-other",
      autonomyMode: "manual" as const,
    } as Project;
    const sessionA = {
      ...(snapshot.sessions[0] as Session),
      id: "s-a",
      projectId: a.id,
      workKey: SECURE_FOUNDATION_WORK_KEY,
      status: "running",
      progress: { text: "Secure Foundation: running at http://localhost:3000", at: "" },
      archivedAt: null,
    } as Session;
    const sessionB = { ...sessionA, id: "s-b", projectId: b.id } as Session;
    const world: Snapshot = { ...snapshot, projects: [a, b], sessions: [sessionA, sessionB] };
    const both: CodeDenClient = {
      ...client,
      getSnapshot: async () => world,
      secureFoundation: { ...client.secureFoundation, quiet: async () => ({ quiet: false }) },
    };
    await show(both, a.id);
    fireEvent.click(
      within(await screen.findByTestId("secure-foundation-status")).getByTestId(
        "secure-foundation-dismiss",
      ),
    );
    expect(screen.getByTestId("secure-foundation-restore")).toBeTruthy();
    cleanup();
    await show(both, b.id);
    expect(await screen.findByTestId("secure-foundation-status")).toBeTruthy();
    expect(screen.queryByTestId("secure-foundation-restore")).toBeNull();
  });

  it("shows a dismissed card again when the setup fails", async () => {
    const running = await clientFor();
    await show(running);
    fireEvent.click(
      within(await screen.findByTestId("secure-foundation-status")).getByTestId(
        "secure-foundation-dismiss",
      ),
    );
    expect(screen.getByTestId("secure-foundation-restore")).toBeTruthy();
    cleanup();
    await show(
      await clientFor({
        setup: { progress: "Secure Foundation: failed", status: "failed" },
      }),
    );
    const card = await screen.findByTestId("secure-foundation-status");
    expect(card.getAttribute("data-phase")).toBe("failed");
    expect(card.getAttribute("data-collapsed")).toBeNull();
    expect(within(card).getByText(/what went wrong/)).toBeTruthy();
  });

  it("shows a dismissed card again when a new setup session starts", async () => {
    await show(await clientFor({ setup: { id: "s-setup" } }));
    fireEvent.click(
      within(await screen.findByTestId("secure-foundation-status")).getByTestId(
        "secure-foundation-dismiss",
      ),
    );
    cleanup();
    await show(await clientFor({ setup: { id: "s-setup-2" } }));
    const card = await screen.findByTestId("secure-foundation-status");
    expect(card.getAttribute("data-collapsed")).toBeNull();
    expect(within(card).getByText("Secure Foundation setup")).toBeTruthy();
  });

  it("shows no card and no restore control for a project Secure Foundation did not set up", async () => {
    const client = createMockClient();
    const snapshot = await client.getSnapshot();
    const project = snapshot.projects[0] as Project;
    renderWithClient(<SecureFoundationStatus projectId={project.id} />, client, {
      withRouter: true,
    });
    await waitFor(() => expect(screen.queryByTestId("secure-foundation-status")).toBeNull());
    expect(screen.queryByTestId("secure-foundation-restore")).toBeNull();
  });
});
