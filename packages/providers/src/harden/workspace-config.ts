import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { ProviderSessionError } from "../adapter";

/**
 * A repository's own agent config, which an agent CLI reads from the workspace it starts in.
 * Antigravity CLI (upstream 0.13 on) reads these: its permissions, hooks it runs and MCP servers
 * it starts. Anyone who can commit to the repository (or open a pull request a session checks
 * out) chooses them.
 *
 * CodeHarden asks before an agent CLI uses them: unless the person allowed it
 * (`Settings.harden.antigravityWorkspaceConfig`, sent as `SessionOptions.hardenWorkspaceConfig`),
 * the session doesn't start in a workspace that has one, and the message names the files and
 * how to allow them. Nothing here imports upstream's Antigravity adapter, so the module is valid
 * on either side of the sync; the sync's merge adds one line to the adapter's `openSession`.
 */
export const HARDEN_AGENTS_CONFIG_FILES = [
  ".agents/settings.json",
  ".agents/hooks.json",
  ".agents/mcp_config.json",
] as const;

export const HARDEN_WORKSPACE_CONFIG_CODE = "workspace_config_not_allowed";

/** Which of the files exist (as anything: a file, a folder, a link) in the given folders. */
export function hardenAgentsConfigFound(dirs: readonly (string | undefined)[]): string[] {
  const found = new Set<string>();
  for (const dir of dirs) {
    if (!dir) continue;
    for (const file of HARDEN_AGENTS_CONFIG_FILES) {
      try {
        lstatSync(join(dir, file));
        found.add(file);
      } catch {
        // Not there.
      }
    }
  }
  return [...found];
}

export function hardenWorkspaceConfigMessage(label: string, files: readonly string[]): string {
  return `This workspace has its own ${label} config (${files.join(", ")}), which can change its permissions, run hooks and start MCP servers. CodeHarden asks before ${label} uses it: check the files, then allow it in Settings › General › Agent CLIs › "Use a repository's own agent config", or start the session with another provider.`;
}

/**
 * Refuses to start a session in a workspace (or the project's own folder) that has the
 * repository's own agent config, unless the person allowed it.
 */
export function hardenCheckWorkspaceConfig(
  opts: Pick<SessionOptions, "cwd" | "projectDir" | "hardenWorkspaceConfig">,
  label: string,
): void {
  if (opts.hardenWorkspaceConfig === true) return;
  const files = hardenAgentsConfigFound([opts.cwd, opts.projectDir]);
  if (files.length === 0) return;
  throw new ProviderSessionError(
    HARDEN_WORKSPACE_CONFIG_CODE,
    hardenWorkspaceConfigMessage(label, files),
    "setup",
  );
}
