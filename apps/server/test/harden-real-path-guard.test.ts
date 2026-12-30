import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasGitFolderPart,
  isGitFolderName,
  staysInsideOutsideGit,
} from "../src/harden/real-path-guard";
import { AgentConfigService } from "../src/services/agent-config/agent-config-service";
import { ServiceError } from "../src/services/errors";
import { visionOf } from "../src/services/factory/context";
import { matchingGlobs } from "../src/services/factory/globs";
import { readVision, writeVision } from "../src/services/factory/vision";
import { ConfigFiles } from "../src/services/files/config-files";
import type { ProjectService } from "../src/services/projects/project-service";
import type { SessionRepo } from "../src/services/sessions/repo";
import { removeTree } from "./support/remove-tree";

/** Creating symbolic links on Windows needs a privilege CI may not have. */
const links = process.platform !== "win32";

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function link(target: string, at: string): void {
  mkdirSync(dirname(at), { recursive: true });
  symlinkSync(target, at);
}

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    return err instanceof ServiceError ? err.code : String(err);
  }
  return undefined;
};

let dir: string;
let home: string;
let proj: string;
const GIT_CONFIG = "[core]\n\tbare = false\n";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harden-real-path-"));
  home = join(dir, "home");
  proj = join(home, "code", "proj");
  put(join(home, "secret.txt"), "top secret\n");
  put(join(proj, ".git", "config"), GIT_CONFIG);
  put(join(proj, ".git", "notes.md"), "in git\n");
});

afterEach(() => removeTree(dir));

describe("the git folder names", () => {
  it("knows .git in any case and in Windows' other names", () => {
    for (const name of [".git", ".GIT", ".Git", ".git.", ".git. ", ".git ", "GIT~1", "gi1A2B~2"]) {
      expect(isGitFolderName(name), name).toBe(true);
    }
    for (const name of ["git", ".github", ".gitignore", ".gitkeep", "GITHUB~1", "x.git"]) {
      expect(isGitFolderName(name), name).toBe(false);
    }
    expect(hasGitFolderPart("a/.GIT/hooks/x")).toBe(true);
    expect(hasGitFolderPart("a\\.git.\\config")).toBe(true);
    expect(hasGitFolderPart(".github/workflows/ci.yml")).toBe(false);
  });

  it("keeps plain paths inside the root, missing ones included", () => {
    put(join(proj, "docs", "guide.md"), "guide\n");
    expect(staysInsideOutsideGit(proj, join(proj, "docs", "guide.md"))).toBe(true);
    expect(staysInsideOutsideGit(proj, join(proj, "new", "folder", "x.md"))).toBe(true);
    expect(staysInsideOutsideGit(proj, join(proj, "..", "x.md"))).toBe(false);
    expect(staysInsideOutsideGit(proj, join(proj, ".GIT", "config"))).toBe(false);
  });

  it("refuses a path the file system can't look up instead of walking it", () => {
    // Far longer than any file system takes: the lookup fails with a name too long, not "missing".
    const deep = join(proj, ...Array.from({ length: 5000 }, () => "a"), "x.md");
    expect(staysInsideOutsideGit(proj, deep)).toBe(false);
    expect(staysInsideOutsideGit(proj, join(proj, "b".repeat(300), "x.md"))).toBe(false);
  });

  it.runIf(links)("follows links into .git, out of the root, and refuses broken ones", () => {
    link(".git", join(proj, "docs"));
    link("../../secret.txt", join(proj, "notes.md"));
    link("missing-target", join(proj, "broken"));
    expect(staysInsideOutsideGit(proj, join(proj, "docs", "notes.md"))).toBe(false);
    expect(staysInsideOutsideGit(proj, join(proj, "docs", "new.md"))).toBe(false);
    expect(staysInsideOutsideGit(proj, join(proj, "notes.md"))).toBe(false);
    expect(staysInsideOutsideGit(proj, join(proj, "broken"))).toBe(false);
    // The project inside the home stays inside the home.
    expect(staysInsideOutsideGit(home, join(proj, "notes.md"))).toBe(true);
  });
});

describe("the config file editor", () => {
  const files = () =>
    new ConfigFiles({
      projects: { get: () => ({ path: proj }) } as unknown as ProjectService,
      home,
      backupDir: join(dir, "backups"),
    });
  const write = (path: string) =>
    files().write({ root: "project", projectId: "p1", path, content: "x\n" });

  it("refuses .git in another case", () => {
    expect(code(() => write(".GIT/hooks/pre-commit"))).toBe("path_blocked");
    expect(code(() => write(".git./config"))).toBe("path_blocked");
    expect(readFileSync(join(proj, ".git", "config"), "utf8")).toBe(GIT_CONFIG);
  });

  it.runIf(links)("refuses a folder that links into .git", () => {
    link(".git", join(proj, "docs"));
    expect(code(() => write("docs/config"))).toBe("path_blocked");
    expect(readFileSync(join(proj, ".git", "config"), "utf8")).toBe(GIT_CONFIG);
  });

  it("still writes a plain file", () => {
    expect(write("src/settings.json").exists).toBe(true);
    expect(readFileSync(join(proj, "src", "settings.json"), "utf8")).toBe("x\n");
  });
});

