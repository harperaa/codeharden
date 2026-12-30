import { formatHardenVersion } from "@codeden/contracts";
import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import {
  AppWindow,
  Bell,
  Bot,
  Cpu,
  GitPullRequest,
  HardDrive,
  ImageIcon,
  Info,
  Keyboard,
  type LucideIcon,
  Mic,
  MonitorPlay,
  Settings2,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import { SectionLabel } from "@/components/common/bits";
import { DevPreviewLimitsSettings } from "@/components/harden/dev-preview/limits-settings";
import { hardenSandboxesSection } from "@/components/harden/sandboxes/section";
import {
  AutonomySettings,
  GeneralSettings,
  ProviderSettings,
  UtilitySettings,
} from "@/components/settings/sections-core";
import { DesktopSettings } from "@/components/settings/sections-desktop";
import { GithubSettings } from "@/components/settings/sections-github";
import { ImageSettings } from "@/components/settings/sections-images";
import { NotificationSettings } from "@/components/settings/sections-media";
import { NetworkSettings } from "@/components/settings/sections-network";
import { VoiceSettings } from "@/components/settings/sections-voice";
import { SettingsSection } from "@/components/settings/settings-ui";
import { StorageSettings } from "@/components/settings/storage";
import { UpdateCheck } from "@/components/settings/update-check";
import { Logo } from "@/components/shell/logo";
import { ShortcutList } from "@/components/shell/shortcuts";
import { WordmarkLine } from "@/components/shell/wordmark";
import { isMockMode } from "@/lib/api";
import { useCliUpdates } from "@/lib/cli-updates";
import { platform } from "@/lib/platform";
import { useSnapshot } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { PageHeader } from "./page-header";

function About() {
  // The server's versions (the web bundle's own may be older after a relabelled build).
  const versionLine = formatHardenVersion(useSnapshot().data);
  return (
    <SettingsSection title="About">
      {/* A narrow card (a phone, a squeezed column): the logo above the text, which keeps the width. */}
      <div className="@container">
        <div className="flex flex-col items-start gap-3 p-5 @[30rem]:flex-row @[30rem]:items-center @[30rem]:gap-4">
          <Logo className="size-10 @[30rem]:size-12" />
          <div className="min-w-0">
            <div className="text-[15px] font-semibold" data-testid="version-line">
              <WordmarkLine text={versionLine} />
            </div>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              A local-first harness for coding agents. Open source under the MIT license. No
              accounts, no telemetry.
            </p>
            <UpdateCheck />
            {isMockMode && (
              <p className="mt-1 text-2xs text-status-waiting">
                Running against the built-in mock server.
              </p>
            )}
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}

interface Section {
  id: string;
  label: string;
  icon: LucideIcon;
  render: () => ReactNode;
}

/** Grouped by what you came to change; phones show the same groups in the picker. */
const GROUPS: { label: string; sections: Section[] }[] = [
  {
    label: "CodeDen",
    sections: [
      { id: "general", label: "General", icon: Settings2, render: () => <GeneralSettings /> },
      {
        id: "notifications",
        label: "Notifications",
        icon: Bell,
        render: () => <NotificationSettings />,
      },
      { id: "voice", label: "Voice", icon: Mic, render: () => <VoiceSettings /> },
      {
        id: "shortcuts",
        label: "Keyboard shortcuts",
        icon: Keyboard,
        render: () => <ShortcutList />,
      },
      ...(platform.capabilities.osIntegration
        ? [
            {
              id: "desktop",
              label: "Desktop app",
              icon: AppWindow,
              render: () => <DesktopSettings />,
            },
          ]
        : []),
    ],
  },
  {
    label: "Agents",
    sections: [
      { id: "providers", label: "Providers", icon: Bot, render: () => <ProviderSettings /> },
      {
        id: "autonomy",
        label: "Permissions",
        icon: ShieldCheck,
        render: () => <AutonomySettings />,
      },
      { id: "utility", label: "Utility model", icon: Cpu, render: () => <UtilitySettings /> },
      { id: "images", label: "Image generation", icon: ImageIcon, render: () => <ImageSettings /> },
    ],
  },
  {
    label: "Connections",
    sections: [
      { id: "github", label: "GitHub", icon: GitPullRequest, render: () => <GithubSettings /> },
      {
        id: "network",
        label: "Network access",
        icon: Smartphone,
        render: () => <NetworkSettings />,
      },
      {
        id: "dev-previews",
        label: "Dev previews",
        icon: MonitorPlay,
        render: () => <DevPreviewLimitsSettings />,
      },
      hardenSandboxesSection,
      {
        id: "storage",
        label: "Storage & runners",
        icon: HardDrive,
        render: () => <StorageSettings />,
      },
    ],
  },
  {
    label: "Help",
    sections: [{ id: "about", label: "About", icon: Info, render: () => <About /> }],
  },
];
const SECTIONS = GROUPS.flatMap((g) => g.sections);

const navItem =
  "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10";

/**
 * Settings with a left section nav. Switching sections replaces the history entry, so Settings
 * stays one step in the history and ← (or the browser's Back) returns to the page it was opened
 * from, or to the start page when it was opened directly (#694).
 */
export function SettingsPage({ section }: { section: string }) {
  const { count } = useCliUpdates();
  const active = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const back = () => (canGoBack ? router.history.back() : void navigate({ to: "/" }));
  return (
    <>
      <PageHeader title="Settings" onBack={back} />
      {/* Phones: a section picker instead of the side nav. */}
      <div className="shrink-0 border-b border-border px-4 py-2 md:hidden">
        <select
          aria-label="Settings section"
          className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[13px]"
          value={active?.id}
          onChange={(e) =>
            void navigate({
              to: "/settings/$section",
              params: { section: e.target.value },
              replace: true,
            })
          }
          data-testid="settings-section-picker"
        >
          {GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                  {s.id === "providers" && count > 0
                    ? ` (${count} update${count === 1 ? "" : "s"})`
                    : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {/* The side nav's fork entry, which the picker's sections don't include. */}
        <Link
          to="/secure-foundation-setup"
          className="mt-2 flex h-10 items-center gap-2.5 px-1 text-[13px] text-muted-foreground"
        >
          <ShieldCheck className="size-4" /> Secure Foundation Setup
        </Link>
      </div>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Settings sections"
          className="hidden w-60 shrink-0 space-y-5 overflow-y-auto px-3 py-4 scroll-thin md:block"
        >
          {GROUPS.map((g) => (
            <div key={g.label} className="space-y-0.5">
              <SectionLabel className="px-2.5 pb-1">{g.label}</SectionLabel>
              {g.sections.map((s) => (
                <Link
                  key={s.id}
                  to="/settings/$section"
                  params={{ section: s.id }}
                  replace
                  aria-current={s.id === active?.id ? "page" : undefined}
                  className={cn(
                    navItem,
                    s.id === active?.id && "bg-accent font-medium text-foreground hover:bg-accent",
                  )}
                >
                  <s.icon className={cn("size-4", s.id === active?.id && "text-primary")} />
                  {s.label}
                  {s.id === "providers" && count > 0 && (
                    <span className="ml-auto text-xs text-status-waiting">
                      {count} update{count === 1 ? "" : "s"}
                    </span>
                  )}
                </Link>
              ))}
              {g.label === "Help" && (
                <>
                  <Link to="/setup" className={navItem}>
                    <Sparkles className="size-4" /> First-run setup
                  </Link>
                  <Link to="/secure-foundation-setup" className={navItem}>
                    <ShieldCheck className="size-4" /> Secure Foundation Setup
                  </Link>
                </>
              )}
            </div>
          ))}
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
          <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-8 sm:py-8">
            {active?.render()}
          </div>
        </div>
      </div>
    </>
  );
}
