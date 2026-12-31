import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  SKILL_COPY_MAX_BYTES,
  SKILL_COPY_MAX_ENTRIES,
  SkillCopyPreview,
  SkillCopyResponse,
  SkillCopyTarget,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentConfigRoutes } from "../src/routes/agent-config";
import { AgentConfigService } from "../src/services/agent-config/agent-config-service";
import { AgentConfigSkillCopy } from "../src/services/agent-config/skill-copy";
import type { AppServices } from "../src/services/container";
import { notFound, ServiceError } from "../src/services/errors";
import type { ProjectService } from "../src/services/projects/project-service";
import type { SessionRepo } from "../src/services/sessions/repo";
import { removeTree } from "./support/remove-tree";

/** Copying a skill folder to another agent or scope: what is written, and everything refused. */

const posix = process.platform !== "win32";

function put(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const SKILL =
  "---\r\nname: Deploy it\r\ndescription: Ships\r\nallowed-tools: Bash(git *)\r\nmodel: opus\r\n---\r\n\r\nSteps\r\n";
const BINARY = Buffer.from([0, 255, 254, 13, 10, 128]);

describe("copying a skill", () => {
  let dir: string;
  let home: string;
  let repo: string;
  let other: string;
  let service: AgentConfigService;
  const deploy = () => join(home, ".claude", "skills", "deploy");

  const user = (provider: "claude" | "codex"): SkillCopyTarget["target"] => ({
    provider,
    scope: "user",
  });
  const project = (provider: "claude" | "codex", projectId = "p1"): SkillCopyTarget["target"] => ({
    provider,
    scope: "project",
    projectId,
  });
  const request = (
    target: SkillCopyTarget["target"],
    path = ".claude/skills/deploy/SKILL.md",
    projectId?: string,
  ): SkillCopyTarget =>
    SkillCopyTarget.parse({
      source: projectId ? { root: "project", projectId, path } : { root: "home", path },
      target,
    });
  /** Preview, then copy what was previewed. */
  const copy = (req: SkillCopyTarget) => {
    const preview = SkillCopyPreview.parse(service.skillCopy.preview(req));
    const res = SkillCopyResponse.parse(service.skillCopy.copy({ ...req, digest: preview.digest }));
    return { preview, res };
  };
  const refusal = (fn: () => unknown): ServiceError => {
    try {
      fn();
    } catch (error) {
      if (error instanceof ServiceError) return error;
      throw error;
    }
    throw new Error("not refused");
  };
  /** Every path under home and both projects, to prove that nothing was written. */
  const everything = () =>
    [home, repo, other].map((root) => (readdirSync(root, { recursive: true }) as string[]).sort());

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-skill-copy-"));
    home = join(dir, "home");
    repo = join(dir, "repo");
    other = join(dir, "other");
    for (const d of [home, repo, other]) mkdirSync(d);
    const projects: Record<string, string> = { p1: repo, p2: other };
    service = new AgentConfigService({
      home,
      projects: {
        get: (id: string) => {
          const path = projects[id];
          if (!path) throw notFound(`No project ${id}`, "project_not_found");
          return { id, path };
        },
      } as unknown as ProjectService,
      repo: {} as SessionRepo,
      backupDir: join(dir, "backups"),
      disabledHooksFile: join(dir, "disabled-hooks.json"),
      mcpProxyUrl: () => null,
      runner: { request: () => Promise.reject(new Error("no runner")) },
      reportedCommands: () => null,
    });
    put(join(deploy(), "SKILL.md"), SKILL);
    put(join(deploy(), "scripts", "nested", "run.sh"), "#!/bin/sh\necho hi\n");
    put(join(deploy(), "assets", "logo.bin"), BINARY);
    if (posix) chmodSync(join(deploy(), "scripts", "nested", "run.sh"), 0o755);
  });
  afterEach(() => removeTree(dir));

  const expectWhole = (folder: string) => {
    expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toBe(SKILL);
    expect(readFileSync(join(folder, "assets", "logo.bin")).equals(BINARY)).toBe(true);
    const script = join(folder, "scripts", "nested", "run.sh");
    expect(readFileSync(script, "utf8")).toBe("#!/bin/sh\necho hi\n");
    if (posix) {
      expect(statSync(script).mode & 0o111).not.toBe(0);
      expect(statSync(join(folder, "SKILL.md")).mode & 0o111).toBe(0);
    }
  };

  it.each([
    ["Codex, everywhere", user("codex"), () => join(home, ".codex", "skills")],
    ["Codex, a project", project("codex"), () => join(repo, ".agents", "skills")],
    ["Claude Code, a project", project("claude"), () => join(repo, ".claude", "skills")],
  ] as const)("copies the whole folder to %s", (_name, target, root) => {
    const { preview, res } = copy(request(target));
    const folder = join(root(), "deploy");
    expect(preview.to).toBe(folder);
    expect(res).toMatchObject({ to: folder, fileCount: 3 });
    expect(readdirSync(root())).toEqual(["deploy"]);
    expectWhole(folder);
    expectWhole(deploy());
    const listed = service.skills.list("p1").filter((s) => s.file.absolutePath.startsWith(folder));
    expect(listed.map((s) => [s.provider, s.scope])).toEqual([[target.provider, target.scope]]);
    // The answer's locator opens the copy.
    expect(service.files.read(res.skill).content).toBe(SKILL);
  });

  it("copies a project's skill to the user and to another project", () => {
    put(join(repo, ".agents", "skills", "lint", "SKILL.md"), SKILL);
    const from = ".agents/skills/lint/SKILL.md";
    copy(request(user("claude"), from, "p1"));
    copy(request(project("codex", "p2"), from, "p1"));
    expect(existsSync(join(home, ".claude", "skills", "lint", "SKILL.md"))).toBe(true);
    expect(existsSync(join(other, ".agents", "skills", "lint", "SKILL.md"))).toBe(true);
  });

  it("previews the destination, every file and the total without writing anything", () => {
    const before = everything();
    const preview = service.skillCopy.preview(request(user("codex")));
    expect(preview).toMatchObject({
      from: deploy(),
      to: join(home, ".codex", "skills", "deploy"),
      totalBytes: SKILL.length + BINARY.length + 18,
      skippedGit: false,
    });
    expect(preview.files).toEqual([
      { path: "SKILL.md", sizeBytes: SKILL.length },
      { path: "assets/logo.bin", sizeBytes: BINARY.length },
      { path: "scripts/nested/run.sh", sizeBytes: 18 },
    ]);
    expect(everything()).toEqual(before);
  });

  it("names front matter keys only the other agent documents", () => {
    const keys = (target: SkillCopyTarget["target"]) =>
      service.skillCopy.preview(request(target)).otherAgentKeys;
    expect(keys(user("codex"))).toEqual([
      { key: "allowed-tools", provider: "claude" },
      { key: "model", provider: "claude" },
    ]);
    expect(keys(project("claude"))).toEqual([]);
    // Only front matter counts, not the text below it.
    put(join(deploy(), "SKILL.md"), "---\nname: deploy\n---\nmodel: opus\n");
    expect(keys(user("codex"))).toEqual([]);
  });

  describe("never overwrites", () => {
    it("refuses an existing destination, naming it, and leaves it as it was", () => {
      const req = request(user("codex"));
      const { digest } = service.skillCopy.preview(req);
      const existing = join(home, ".codex", "skills", "deploy");
      put(join(existing, "SKILL.md"), "mine");
      const before = everything();
      for (const fn of [
        () => service.skillCopy.preview(req),
        () => service.skillCopy.copy({ ...req, digest }),
      ]) {
        const error = refusal(fn);
        expect([error.status, error.code]).toEqual([409, "skill_exists"]);
        expect(error.message).toContain(existing);
      }
      expect(readFileSync(join(existing, "SKILL.md"), "utf8")).toBe("mine");
      expect(everything()).toEqual(before);
    });

    it("refuses an empty folder, and the skill's own place", () => {
      mkdirSync(join(repo, ".agents", "skills", "deploy"), { recursive: true });
      expect(refusal(() => service.skillCopy.preview(request(project("codex")))).code).toBe(
        "skill_exists",
      );
      expect(refusal(() => service.skillCopy.preview(request(user("claude")))).code).toBe(
        "skill_exists",
      );
    });

    it("refuses when Codex has the skill in its other user folder", () => {
      const twin = join(home, ".agents", "skills", "deploy");
      put(join(twin, "SKILL.md"), "mine");
      const error = refusal(() => service.skillCopy.preview(request(user("codex"))));
      expect(error.code).toBe("skill_exists");
      expect(error.message).toContain(twin);
    });
  });

  describe.runIf(posix)("symbolic links", () => {
    const refusedLink = (named: string) => {
      const before = everything();
      const error = refusal(() => service.skillCopy.preview(request(user("codex"))));
      expect([error.status, error.code]).toEqual([422, "skill_has_link"]);
      expect(error.message).toContain(named);
      expect(everything()).toEqual(before);
    };

    it("refuses a link to a file, to a folder, inside the skill and broken", () => {
      put(join(dir, "secret.txt"), "secret");
      const links: Array<[string, string]> = [
        ["scripts/secret", join(dir, "secret.txt")],
        ["assets/out", dir],
        ["assets/self", "logo.bin"],
        ["scripts/gone", join(dir, "gone")],
      ];
      for (const [name, to] of links) {
        symlinkSync(to, join(deploy(), name));
        refusedLink(name);
        removeTree(join(deploy(), name));
      }
    });

    it("refuses a linked SKILL.md", () => {
      put(join(dir, "SKILL.md"), SKILL);
      removeTree(join(deploy(), "SKILL.md"));
      symlinkSync(join(dir, "SKILL.md"), join(deploy(), "SKILL.md"));
      refusedLink("SKILL.md");
    });

    it("refuses a skill folder that is a link, inside or outside its root", () => {
      for (const real of [join(home, "elsewhere"), join(dir, "outside")]) {
        put(join(real, "SKILL.md"), SKILL);
        removeTree(deploy());
        symlinkSync(real, deploy());
        refusedLink(deploy());
      }
    });

    it("keeps the path guards: a skills folder that leads outside is refused at both ends", () => {
      const outside = join(dir, "outside");
      put(join(outside, "deploy", "SKILL.md"), SKILL);
      mkdirSync(join(repo, ".claude"));
      symlinkSync(outside, join(repo, ".claude", "skills"));
      const source = request(user("codex"), ".claude/skills/deploy/SKILL.md", "p1");
      expect(refusal(() => service.skillCopy.preview(source)).status).toBe(403);
      put(join(home, ".claude", "skills", "new", "SKILL.md"), SKILL);
      const target = request(project("claude"), ".claude/skills/new/SKILL.md");
      expect(refusal(() => service.skillCopy.preview(target)).status).toBe(403);
      expect(readdirSync(outside)).toEqual(["deploy"]);
    });

    it("refuses a skills folder that leads into .git", () => {
      mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
      mkdirSync(join(repo, ".agents"));
      symlinkSync(join(repo, ".git", "hooks"), join(repo, ".agents", "skills"));
      expect(refusal(() => service.skillCopy.preview(request(project("codex")))).status).toBe(403);
      expect(readdirSync(join(repo, ".git", "hooks"))).toEqual([]);
    });
  });

  it("refuses a source that isn't a skill's SKILL.md in a skills folder", () => {
    put(join(home, "notes", "SKILL.md"), SKILL);
    put(join(home, ".claude", "skills", "bare", "notes.md"), "x");
    const status = (path: string) =>
      refusal(() => service.skillCopy.preview(request(user("codex"), path))).status;
    expect(status("notes/SKILL.md")).toBe(403);
    expect(status(".claude/skills/../../../repo/SKILL.md")).toBe(403);
    expect(status(".claude/skills/deploy/scripts/SKILL.md")).toBe(403);
    expect(status(".claude/skills/deploy/assets/logo.bin")).toBe(400);
    expect(status(".claude/skills/missing/SKILL.md")).toBe(404);
    expect(status(".claude/skills/bare/SKILL.md")).toBe(404);
  });

  it("leaves .git out, whatever its case, and says so", () => {
    put(join(deploy(), ".git", "config"), "[core]");
    put(join(deploy(), "assets", ".GIT", "HEAD"), "ref");
    const { preview, res } = copy(request(user("codex")));
    expect(preview.skippedGit).toBe(true);
    expect(res.fileCount).toBe(3);
    expect(readdirSync(res.to).sort()).toEqual(["SKILL.md", "assets", "scripts"]);
    expect(readdirSync(join(res.to, "assets"))).toEqual(["logo.bin"]);
  });

  it("refuses too many files and too many bytes, stating the limit", () => {
    truncateSync(join(deploy(), "assets", "logo.bin"), SKILL_COPY_MAX_BYTES);
    const large = refusal(() => service.skillCopy.preview(request(user("codex"))));
    expect([large.status, large.code]).toEqual([413, "skill_too_large"]);
    expect(large.message).toContain("20 MB");
    truncateSync(join(deploy(), "assets", "logo.bin"), 1);

    for (let i = 0; i < SKILL_COPY_MAX_ENTRIES; i++) put(join(deploy(), "many", `${i}`), "");
    const many = refusal(() => service.skillCopy.preview(request(user("codex"))));
    expect([many.status, many.code]).toEqual([413, "skill_too_large"]);
    expect(many.message).toContain(String(SKILL_COPY_MAX_ENTRIES));
  });

  it("refuses a skill that changed since the preview, and writes nothing", () => {
    const req = request(user("codex"));
    const { digest } = service.skillCopy.preview(req);
    // Same size, so only the content tells.
    put(join(deploy(), "scripts", "nested", "run.sh"), "#!/bin/sh\necho no\n");
    const before = everything();
    expect(refusal(() => service.skillCopy.copy({ ...req, digest })).code).toBe("skill_changed");
    expect(everything()).toEqual(before);
  });

  it("leaves no destination and no temporary folder when it fails half-way", () => {
    const skills = join(home, ".codex", "skills");
    // Fails at the third check of the destination, once the temporary folder has been written.
    let looks = 0;
    const racing = new AgentConfigSkillCopy({
      home,
      rootDir: () => home,
      files: {
        resolve: (locator, opts) => {
          const found = service.files.resolve(locator, opts);
          if (locator.path.startsWith(".codex/") && ++looks === 3) {
            expect(readdirSync(skills)).toHaveLength(1);
            throw new Error("disk full");
          }
          return found;
        },
      },
    });
    const req = request(user("codex"));
    const { digest } = service.skillCopy.preview(req);
    const error = refusal(() => racing.copy({ ...req, digest }));
    expect([error.status, error.code]).toEqual([500, "skill_copy_failed"]);
    expect(looks).toBe(3);
    expect(readdirSync(skills)).toEqual([]);
  });

  it("answers over the API, which takes no destination path", async () => {
    const app = agentConfigRoutes({ agentConfig: service } as unknown as AppServices);
    const post = (path: string, body: unknown) =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const req = request(user("codex"));
    const preview = await post("/skills/copy/preview", { ...req, to: "/elsewhere" });
    const { digest, to } = SkillCopyPreview.parse(await preview.json());
    expect(to).toBe(join(home, ".codex", "skills", "deploy"));
    expect((await post("/skills/copy", req)).status).toBe(400);
    const res = await post("/skills/copy", { ...req, digest });
    expect(SkillCopyResponse.parse(await res.json()).to).toBe(to);
    expectWhole(to);
  });
});
