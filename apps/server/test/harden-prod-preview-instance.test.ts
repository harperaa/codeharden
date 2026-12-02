import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hardenPreviewAssertOrchestration,
  hardenPreviewAssertProvider,
  hardenPreviewHolds,
  hardenPreviewHoldsOrchestrator,
  hardenPreviewProviderRefusal,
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

  it("holds the orchestrator's own wakes in a preview, and nothing outside one", () => {
    const deps = { db: {} as never, projects: { get: () => ({}) as never } };
    expect(hardenPreviewHoldsOrchestrator({ CODEDEN_HARDEN_PREVIEW_ID: "0123456789ab" })).toBe(
      true,
    );
    expect(hardenPreviewHoldsOrchestrator({})).toBe(false);
    expect(holdsPmWakes(deps, null)).toBe(false);
    vi.stubEnv("CODEDEN_HARDEN_PREVIEW_ID", "0123456789ab");
    expect(holdsPmWakes(deps, null)).toBe(true);
  });

  it("refuses an orchestrator's message to a held project's manager unless a person led the turn", () => {
    const env = preview(temp());
    expect(() => hardenPreviewAssertOrchestration("p1", false, env)).toThrow(
      /automatic work from GitHub is off here/,
    );
    expect(() => hardenPreviewAssertOrchestration("p1", true, env)).not.toThrow();
    setProjectAutomatic("p1", true, env);
    expect(() => hardenPreviewAssertOrchestration("p1", false, env)).not.toThrow();
    expect(() => hardenPreviewAssertOrchestration("p1", false, {})).not.toThrow();
  });

  it("runs only providers whose every tool call goes through the approval check", () => {
    const env = { CODEDEN_HARDEN_PREVIEW_ID: "0123456789ab" };
    const provider = (caps: Record<string, unknown>) =>
      ({ id: "x", displayName: "Some agent", capabilities: caps, models: [] }) as never;
    expect(
      hardenPreviewProviderRefusal(provider({ hardenClassifiesEveryCall: true }), env),
    ).toBeNull();
    for (const caps of [{}, { hardenClassifiesEveryCall: false }, { approvals: true }]) {
      expect(hardenPreviewProviderRefusal(provider(caps), env), JSON.stringify(caps)).toMatch(
        /Some agent can't run in a prod preview/,
      );
    }
    expect(hardenPreviewProviderRefusal(undefined, env)).toMatch(/only once its provider is ready/);
    expect(() => hardenPreviewAssertProvider(provider({}), env)).toThrow(
      /can't run in a prod preview/,
    );
    // Outside a preview nothing changes.
    expect(hardenPreviewProviderRefusal(provider({}), {})).toBeNull();
    expect(hardenPreviewProviderRefusal(undefined, {})).toBeNull();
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
