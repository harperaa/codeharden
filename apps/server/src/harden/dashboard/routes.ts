import {
  DashboardActionRequest,
  type DashboardActionResult,
  type DashboardCount,
  type DashboardHistory,
  DashboardHistoryQuery,
  DashboardRefreshRequest,
  type DashboardRefreshResult,
  type DashboardRollup,
  DashboardSettings,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody, queryOf } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { startHardenCiWake, stopHardenCiWake } from "../ci-wake";
import { startHardenInboxSettler, stopHardenInboxSettler } from "../inbox-settle";
import {
  startHardenVerification,
  stopHardenVerification,
  verificationRoutes,
} from "../verification/routes";
import { DashboardService } from "./service";
import { servicesDeps } from "./services-deps";

/** One dashboard per running app, made on first use. */
const services = new WeakMap<AppServices, DashboardService>();
/** The trend's first replay, scheduled when the routes are made; cleared when the server closes. */
const replays = new WeakMap<AppServices, ReturnType<typeof setTimeout>>();

/** The server is closing: the trend's first replay, if it hasn't run yet, never runs. */
export function stopHardenDashboard(s: AppServices): void {
  stopHardenCiWake(s);
  const timer = replays.get(s);
  if (timer) clearTimeout(timer);
  replays.delete(s);
  // Verification rides on the Dashboard's start and stop (its design §5): no call site of its own.
  stopHardenVerification(s);
  stopHardenInboxSettler(s);
}

export function dashboardOf(s: AppServices): DashboardService {
  let dashboard = services.get(s);
  if (!dashboard) {
    dashboard = new DashboardService(servicesDeps(s));
    services.set(s, dashboard);
  }
  return dashboard;
}

/**
 * `/api/harden/dashboard` (`docs/codeharden-dashboard.md`, "API"). Behind the same sign-in as the
 * rest of `/api`, which takes the install token or a person's sign-in and never a session's MCP
 * token, so no agent can reach it; no MCP tool calls it either.
 */
export function hardenDashboardRoutes(s: AppServices) {
  startHardenCiWake(s);
  const dashboard = () => dashboardOf(s);
  // The trend's first replay of the event log runs in the background shortly after start, in
  // steps that yield, so the first trend request doesn't replay the whole log itself.
  const timer = setTimeout(() => {
    replays.delete(s);
    void dashboard()
      .trend.catchUp()
      .catch((error: unknown) =>
        console.warn(`[codeharden] dashboard: trend replay: ${(error as Error).message}`),
      );
  }, 5_000);
  timer.unref?.();
  replays.set(s, timer);
  startHardenVerification(s);
  startHardenInboxSettler(s);
  return new Hono()
    .route("/verification", verificationRoutes(s))
    .get("/", async (c) =>
      c.json<DashboardRollup>(await dashboard().rollup({ remote: isRemoteRequest(c) })),
    )
    .get("/count", async (c) => c.json<DashboardCount>(await dashboard().count()))
    .get("/history", queryOf(DashboardHistoryQuery), async (c) =>
      c.json<DashboardHistory>(await dashboard().history(c.req.valid("query").days)),
    )
    .post("/actions", jsonBody(DashboardActionRequest), async (c) =>
      c.json<DashboardActionResult>(await dashboard().act(c.req.valid("json"), isRemoteRequest(c))),
    )
    .post("/refresh", jsonBody(DashboardRefreshRequest), (c) =>
      c.json<DashboardRefreshResult>(dashboard().refresh(c.req.valid("json").itemId)),
    )
    .get("/settings", (c) => c.json<DashboardSettings>(dashboard().settings()))
    .put("/settings", jsonBody(DashboardSettings), (c) =>
      c.json<DashboardSettings>(dashboard().setSettings(c.req.valid("json"))),
    );
}
