import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentConfigFile } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileEntry } from "../src/services/agent-config/discovery";
import {
  MAX_REFERENCE_DEPTH,
  parseReferences,
  type ReferenceRoots,
  resolveReference,
  withReferences,
} from "../src/services/agent-config/references";

const targets = (text: string) => parseReferences(text).map((r) => `${r.via}:${r.target}`);

describe("parseReferences", () => {
  it("reads @imports and links to local Markdown files, line by line, a line's links first", () => {
    expect(
      targets("Read @docs/a.md first, then [the guide](docs/guide.md) and @B.MARKDOWN.\n@z.md"),
    ).toEqual(["link:docs/guide.md", "import:docs/a.md", "import:B.MARKDOWN", "import:z.md"]);
  });

  it("reads reference-style definitions and angle-bracket destinations with a title", () => {
    expect(targets('[guide]: ./guide.md "The guide"\n[x](<other.md> "t")')).toEqual([
      "link:./guide.md",
      "link:other.md",
    ]);
  });

  it("drops anchors and queries and decodes the path, keeping a malformed escape as written", () => {
    expect(targets("[a](my%20notes.md#part) [b](b.md?x=1) [c](bad%E0%A4%A.md)")).toEqual([
      "link:my notes.md",
      "link:b.md",
      "link:bad%E0%A4%A.md",
    ]);
  });

  it("ignores URLs, anchors, protocol-relative links and files that aren't Markdown", () => {
    expect(
      targets(
        "[w](https://example.com/a.md) [m](mailto:a@b.md) [h](#top) [p](//host/a.md) [t](notes.txt) @notes.txt @a.mdx",
      ),
    ).toEqual([]);
  });

  it("ignores paths inside code spans and fenced blocks, closing a fence only with a long enough one", () => {
    const text = [
      "Inline `@span.md` and ``[x](double.md)`` are code.",
      "````",
      "@fenced.md",
      "```",
      "@still-fenced.md",
      "````",
      "~~~",
      "[x](tilde.md)",
      "~~~",
      "@after.md",
    ].join("\n");
    expect(targets(text)).toEqual(["import:after.md"]);
  });

  it("needs a space or line start before @, so emails and words with @ are not imports", () => {
    expect(targets("mail me@notes.md or (@paren.md) but\n@start.md")).toEqual(["import:start.md"]);
  });

  it("strips trailing punctuation from an import, and doesn't read a link's text as an import", () => {
    expect(targets("See @a.md, @b.md). @c.md** and [@d.md](e.md)")).toEqual([
      "link:e.md",
      "import:a.md",
      "import:b.md",
      "import:c.md",
    ]);
  });
});

describe("resolveReference", () => {
  const roots: ReferenceRoots = {
    home: "/home/me",
    project: { id: "p1", path: "/work/app", autoMemoryDir: "/home/me/.claude/projects/x/memory" },
  };
  const from = "/work/app/docs/CLAUDE.md";

  it("places ~/ imports in the home folder, but not ~/ links", () => {
    expect(resolveReference(from, { via: "import", target: "~/notes.md" }, roots)).toBe(
      "/home/me/notes.md",
    );
    expect(resolveReference(from, { via: "link", target: "~/notes.md" }, roots)).toBeNull();
  });

  it("places a /-rooted link in the project, only from a file inside it", () => {
    expect(resolveReference(from, { via: "link", target: "/README.md" }, roots)).toBe(
      "/work/app/README.md",
    );
    expect(
      resolveReference("/home/me/CLAUDE.md", { via: "link", target: "/README.md" }, roots),
    ).toBeNull();
    expect(
      resolveReference(from, { via: "link", target: "/README.md" }, { ...roots, project: null }),
    ).toBeNull();
  });

  it("takes an absolute import as written, normalised", () => {
    expect(resolveReference(from, { via: "import", target: "/etc/../opt/a.md" }, roots)).toBe(
      "/opt/a.md",
    );
  });

  it("places a relative path against the referencing file's folder", () => {
    expect(resolveReference(from, { via: "link", target: "../x/y.md" }, roots)).toBe(
      "/work/app/x/y.md",
    );
    expect(resolveReference(from, { via: "import", target: "z.md" }, roots)).toBe(
      "/work/app/docs/z.md",
    );
  });
});

