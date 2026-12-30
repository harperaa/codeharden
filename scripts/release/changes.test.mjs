import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { assembleSection, readFragments, strayUnreleasedNotes } from "./changes.mjs";

const fragment = (section, body) => `---\nsection: ${section}\n---\n\n${body}\n`;
const note = (name, section, body) => ({ name, section, body });

describe("assembleSection", () => {
  it("groups fragments by section in a fixed order", () => {
    const notes = [
      note("a.md", "security", "- S."),
      note("b.md", "fixed", "- F."),
      note("c.md", "added", "- A."),
      note("d.md", "removed", "- R."),
      note("e.md", "changed", "- C."),
      note("f.md", "deprecated", "- D."),
    ];
    expect(assembleSection(notes)).toBe(
      "### Added\n\n- A.\n\n### Changed\n\n- C.\n\n### Deprecated\n\n- D.\n\n" +
        "### Removed\n\n- R.\n\n### Fixed\n\n- F.\n\n### Security\n\n- S.",
    );
  });
});

describe("readFragments", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("refuses files that would be skipped silently", () => {
    dir = mkdtempSync(join(tmpdir(), "codeden-changes-"));
    writeFileSync(join(dir, "73-note.txt"), fragment("fixed", "- A."));
    expect(() => readFragments(dir)).toThrow(/changes\/73-note\.txt: only \.md fragments/);
    rmSync(join(dir, "73-note.txt"));
    mkdirSync(join(dir, "nested.md"));
    expect(() => readFragments(dir)).toThrow(/changes\/nested\.md/);
  });
});

// The repository itself: what CI checks on every pull request.
describe("this repository", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

  it("has only well-formed fragments in changes/", () => {
    expect(() => readFragments(join(root, "changes"))).not.toThrow();
  });

  it("keeps CHANGELOG.md's [Unreleased] section to its pointer", () => {
    const stray = strayUnreleasedNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"));
    expect(
      stray,
      "Notes were added under ## [Unreleased] in CHANGELOG.md. Add a fragment in changes/ instead (see changes/README.md) and leave CHANGELOG.md as it is.",
    ).toBe("");
  });
});
