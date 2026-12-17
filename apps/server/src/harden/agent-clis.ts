import type { HardenSettings } from "@codeden/contracts";
import { conflict } from "../services/errors";

/**
 * Which agent CLIs a session may start on, and whether they may use a repository's own agent
 * config, as CodeHarden has it (Settings › General › Agent CLIs).
 *
 * Upstream's next version adds Antigravity CLI as a provider, on as soon as it is installed, and
 * the CLI reads the workspace's `.agents/` settings, hooks and MCP config. CodeHarden keeps it
 * off until a person turns it on, and asks before it uses a repository's config (the runner's
 * side is `packages/providers/src/harden/workspace-config.ts`). Both are read where every start
 * and resume builds its options (`sessions/launcher.ts`, `sessionOptions`); before upstream had
 * Antigravity, no session names it and nothing changes.
 */

type AgentCliSettings = Pick<HardenSettings, "antigravity" | "antigravityWorkspaceConfig">;

/** The providers CodeHarden keeps off until a person turns them on, with their setting. */
const OFF_UNTIL_ON = { antigravity: "antigravity" } as const satisfies Record<
  string,
  keyof AgentCliSettings
>;

export const HARDEN_ANTIGRAVITY_OFF =
  "Antigravity CLI is off in CodeHarden. Turn it on in Settings › General › Agent CLIs, or start the session with another provider.";

/** Refuses a start or resume on a provider that is off. No settings (a test): the defaults. */
export function hardenProviderGate(provider: string, settings: AgentCliSettings | undefined): void {
  const key = OFF_UNTIL_ON[provider as keyof typeof OFF_UNTIL_ON];
  if (key && settings?.[key] !== true) throw conflict(HARDEN_ANTIGRAVITY_OFF, "provider_off");
}

/** What a session's options carry for the runner: the person's allowance, when given. */
export function hardenSessionOptions(settings: AgentCliSettings | undefined): {
  hardenWorkspaceConfig?: true;
} {
  return settings?.antigravityWorkspaceConfig === true ? { hardenWorkspaceConfig: true } : {};
}
