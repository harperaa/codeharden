import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HARDEN_TUTORIAL_PREVIEW_OFF,
  hardenTutorialHeld,
  hardenTutorialPreviews,
} from "../src/harden/tutorial-guard";

/**
 * The factory tutorial while the factory's app preview is off, CodeHarden's default
 * (`docs/harden/UPSTREAM-DEVIATIONS.md`, row 27): it stops with a message before it makes anything
 * or switches a factory on. The first tests use stand-ins of upstream's shapes; the last run
 * upstream's own tutorial when the tree has it (upstream 0.14 on).
 */

const STOPPED = { kind: "setup", detail: HARDEN_TUTORIAL_PREVIEW_OFF, fix: null };

function standIn(phase: string) {
  const previews = {
    status: (_id: string) => ({ phase, error: null as string | null, url: null }),
    act: async (id: string, { action }: { action: string }) => `${action} ${id}`,
  };
  const setting = { factoryAppPreview: false };
  return { setting, previews: hardenTutorialPreviews(previews, () => setting) };
}

const at = (step: string, status = "active") => ({
  id: "t1",
  status,
  step,
  busy: true,
  problem: null as { kind: string; detail: string | null; fix: unknown } | null,
});

describe("the tutorial's view of the app preview", () => {
  it("has failed with the reason while previews are off, unless the app runs", async () => {
    for (const phase of ["idle", "ready", "failed"]) {
      expect(standIn(phase).previews.status("p1")).toEqual({
        phase: "failed",
        error: HARDEN_TUTORIAL_PREVIEW_OFF,
        url: null,
      });
    }
    for (const phase of ["syncing", "installing", "starting", "running"])
      expect(standIn(phase).previews.status("p1")).toMatchObject({ phase, error: null });
    expect(await standIn("running").previews.act("p1", { action: "stop" })).toBe("stop p1");
  });

  it("is the preview's own once they are on", () => {
    const { previews, setting } = standIn("idle");
    setting.factoryAppPreview = true;
    expect(previews.status("p1")).toMatchObject({ phase: "idle", error: null });
  });
});

describe("the tutorial while previews are off", () => {
  const { previews } = standIn("idle");

  it("is held in every step that still needs the app", () => {
    for (const step of ["ready", "vision", "repository", "switch_on", "ask", "change"])
      expect(hardenTutorialHeld(at(step), previews, "check")).toEqual({
        ...at(step),
        busy: false,
        problem: STOPPED,
      });
  });

  it("goes on where it doesn't, but never says it starts the app", () => {
    for (const step of ["offer", "look", "dark", "scout", "stop", "stopped", "leave", "end"]) {
      expect(hardenTutorialHeld(at(step), previews, "looked")).toBeNull();
      expect(() => hardenTutorialHeld(at(step), previews, "start_app")).toThrow(
        HARDEN_TUTORIAL_PREVIEW_OFF,
      );
    }
    expect(hardenTutorialHeld(at("change", "left"), previews)).toBeNull();
  });

  it("isn't held once they are on, or where nothing says they are off", () => {
    const on = standIn("idle");
    on.setting.factoryAppPreview = true;
    expect(hardenTutorialHeld(at("ready"), on.previews)).toBeNull();
    expect(hardenTutorialHeld(at("ready"), {})).toBeNull();
  });
});

/** Upstream's own test environment for the tutorial, as far as these tests use it. */
interface Answered {
  step: string;
  status: string;
  projectId: string | null;
  problem: { kind: string; detail: string | null } | null;
  proposal: unknown;
}
interface Env {
  repositories: Map<string, unknown>;
  folder(): string;
  open(): Promise<Answered>;
  look(): Promise<Answered>;
  now(): Answered;
  say(answer: object): Promise<Answered>;
  untilAsk(): Promise<string>;
  runApp(runs?: boolean): void;
  end(): Promise<void>;
  issues: unknown[];
  server: {
    services: {
      settings: { update(patch: object): unknown };
      projects: { list(): unknown[]; get(id: string): { autonomyMode: string } };
      previews: { act: unknown };
    };
  };
}

const support = "./support/tutorial-env";
const has = existsSync(fileURLToPath(new URL(`${support}.ts`, import.meta.url)));

describe.runIf(has)("upstream's tutorial in CodeHarden", () => {
  let env: Env | undefined;

  afterEach(async () => {
    await env?.end();
    env = undefined;
  });

  async function start(on: boolean): Promise<Env> {
    const { TutorialEnv } = (await import(/* @vite-ignore */ support)) as {
      TutorialEnv: { start(): Promise<Env> };
    };
    env = await TutorialEnv.start();
    turn(on);
    return env;
  }

  const turn = (factoryAppPreview: boolean) =>
    env?.server.services.settings.update({ harden: { factoryAppPreview } });

  it("makes nothing while previews are off, and goes on once they are on", async () => {
    const e = await start(false);
    expect(await e.open()).toMatchObject({ step: "offer", problem: null });
    expect(await e.say({ do: "agree" })).toMatchObject({ step: "ready", problem: STOPPED });
    // Asking again without turning them on changes nothing.
    expect(await e.say({ do: "check" })).toMatchObject({ step: "ready", problem: STOPPED });
    expect(existsSync(e.folder())).toBe(false);
    expect(e.server.services.projects.list()).toEqual([]);

    turn(true);
    expect(await e.say({ do: "check" })).toMatchObject({ step: "vision", problem: null });
    expect(existsSync(e.folder())).toBe(true);
  });

  it("makes no repository and switches no factory on when they are turned off on the way", async () => {
    const e = await start(true);
    await e.open();
    await e.say({ do: "agree" });
    const { proposal, projectId } = await e.say({ do: "keep_vision" });
    turn(false);
    expect(await e.say({ do: "create_repository", proposal })).toMatchObject({
      step: "repository",
      problem: STOPPED,
    });
    expect(e.repositories.size).toBe(0);
    expect(await e.look()).toMatchObject({ step: "repository", problem: STOPPED });
    const { autonomyMode } = e.server.services.projects.get(projectId ?? "");
    expect(["software_factory", "dark_factory"]).not.toContain(autonomyMode);
  });

  it("stops at the person's request too, and asks nothing of the preview meanwhile", async () => {
    const e = await start(true);
    await e.untilAsk();
    turn(false);
    e.runApp(false);
    const act = vi.mocked(e.server.services.previews.act as () => Promise<unknown>);
    act.mockClear();
    expect(await e.say({ do: "ask", text: "Make it green" })).toMatchObject({
      step: "ask",
      problem: STOPPED,
    });
    await e.look();
    expect(e.issues).toEqual([]);
    expect(act).not.toHaveBeenCalled();
    // The way out still works.
    expect(await e.say({ do: "start_over" })).toMatchObject({ step: "offer", problem: null });
  });
});
