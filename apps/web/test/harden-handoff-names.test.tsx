import { HARDEN_HANDOFF_TEXT, type HardenHandoffChanges } from "@codeden/contracts";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  defaultTicks,
  HandoffChangesList,
  needsOwnTick,
} from "@/components/harden/sandboxes/handoff-changes";

/**
 * The handoff's list (final review of the fixes, minor 9): a name with invisible or
 * bidirectional-text characters is shown escaped and left out until ticked on its own, like a
 * credential-looking file; a link, a submodule and a nested repository say what the commit takes
 * of them.
 */

const RLO = String.fromCharCode(0x202e);
const spoof = `invoice${RLO}fdp.sh`;

const listing: HardenHandoffChanges = {
  files: [
    {
      path: "app.txt",
      from: null,
      kind: "modified",
      form: "file",
      credential: false,
      oddName: false,
    },
    { path: spoof, from: null, kind: "untracked", form: "file", credential: false, oddName: true },
    {
      path: "latest",
      from: null,
      kind: "untracked",
      form: "symlink",
      credential: false,
      oddName: false,
    },
    {
      path: "lib",
      from: null,
      kind: "added",
      form: "submodule",
      credential: false,
      oddName: false,
    },
    {
      path: "vendor/",
      from: null,
      kind: "untracked",
      form: "repository",
      credential: false,
      oddName: false,
    },
    {
      path: ".envrc",
      from: null,
      kind: "untracked",
      form: "file",
      credential: true,
      oddName: false,
    },
  ],
  truncated: false,
  fingerprint: "b".repeat(64),
  woke: false,
};

describe("the handoff list's odd names and forms", () => {
  it("leaves odd names and credentials unticked, and sends both as ticked on their own", () => {
    const ticked = defaultTicks(listing);
    expect([...ticked].sort()).toEqual(["app.txt", "latest", "lib", "vendor/"]);
    expect(listing.files.filter(needsOwnTick).map((f) => f.path)).toEqual([spoof, ".envrc"]);
  });

  it("shows an odd name escaped, and says what a link, a submodule and a repository take", () => {
    render(
      <HandoffChangesList
        changes={listing}
        ticked={defaultTicks(listing)}
        onToggle={() => undefined}
        disabled={false}
      />,
    );
    const list = screen.getByTestId("handoff-changes");
    expect(list.textContent).toContain("invoice\\u{202E}fdp.sh");
    expect(list.textContent).not.toContain(RLO);
    expect(list.textContent).toContain(HARDEN_HANDOFF_TEXT.oddNameLeftOut);
    expect(screen.getByTestId("handoff-form-latest").textContent).toBe(HARDEN_HANDOFF_TEXT.symlink);
    expect(screen.getByTestId("handoff-form-lib").textContent).toBe(HARDEN_HANDOFF_TEXT.submodule);
    expect(screen.getByTestId("handoff-form-vendor/").textContent).toBe(
      HARDEN_HANDOFF_TEXT.repository,
    );
    expect(screen.getByTestId("handoff-left-out").textContent).toContain("invoice\\u{202E}fdp.sh");
    expect(screen.getByTestId("handoff-left-out").textContent).toContain(".envrc");
  });

  it("shows no-break spaces, combining marks, tags and variation selectors escaped (nit 10)", () => {
    const names = [
      `my${String.fromCharCode(0x00a0)}notes.txt`,
      `cafe${String.fromCharCode(0x0301)}.md`,
      `run${String.fromCodePoint(0xe0041)}.sh`,
      `a${String.fromCharCode(0xfe0f)}.txt`,
    ];
    const odd: HardenHandoffChanges = {
      ...listing,
      files: names.map((path) => ({
        path,
        from: null,
        kind: "untracked",
        form: "file",
        credential: false,
        oddName: true,
      })),
    };
    expect(defaultTicks(odd).size).toBe(0);
    render(
      <HandoffChangesList
        changes={odd}
        ticked={defaultTicks(odd)}
        onToggle={() => undefined}
        disabled={false}
      />,
    );
    const text = screen.getByTestId("handoff-changes").textContent ?? "";
    for (const shown of [
      "my\\u{00A0}notes.txt",
      "cafe\\u{0301}.md",
      "run\\u{E0041}.sh",
      "a\\u{FE0F}.txt",
    ]) {
      expect(text).toContain(shown);
    }
    for (const name of names) expect(text).not.toContain(name);
  });
});
