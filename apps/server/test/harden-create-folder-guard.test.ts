import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenInsideHome } from "../src/harden/create-folder-guard";
import { createDirectory } from "../src/services/files/fs-browser";
import { removeTree } from "./support/remove-tree";

/** CodeHarden: no new folder in the app's home, however its path is written. */

let root: string;
let home: string;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "harden-create-folder-")));
  home = join(root, "Data");
  mkdirSync(join(home, "Runner"), { recursive: true });
  mkdirSync(join(root, "projects"));
});

afterEach(() => removeTree(root));

describe("hardenInsideHome", () => {
  // The platform is given, so the comparison is the same on a disk that keeps case apart: there
  // the variant is missing and is resolved through its nearest existing folder.
  it("finds the home and paths inside it in any letter case where names ignore case", () => {
    for (const path of ["Data", "DATA", "data/Runner", "DATA/runner", "dAtA/not/there/yet"]) {
      expect(hardenInsideHome(home, join(root, path), "darwin"), path).toBe(true);
    }
  });

  it("leaves folders beside and above the home alone", () => {
    for (const path of ["projects", "PROJECTS/new", "Data-2", "DATABASE", "."]) {
      expect(hardenInsideHome(home, join(root, path), "darwin"), path).toBe(false);
    }
  });

  it("keeps names apart where the file system does", () => {
    const other = join(root, "elsewhere", "Data");
    expect(hardenInsideHome(other, join(root, "elsewhere", "DATA"), "linux")).toBe(false);
    expect(hardenInsideHome(other, join(other, "x"), "linux")).toBe(true);
  });

  it.skipIf(process.platform === "win32")("follows links, and refuses a broken one", () => {
    symlinkSync(home, join(root, "link"));
    symlinkSync(join(root, "nowhere"), join(root, "broken"));
    expect(hardenInsideHome(home, join(root, "link", "Runner"))).toBe(true);
    expect(hardenInsideHome(home, join(root, "broken"))).toBe(true);
  });
});

describe("createDirectory", () => {
  // Only a disk that ignores case has the variant as a folder; the test looks at the real one.
  it("refuses the home and a folder in it in another letter case", (ctx) => {
    if (!existsSync(join(root, "DATA"))) return ctx.skip();
    for (const parent of [join(root, "DATA"), join(root, "data", "RUNNER")]) {
      expect(() => createDirectory({ parent, name: "new" }, home), parent).toThrow(
        expect.objectContaining({ code: "protected_folder" }),
      );
    }
    expect(existsSync(join(home, "new"))).toBe(false);
    expect(existsSync(join(home, "Runner", "new"))).toBe(false);
  });

  it("still creates an ordinary folder", () => {
    const path = join(root, "projects", "new");
    expect(createDirectory({ parent: join(root, "projects"), name: "new" }, home)).toEqual({
      path,
    });
    expect(existsSync(path)).toBe(true);
  });
});
