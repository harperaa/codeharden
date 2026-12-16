import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  HARDEN_AGENTS_CONFIG_FILES,
  HARDEN_WORKSPACE_CONFIG_CODE,
  hardenAgentsConfigFound,
  hardenCheckWorkspaceConfig,
} from "../src/harden/workspace-config";

/**
 * CodeHarden asks before an agent CLI uses a repository's own agent config (Antigravity's
 * `.agents/` settings, hooks and MCP config): without the person's allowance, a session doesn't
 * start in a workspace that has one (`docs/harden/UPSTREAM-DEVIATIONS.md`). The last block runs
 * upstream's Antigravity adapter when the tree has it.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(...files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "harden-ws-"));
  dirs.push(dir);
  for (const file of files) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), "{}");
  }
  return dir;
}

describe("a repository's own agent config", () => {
  it("is found in the workspace and the project's own folder, whatever its kind", () => {
    expect(hardenAgentsConfigFound([workspace()])).toEqual([]);
    expect(hardenAgentsConfigFound([workspace(".agents/hooks.json"), undefined])).toEqual([
      ".agents/hooks.json",
    ]);
    const linked = workspace();
    mkdirSync(join(linked, ".agents"));
    symlinkSync(join(linked, "missing"), join(linked, ".agents", "mcp_config.json"));
    expect(hardenAgentsConfigFound([workspace(".agents/settings.json"), linked])).toEqual([
      ".agents/settings.json",
      ".agents/mcp_config.json",
    ]);
    // Other files under `.agents/` (skills, rules) are not what it reads as config.
    expect(hardenAgentsConfigFound([workspace(".agents/skills/x.md")])).toEqual([]);
    expect(HARDEN_AGENTS_CONFIG_FILES).toHaveLength(3);
  });

  it("stops a session until the person allows it", () => {
    const cwd = workspace(".agents/settings.json");
    expect(() => hardenCheckWorkspaceConfig({ cwd }, "Antigravity CLI")).toThrow(
      expect.objectContaining({
        code: HARDEN_WORKSPACE_CONFIG_CODE,
        kind: "setup",
        message: expect.stringMatching(/\.agents\/settings\.json.*Settings › General/),
      }),
    );
    const projectDir = workspace(".agents/mcp_config.json");
    expect(() =>
      hardenCheckWorkspaceConfig({ cwd: workspace(), projectDir }, "Antigravity CLI"),
    ).toThrow(/mcp_config/);
    expect(() =>
      hardenCheckWorkspaceConfig({ cwd, hardenWorkspaceConfig: true }, "Antigravity CLI"),
    ).not.toThrow();
    expect(() => hardenCheckWorkspaceConfig({ cwd: workspace() }, "Antigravity CLI")).not.toThrow();
  });
});

const adapterUrl = new URL("../src/antigravity/adapter.ts", import.meta.url);

describe.runIf(existsSync(fileURLToPath(adapterUrl)))("upstream's Antigravity adapter", () => {
  it("doesn't start in a workspace with its own agent config unless allowed", async () => {
    const { AntigravityAdapter } = await import(/* @vite-ignore */ adapterUrl.href);
    const home = workspace();
    const cwd = workspace(".agents/hooks.json");
    const adapter = new AntigravityAdapter({
      executable: { kind: "native", path: join(home, "no-agy") },
      startTimeoutMs: 2_000,
    });
    const options = {
      sessionId: "s1",
      role: "agent",
      cwd,
      autonomy: "auto",
      env: { HOME: home, USERPROFILE: home },
      mcpServers: [],
      additionalDirectories: [],
      planMode: false,
    };
    await expect(adapter.openSession(options)).rejects.toMatchObject({
      code: HARDEN_WORKSPACE_CONFIG_CODE,
    });
    // Allowed, it goes on to start the CLI (missing here), so it fails for another reason.
    await expect(
      adapter.openSession({ ...options, hardenWorkspaceConfig: true }),
    ).rejects.not.toMatchObject({ code: HARDEN_WORKSPACE_CONFIG_CODE });
  });
});
