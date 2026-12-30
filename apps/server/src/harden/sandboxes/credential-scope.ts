import type { CloudCredentialField } from "@codeden/contracts";
import { ServiceError } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import type { HardenSandboxesConfig } from "./config";

/**
 * A credential that says where a backend's sandboxes and runner images are made (`scope`: Vercel's
 * team and project). Changing or removing one moves the backend: whatever this install made under
 * the current value stays there, out of the app's reach, still billed (a stopped sandbox keeps its
 * disk). So, before the keychain is touched:
 * - with this install's sandboxes under the current value (the provider's own list, by this
 *   install's label and book), it is refused and the sandboxes are named: delete them first;
 * - when the provider can't be asked, the server's own records decide: none (a value that never
 *   worked, a typo), it goes ahead; some, a change is refused and a removal goes ahead (the way out
 *   when the old place can't be reached any more), and the log says what may be left there.
 * After the change the runner images prepared there are forgotten (`forgetImages`), so the next
 * preparation makes one under the new value. While a preparation runs the change is refused: it
 * would record its image (made under the old value) after they were forgotten.
 */

export interface ScopeMove {
  /** The value changes (or goes): what was made under the current one stays there. */
  moves: boolean;
}

const NO_MOVE: ScopeMove = { moves: false };

export async function checkScopeChange(opts: {
  config: HardenSandboxesConfig;
  backend: CloudExecutionBackend;
  field: CloudCredentialField;
  /** The new value; null for a removal. */
  next: string | null;
  log?: (message: string) => void;
}): Promise<ScopeMove> {
  const { config, backend, field, next } = opts;
  if (!field.scope) return NO_MOVE;
  const current = await config.env().secret(field.key);
  if (current === null) return NO_MOVE;
  if (next !== null && next.trim() === current.trim()) return NO_MOVE;
  const what = `the ${field.label}`;
  // A preparation running now builds under the current value and records its image when it ends,
  // after `forgetImages` would have run: the change waits for it.
  if (backend.preparation.view().state === "running") {
    throw new ServiceError(
      409,
      "scope_preparing",
      `${backend.driver.label} is preparing its runner image under ${what} now. Nothing was changed; change it once that has finished.`,
    );
  }
  let left: string[];
  try {
    left = (await backend.listOwn()).map((s) => s.name);
  } catch (error) {
    const known = [
      ...new Set([...(backend.created?.names() ?? []), ...(backend.recordedNames?.() ?? [])]),
    ];
    if (known.length > 0 && next !== null) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ServiceError(
        409,
        "scope_unchecked",
        `${backend.driver.label} couldn't be asked which sandboxes are under ${what} now (${reason.slice(0, 300)}), and this install has made some there. Nothing was changed. Fix the connection and try again, or, if the current one can't be reached any more, remove ${what} first: anything still under it stays there.`,
      );
    }
    if (known.length > 0) {
      opts.log?.(
        `sandboxes: ${backend.driver.label}: ${what} removed while its sandboxes couldn't be listed; these may still be under the previous one: ${known.join(", ")}`,
      );
    }
    left = [];
  }
  if (left.length > 0) {
    const shown =
      left.slice(0, 5).join(", ") + (left.length > 5 ? ` and ${left.length - 5} more` : "");
    const count = left.length === 1 ? "1 sandbox" : `${left.length} sandboxes`;
    throw new ServiceError(
      409,
      "sandboxes_under_scope",
      `${count} of this install ${left.length === 1 ? "is" : "are"} under the current ${field.label} (${shown}). Delete ${left.length === 1 ? "it" : "them"} first in Live sandboxes on this page (work that isn't pushed is kept unless you choose otherwise): once ${what} changes the app can't reach ${left.length === 1 ? "it" : "them"}, and ${left.length === 1 ? "it stays" : "they stay"} there, billed. Nothing was changed.`,
    );
  }
  return { moves: true };
}

/**
 * After a move: the runner images prepared under the previous value are no longer used here.
 * They are forgotten, named in the log (the provider keeps each until it expires or is deleted
 * there), and the next preparation makes one under the new value.
 */
export function forgetImages(opts: {
  config: HardenSandboxesConfig;
  backend: CloudExecutionBackend;
  field: CloudCredentialField;
  log?: (message: string) => void;
}): void {
  const { config, backend, field } = opts;
  const images = config.store.snapshots(backend.id);
  if (images.length === 0) return;
  config.store.setSnapshots(backend.id, []);
  opts.log?.(
    `sandboxes: ${backend.driver.label}: ${field.label} changed; the runner image${images.length === 1 ? "" : "s"} ${images.map((s) => s.image).join(", ")} stay${images.length === 1 ? "s" : ""} under the previous one until deleted there or expired; the next preparation makes one under the new one`,
  );
}
