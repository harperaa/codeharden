import {
  type HardenBackendSpend,
  HardenComputeQuery,
  type HardenComputeReport,
  type HardenLedgerStartOver,
  type HardenSandboxStats,
  HardenSettleRun,
  type UsageSource,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody, queryOf } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { badRequest, errorMessage, notFound } from "../../services/errors";
import { SandboxesPageSettings } from "./page-settings";
import { HardenSandboxService } from "./wrapper";

const SOURCE_LABELS: Record<UsageSource, string> = {
  user: "You",
  orchestrator: "Orchestrator",
  pm: "PM",
  automation: "Automation",
  factory: "Factory",
};

/**
 * `/api/harden/sandboxes/{compute,sessions/:id/stats,ledger/start-over}` (design §10.2, §10.3):
 * the Usage page's compute section and a sandbox's live figures, read-only for any signed-in
 * device; starting a new ledger is this computer only. Live figures are read only when asked
 * (the page polls while someone looks) and never wake a stopped sandbox.
 */
export function hardenComputeRoutes(s: AppServices) {
  const sandboxes = () => {
    const found = s.sandboxes;
    if (!(found instanceof HardenSandboxService)) {
      throw notFound("Sandboxes aren't available here", "not_found");
    }
    return found;
  };
  return new Hono()
    .get("/compute", queryOf(HardenComputeQuery), (c) => {
      const query = c.req.valid("query");
      if (query.from > query.to) throw badRequest("`from` must not be after `to`");
      const service = sandboxes();
      const ledger = service.ledger.db.status();
      const empty = {
        query,
        totalUsd: 0,
        estimated: true,
        bySession: [],
        byProject: [],
        bySource: [],
      };
      if (ledger.state !== "ok") return c.json<HardenComputeReport>({ ...empty, ledger });
      const report = service.ledger.report(query, {
        session: (id) => {
          const session = s.sessionRepo.find(id)?.session;
          return session ? (session.title ?? session.purpose ?? null) : null;
        },
        project: (id) =>
          s.projects.list({ includeArchived: true }).find((p) => p.id === id)?.name ?? null,
        source: (source) => SOURCE_LABELS[source],
      });
      return c.json<HardenComputeReport>({ ...report, ledger });
    })
    .get("/sessions/:id/stats", async (c) => {
      const sessionId = c.req.param("id");
      const session = s.sessionRepo.find(sessionId)?.session;
      if (!session) throw notFound("No such session", "session_not_found");
      const service = sandboxes();
      const reply = (stats: HardenSandboxStats["stats"], reason: string | null) =>
        c.json<HardenSandboxStats>({ sessionId, stats, reason });
      const record = session.runnerId ? service.runnerRecord(session.runnerId) : undefined;
      if (!record || record.home || !record.sandboxRef || record.state === "deleted") {
        return reply(null, "The session doesn't run in a sandbox");
      }
      const client = service.hub.client(record.id);
      if (!client || client.status.state !== "connected") {
        return reply(null, "The sandbox isn't running");
      }
      try {
        return reply(await client.request({ name: "harden.stats" }, 5_000), null);
      } catch (error) {
        // The runner's words, bounded like every string it sends.
        const why = errorMessage(error).slice(0, 2000);
        return reply(null, `The sandbox's runner couldn't say: ${why}`);
      }
    })
    .post("/ledger/start-over", (c) => {
      const page = new SandboxesPageSettings({
        sandboxes: sandboxes(),
        projects: () => s.projects.list(),
        log: (message) => sandboxes().note(message),
      });
      return c.json<HardenLedgerStartOver>(page.startNewLedger(isRemoteRequest(c)));
    })
    .post("/ledger/settle", jsonBody(HardenSettleRun), async (c) => {
      const page = new SandboxesPageSettings({
        sandboxes: sandboxes(),
        projects: () => s.projects.list(),
        log: (message) => sandboxes().note(message),
      });
      const spend = await page.settleRun(isRemoteRequest(c), c.req.valid("json"));
      return c.json<HardenBackendSpend>(spend);
    });
}
