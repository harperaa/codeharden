import {
  DeleteHardenSandbox,
  HARDEN_SECURITY_HOLD_TEXT,
  isCloudBackendId,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import type { AppServices } from "../../services/container";
import { ServiceError } from "../../services/errors";
import { keptByArchiveRule } from "../sandboxes/lifecycle-kept";
import { hardenSandboxesPageOf } from "../sandboxes/routes";
import { HardenSandboxService } from "../sandboxes/wrapper";
import type { DashboardKeptSandbox, DashboardSandboxView } from "./deps";

/**
 * The Dashboard's view of the cloud sandboxes and its two sandbox actions, over the sandboxes'
 * own objects (`harden/sandboxes/`). Nothing here asks a provider: the view reads the server's
 * records in memory (holds, the must-stop record, runner records, the ledger, public links), and
 * the actions are the Sandboxes page's own Delete and the public link's own Revoke.
 */

const notHere = () => new ServiceError(404, "not_found", "Sandboxes aren't available here");

/**
 * Null in a server without sandboxes. Before the sandbox lifecycle has started there are no rows,
 * but a session a cloud sandbox record names still counts as held (the holds can't be read yet).
 */
export async function sandboxView(s: AppServices): Promise<DashboardSandboxView | null> {
  const sandboxes = s.sandboxes;
  if (!(sandboxes instanceof HardenSandboxService)) return null;
  const holds = sandboxes.holds;
  const book = sandboxes.injection?.mustStop ?? null;
  const records = sandboxes.records().filter((r) => !!r.sandboxRef && r.state !== "deleted");
  const inCloud = new Set(
    records.flatMap((r) => (isCloudBackendId(r.backend) && r.sessionId ? [r.sessionId] : [])),
  );
  // The sandboxes' own rule (`SecurityHolds.refusal`, which fails closed); without the holds,
  // a session in a cloud sandbox can't be told free of one.
  const holdState = (sessionId: string): "held" | "unreadable" | null => {
    if (!holds) return inCloud.has(sessionId) ? "unreadable" : null;
    const why = holds.refusal(sessionId);
    return why === null ? null : why === HARDEN_SECURITY_HOLD_TEXT.held ? "held" : "unreadable";
  };
  if (!holds && !book) {
    return {
      holds: [],
      holdsUnreadable: false,
      holdState,
      mustStop: [],
      mustStopUnreadable: false,
      kept: [],
      spending: [],
      links: [],
    };
  }
  const view = holds?.view(false);
  const session = (id: string) => s.sessionRepo.find(id)?.session;

  const kept: DashboardKeptSandbox[] = records.flatMap((r) => {
    if (!isCloudBackendId(r.backend) || !r.sessionId || !r.sandboxRef) return [];
    const owner = session(r.sessionId);
    if (!keptByArchiveRule(sandboxes, owner)) return [];
    return [
      {
        backend: r.backend,
        name: r.sandboxRef,
        sessionId: owner ? r.sessionId : null,
        projectId: owner?.projectId ?? r.projectId,
        sessionTitle: owner ? (owner.title ?? owner.purpose ?? null) : null,
        why: !owner ? "gone" : owner.archivedAt ? "archived" : "handed_off",
        since: owner?.archivedAt ?? r.lastSeenAt ?? r.createdAt,
      },
    ];
  });

  const spending: DashboardSandboxView["spending"] = [];
  for (const backend of await sandboxes.cloud.all()) {
    // Only a backend that is switched on: an unused one has nothing to count.
    if (!sandboxes.config.settings(backend.driver).enabled) continue;
    const spend = sandboxes.caps.spend(backend);
    if (spend.state === "reached" || spend.state === "unknown") {
      spending.push({ label: backend.driver.label, spend });
    }
  }

  return {
    holds: view?.holds ?? [],
    holdsUnreadable: view ? view.unreadable || view.refWatchUnreadable === true : false,
    holdState,
    mustStop: (book?.all() ?? []).map((entry) => {
      const record = records.find(
        (r) => r.backend === entry.backend && r.sandboxRef === entry.name,
      );
      return {
        backend: entry.backend,
        name: entry.name,
        reason: entry.reason,
        since: entry.since,
        attempts: entry.attempts,
        lastError: entry.lastError,
        sessionId: record?.sessionId ?? null,
        projectId: record?.projectId ?? null,
      };
    }),
    mustStopUnreadable: book?.state()?.state === "unreadable",
    kept,
    spending,
    links: sandboxes.publicLinks?.list().links ?? [],
  };
}

/**
 * The Sandboxes page's Delete (`POST /api/harden/sandboxes/sandboxes/:name/delete`), never
 * forced: the archive rule keeps a clone holding work that isn't pushed.
 */
export async function deleteSandbox(
  s: AppServices,
  backend: string,
  name: string,
): Promise<WorktreeCleanupOutcome> {
  const page = hardenSandboxesPageOf(s);
  if (!page) throw notHere();
  const req = DeleteHardenSandbox.parse({ backend, force: false });
  return page.live.remove(req.backend, name, false);
}

/** The public link's Revoke (`DELETE /api/harden/sandboxes/sessions/:id/public-link`). */
export async function revokeLink(s: AppServices, sessionId: string, remote: boolean) {
  const links = s.sandboxes instanceof HardenSandboxService ? s.sandboxes.publicLinks : null;
  if (!links) throw notHere();
  await links.revoke(sessionId, remote);
}
