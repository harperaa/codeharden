import type { HardenSettings } from "@codeden/contracts";
import { conflict } from "../services/errors";

/**
 * CodeHarden's defaults for upstream's factory app preview (upstream 0.12 on;
 * `docs/harden/UPSTREAM-DEVIATIONS.md`). Upstream runs, after every factory merge, a fetch in the
 * project's own folder and a fast-forward of the person's checkout of the default branch, whether
 * or not anyone opened the preview, and lets a person start the merged app on this computer.
 * CodeHarden keeps all of it off until a person turns it on (`settings.harden`):
 * - `factoryAppPreview` off: a merge triggers nothing for the preview, and the preview can't be
 *   started or refreshed (stopping is always allowed);
 * - `factoryCheckoutFollows` off: the preview's own copy follows the merges, the person's
 *   checkout never moves.
 *
 * Both work on the instances upstream's container makes (one call site, in `container.ts`), by
 * shape, so this module builds before upstream has the preview.
 */

/** What a refused start or refresh says. */
export const HARDEN_FACTORY_PREVIEW_OFF =
  "App previews are off in CodeHarden. Turn them on in Settings › General › Factory app preview to run merged work on this computer.";

/** Upstream's `FactoryPreviews`, as far as the guard needs it. */
interface PreviewsShape {
  merged(projectId: string): void;
  act(projectId: string, request: { action: string }): Promise<unknown>;
}

/** Upstream's preview `Checkout`, as far as the guard needs it. */
interface CheckoutShape {
  syncOriginal(target: never): Promise<string | null>;
}

/** Keep upstream's factory previews off until a person turns them on. Returns `previews`. */
export function hardenFactoryPreviews<T extends PreviewsShape>(
  previews: T,
  settings: () => Pick<HardenSettings, "factoryAppPreview">,
): T {
  const target = previews as PreviewsShape;
  const merged = target.merged.bind(previews);
  const act = target.act.bind(previews);
  target.merged = (projectId) => {
    if (settings().factoryAppPreview) merged(projectId);
  };
  target.act = async (projectId, request) => {
    if (request.action !== "stop" && !settings().factoryAppPreview) {
      throw conflict(HARDEN_FACTORY_PREVIEW_OFF, "preview_off");
    }
    return act(projectId, request);
  };
  return previews;
}

/** Leave the person's own checkout alone unless they turned that on. Returns `checkout`. */
export function hardenFactoryCheckout<T extends CheckoutShape>(
  checkout: T,
  settings: () => Pick<HardenSettings, "factoryCheckoutFollows">,
): T {
  const target = checkout as CheckoutShape;
  const syncOriginal = target.syncOriginal.bind(checkout);
  target.syncOriginal = async (sync) =>
    settings().factoryCheckoutFollows ? syncOriginal(sync) : null;
  return checkout;
}
