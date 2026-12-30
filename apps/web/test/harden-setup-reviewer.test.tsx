import type { RoleDefaults, Settings, SetupCheck } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { hardenSetupSuggestion } from "@/components/harden/setup-reviewer";
import {
  type AgentJob,
  AgentRows,
  choicesOf,
  forAll,
  type JobChoices,
} from "@/components/settings/agent-defaults";
import { createMockClient } from "@/lib/api/mock";
import { SetupPage } from "@/routes/setup";
import { renderWithClient } from "./utils";

const claude: RoleDefaults = { provider: "claude", model: "opus", effort: "high", speed: null };

/** The setup page on "Who does what", with Claude Code and Codex signed in and no other agent. */
async function openWhoDoesWhat() {
  const client = createMockClient();
  const status = await client.getSetupStatus();
  const both = ["claude", "codex"];
  const agents = [...both, "opencode", "cursor", "antigravity"];
  const checks = status.checks.map((check): SetupCheck => {
    if (both.includes(check.id))
      return { ...check, installed: true, state: "ok", loggedIn: true, fix: null };
    return agents.includes(check.id) ? { ...check, state: "missing", loggedIn: false } : check;
  });
  expect(checks.filter((c) => agents.includes(c.id) && c.loggedIn).map((c) => c.id)).toEqual(both);
  client.getSetupStatus = async () => ({ ...status, checks });
  const sdk = await client.getClaudeSdkStatus();
  client.getClaudeSdkStatus = async () => ({ ...sdk, state: "ready" });
  const save = vi.spyOn(client, "updateSettings");
  renderWithClient(<SetupPage />, client, { withRouter: true });

  // One click a step: the first step is ready once the sign-ins are known.
  fireEvent.click(await screen.findByRole("button", { name: /^Continue/ }));
  await screen.findByText(/for every job except reviews/);
  expect(save).not.toHaveBeenCalled();
  return {
    /** Presses Continue; the settings that saved. */
    proceed: async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
      await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      return choicesOf(await (save.mock.results[0]?.value as Promise<Settings>));
    },
  };
}

describe("first-run setup's suggestion", () => {
  it("covers every job but the reviewer, unchanged", () => {
    const { reviewer, ...others } = forAll(claude);
    expect(reviewer).toEqual(claude);
    expect(hardenSetupSuggestion(forAll(claude))).toEqual(others);
    expect(Object.keys(others).sort()).toEqual(["agent", "docs", "orchestrator", "pm", "scout"]);
  });

  it("with Claude Code and Codex signed in, only pressing Continue saves the reviewer on Automatic and the suggested agent for every other job", async () => {
    const { proceed } = await openWhoDoesWhat();
    // The suggestion is taken already, so the page doesn't offer it again.
    expect(screen.queryByRole("button", { name: /our suggestion/ })).toBeNull();
    // A speed left open isn't saved.
    expect(await proceed()).toEqual({
      ...forAll({ provider: "claude", model: "opus", effort: "high" }),
      reviewer: { provider: "auto", model: null, effort: null },
    });
  });

  it("says that reviews stay on Automatic only until the person picks a reviewer, and saves that one", async () => {
    const { proceed } = await openWhoDoesWhat();
    expect(screen.getByText(/Reviews stay on Automatic/)).toBeTruthy();
    // Only the reviewer is on Automatic.
    fireEvent.click(screen.getByRole("button", { name: "Provider and model: Automatic" }));
    fireEvent.change(await screen.findByLabelText("Search models"), {
      target: { value: "sonnet" },
    });
    fireEvent.click(await screen.findByRole("option", { name: /Sonnet/ }));
    await waitFor(() => expect(screen.queryByText(/Reviews stay on Automatic/)).toBeNull());
    expect(screen.getByText(/for every job except reviews/)).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("model-picker"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("model-picker")).toBeNull());
    const saved = await proceed();
    expect(saved.reviewer).toMatchObject({ provider: "claude", model: "sonnet" });
    expect(saved.agent).toMatchObject({ provider: "claude", model: "opus" });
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
