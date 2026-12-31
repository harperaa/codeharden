import {
  VerificationAcceptRequest,
  VerificationAllowSizeRequest,
  VerificationEscapeDecision,
  VerificationEscapeRequest,
  VerificationFindingConfirm,
  VerificationOutsideTools,
  VerificationPageDays,
  VerificationSettingsPatch,
} from "@codeden/contracts";
import { Hono } from "hono";
import { jsonBody } from "../../routes/validate";
import { isRemoteRequest } from "../../security";
import type { AppServices } from "../../services/container";
import { badRequest, errorMessage, forbidden } from "../../services/errors";
import { actedForOwner } from "../owner-grants/acted";
import { activeCountOf } from "./active-count";
import { decideEscape } from "./fix-forward";
import { learningRoutes, startHardenLearning, stopHardenLearning } from "./learning-routes";
import { sharedRoutes } from "./learning-shared-routes";
import { acceptHead, pageOf, personEscape, prRunsOf } from "./page-actions";
import { VerificationService } from "./service";
import { servicesPorts } from "./services-ports";

/** How often active runs take a step and mode projects' open pull requests are looked at. */
const TICK_MS = 60_000;

const services = new WeakMap<AppServices, VerificationService>();
const running = new WeakMap<AppServices, { stop(): void }>();

/** The app's verification service, made on first use (its record file opens on first use too). */
export function verificationOf(s: AppServices): VerificationService {
  let service = services.get(s);
  if (!service) {
    service = new VerificationService(servicesPorts(s), s.paths.home);
    services.set(s, service);
  }
  return service;
}

/**
 * Start the service with the Dashboard's routes: upstream's PR events and a tick every minute.
 * Stopped by `stopHardenVerification` beside `stopHardenDashboard`; no new upstream call site.
 */
export function startHardenVerification(s: AppServices): void {
  if (running.has(s)) return;
  const service = () => verificationOf(s);
  const unsubscribe = s.store.subscribe((events) => {
    for (const e of events) {
      if (!e.type.startsWith("pr.")) continue;
      const pr = (e.payload as { pr?: { projectId?: string; number?: number } }).pr;
      if (pr?.projectId && pr.number)
        service().onEvent(e.type, { projectId: pr.projectId, number: pr.number });
    }
  });
  // What the page follows on GitHub (`track/`), beside the runs: never in their way.
  const follow = () =>
    void service()
      .tracker?.tick()
      .catch((error: unknown) =>
        console.warn(`[codeharden] verification: following GitHub: ${errorMessage(error)}`),
      );
  const first = setTimeout(() => {
    void Promise.resolve()
      .then(() => service().resume())
      .catch((error: unknown) =>
        console.warn(`[codeharden] verification: resume: ${errorMessage(error)}`),
      )
      .then(follow);
  }, 5_000);
  const tick = setInterval(() => {
    void service()
      .tick()
      .catch((error: unknown) => console.warn(`[codeharden] verification: ${errorMessage(error)}`));
    follow();
  }, TICK_MS);
  first.unref?.();
  tick.unref?.();
  startHardenLearning(s);
  running.set(s, {
    stop() {
      unsubscribe();
      clearTimeout(first);
      clearInterval(tick);
    },
  });
}

export function stopHardenVerification(s: AppServices): void {
  stopHardenLearning(s);
  running.get(s)?.stop();
  running.delete(s);
  services.get(s)?.db.close();
}

/**
 * `/api/harden/dashboard/verification` (design §4, "Routes"): the project's mode for the PM
 * strip's switch. Changing it is for this computer only; a manager changes it only on the owner's
 * words (`owner-grants/`), and no other session does.
 */
