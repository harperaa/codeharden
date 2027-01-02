import { join } from "node:path";
import type { ItemOf } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { CursorAdapter } from "../src/cursor/adapter";
import { cursorModelInfos, offeredModel } from "../src/cursor/models";
import { chunk, completedOf, fakeAcp, fakeAgent } from "./support/fake-acp";

const recorded = join(import.meta.dirname, "fixtures", "fake-acp", "cursor-session-models.json");
const recordedModels = [
  { id: "default[]", name: "Auto" },
  { id: "composer-2.5[fast=true]", name: "composer-2.5" },
  { id: "gpt-5.3-codex[reasoning=medium,fast=false]", name: "gpt-5.3-codex" },
  { id: "gemini-3.1-pro[]", name: "gemini-3.1-pro" },
  { id: "claude-sonnet-4-6[thinking=true,context=200k,effort=medium]", name: "claude-sonnet-4-6" },
  { id: "claude-opus-4-6[thinking=true,context=200k,effort=high]", name: "claude-opus-4-6" },
  { id: "claude-opus-4-5[thinking=true]", name: "claude-opus-4-5" },
  { id: "claude-sonnet-4[thinking=false,context=200k]", name: "claude-sonnet-4" },
  { id: "grok-4.6[effort=high,fast=true]", name: "grok-4.6" },
  { id: "grok-4.5[effort=high,fast=true]", name: "grok-4.5" },
];

const acp = fakeAcp();
const { logged, open, options } = acp;
const recordedEnv = { FAKE_ACP_SESSION_MODELS: recorded };

describe("Cursor model ids", () => {
  it("maps listed ids onto the ids a recorded session offers", () => {
    expect(offeredModel(recordedModels, "composer-2.5[fast=true]")).toBe("composer-2.5[fast=true]");
    expect(offeredModel(recordedModels, "composer-2.5")).toBe("composer-2.5[fast=true]");
    expect(offeredModel(recordedModels, "gemini-3.1-pro")).toBe("gemini-3.1-pro[]");
    expect(offeredModel(recordedModels, "auto")).toBe("default[]");
    expect(offeredModel(recordedModels, "gpt-5.3-codex-high")).toBe(
      "gpt-5.3-codex[reasoning=medium,fast=false]",
    );
    expect(offeredModel(recordedModels, "claude-4.6-sonnet-high")).toBe(
      "claude-sonnet-4-6[thinking=true,context=200k,effort=medium]",
    );
    expect(offeredModel(recordedModels, "claude-4.6-opus-high")).toBe(
      "claude-opus-4-6[thinking=true,context=200k,effort=high]",
    );
    expect(offeredModel(recordedModels, "claude-4.5-opus-high")).toBe(
      "claude-opus-4-5[thinking=true]",
    );
    expect(offeredModel(recordedModels, "claude-4-sonnet")).toBe(
      "claude-sonnet-4[thinking=false,context=200k]",
    );
    expect(offeredModel(recordedModels, "cursor-grok-4.6-high")).toBe(
      "grok-4.6[effort=high,fast=true]",
    );
    expect(offeredModel(recordedModels, "cursor-grok-4.5-high")).toBe(
      "grok-4.5[effort=high,fast=true]",
    );
    expect(offeredModel(recordedModels, "not-a-model")).toBeUndefined();
    expect(offeredModel([], "auto")).toBe("auto");
  });

  it("lists session models under the ids --list-models uses, so a saved choice still shows", () => {
    expect(cursorModelInfos(recordedModels).map((m) => m.id)).toEqual([
      "default",
      "auto",
      "composer-2.5",
      "gpt-5.3-codex",
      "gemini-3.1-pro",
      "claude-4.6-sonnet",
      "claude-4.6-opus",
      "claude-4.5-opus",
      "claude-4-sonnet",
      "grok-4.6",
      "grok-4.5",
    ]);
  });

  it("starts on a listed model such as auto when the session reports Cursor's own ids", async () => {
    const { session, adapter } = await open([], { model: "auto", env: recordedEnv });
    expect(session.resumeToken()).toBe("sess-1");
    expect(logged("session/set_config_option")[0]?.params).toMatchObject({
      configId: "model",
      value: "default[]",
    });
    expect(adapter.models().map((m) => m.id)).toContain("auto");
  });

  it("starts on an exact session id and on a listed id whose session id has a [...] suffix", async () => {
    await open([], { model: "composer-2.5[fast=true]", env: recordedEnv });
    expect(logged("session/set_config_option").at(-1)?.params.value).toBe(
      "composer-2.5[fast=true]",
    );

    await open([], { model: "composer-2.5", env: recordedEnv });
    expect(logged("session/set_config_option").at(-1)?.params.value).toBe(
      "composer-2.5[fast=true]",
    );
  });

  it("starts on a listed id whose session family uses another name", async () => {
    await open([], { model: "claude-4.6-sonnet-high", env: recordedEnv });
    expect(logged("session/set_config_option")[0]?.params.value).toBe(
      "claude-sonnet-4-6[thinking=true,context=200k,effort=medium]",
    );

    await open([], { model: "cursor-grok-4.6-high", env: recordedEnv });
    expect(logged("session/set_config_option").at(-1)?.params.value).toBe(
      "grok-4.6[effort=high,fast=true]",
    );
  });

  it("keeps the --list-models catalog after a session reports its own ids", async () => {
    const adapter = new CursorAdapter({ executable: fakeAgent });
    await adapter.refreshModels();
    expect(adapter.models().map((m) => m.id)).toEqual(["default", "auto", "gpt-5", "sonnet-4.5"]);
    const session = await adapter.openSession(
      options([], { model: "claude-4.6-sonnet-high", env: recordedEnv }),
    );
    try {
      expect(adapter.models().map((m) => m.id)).toEqual(["default", "auto", "gpt-5", "sonnet-4.5"]);
      expect(logged("session/set_config_option")[0]?.params.value).toBe(
        "claude-sonnet-4-6[thinking=true,context=200k,effort=medium]",
      );
    } finally {
      await session.close();
    }
  });

  it("starts on Cursor's default when the chosen id is unknown, and says so", async () => {
    const { reader } = await open([chunk("Still here.")], {
      model: "not-a-model",
      env: recordedEnv,
    });
    expect(logged("session/set_config_option")).toEqual([]);
    const notices = completedOf(await reader.turn("Go"), "notice") as ItemOf<"notice">[];
    expect(notices.map((n) => n.message)).toContain(
      "Cursor doesn't offer the model not-a-model here, so it runs another one.",
    );
  });

  it("sends the chosen id as it is when the agent reports no models", async () => {
    await open([], { model: "auto", env: { FAKE_ACP_NO_MODELS: "1" } });
    expect(logged("session/set_config_option")).toEqual([]);
    expect(logged("session/set_model")[0]?.params).toMatchObject({ modelId: "auto" });
  });
});
