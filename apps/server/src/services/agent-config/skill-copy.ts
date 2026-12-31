import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  type AgentConfigLocator,
  AgentConfigProvider,
  oneAgentSkillKeys,
  type SkillCopyPreview,
  type SkillCopyRequest,
  type SkillCopyResponse,
  type SkillCopyTarget,
} from "@codeden/contracts";
import { isLink } from "../../harden/real-path-guard";
import { badRequest, conflict, errorMessage, notFound, ServiceError } from "../errors";
import { isInside } from "../files/path-guard";
import type { AgentConfigFiles } from "./files";
import { linkRefused, readSkillFolder, type SkillContent } from "./skill-copy-source";

export interface AgentConfigSkillCopyDeps {
  home: string;
  /** The folder a locator is relative to. */
  rootDir: (locator: AgentConfigLocator) => string;
  /** The checks every agent-config path goes through; both ends of a copy use them as they are. */
  files: Pick<AgentConfigFiles, "resolve">;
}

/** The first bytes of `SKILL.md` that are searched for front matter. */
const FRONT_MATTER_BYTES = 64 * 1024;

/**
 * Copy a skill folder to another agent or scope (§12.4). `preview` says where it goes and what it
 * holds; `copy` writes exactly that, into a new folder. An existing skill is never overwritten.
 */
export class AgentConfigSkillCopy {
  constructor(private readonly deps: AgentConfigSkillCopyDeps) {}

  preview(req: SkillCopyTarget): SkillCopyPreview {
    const { from, to, content } = this.plan(req);
    return {
      from,
      to: to.absolutePath,
      files: content.files.map((f) => ({ path: f.path, sizeBytes: f.data.length })),
      totalBytes: content.totalBytes,
      skippedGit: content.skippedGit,
      otherAgentKeys: otherAgentKeys(content, req.target.provider),
      digest: content.digest,
    };
  }

  copy(req: SkillCopyRequest): SkillCopyResponse {
    const { to, content } = this.plan(req);
    if (content.digest !== req.digest) {
      throw conflict(
        "Not copied: the skill changed since it was listed. Check it again.",
        "skill_changed",
      );
    }
    const { locator, absolutePath } = to;
    // Beside the destination, so the rename stays on one disk; a dot folder is never listed.
    const temporary = join(dirname(absolutePath), `.codeden-copy-${randomUUID()}`);
    try {
      mkdirSync(dirname(absolutePath), { recursive: true });
      // Again now that the skills folder exists, so a link made since can't redirect the write.
      this.deps.files.resolve(locator, { folder: true });
      writeFolder(temporary, content);
      this.deps.files.resolve(locator, { folder: true });
      this.refuseExisting(req, absolutePath);
      renameSync(temporary, absolutePath);
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true });
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(
        500,
        "skill_copy_failed",
        `Not copied to ${absolutePath}: ${errorMessage(error)}`,
      );
    }
    return {
      skill: { ...locator, path: `${locator.path}/SKILL.md` },
      to: absolutePath,
      fileCount: content.files.length,
    };
  }

  /** Check both ends and read the skill. Writes nothing. */
  private plan(req: SkillCopyTarget) {
    const from = this.sourceFolder(req.source);
    const to = this.deps.files.resolve(destination(req.target, basename(from)), { folder: true });
    this.refuseExisting(req, to.absolutePath);
    const content = readSkillFolder(from);
    if (!content.files.some((f) => f.path === "SKILL.md")) {
      throw notFound(`No SKILL.md in ${from}; reload the list`, "skill_not_found");
    }
    return { from, to, content };
  }

  /** The folder of the skill whose `SKILL.md` this is. */
  private sourceFolder(source: AgentConfigLocator): string {
    const path = /^(.+)\/SKILL\.md$/.exec(source.path)?.[1];
    if (!path) throw badRequest("Not a skill's SKILL.md", "not_a_skill");
    // `resolve` refuses a folder that links outside its root without saying why; name the link.
    const root = resolve(this.deps.rootDir(source));
    const written = resolve(root, path);
    if (isInside(root, written) && isLink(written)) throw linkRefused(written);
    const { absolutePath } = this.deps.files.resolve({ ...source, path }, { folder: true });
    if (!exists(absolutePath)) {
      throw notFound(`No skill at ${absolutePath}; reload the list`, "skill_not_found");
    }
    return absolutePath;
  }

  private refuseExisting({ target }: SkillCopyTarget, folder: string): void {
    const taken = [folder];
    // Codex reads two user folders: the same name in the other one would give it two skills.
    if (target.provider === "codex" && target.scope === "user") {
      taken.push(join(this.deps.home, ".agents", "skills", basename(folder)));
    }
    const existing = taken.find(exists);
    if (existing) {
      throw conflict(
        `Not copied: ${existing} already exists, and a copy never overwrites a skill. Delete or rename that one first.`,
        "skill_exists",
      );
    }
  }
}

/** Where a skill folder called `name` goes: each provider's own skills folder for the scope. */
function destination(target: SkillCopyTarget["target"], name: string): AgentConfigLocator {
  if (target.scope === "user") {
    const dir = target.provider === "claude" ? ".claude/skills" : ".codex/skills";
    return { root: "home", path: `${dir}/${name}` };
  }
  const dir = target.provider === "claude" ? ".claude/skills" : ".agents/skills";
  return { root: "project", projectId: target.projectId, path: `${dir}/${name}` };
}

/** Whether anything is there; a broken link counts, an unreadable place is an error. */
function exists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function writeFolder(folder: string, content: SkillContent): void {
  // Folders are always writable for the user, or the files inside couldn't be created.
  mkdirSync(folder, { mode: content.mode | 0o700 });
  for (const f of content.folders) {
    mkdirSync(join(folder, f.path), { mode: f.mode | 0o700 });
  }
  for (const f of content.files) {
    writeFileSync(join(folder, f.path), f.data, { mode: f.mode, flag: "wx" });
  }
}

/** The skill's front matter keys that an agent other than the target documents alone. */
function otherAgentKeys(
  content: SkillContent,
  target: AgentConfigProvider,
): SkillCopyPreview["otherAgentKeys"] {
  const skill = content.files.find((f) => f.path === "SKILL.md");
  const text = skill?.data.subarray(0, FRONT_MATTER_BYTES).toString("utf8") ?? "";
  const [first, ...lines] = text.split(/\r?\n/);
  const end = lines.indexOf("---");
  if (first?.replace("\uFEFF", "") !== "---" || end < 0) return [];
  const used = new Set(lines.slice(0, end).map((line) => /^([\w-]+)\s*:/.exec(line)?.[1]));
  return AgentConfigProvider.options
    .filter((provider) => provider !== target)
    .flatMap((provider) =>
      oneAgentSkillKeys[provider].filter((key) => used.has(key)).map((key) => ({ key, provider })),
    );
}
