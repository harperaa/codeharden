import type { AgentConfigFile, SkillCopyTarget } from "@codeden/contracts";
import type { AgentConfigApi } from "../feature-apis";
import { ApiRequestError } from "../http";
import { configFiles } from "./fixtures/config";

/**
 * In-memory skill copies for the mock client (`VITE_CODEDEN_MOCK=1`): every skill holds the same
 * few files, and a copy adds its `SKILL.md` to the listed files.
 */

const FILES = [
  { path: "SKILL.md", sizeBytes: 1_840 },
  { path: "references/checklist.md", sizeBytes: 3_212 },
  { path: "scripts/collect.sh", sizeBytes: 655 },
];

const delay = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

const folderOf = (path: string) => path.replace(/[\\/]SKILL\.md$/, "");

/** `copyContent` gives the copy the original's text. */
export function mockSkillCopyApi(
  copyContent: (from: AgentConfigFile, to: AgentConfigFile) => void,
): Pick<AgentConfigApi, "previewSkillCopy" | "copySkill"> {
  /** The original and the file a copy would add; throws as the server does when it exists. */
  const plan = ({ source, target }: SkillCopyTarget) => {
    const from = configFiles.find((f) => f.root === source.root && f.path === source.path);
    if (!from) throw new ApiRequestError(404, "skill_not_found", `No skill at ${source.path}`);
    const folder = folderOf(source.path).split("/").at(-1);
    const user = target.scope === "user";
    const dir =
      target.provider === "claude" ? ".claude/skills" : user ? ".codex/skills" : ".agents/skills";
    const path = `${dir}/${folder}/SKILL.md`;
    const base = user ? "C:\\Users\\you" : "C:\\Code\\storefront";
    const to: AgentConfigFile = {
      ...from,
      root: user ? "home" : "project",
      projectId: target.scope === "project" ? target.projectId : undefined,
      path,
      provider: target.provider,
      scope: target.scope,
      absolutePath: `${base}\\${path.replaceAll("/", "\\")}`,
    };
    if (configFiles.some((f) => f.absolutePath === to.absolutePath)) {
      throw new ApiRequestError(
        409,
        "skill_exists",
        `Not copied: ${folderOf(to.absolutePath)} already exists, and a copy never overwrites a skill. Delete or rename that one first.`,
      );
    }
    return { from, to };
  };

  return {
    previewSkillCopy: async (req) => {
      const { from, to } = plan(req);
      return delay({
        from: folderOf(from.absolutePath),
        to: folderOf(to.absolutePath),
        files: FILES,
        totalBytes: FILES.reduce((sum, f) => sum + f.sizeBytes, 0),
        skippedGit: false,
        otherAgentKeys:
          from.provider === "claude" && to.provider === "codex"
            ? [{ key: "allowed-tools", provider: "claude" as const }]
            : [],
        digest: "mock",
      });
    },
    copySkill: async (req) => {
      const { from, to } = plan(req);
      configFiles.push(to);
      copyContent(from, to);
      const { root, projectId, path } = to;
      return delay({
        skill: { root, projectId, path },
        to: folderOf(to.absolutePath),
        fileCount: FILES.length,
      });
    },
  };
}
