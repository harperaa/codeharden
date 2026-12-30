import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bumpRepository, nextVersion, releaseChangelog } from "./bump-version.mjs";
import { UNRELEASED_POINTER } from "./changes.mjs";

describe("nextVersion", () => {
  it("bumps patch, minor and major", () => {
    expect(nextVersion("0.4.0", "patch")).toBe("0.4.1");
    expect(nextVersion("0.4.9", "minor")).toBe("0.5.0");
    expect(nextVersion("0.4.9", "major")).toBe("1.0.0");
  });
});

describe("file edits", () => {
  const unreleased = `# Changelog\n\n## [Unreleased]\n\n${UNRELEASED_POINTER}\n\n`;

  it("refuses notes written under [Unreleased] instead of dropping them", () => {
    const text = `${unreleased}### Fixed\n\n- A bug.\n\n## [0.4.0] - 2026-11-08\n`;
    expect(() => releaseChangelog(text, "0.4.1", "2026-11-09", "- B.")).toThrow(
      /notes under ## \[Unreleased\]; move them into a fragment in changes\//,
    );
  });
});

describe("bumpRepository", () => {
  let root = "";
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const changelog = `# Changelog\n\n## [Unreleased]\n\n${UNRELEASED_POINTER}\n\n## [0.4.0] - 2026-11-08\n\n- Old.\n`;
  const read = (path) => readFileSync(join(root, path), "utf8");

  function makeRepo(cli, desktop, fragments = {}) {
    root = mkdtempSync(join(tmpdir(), "codeden-bump-"));
    for (const dir of ["apps/cli", "apps/desktop", "packages/contracts/src", "changes"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    writeFileSync(join(root, "apps/cli/package.json"), `{\n  "version": "${cli}"\n}\n`);
    writeFileSync(join(root, "apps/desktop/package.json"), `{\n  "version": "${desktop}"\n}\n`);
    writeFileSync(
      join(root, "packages/contracts/src/version.ts"),
      `export const SOURCE_VERSION = "${cli}";\n`,
    );
    writeFileSync(join(root, "CHANGELOG.md"), changelog);
    writeFileSync(join(root, "changes/README.md"), "# Changelog fragments\n");
    for (const [name, [section, body]] of Object.entries(fragments)) {
      writeFileSync(join(root, "changes", name), `---\nsection: ${section}\n---\n\n${body}\n`);
    }
  }

  const sample = {
    "80-fix.md": ["fixed", "- **Fixed.** B."],
    "75-new.md": ["added", "- **New.** A."],
    "77-more.md": ["added", "- **More.** C."],
  };
  const assembled = "### Added\n\n- **New.** A.\n- **More.** C.\n\n### Fixed\n\n- **Fixed.** B.";

  it("writes the new version everywhere and turns the fragments into its section", () => {
    makeRepo("0.4.0", "0.4.0", sample);
    expect(bumpRepository(root, "minor", "2026-11-09")).toEqual({
      version: "0.5.0",
      date: "2026-11-09",
      notes: assembled,
      fragments: ["changes/75-new.md", "changes/77-more.md", "changes/80-fix.md"],
    });
    expect(JSON.parse(read("apps/cli/package.json")).version).toBe("0.5.0");
    expect(JSON.parse(read("apps/desktop/package.json")).version).toBe("0.5.0");
    expect(read("packages/contracts/src/version.ts")).toContain('"0.5.0"');
    expect(read("CHANGELOG.md")).toBe(
      changelog.replace("## [0.4.0]", `## [0.5.0] - 2026-11-09\n\n${assembled}\n\n## [0.4.0]`),
    );
    expect(readdirSync(join(root, "changes"))).toEqual(["README.md"]);
  });

  it("writes nothing when a fragment is malformed", () => {
    makeRepo("0.4.0", "0.4.0", { ...sample, "81-bad.md": ["feature", "- X."] });
    expect(() => bumpRepository(root, "patch")).toThrow(/changes\/81-bad\.md: section/);
    expect(JSON.parse(read("apps/cli/package.json")).version).toBe("0.4.0");
    expect(readdirSync(join(root, "changes"))).toHaveLength(5);
  });

  it("refuses when the CLI and desktop versions disagree", () => {
    makeRepo("0.4.0", "0.3.0");
    expect(() => bumpRepository(root, "patch")).toThrow(/apps\/desktop is 0.3.0/);
  });
});
