import type {
  DevPreviewBase,
  DevPreviewConfig,
  DevPreviewSandbox,
  DevPreviewState,
  Session,
} from "@codeden/contracts";
import type { PreviewTarget } from "@codeden/providers";
import type { PreviewHandle } from "./preview";
import { SandboxPreview } from "./sandbox-preview";

/** What a preview's state is built from, besides the preview itself. */
export interface StateParts {
  config: DevPreviewConfig | null;
  /** The PM thread's notice when its preview has no message of its own. */
  baseNote: string | null;
  base: DevPreviewBase | null;
  /** Where a session's preview would run when it isn't running yet; null on this computer. */
  sandbox: DevPreviewSandbox | null;
}

/** Why a running preview must stop now, or null: removed or changed settings, a gone session. */
export function stopReason(
  preview: PreviewHandle,
  config: DevPreviewConfig | null,
  sessionUnavailable: (sessionId: string) => string | null,
): string | null {
  if (!config) return "The project's dev preview was removed.";
  // Whatever runs was started with the commands confirmed now. A net under the starter.
  if (preview.confirmedAt !== config.confirmedAt) {
    return "The dev preview's settings changed. Turn it on again.";
  }
  const { kind, sessionId } = preview.target;
  if (kind === "base") return null;
  return sessionId ? sessionUnavailable(sessionId) : "The session no longer exists.";
}

/** A preview nobody is looking at any more: its log and state can go. */
export function forgettable(
  preview: PreviewHandle,
  facts: { projectGone: boolean; session: Session | undefined },
): boolean {
  // A start is on its way to it.
  if (preview.claimed > 0 || preview.stopsPending) return false;
  if (preview.target.kind === "base") return facts.projectGone;
  if (preview.status === "off") return true;
  return !facts.session || Boolean(facts.session.archivedAt);
}

/** One preview as the top of a thread shows it (`DevPreviewState`). */
export function previewState(
  target: Omit<PreviewTarget, "cwd">,
  preview: PreviewHandle | undefined,
  parts: StateParts,
  unavailable: string | null,
  remote: boolean,
): DevPreviewState {
  const status = preview?.status ?? "off";
  const isBase = target.kind === "base";
  return {
    ...target,
    status,
    enabled: isBase ? parts.config?.pmEnabled === true : status !== "off",
    url: preview?.url ?? null,
    ports: preview?.active ? preview.ports : [],
    message: preview?.message ?? (isBase ? parts.baseNote : null),
    logTail: status === "failed" || status === "stopped" ? (preview?.tail() ?? []) : [],
    startedAt: preview?.startedAt ? new Date(preview.startedAt).toISOString() : null,
    configured: parts.config !== null,
    unavailable,
    remote,
    base: isBase ? parts.base : null,
    sandbox: preview instanceof SandboxPreview ? preview.sandbox : isBase ? null : parts.sandbox,
  };
}