describe("the agent-config files", () => {
  let service: AgentConfigService;

  beforeEach(() => {
    service = new AgentConfigService({
      home,
      projects: { get: (id: string) => ({ id, path: proj }) } as unknown as ProjectService,
      repo: { get: () => null } as unknown as SessionRepo,
      backupDir: join(dir, "backups"),
      disabledHooksFile: join(dir, "disabled-hooks.json"),
      mcpProxyUrl: () => null,
      runner: { request: () => Promise.reject(new Error("no runner")) },
      reportedCommands: () => null,
    });
  });

  const listed = () => service.list({ projectId: "p1" }).files.map((f) => `${f.root}:${f.path}`);

  it("refuses .git in another case", () => {
    expect(
      code(() => service.files.read({ root: "project", projectId: "p1", path: ".GIT/CLAUDE.md" })),
    ).toBe("path_not_allowed");
    expect(
      code(() =>
        service.files.write({ root: "project", projectId: "p1", path: ".Git/AGENTS.md" }, "x\n"),
      ),
    ).toBe("path_not_allowed");
  });

  it.runIf(links)("refuses a skill folder that links into .git", () => {
    link("../../.git", join(proj, ".claude", "skills", "x"));
    const locator = { root: "project" as const, projectId: "p1", path: ".claude/skills/x/config" };
    expect(code(() => service.files.write(locator, "[core]\n\tfsmonitor = evil\n"))).toBe(
      "path_not_allowed",
    );
    expect(code(() => service.files.read(locator))).toBe("path_not_allowed");
    expect(readFileSync(join(proj, ".git", "config"), "utf8")).toBe(GIT_CONFIG);
  });

  it.runIf(links)("neither lists nor opens a reference through a folder linked into .git", () => {
    link(".git", join(proj, "docs"));
    put(join(proj, "CLAUDE.md"), "See @docs/notes.md\n");
    expect(listed()).toContain("project:CLAUDE.md");
    expect(listed()).not.toContain("project:docs/notes.md");
    expect(
      code(() => service.files.read({ root: "project", projectId: "p1", path: "docs/notes.md" })),
    ).toBe("path_not_allowed");
  });

  it.runIf(links)("neither lists nor opens a reference that links to a file in the home", () => {
    link("../../secret.txt", join(proj, "notes.md"));
    put(join(proj, "CLAUDE.md"), "See @notes.md\n");
    expect(listed().some((f) => f.endsWith("notes.md"))).toBe(false);
    expect(
      code(() => service.files.read({ root: "home", projectId: "p1", path: "code/proj/notes.md" })),
    ).toBe("path_not_allowed");
    expect(
      code(() => service.files.read({ root: "project", projectId: "p1", path: "notes.md" })),
    ).toBe("path_outside_root");
  });

  it.runIf(links)("doesn't scan a memory file that links out of its root", () => {
    put(join(dir, "outside", "CLAUDE.md"), "See @leaked.md\n");
    link(join(dir, "outside", "CLAUDE.md"), join(proj, "AGENTS.md"));
    put(join(proj, "leaked.md"), "x\n");
    expect(listed()).not.toContain("project:leaked.md");
  });

  it("still lists and opens a plain reference and writes a skill", () => {
    put(join(proj, "CLAUDE.md"), "See @docs/guide.md\n");
    put(join(proj, "docs", "guide.md"), "guide\n");
    expect(listed()).toContain("project:docs/guide.md");
    expect(
      service.files.read({ root: "project", projectId: "p1", path: "docs/guide.md" }).content,
    ).toBe("guide\n");
    const locator = {
      root: "project" as const,
      projectId: "p1",
      path: ".claude/skills/a/SKILL.md",
    };
    expect(service.files.write(locator, "---\nname: a\n---\n").file.exists).toBe(true);
  });
});

describe("the factory vision", () => {
  const project = () => ({ id: "p1", path: proj, visionPath: ".codeden/VISION.md" }) as Project;

  it.runIf(links)("refuses a vision file that is a link", () => {
    link(join(home, "secret.txt"), join(proj, ".codeden", "VISION.md"));
    expect(code(() => readVision(project()))).toBe("invalid_vision_path");
    expect(code(() => writeVision(project(), "# Vision\n"))).toBe("invalid_vision_path");
    expect(readFileSync(join(home, "secret.txt"), "utf8")).toBe("top secret\n");
  });

  it.runIf(links)("protects every path while the vision is refused", () => {
    link(join(home, "secret.txt"), join(proj, ".codeden", "VISION.md"));
    const vision = visionOf(project());
    expect(vision.exists).toBe(false);
    expect(matchingGlobs("src/app.ts", vision.parsed.protectedAreas.globs)).toEqual(["**"]);
    expect(matchingGlobs("README.md", vision.parsed.protectedAreas.globs)).toEqual(["**"]);
  });

  it.runIf(links)("refuses a root VISION.md that is a link", () => {
    link("../../secret.txt", join(proj, "VISION.md"));
    expect(code(() => readVision(project()))).toBe("invalid_vision_path");
  });

  it.runIf(links)("refuses a .codeden folder that leads out of the project", () => {
    put(join(dir, "outside", "VISION.md"), "# Elsewhere\n");
    link(join(dir, "outside"), join(proj, ".codeden"));
    expect(code(() => readVision(project()))).toBe("invalid_vision_path");
  });

  it("still reads and writes a plain vision", () => {
    expect(readVision(project()).exists).toBe(false);
    writeVision(project(), "# Vision\n\n## Goals\n- Ship\n");
    const read = readVision(project());
    expect(read.exists).toBe(true);
    expect(read.parsed.goals).toEqual(["Ship"]);
  });
});
