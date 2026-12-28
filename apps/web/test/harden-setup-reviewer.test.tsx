import type { RoleDefaults } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { hardenSetupSuggestion } from "@/components/harden/setup-reviewer";
import { forAll } from "@/components/settings/agent-defaults";
import { createMockClient } from "@/lib/api/mock";
import { SetupPage } from "@/routes/setup";
import { renderWithClient } from "./utils";

const claude: RoleDefaults = { provider: "claude", model: "opus", effort: "high", speed: null };

describe("first-run setup's suggestion", () => {
  it("covers every job but the reviewer, unchanged", () => {
    const { reviewer, ...others } = forAll(claude);
    expect(reviewer).toEqual(claude);
    expect(hardenSetupSuggestion(forAll(claude))).toEqual(others);
    expect(Object.keys(others).sort()).toEqual(["agent", "docs", "orchestrator", "pm", "scout"]);
  });

  it("saves the reviewer on Automatic when the person only presses Continue", async () => {
    const client = createMockClient();
    const sdk = await client.getClaudeSdkStatus();
    client.getClaudeSdkStatus = async () => ({ ...sdk, state: "ready" });
    const save = vi.spyOn(client, "updateSettings");
    renderWithClient(<SetupPage />, client, { withRouter: true });

    const next = await screen.findByRole("button", { name: /^Continue/ });
    // The first step moves on once it knows Claude Code support is there.
    await waitFor(() => {
      fireEvent.click(next);
      expect(screen.getByText(/for every job except reviews/)).toBeTruthy();
    });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));

    await waitFor(() => expect(save).toHaveBeenCalled());
    const patch = save.mock.calls[0]?.[0];
    expect(patch?.factory?.reviewer?.provider).toBe("auto");
    for (const job of [patch?.providers?.agent, patch?.providers?.pm, patch?.factory?.docs])
      expect(job?.provider).toBe("claude");
  });
});
