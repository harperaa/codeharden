import { z } from "zod";
import { AgentConfigLocator, AgentConfigProvider } from "./agent-config";
import { Id } from "./common";

/**
 * Copying a skill to another agent or scope (§12.4). The whole skill folder is copied as it is,
 * and the copy is independent of the original afterwards.
 *
 * Routes: `POST /api/agent-config/skills/copy/preview` (`SkillCopyTarget` -> `SkillCopyPreview`,
 * writes nothing) and `POST /api/agent-config/skills/copy` (`SkillCopyRequest` ->
 * `SkillCopyResponse`). The server works out the destination folder; a request never names one.
 *
 * Both refuse with 409 `skill_exists` when the destination exists (there is no overwrite), 422
 * `skill_has_link` or `skill_has_special_file` for something in the folder that isn't a plain
 * file or folder, 413 `skill_too_large` over the limits below, and 403 when either end leads
 * outside its root. The copy also refuses with 409 `skill_changed` when the skill isn't what the
 * preview showed any more.
 */

/** Most files and folders a copied skill may hold. */
export const SKILL_COPY_MAX_ENTRIES = 500;
/** Most bytes a copied skill's files may add up to. */
export const SKILL_COPY_MAX_BYTES = 20 * 1024 * 1024;

/**
 * `SKILL.md` front matter keys that only one agent documents. A copy keeps them (the file is
 * never rewritten), but another agent may ignore them.
 */
export const oneAgentSkillKeys: Record<AgentConfigProvider, readonly string[]> = {
  claude: [
    "when_to_use",
    "argument-hint",
    "arguments",
    "disable-model-invocation",
    "user-invocable",
    "allowed-tools",
    "disallowed-tools",
    "model",
    "effort",
    "context",
    "agent",
    "background",
    "hooks",
    "paths",
    "shell",
  ],
  codex: [],
};

/** Which skill to copy (its `SKILL.md`, as listed) and to which agent and scope. */
export const SkillCopyTarget = z.object({
  source: AgentConfigLocator,
  target: z.discriminatedUnion("scope", [
    /** The user's home: every project. */
    z.object({ provider: AgentConfigProvider, scope: z.literal("user") }),
    /** A project's checkout, shared with its repository. */
    z.object({ provider: AgentConfigProvider, scope: z.literal("project"), projectId: Id }),
  ]),
});
export type SkillCopyTarget = z.infer<typeof SkillCopyTarget>;

/** One file of the skill, relative to its folder, `/`-separated. */
export const SkillCopyFile = z.object({
  path: z.string(),
  sizeBytes: z.int().nonnegative(),
});
export type SkillCopyFile = z.infer<typeof SkillCopyFile>;

/** What a copy would do. */
export const SkillCopyPreview = z.object({
  /** Absolute path of the skill's folder. */
  from: z.string(),
  /** Absolute path of the folder the copy creates. */
  to: z.string(),
  files: z.array(SkillCopyFile),
  totalBytes: z.int().nonnegative(),
  /** The folder holds a `.git`, which isn't copied. */
  skippedGit: z.boolean(),
  /** Front matter keys only another agent than the target documents (`oneAgentSkillKeys`). */
  otherAgentKeys: z.array(z.object({ key: z.string(), provider: AgentConfigProvider })),
  /** Stands for the content listed here; the copy sends it back. */
  digest: z.string(),
});
export type SkillCopyPreview = z.infer<typeof SkillCopyPreview>;

export const SkillCopyRequest = SkillCopyTarget.extend({
  /** `SkillCopyPreview.digest` of the preview the user confirmed. */
  digest: z.string().min(1).max(200),
});
export type SkillCopyRequest = z.infer<typeof SkillCopyRequest>;

export const SkillCopyResponse = z.object({
  /** The copy's `SKILL.md`. */
  skill: AgentConfigLocator,
  /** Absolute path of the new folder. */
  to: z.string(),
  fileCount: z.int().nonnegative(),
});
export type SkillCopyResponse = z.infer<typeof SkillCopyResponse>;
