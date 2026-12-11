import type { DevPreviewConfig, Session } from "@codeden/contracts";
import type { PreviewHandle } from "./preview";
import { SandboxPreview } from "./sandbox-preview";
import { forgettable, stopReason } from "./state";

/**
 * The dev preview service's tick (split out of `dev-preview-service.ts` to keep it under the
 * size guideline; behaviour unchanged): stop previews whose session ended, see whether a starting
 * one listens yet, and check the base branches that are due. A sandbox's preview is looked at
 * beside the loop, one ask at a time per preview (review fixes 2, F8).
 */
export class PreviewTicker {
  private ticking = false;
  private readonly sandboxWork = new Set<SandboxPreview>();

  constructor(
    private readonly deps: {
      previews: Map<string, PreviewHandle>;
      config: (projectId: string) => DevPreviewConfig | null;
      projectGone: (projectId: string) => boolean;
      session: (id: string) => Session | undefined;
      /** Why a session can't have a preview now, or null. */
      unavailable: (session: Session | undefined) => string | null;
      checkDue: () => void;
      log?: (message: string) => void;
    },
  ) {}

  /** Why a running preview must stop now, or null. */
  private noLongerAllowed(preview: PreviewHandle): string | null {
    return stopReason(preview, this.deps.config(preview.target.projectId), (id) =>
      this.deps.unavailable(this.deps.session(id)),
    );
  }

  /** A preview nobody is looking at any more: its log and state can go. */
  private forgettable(preview: PreviewHandle): boolean {
    const { projectId, sessionId } = preview.target;
    return forgettable(preview, {
      projectGone: this.deps.projectGone(projectId) || !this.deps.config(projectId),
      session: sessionId ? this.deps.session(sessionId) : undefined,
    });
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    const aside: Promise<void>[] = [];
    const { previews } = this.deps;
    try {
      for (const [key, preview] of [...previews]) {
        if (!preview.active) {
          if (this.forgettable(preview)) previews.delete(key);
          continue;
        }
        const gone = this.noLongerAllowed(preview);
        // A sandbox's preview asks its runner, which may be slow or never answer: it is looked
        // at beside the loop, so no other preview (a local one least of all) waits on it.
        if (preview instanceof SandboxPreview) {
          const work = this.besideTheLoop(preview, gone);
          if (work) aside.push(work);
          continue;
        }
        if (gone) await preview.stop("stopped", gone);
        else await preview.poll();
      }
      this.deps.checkDue();
    } finally {
      this.ticking = false;
    }
    // This tick's own looks at sandboxes; a later tick isn't held by them.
    await Promise.all(aside);
  }

  /** A sandbox preview's poll or stop, one at a time per preview; null while one is out. */
  private besideTheLoop(preview: SandboxPreview, gone: string | null): Promise<void> | null {
    if (this.sandboxWork.has(preview)) return null;
    const work = (gone ? preview.stop("stopped", gone) : preview.poll())
      .catch((error: unknown) =>
        this.deps.log?.(`dev preview: a sandbox's preview: ${(error as Error).message}`),
      )
      .finally(() => this.sandboxWork.delete(preview));
    this.sandboxWork.add(preview);
    return work;
  }
}
