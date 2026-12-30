import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertProviderLoaded, fallbackProvider } from "../src/mcp/tools/shared/provider-choices";
import type { AppServices } from "../src/services/container";
import type { ProviderChoice } from "../src/services/factory/sessions";

/**
 * Which provider a PM's tools start a session on (`mcp/tools/shared/provider-choices.ts`): an id
 * the runner hasn't loaded is refused, and with none named the project's default, then the
 * Settings default (or `auto`'s order) is taken, each only when it is ready.
 */

// A project folder without `.codeden/project.json`: only `defaultProvider` names its default.
const dir = mkdtempSync(join(tmpdir(), "codeden-provider-choices-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ready = (id: string, name = id): ProviderChoice => ({
  id,
  name,
  checked: true,
  runnable: true,
  reason: null,
  until: null,
  detail: null,
  fix: null,
  message: null,
});
const signedOut = (id: string, name = id): ProviderChoice => ({
  ...ready(id, name),
  runnable: false,
  reason: "not signed in",
  fix: { kind: "login", command: `${id} login` } as ProviderChoice["fix"],
});

function services(choices: ProviderChoice[], agentDefault = "auto"): AppServices {
  return {
    factory: { providerChoices: async () => choices },
    settings: { get: () => ({ providers: { agent: { provider: agentDefault } } }) },
  } as unknown as AppServices;
}
const project = (defaultProvider: string | null = null) => ({ defaultProvider, path: dir });

describe("assertProviderLoaded", () => {
  it("passes with no id, or while the runner reports no providers", async () => {
    await expect(assertProviderLoaded(services([ready("claude")]), null)).resolves.toBeUndefined();
    await expect(assertProviderLoaded(services([ready("claude")]), "")).resolves.toBeUndefined();
    await expect(assertProviderLoaded(services([]), "gemini")).resolves.toBeUndefined();
  });

  it("passes a loaded id, ready or not", async () => {
    const s = services([ready("claude"), signedOut("codex")]);
    await expect(assertProviderLoaded(s, "codex")).resolves.toBeUndefined();
  });

  it("refuses an id that isn't loaded, naming the loaded ones and their states", async () => {
    const s = services([ready("claude", "Claude Code"), signedOut("codex")]);
    await expect(assertProviderLoaded(s, "gemini")).rejects.toThrow(
      "Provider gemini is not available. Loaded providers: `claude` (Claude Code): ready; `codex`: not signed in, fix: `codex login`.",
    );
  });
});

describe("fallbackProvider", () => {
  it("is undefined while the runner reports no providers", async () => {
    await expect(fallbackProvider(services([]), project("claude"))).resolves.toBeUndefined();
  });

  it("takes the project's default when it is ready", async () => {
    const s = services([ready("claude"), ready("codex")], "claude");
    await expect(fallbackProvider(s, project("codex"))).resolves.toBe("codex");
  });

  it("takes the Settings default when the project has none, or its default isn't ready", async () => {
    const s = services([ready("claude"), signedOut("codex")], "claude");
    await expect(fallbackProvider(s, project())).resolves.toBe("claude");
    await expect(fallbackProvider(s, project("codex"))).resolves.toBe("claude");
    await expect(fallbackProvider(s, project("gemini"))).resolves.toBe("claude");
  });

  it("with auto, takes the first ready provider in auto's order", async () => {
    const loaded = [ready("fake"), ready("codex"), signedOut("claude")];
    await expect(fallbackProvider(services(loaded, "auto"), project())).resolves.toBe("codex");
    const onlyOther = [ready("fake"), signedOut("claude")];
    await expect(fallbackProvider(services(onlyOther, "auto"), project())).resolves.toBe("fake");
  });

  it("refuses when none is ready, naming what was tried", async () => {
    const s = services([signedOut("claude", "Claude Code"), signedOut("codex")], "codex");
    const error = await fallbackProvider(s, project("claude")).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    const text = (error as Error).message;
    expect(text).toContain(
      "the project's default provider, `claude` (Claude Code), is not signed in, fix: `claude login`",
    );
    expect(text).toContain(
      "the default provider for agents in Settings, `codex`, is not signed in",
    );
    expect(text).toContain("Loaded providers: `claude` (Claude Code): not signed in");
  });

  it("names the Settings default only when it differs from the project's", async () => {
    const s = services([signedOut("claude")], "claude");
    const text = await fallbackProvider(s, project("claude")).catch((e: Error) => e.message);
    expect(text).toContain("the project's default provider, `claude`");
    expect(text).not.toContain("in Settings");
  });

  it("says when auto found nothing ready, and when a default isn't loaded", async () => {
    const auto = await fallbackProvider(services([signedOut("claude")], "auto"), project()).catch(
      (e: Error) => e.message,
    );
    expect(auto).toContain(
      "the default for agents in Settings is auto and no loaded provider is ready",
    );
    expect(auto).not.toContain("project's default");
    const missing = await fallbackProvider(
      services([signedOut("claude")], "gemini"),
      project(),
    ).catch((e: Error) => e.message);
    expect(missing).toContain(
      "the default provider for agents in Settings, `gemini`, isn't loaded",
    );
  });
});
