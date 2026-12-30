import type { OwnerGrant } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OwnerGrantsSettingsSection } from "@/components/harden/owner-grants";
import { mockOwnerGrantsApi } from "@/lib/api/harden-owner-grants-api";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const grant = (over: Partial<OwnerGrant>): OwnerGrant => ({
  id: "g1",
  holder: { role: "orchestrator" },
  projectIds: null,
  quote: "Fix the export and release it.",
  askedFor: null,
  purpose: "Fix the export, then release",
  covers: ["merge", "release"],
  parentId: null,
  thisComputer: true,
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
  endedAt: null,
  endedBy: null,
  ...over,
});

const show = (grants: OwnerGrant[]) =>
  renderWithClient(<OwnerGrantsSettingsSection />, {
    ...createMockClient(),
    ownerGrants: mockOwnerGrantsApi(grants),
  });

describe("Settings › General › Owner grants", () => {
  it("shows what each grant covers, on whose words, and ends it with the ones passed on", async () => {
    show([
      grant({}),
      grant({
        id: "g2",
        parentId: "g1",
        purpose: "Fix the export",
        covers: ["merge"],
        holder: { role: "pm", projectId: "p-gone" },
        projectIds: ["p-gone"],
      }),
      grant({ id: "g3", purpose: "Tidy the settings", covers: ["settings"] }),
    ]);
    expect(await screen.findByText("Fix the export, then release")).toBeTruthy();
    expect(screen.getByText("merging pull requests, releasing and publishing")).toBeTruthy();
    expect(screen.getAllByText("Fix the export and release it.")).toHaveLength(3);
    expect(
      screen.getByText("Project manager of a removed project, passed on by the orchestrator"),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "End grant: Fix the export, then release" }),
    );
    await waitFor(() => expect(screen.queryByText("Fix the export")).toBeNull());
    expect(screen.queryByText("Fix the export, then release")).toBeNull();
    expect(screen.getByText("Tidy the settings")).toBeTruthy();
  });

  it("says when there are none, and has nothing to make one with", async () => {
    show([]);
    expect(await screen.findByText("No live grants.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
