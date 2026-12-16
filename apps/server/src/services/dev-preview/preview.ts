import type { DevPreviewConfig, DevPreviewStatus } from "@codeden/contracts";
import type { PreviewTarget } from "@codeden/providers";

/**
 * One preview on this computer: the dev preview's shared engine in `@codeden/providers`
 * (`packages/providers/src/harden/dev-preview/preview.ts`), which the runner also runs for a
 * preview in a sandbox.
 */
export { Preview, type PreviewDeps, type PreviewTarget } from "@codeden/providers";

/**
 * What the service, its starter, the limits and the Dev Servers page need of a preview, whether
 * it runs here (`Preview`) or in a session's sandbox (`SandboxPreview`, which mirrors the
 * runner's). Every stop goes through `stop`, which for a sandbox asks that session's runner.
 */
export interface PreviewHandle {
  /** `here`: on this computer. `sandbox`: in the session's sandbox, run by its runner. */
  readonly where: "here" | "sandbox";
  readonly target: PreviewTarget;
  readonly status: DevPreviewStatus;
  readonly url: string | null;
  readonly ports: number[];
  readonly message: string | null;
  readonly startedAt: number | null;
  /** Starts waiting their turn for this preview; while there are any, it is kept. */
  claimed: number;
  /** When the settings it was last started with were confirmed; null before any start. */
  readonly confirmedAt: string | null;
  readonly active: boolean;
  /** Processes of this preview are still on their way out. */
  readonly stopsPending: boolean;
  log(): string[];
  tail(): string[];
  start(settings: DevPreviewConfig, ports: number[]): Promise<void>;
  stop(status?: "off" | "stopped" | "failed", message?: string | null): Promise<void>;
  /** End it now, without waiting (the app is exiting). */
  killNow(): void;
  /** Look once: is it listening yet, has it taken too long, or ended? */
  poll(): Promise<void>;
  settled(): Promise<void>;
  ended(): Promise<void>;
}
