import { SettingRow, SettingsSection, useSettings } from "@/components/settings/settings-ui";
import { Switch } from "@/components/ui/switch";

/**
 * Settings › General: Antigravity CLI as a provider, and whether agent CLIs may use a
 * repository's own agent config (`settings.harden.antigravity`, `antigravityWorkspaceConfig`).
 * Both start off in CodeHarden. Only the computer running CodeHarden can change them.
 */
export function AgentClisSettingsSection() {
  const { settings, update } = useSettings();
  const { antigravity, antigravityWorkspaceConfig } = settings.harden;
  return (
    <SettingsSection
      title="Agent CLIs"
      description="Which agent CLIs sessions may start on, and what they may read from a repository. Off until you turn them on. Only the computer running CodeHarden can change these."
    >
      <SettingRow
        label="Antigravity CLI"
        help="When on, sessions may start on Antigravity CLI once it is installed and signed in. When off, no session starts on it."
      >
        <Switch
          aria-label="Antigravity CLI"
          checked={antigravity}
          onCheckedChange={(v) => update({ harden: { antigravity: v } })}
        />
      </SettingRow>
      <SettingRow
        label="Use a repository's own agent config"
        help="A repository can carry agent config (.agents/settings.json, hooks.json, mcp_config.json) that changes an agent CLI's permissions, runs hooks and starts MCP servers. When off, a session doesn't start in a workspace that has it and says which files it found. Turn this on only for repositories whose config you trust."
      >
        <Switch
          aria-label="Use a repository's own agent config"
          checked={antigravityWorkspaceConfig}
          onCheckedChange={(v) => update({ harden: { antigravityWorkspaceConfig: v } })}
        />
      </SettingRow>
    </SettingsSection>
  );
}
