import type { DevPreviewLimits, DevPreviewSandbox } from "@codeden/contracts";
import type { PreviewTarget } from "@codeden/providers";
import { conflict } from "../errors";
import type { RunnerPort } from "../runner-port";
import type { PreviewHandle } from "./preview";
import { SandboxPreview } from "./sandbox-preview";

/**
 * What the dev preview needs of the app's sandboxes (built by the fork's sandboxes,
 * `harden/sandboxes/preview-port.ts`): whether a session runs in one, its runner, and its wake.
 */
export interface SandboxPreviewPort {
  /** The session's sandbox, when it runs in one the app manages; null on this computer. */
  of(sessionId: string): DevPreviewSandbox | null;
  /** The runner the session is routed to (its `runnerId`). */
  runner(sessionId: string): RunnerPort;
  /** Wake the session's stopped sandbox; throws why it can't wake now. Undefined: nothing to do. */
  wake(sessionId: string): Promise<void> | undefined;
  /** The session's preview in its sandbox stopped running: its public link goes (C9). */
  ended?(sessionId: string): void;
}

export interface SandboxPreviewsDeps {
  port: SandboxPreviewPort | undefined;
  limits: () => DevPreviewLimits;
  reserved: () => ReadonlySet<number>;
  now: () => number;
  pollEveryMs: number;
  unreachableMs: number;
  log?: (message: string) => void;
}

/** The service's side of previews in sandboxes: where a session runs, and making their mirrors. */
export class SandboxPreviews {
  constructor(private readonly deps: SandboxPreviewsDeps) {}

  /** The session's sandbox, or null when its preview runs on this computer (or has none). */
  of(sessionId: string): DevPreviewSandbox | null {
    try {
      return this.deps.port?.of(sessionId) ?? null;
    } catch {
      return null;
    }
  }

  /** Bring a stopped sandbox back before its preview starts; refusals reach the person. */
  async wake(sessionId: string): Promise<void> {
    await this.deps.port?.wake(sessionId);
  }

  make(target: PreviewTarget, sandbox: DevPreviewSandbox): SandboxPreview {
    const port = this.deps.port;
    if (!port) throw conflict("Sandboxes aren't available here.", "unavailable");
    const sessionId = target.sessionId ?? "";
    return new SandboxPreview(target, sandbox, {
      runner: () => port.runner(sessionId),
      limits: this.deps.limits,
      reserved: this.deps.reserved,
      now: this.deps.now,
      pollEveryMs: this.deps.pollEveryMs,
      unreachableMs: this.deps.unreachableMs,
      log: this.deps.log,
      ended: () => port.ended?.(sessionId),
    });
  }

  /** The preview as it runs in a sandbox, or undefined when it doesn't run in one. */
  handle(preview: PreviewHandle | undefined): SandboxPreview | undefined {
    return preview instanceof SandboxPreview ? preview : undefined;
  }

  /** The sandbox stopped or rolled over: a preview that ran there ended with it. */
  ended(preview: PreviewHandle | undefined, message: string): void {
    if (preview instanceof SandboxPreview) preview.endedWithSandbox(message);
  }

  /** The address a running preview in a sandbox answers on there, for the browser panel. */
  link(preview: PreviewHandle | undefined): string {
    if (preview?.where !== "sandbox" || preview.status !== "running" || !preview.url) {
      throw conflict("This session's preview isn't running in its sandbox.", "not_running");
    }
    return preview.url;
  }
}
