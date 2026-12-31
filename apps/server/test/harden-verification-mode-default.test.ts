import { readdirSync, rmSync, writeFileSync } from "node:fs";
import type { Project } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createVerificationEnv, type VerificationEnv } from "./support/verification-env";

/**
 * Verification is on where nobody chose, and a person's choice is kept
 * (`docs/codeharden-verification-mode.md`, "On by default").
 */

let env: VerificationEnv;
afterEach(() => env.close());

const untouched = () => {
  env = createVerificationEnv({ untouched: true });
  return env;
};
/** Settings as versions before the dated choice wrote them. */
const legacy = (mode: boolean) => {
  const { settings } = env.service;
  settings.setProject("p1", { ...settings.project("p1"), mode, modeChosenAt: null });
};
const changed = (mode: boolean) =>
  env.service.db.append({
    projectId: "p1",
    at: "2026-11-02T10:00:00.000Z",
    kind: "mode.changed",
    payload: { mode, by: "person" },
  });

describe("verification on by default", () => {
  it("is on in a factory project nobody chose for, and verifies a pull request", async () => {
    untouched();
    expect(env.service.modeView("p1")).toMatchObject({ mode: true, chosen: false, active: true });
    await env.service.consider("p1", 7);
    await env.settle();
    expect(env.service.db.runs({ projectId: "p1" })).toHaveLength(1);
  });

  it("applies in the factory modes only", async () => {
    untouched();
    env.state.project = { ...env.state.project, autonomyMode: "assisted" };
    expect(env.service.modeView("p1")).toMatchObject({ mode: true, active: false });
    await env.settle();
    expect(env.state.told).toEqual([]);
  });

  it("isn't in effect in a factory whose work is kept on this computer", async () => {
    untouched();
    const { github: _none, ...rest } = env.state.project as Extract<Project, { kind: "github" }>;
    env.state.project = { ...rest, kind: "local" };
    const view = env.service.modeView("p1");
    expect(view).toMatchObject({ mode: true, active: false });
    expect(view.blocked).toMatch(/on GitHub/);
    expect(() => env.service.setMode("p1", true)).toThrow(/on GitHub/);
    // Its own pull requests send the same events; GitHub isn't asked about them.
    for (const type of ["pr.opened", "pr.merged"]) {
      env.service.onEvent(type, { projectId: "p1", number: 7 });
    }
    await env.settle();
    expect(env.service.db.runs({ projectId: "p1" })).toEqual([]);
    expect(env.state.told).toEqual([]);
    expect(env.state.viewerCalls).toBe(0);
  });

  it("keeps an off a person chose, across a restart", async () => {
    untouched();
    expect(env.service.setMode("p1", false)).toMatchObject({ mode: false, chosen: true });
    env.restart();
    expect(env.service.modeView("p1")).toMatchObject({ mode: false, chosen: true, active: false });
    await env.service.consider("p1", 7);
    await env.settle();
    expect(env.service.db.runs({ projectId: "p1" })).toEqual([]);
    expect(env.state.told).toEqual([]);
  });

  it("takes choosing what the default gives as a choice", () => {
    untouched();
    expect(env.service.setMode("p1", true)).toMatchObject({ mode: true, chosen: true });
    env.service.setMode("p1", true);
    expect(env.service.db.records({ kinds: ["mode.changed"] })).toHaveLength(1);
  });
});

describe("settings from before the choice was dated", () => {
  it("keeps an off that was switched off: the record says so", () => {
    untouched();
    changed(true);
    changed(false);
    legacy(false);
    expect(env.service.modeView("p1")).toMatchObject({ mode: false, chosen: true });
  });

  it("is on when other settings were stored and the mode was never touched", () => {
    untouched();
    legacy(false);
    expect(env.service.modeView("p1")).toMatchObject({ mode: true, chosen: false });
  });

  it("keeps an on", () => {
    untouched();
    legacy(true);
    expect(env.service.modeView("p1")).toMatchObject({ mode: true, chosen: true });
  });

  it("finds the off in a record that was set aside", async () => {
    untouched();
    changed(false);
    legacy(false);
    await env.service.startNew();
    expect(readdirSync(env.home).some((f) => f.includes(".set-aside-"))).toBe(true);
    expect(env.service.db.records({ kinds: ["mode.changed"] })).toEqual([]);
    expect(env.restart().modeView("p1")).toMatchObject({ mode: false, chosen: true });
  });

  it("switches nothing on while it can't be told", () => {
    untouched();
    legacy(false);
    const { file } = env.service.db;
    expect(env.service.db.records()).toEqual([]);
    env.service.db.close();
    writeFileSync(file, "not a database, just text ".repeat(50));
    expect(env.restart().modeView("p1")).toMatchObject({ mode: false, chosen: false });
  });
});

describe("settings that were lost", () => {
  const p1Off = () => {
    untouched();
    env.service.setMode("p1", false);
  };
  /** Any setting saved for another project writes the file anew. */
  const saveOther = () => {
    const { settings } = env.service;
    settings.setProject("p2", settings.project("p2"));
  };

  it("keeps a recorded off when the file was deleted", () => {
    p1Off();
    rmSync(env.service.settings.file);
    env.restart();
    expect(env.service.modeView("p1")).toMatchObject({ mode: false, chosen: true, active: false });
    saveOther();
    expect(env.service.modeView("p1")).toMatchObject({ mode: false, chosen: true });
  });

  it("keeps a recorded off when a file that couldn't be read is written anew", () => {
    p1Off();
    writeFileSync(env.service.settings.file, "{ not json");
    env.restart();
    expect(env.service.modeView("p1").mode).toBe(false);
    saveOther();
    expect(env.service.settings.problem()).toBeNull();
    expect(env.service.modeView("p1")).toMatchObject({ mode: false, chosen: true });
    // Nobody chose for the other one.
    expect(env.service.modeView("p2")).toMatchObject({ mode: true, chosen: false });
  });
});

describe("the message that it is on", () => {
  it("comes once per project, and says where to switch it off", async () => {
    untouched();
    await env.settle(3);
    env.restart();
    await env.settle(2);
    expect(env.state.told).toHaveLength(1);
    expect(env.state.told[0]).toMatchObject({ projectId: "p1" });
    expect(env.state.told[0]?.title).toMatch(/Verification is on/);
    expect(env.state.told[0]?.body).toMatch(/switch it off/);
    expect(env.state.told[0]?.body).toMatch(/review.*uses your provider quota/);
    // Telling isn't choosing.
    expect(env.service.modeView("p1")).toMatchObject({ mode: true, chosen: false });
  });

  it("doesn't come where a person chose", async () => {
    untouched();
    env.service.setMode("p1", true);
    await env.settle(2);
    expect(env.state.told).toEqual([]);
  });
});
