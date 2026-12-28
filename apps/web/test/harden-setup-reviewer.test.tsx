import type { RoleDefaults } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { hardenSetupSuggestion } from "@/components/harden/setup-reviewer";
import {
  type AgentJob,
  AgentRows,
  forAll,
  type JobChoices,
} from "@/components/settings/agent-defaults";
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
    // The suggestion is taken already, so the page doesn't offer it again.
    expect(screen.queryByRole("button", { name: /our suggestion/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));

    await waitFor(() => expect(save).toHaveBeenCalled());
    const patch = save.mock.calls[0]?.[0];
    expect(patch?.factory?.reviewer?.provider).toBe("auto");
    for (const job of [patch?.providers?.agent, patch?.providers?.pm, patch?.factory?.docs])
      expect(job?.provider).toBe("claude");
  });
});

/** The rows as the setup page and Settings show them, with what was chosen kept. */
function Rows({ start, jobs }: { start: JobChoices; jobs?: AgentJob[] }) {
  const [choices, setChoices] = useState(start);
  return (
    <>
      <AgentRows
        jobs={jobs}
        choices={choices}
        suggested={{ choice: claude, name: "Claude Code" }}
        onChange={(next) => setChoices({ ...choices, ...next })}
      />
      <output>{JSON.stringify(choices)}</output>
    </>
  );
}

describe('the "Use …, our suggestion" link', () => {
  const auto: RoleDefaults = { provider: "auto", model: null, effort: null, speed: null };
  const codex: RoleDefaults = { ...auto, provider: "codex" };
  const link = () => screen.queryByRole("button", { name: /our suggestion/ });

  const chosen = (): JobChoices => JSON.parse(screen.getByRole("status").textContent ?? "");

  it.each([
    ["on Automatic", auto],
    ["as the person picked it", codex],
  ])("leaves the reviewer %s and is then done", async (_, reviewer) => {
    const start = { ...forAll(auto), reviewer } as JobChoices;
    renderWithClient(<Rows start={start} />);
    fireEvent.click(await screen.findByRole("button", { name: /our suggestion/ }));
    expect(chosen()).toEqual({ ...forAll(claude), reviewer });
    expect(link()).toBeNull();
  });

  it("sets only the jobs shown, as beside the tutorial", async () => {
    const jobs: AgentJob[] = ["agent", "docs", "reviewer", "scout"];
    renderWithClient(<Rows start={forAll(auto) as JobChoices} jobs={jobs} />);
    fireEvent.click(await screen.findByRole("button", { name: /our suggestion/ }));
    expect(chosen()).toEqual({
      ...forAll(auto),
      ...forAll(claude, ["agent", "docs", "scout"]),
    });
  });
});
