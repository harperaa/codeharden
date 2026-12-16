import { PanelLoading } from "@/components/common/lazy-component";
import { BackendSection } from "./backend-section";
import { LedgerNotice } from "./ledger-notice";
import { SandboxLimitsSection } from "./limits-section";
import { LiveSandboxesSection } from "./live-section";
import { DefaultPlace, DockerSection, ProjectOverrides } from "./places";
import { ProviderSignInSection } from "./provider-sign-in";
import { SecurityHoldsSection } from "./security-holds-section";
import { useSandboxSettings, useSandboxStatus, useSaveSandboxSettings } from "./use-sandboxes";

/**
 * Settings › Sandboxes (`docs/codeharden-cloud-sandboxes.md` §7): where sessions run by
 * default, Docker, each cloud backend this server can drive, per-project overrides and every
 * sandbox of this install. Loaded on demand from Settings (`section.tsx`).
 */
export function SandboxesPage() {
  const settings = useSandboxSettings();
  const status = useSandboxStatus();
  const save = useSaveSandboxSettings();
  const view = settings.data;
  if (settings.error) {
    return (
      <p
        className="text-[13px] text-status-failed"
        role="alert"
        data-testid="harden-sandboxes-error"
      >
        The sandbox settings couldn't be loaded: {settings.error.message}
      </p>
    );
  }
  if (!view) return <PanelLoading />;
  return (
    <div data-testid="harden-sandboxes">
      <LedgerNotice ledger={status.data?.ledger} remote={view.remote} />
      <SecurityHoldsSection />
      <DefaultPlace view={view} onChange={save.setDefault} />
      <DockerSection docker={status.data?.docker} />
      {view.backends.map((info) => (
        <BackendSection
          key={info.backend}
          info={info}
          status={status.data?.backends.find((b) => b.backend === info.backend)}
          remote={view.remote}
          onChange={(patch) => save.setBackend(info.backend, patch)}
        />
      ))}
      <ProviderSignInSection />
      <ProjectOverrides view={view} onChange={save.setProject} />
      <LiveSandboxesSection />
      <SandboxLimitsSection />
    </div>
  );
}