describe.skipIf(process.platform === "win32")("withReferences", () => {
  let base: string;
  let roots: ReferenceRoots;
  let project: string;
  let home: string;

  const put = (path: string, text = "") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "codeden-refs-")));
    home = join(base, "home");
    project = join(base, "app");
    const autoMemoryDir = join(home, ".claude", "projects", "app", "memory");
    roots = { home, project: { id: "p1", path: project, autoMemoryDir } };

    put(
      join(project, "CLAUDE.md"),
      [
        "Start with @docs/a.md and [the guide](docs/guide.md).",
        "Again @docs/a.md (listed once).",
        `Personal: @~/notes.md. Memory: @${join(autoMemoryDir, "MEMORY.md")}`,
        "Broken: @docs/missing.md",
        "Escapes: @../outside.md @.git/hooks.md [abs](/docs/rooted.md)",
        "Linked out: @docs/link.md",
      ].join("\n"),
    );
    // A chain deeper than the import limit.
    put(join(project, "docs", "a.md"), "@b.md");
    put(join(project, "docs", "b.md"), "@c.md");
    put(join(project, "docs", "c.md"), "@d.md");
    put(join(project, "docs", "d.md"), "@e.md");
    put(join(project, "docs", "e.md"));
    // A cycle back to the memory file.
    put(join(project, "docs", "guide.md"), "Back to [the top](../CLAUDE.md).");
    put(join(project, "docs", "rooted.md"));
    put(join(project, ".git", "hooks.md"));
    put(join(base, "outside.md"));
    put(join(base, "secret.md"));
    symlinkSync(join(base, "secret.md"), join(project, "docs", "link.md"));
    put(join(home, "notes.md"));
    put(join(autoMemoryDir, "MEMORY.md"));
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const memory = (): AgentConfigFile =>
    fileEntry({ root: "project", dir: project, projectId: "p1" }, join(project, "CLAUDE.md"), {
      provider: "claude",
      kind: "memory",
      scope: "project",
    });

  const byPath = (files: AgentConfigFile[]) =>
    new Map(files.map((f) => [`${f.root}:${f.path}`, f]));

  it("lists referenced files under their roots, once each, missing ones included", () => {
    const files = withReferences([memory()], roots);
    const top = files[0];
    expect(top?.references?.map((r) => `${r.via}:${r.root}:${r.path}`)).toEqual([
      "link:project:docs/guide.md",
      "import:project:docs/a.md",
      "import:home:notes.md",
      "import:auto_memory:MEMORY.md",
      "import:project:docs/missing.md",
      "link:project:docs/rooted.md",
    ]);
    const listed = byPath(files);
    expect(listed.get("home:notes.md")).toMatchObject({
      kind: "reference",
      scope: "user",
      projectId: "p1",
      exists: true,
    });
    expect(listed.get("auto_memory:MEMORY.md")).toMatchObject({ scope: "local", projectId: "p1" });
    expect(listed.get("project:docs/missing.md")).toMatchObject({ exists: false });
  });

  it("never lists a file outside the roots, inside .git, or reached through a link out", () => {
    const paths = withReferences([memory()], roots).map((f) => f.absolutePath);
    expect(paths).not.toContain(join(base, "outside.md"));
    expect(paths).not.toContain(join(project, ".git", "hooks.md"));
    expect(paths).not.toContain(join(project, "docs", "link.md"));
    expect(paths).not.toContain(join(base, "secret.md"));
  });

  it(`follows references ${MAX_REFERENCE_DEPTH} hops deep and no further`, () => {
    const listed = byPath(withReferences([memory()], roots));
    expect(listed.get("project:docs/a.md")?.references?.[0]?.path).toBe("docs/b.md");
    expect(listed.get("project:docs/b.md")?.references?.[0]?.path).toBe("docs/c.md");
    expect(listed.get("project:docs/c.md")?.references?.[0]?.path).toBe("docs/d.md");
    // d is listed as c's reference but is past the limit, so it isn't scanned.
    expect(listed.get("project:docs/d.md")?.references).toBeUndefined();
    expect(listed.has("project:docs/e.md")).toBe(false);
  });

  it("stops at a cycle, pointing back at the file already listed", () => {
    const files = withReferences([memory()], roots);
    const guide = byPath(files).get("project:docs/guide.md");
    expect(guide?.references).toEqual([
      { root: "project", projectId: "p1", path: "CLAUDE.md", via: "link" },
    ]);
    expect(files.filter((f) => f.path === "CLAUDE.md")).toHaveLength(1);
  });

  it("with via: import, follows imports only", () => {
    const files = withReferences([memory()], roots, { via: "import" });
    expect(files[0]?.references?.every((r) => r.via === "import")).toBe(true);
    expect(byPath(files).has("project:docs/guide.md")).toBe(false);
  });

  it("leaves the given files as they were", () => {
    const given = memory();
    withReferences([given], roots);
    expect(given.references).toBeUndefined();
  });

  it("doesn't scan a memory file whose root isn't known", () => {
    const files = withReferences([memory()], { home, project: null });
    expect(files).toHaveLength(1);
    expect(files[0]?.references).toBeUndefined();
  });
});
