import type { AutonomyLevel } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UNRESTRICTED_HERE } from "@/components/harden/unrestricted-here";
import { ProjectSettings } from "@/components/project/project-settings";
import { AutonomySettings } from "@/components/settings/sections-core";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

/**
 * Unrestricted is chosen on the computer running CodeHarden: on another device the pickers show it
 * switched off with that line. At the computer nothing changes.
 */
async function clientOn(device: "here" | "elsewhere", level: AutonomyLevel = "auto") {
  const client = createMockClient();
  const status = await client.network.status();
  client.network.status = async () => ({ ...status, remote: device === "elsewhere" });
  if (level !== "auto") await client.updateSettings({ autonomy: { default: level } });
  return client;
}

describe("choosing Unrestricted", () => {
  it("is switched off in Settings on another device, with the reason", async () => {
    const client = await clientOn("elsewhere");
    const save = vi.spyOn(client, "updateSettings");
    renderWithClient(<AutonomySettings />, client);
    const option = (await screen.findByText(UNRESTRICTED_HERE)).closest("button");
    expect(option?.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Full/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ autonomy: { default: "full" } }));
  });

  it("asks for the confirmation at the computer, as before", async () => {
    renderWithClient(<AutonomySettings />, await clientOn("here"));
    fireEvent.click(await screen.findByRole("button", { name: /^Unrestricted/ }));
    expect(await screen.findByTestId("unrestricted-confirm")).toBeTruthy();
    expect(screen.queryByText(UNRESTRICTED_HERE)).toBeNull();
  });

  it("is switched off in a project's settings on another device, with the reason", async () => {
    const client = await clientOn("elsewhere");
    const project = (await client.getSnapshot()).projects[0];
    if (!project) throw new Error("The mock has projects");
    renderWithClient(<ProjectSettings project={{ ...project, autonomy: "auto" }} />, client, {
      withRouter: true,
    });
    await screen.findByText(new RegExp(`Unrestricted: ${UNRESTRICTED_HERE}`));
    const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
    expect(button("Unrestricted").disabled).toBe(true);
    expect(button("Supervised").disabled).toBe(false);
  });
});
