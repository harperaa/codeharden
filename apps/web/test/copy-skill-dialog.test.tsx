import type { AgentConfigFile, SkillCopyPreview } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CopySkillDialog } from "@/components/agents/copy-skill-dialog";
import { ApiRequestError, type CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { snapshotKey } from "@/lib/queries";
import { renderWithClient } from "./utils";

/** "Copy to…": what the dialog says before a copy, and that it copies only what it showed. */
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const skill: AgentConfigFile = {
  root: "home",
  path: ".claude/skills/deploy/SKILL.md",
  provider: "claude",
  kind: "skill",
  scope: "user",
  name: "deploy",
  absolutePath: "/home/you/.claude/skills/deploy/SKILL.md",
  exists: true,
  sizeBytes: 10,
  modifiedAt: null,
};

const preview: SkillCopyPreview = {
  from: "/home/you/.claude/skills/deploy",
  to: "/home/you/.codex/skills/deploy",
  files: [
    { path: "SKILL.md", sizeBytes: 10 },
    { path: "scripts/run.sh", sizeBytes: 2048 },
  ],
  totalBytes: 2058,
  skippedGit: true,
  otherAgentKeys: [
    { key: "allowed-tools", provider: "claude" },
    { key: "model", provider: "claude" },
  ],
  digest: "d1",
};

async function open(look: CodeDenClient["agentConfig"]["previewSkillCopy"]) {
  const base = createMockClient();
  const copySkill = vi.fn(async () => ({
    skill: { root: "home" as const, path: ".codex/skills/deploy/SKILL.md" },
    to: preview.to,
    fileCount: 2,
  }));
  const client = {
    ...base,
    agentConfig: { ...base.agentConfig, previewSkillCopy: look, copySkill },
  } as CodeDenClient;
  const onCopied = vi.fn();
  const { queryClient } = renderWithClient(
    <CopySkillDialog file={skill} projectId={null} onClose={() => {}} onCopied={onCopied} />,
    client,
  );
  const snapshot = await base.getSnapshot();
  queryClient.setQueryData(snapshotKey, snapshot);
  return { copySkill, onCopied, project: snapshot.projects[0] };
}

const confirmButton = () => screen.getByRole("button", { name: "Copy skill" });

describe("CopySkillDialog", () => {
  it("offers the other agent, shows where the copy goes and its files, and copies that", async () => {
    const look = vi.fn(async () => preview);
    const { copySkill, onCopied } = await open(look);
    expect((await screen.findByTestId("copy-skill-to")).textContent).toBe(preview.to);
    const target = { provider: "codex", scope: "user" };
    const source = { root: "home", projectId: undefined, path: skill.path };
    expect(look).toHaveBeenLastCalledWith({ source, target });
    const files = screen.getByTestId("copy-skill-files").textContent;
    expect(files).toContain("SKILL.md");
    expect(files).toContain("scripts/run.sh");
    const dialog = screen.getByTestId("copy-skill-dialog").textContent;
    expect(dialog).toContain("2 files, 2.0 KB");
    expect(dialog).toContain(
      "Codex may ignore allowed-tools and model, which only Claude Code documents.",
    );
    expect(dialog).toContain("The skill's .git isn't copied.");
    expect(dialog).not.toContain("repository folder");

    await waitFor(() => expect(confirmButton()).toHaveProperty("disabled", false));
    fireEvent.click(confirmButton());
    await waitFor(() => expect(copySkill).toHaveBeenCalledWith({ source, target, digest: "d1" }));
    await waitFor(() => expect(onCopied).toHaveBeenCalled());
  });

  it("says that a project copy adds files to its repository folder", async () => {
    const look = vi.fn(async () => preview);
    const { project } = await open(look);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "A project" })).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "A project" }));
    expect(screen.getByTestId("copy-skill-dialog").textContent).toContain(
      "This adds files to the project's repository folder.",
    );
    await waitFor(() =>
      expect(look).toHaveBeenLastCalledWith(
        expect.objectContaining({
          target: { provider: "codex", scope: "project", projectId: project?.id },
        }),
      ),
    );
  });

  it("shows why a copy is refused and can't be confirmed", async () => {
    const message = "Not copied: /home/you/.codex/skills/deploy already exists";
    const { copySkill } = await open(async () => {
      throw new ApiRequestError(409, "skill_exists", message);
    });
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(confirmButton()).toHaveProperty("disabled", true);
    fireEvent.click(confirmButton());
    expect(copySkill).not.toHaveBeenCalled();
  });
});
