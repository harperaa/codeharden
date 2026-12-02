import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hardenPreviewHolds,
  PREVIEW_PROJECTS_FILE,
  releasedProjects,
  setProjectAutomatic,
} from "../src/harden/prod-preview/instance";
import { holdsPmWakes } from "../src/services/secure-foundation/quiet";

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "prod-preview-instance-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const preview = (home: string) => ({
  CODEDEN_HARDEN_PREVIEW_ID: "0123456789ab",
  CODEDEN_HARDEN_PREVIEW_HOME: home,
});

describe("automatic work from GitHub inside a preview", () => {
  it("is held for every project until a person turns it on there", () => {
    const env = preview(temp());
    expect(hardenPreviewHolds("p1", env)).toBe(true);
    setProjectAutomatic("p1", true, env);
    expect(hardenPreviewHolds("p1", env)).toBe(false);
    expect(hardenPreviewHolds("p2", env)).toBe(true);
    setProjectAutomatic("p1", false, env);
    expect(hardenPreviewHolds("p1", env)).toBe(true);
    expect(releasedProjects(env)).toEqual([]);
  });

  it("holds everything when its list can't be read, and nothing outside a preview", () => {
    const home = temp();
    writeFileSync(join(home, PREVIEW_PROJECTS_FILE), "{not json");
    expect(hardenPreviewHolds("p1", preview(home))).toBe(true);
    expect(hardenPreviewHolds("p1", { CODEDEN_HARDEN_PREVIEW_ID: "0123456789ab" })).toBe(true);
    expect(hardenPreviewHolds("p1", {})).toBe(false);
    expect(hardenPreviewHolds(null, preview(home))).toBe(false);
  });

  it("keeps a held project's manager from being woken or started", () => {
    const home = temp();
    vi.stubEnv("CODEDEN_HARDEN_PREVIEW_ID", "0123456789ab");
    vi.stubEnv("CODEDEN_HARDEN_PREVIEW_HOME", home);
    // A project in any mode: the hold comes before anything is read of it.
    const deps = {
      db: {} as never,
      projects: { get: () => ({ autonomyMode: "assisted" }) as never },
    };
    expect(holdsPmWakes(deps, "p1")).toBe(true);
    setProjectAutomatic("p1", true);
    expect(holdsPmWakes(deps, "p1")).toBe(false);
  });
});
