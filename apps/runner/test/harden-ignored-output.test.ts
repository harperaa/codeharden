import { describe, expect, it } from "vitest";
import { hardenIgnoredOutputHazard } from "../src/harden/ignored-output";

/**
 * Which ignored files a worktree may lose with its removal (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 * The entries are what `git ls-files --others --ignored --exclude-standard --directory` lists: a
 * wholly ignored folder once with a trailing `/`, an ignored file in a tracked folder by itself.
 */
describe("ignored files a worktree may lose", () => {
  it("allows whole ignored build-output folders, at any depth", () => {
    expect(
      hardenIgnoredOutputHazard([
        "node_modules/",
        "dist/",
        "packages/a/node_modules/",
        "apps/web/.next/",
        "target/",
        "",
      ]),
    ).toBeNull();
    expect(hardenIgnoredOutputHazard([])).toBeNull();
  });

  it("keeps a user's ignored file inside a folder with a build-output name", () => {
    // `build/` holds tracked scripts and an ignored local file: git lists the file alone.
    expect(hardenIgnoredOutputHazard(["build/local.json"])).not.toBeNull();
    expect(hardenIgnoredOutputHazard(["dist/", "node_modules/.env"])).not.toBeNull();
    expect(hardenIgnoredOutputHazard(["packages/a/dist/notes.md"])).not.toBeNull();
  });

  it("keeps ignored folders that aren't build output", () => {
    expect(hardenIgnoredOutputHazard(["data/"])).not.toBeNull();
    expect(hardenIgnoredOutputHazard(["build/", "secrets/"])).not.toBeNull();
    expect(hardenIgnoredOutputHazard([".env"])).not.toBeNull();
    // A build-output name in a parent folder doesn't make its own folder build output.
    expect(hardenIgnoredOutputHazard(["dist/data/"])).not.toBeNull();
  });
});
