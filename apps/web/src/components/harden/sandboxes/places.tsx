import type {
  HardenDockerStatus,
  HardenSandboxesSettingsView,
  HardenSandboxProjectSettings,
  SandboxInstallScripts,
  SandboxNetworkMode,
} from "@codeden/contracts";
import { SettingRow, SettingsSection } from "@/components/settings/settings-ui";
import { ProjectProtection } from "./branch-protection";
import { DockerStateBadge } from "./state-badge";
import { memory } from "./use-sandboxes";

const select =
  "h-8 rounded-md border border-border bg-background px-2 text-xs disabled:cursor-not-allowed disabled:opacity-50";

/** The page's top: what it is for, where new sessions run by default, and the keychain. */
export function DefaultPlace({
  view,
  onChange,
}: {
  view: HardenSandboxesSettingsView;
  onChange: (backend: HardenSandboxesSettingsView["defaultBackend"]) => void;
}) {
  return (
    <SettingsSection
      title="Sandboxes"
      description={
        view.remote
          ? "Where agent sessions run. Credentials, turning a backend on and opening a sandbox's network are changed on the computer running the app; from here you can make them stricter, and stop and delete sandboxes."
          : "Where agent sessions run: this computer, a Docker container, or a cloud sandbox. Each session in a sandbox gets one of its own, cloned from GitHub."
      }
    >
      <SettingRow
        label="Where new sessions run by default"
        help="A project's own setting and the choice at the bottom of a new chat come first."
      >
        <select
          aria-label="Where new sessions run by default"
          className={select}
          value={view.defaultBackend}
          onChange={(e) =>
            onChange(e.target.value as HardenSandboxesSettingsView["defaultBackend"])
          }
          data-testid="sandbox-default"
        >
          {view.defaultChoices.map((c) => (
            <option key={c.backend} value={c.backend}>
              {c.label}
            </option>
          ))}
        </select>
      </SettingRow>
      {view.keychain === "memory" && (
        <p className="px-4 py-2 text-2xs text-status-waiting" data-testid="sandbox-keychain-memory">
          This computer's keychain couldn't be used: credentials are kept in memory until the app
          stops.
        </p>
      )}
    </SettingsSection>
  );
}

/** Upstream's Docker backend: its detect, and the fixed size every container gets. */
export function DockerSection({ docker }: { docker: HardenDockerStatus | undefined }) {
  return (
    <div data-testid="sandbox-docker">
      <SettingsSection
        title="Docker"
        description="A container per session on this computer, with the whole agent runner inside."
      >
        <SettingRow
          label="Status"
          help={
            docker && !docker.status.available
              ? [docker.status.reason, docker.status.fix].filter(Boolean).join(". ")
              : undefined
          }
        >
          {docker ? (
            <DockerStateBadge available={docker.status.available} version={docker.status.version} />
          ) : (
            <span className="text-xs text-muted-foreground">Checking…</span>
          )}
        </SettingRow>
        {docker && (
          <SettingRow label="Size" help="Fixed for every container.">
            <span className="text-xs" data-testid="sandbox-docker-limits">
              {docker.limits.cpus} vCPU · {memory(docker.limits.memoryMb)}
            </span>
          </SettingRow>
        )}
        {docker?.networkPolicy === "none" && (
          <SettingRow label="Network" help="Outbound network from containers isn't limited.">
            <span
              className="text-xs text-muted-foreground"
              data-testid="sandbox-network-unavailable"
            >
              Not available
            </span>
          </SettingRow>
        )}
      </SettingsSection>
    </div>
  );
}

const ON_THIS_COMPUTER = "Loosened on the computer running the app";

/**
 * Per-project overrides: a project's sandboxes' network, and whether package install scripts run
 * in them (§9.6). From another device only the stricter choices can be picked.
 */
export function ProjectOverrides({
  view,
  onChange,
}: {
  view: HardenSandboxesSettingsView;
  onChange: (projectId: string, patch: Partial<HardenSandboxProjectSettings>) => void;
}) {
  if (view.projects.length === 0) return null;
  const { remote } = view;
  return (
    <div data-testid="sandbox-projects">
      <SettingsSection
        title="Per project"
        description="Package install scripts in a project's sandboxes default to off for factory and automation sessions and on for sessions you start; the switch decides for all of them, the dev preview's prepare step included. Off skips a dependency's postinstall and native builds (npm, pnpm and Yarn); scripts run by name, such as npm run build, still run."
      >
        {view.projects.map(({ projectId, name, settings }) => (
          <div
            key={projectId}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            data-testid="sandbox-project"
          >
            <div className="min-w-0 max-w-md">
              <div className="text-[13.5px] font-medium">{name}</div>
              <ProjectProtection projectId={projectId} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-1.5">
                Network
                <select
                  aria-label={`Network for ${name}`}
                  className={select}
                  value={settings.network ?? ""}
                  onChange={(e) =>
                    onChange(projectId, {
                      network: (e.target.value || null) as SandboxNetworkMode | null,
                    })
                  }
                >
                  <option
                    value=""
                    disabled={remote && settings.network !== null}
                    title={remote ? ON_THIS_COMPUTER : undefined}
                  >
                    The backend's
                  </option>
                  <option value="restricted">Restricted</option>
                  <option
                    value="open"
                    disabled={remote && settings.network !== "open"}
                    title={remote ? ON_THIS_COMPUTER : undefined}
                  >
                    Open internet
                  </option>
                </select>
              </label>
              <label className="flex items-center gap-1.5">
                Install scripts
                <select
                  aria-label={`Install scripts for ${name}`}
                  className={select}
                  value={settings.installScripts ?? ""}
                  onChange={(e) =>
                    onChange(projectId, {
                      installScripts: (e.target.value || null) as SandboxInstallScripts | null,
                    })
                  }
                >
                  <option
                    value=""
                    disabled={remote && settings.installScripts !== null}
                    title={remote ? ON_THIS_COMPUTER : undefined}
                  >
                    Default
                  </option>
                  <option value="off">Off</option>
                  <option
                    value="on"
                    disabled={remote && settings.installScripts !== "on"}
                    title={remote ? ON_THIS_COMPUTER : undefined}
                  >
                    On
                  </option>
                </select>
              </label>
            </div>
          </div>
        ))}
      </SettingsSection>
    </div>
  );
}