export function verificationRoutes(s: AppServices) {
  const prOf = (raw: string) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw badRequest("Not a pull request number", "bad_number");
    return n;
  };
  return new Hono()
    .route("/", learningRoutes(s))
    .route("/", sharedRoutes(s))
    .get("/", (c) => {
      const days = VerificationPageDays.safeParse(Number(c.req.query("days") ?? 30));
      if (!days.success) throw badRequest("days is 7, 30 or 90", "bad_days");
      return c.json(pageOf(verificationOf(s).pageCtx(), days.data));
    })
    .get("/active-count", (c) => c.json(activeCountOf(verificationOf(s).pageCtx())))
    .get("/projects/:id/prs/:n", (c) => {
      const id = c.req.param("id");
      s.projects.get(id);
      return c.json(prRunsOf(verificationOf(s).db, id, prOf(c.req.param("n"))));
    })
    .get("/projects/:id/prs/:n/checks", async (c) => {
      const id = c.req.param("id");
      s.projects.get(id);
      const prNumber = prOf(c.req.param("n"));
      const { tracker } = verificationOf(s);
      return c.json(
        (await tracker?.prChecks(id, prNumber)) ?? {
          projectId: id,
          prNumber,
          checks: null,
          problem: null,
        },
      );
    })
    .post("/projects/:id/prs/:n/verify", async (c) => {
      const res = await verificationOf(s).request(c.req.param("id"), prOf(c.req.param("n")), null);
      return c.json({ kind: res.kind, text: res.text });
    })
    .post("/projects/:id/prs/:n/allow-size", jsonBody(VerificationAllowSizeRequest), async (c) => {
      if (isRemoteRequest(c)) {
        throw forbidden(
          "A pull request's size is allowed on the computer running the app.",
          "this_computer_only",
        );
      }
      const id = c.req.param("id");
      s.projects.get(id);
      const input = { number: prOf(c.req.param("n")), reason: c.req.valid("json").reason };
      const by = { kind: "person", sessionId: null } as const;
      return c.json({ text: await verificationOf(s).allowLarge(id, input, by) });
    })
    .post("/accept", jsonBody(VerificationAcceptRequest), (c) => {
      // As a Dashboard merge: a person on the computer running the app, never another device.
      if (isRemoteRequest(c)) {
        throw forbidden(
          "A pull request is accepted on the computer running the app.",
          "this_computer_only",
        );
      }
      const req = c.req.valid("json");
      s.projects.get(req.projectId);
      return c.json(acceptHead(verificationOf(s).pageCtx(), req));
    })
    .post("/escapes", jsonBody(VerificationEscapeRequest), async (c) => {
      const req = c.req.valid("json");
      s.projects.get(req.projectId);
      return c.json(await personEscape(verificationOf(s).pageCtx(), req));
    })
    .post("/escapes/:id/decide", jsonBody(VerificationEscapeDecision), (c) => {
      // A fix-forward candidate is confirmed or dismissed by a person on this computer only.
      if (isRemoteRequest(c)) {
        throw forbidden(
          "A fix-forward escape is decided on the computer running the app.",
          "this_computer_only",
        );
      }
      return c.json(
        decideEscape(verificationOf(s).pageCtx(), c.req.param("id"), c.req.valid("json")),
      );
    })
    .get("/projects/:id/outside-tools", async (c) => {
      const id = c.req.param("id");
      s.projects.get(id);
      const service = verificationOf(s);
      return c.json(
        VerificationOutsideTools.parse({
          confirmed: service.settings.project(id).outsideReviewers.names,
          seen: await service.seenTools(id),
        }),
      );
    })
    .get("/projects/:id/settings", (c) => c.json(verificationOf(s).modeView(c.req.param("id"))))
    .patch("/projects/:id/settings", jsonBody(VerificationSettingsPatch), (c) => {
      if (isRemoteRequest(c)) {
        throw forbidden(
          "Verification settings are changed on the computer running the app.",
          "this_computer_only",
        );
      }
      const id = c.req.param("id");
      s.projects.get(id);
      const patch = c.req.valid("json");
      // The outside review tools a person confirmed on the page's Outside review heading.
      if (patch.outsideReviewers && patch.confirm) {
        verificationOf(s).setOutsideReviewers(id, patch.outsideReviewers);
      }
      // The reviewer's model and effort per change class (phase 4b), replaced whole.
      if (patch.reviewByClass) verificationOf(s).setReviewByClass(id, patch.reviewByClass);
      // The local test commands (phase 4b): only as a person confirmed them here. The contract
      // refuses them without `confirm: true`; checked again so no other path can skip it.
      if (patch.localTests && patch.confirm) {
        verificationOf(s).setLocalTests(id, patch.localTests);
      }
      const view =
        patch.mode !== undefined
          ? verificationOf(s).setMode(id, patch.mode, actedForOwner(c))
          : verificationOf(s).modeView(id);
      return c.json(view);
    })
    .post("/findings/:id/confirm", jsonBody(VerificationFindingConfirm), (c) => {
      if (isRemoteRequest(c)) {
        throw forbidden(
          "A finding is confirmed as addressed on the computer running the app.",
          "this_computer_only",
        );
      }
      return c.json(verificationOf(s).confirmFinding(c.req.param("id")));
    })
    .post("/record/start-new", async (c) => {
      if (isRemoteRequest(c)) {
        throw forbidden(
          "A new record is started on the computer running the app.",
          "this_computer_only",
        );
      }
      return c.json(await verificationOf(s).startNew());
    });
}
