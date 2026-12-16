import {
  isCloudBackendId,
  type Project,
  type RespondRequest,
  type Session,
  type StartSessionRequest,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { AppServices } from "../../services/container";
import { errorMessage, ServiceError } from "../../services/errors";
import type { Answerer } from "../../services/sessions/questions";
import { sourceOf } from "../../services/usage/ledger";
import { outsideReviewerRefusal } from "../verification/outside-gate";
import { HardenHandoffs } from "./handoff/handoff";
import { SandboxLifecycle, type WakeMode } from "./lifecycle";
import { sandboxRequests } from "./lifecycle-requests";
import { SandboxNotes } from "./notes";
import { PublicLinks } from "./public-links";
import { wireSandboxSignIn } from "./sign-in/wire";
import { bookStorage } from "./storage-booking";
import { HardenSandboxService } from "./wrapper";

/**
 * The cloud sandboxes' lifecycle, reached from upstream's code through one-line call sites
 * (`docs/codeharden-cloud-sandboxes.md` §10.1): `server.ts` starts it, a message, a new terminal
 * and the files panel wake a stopped sandbox (`hardenWake`), and upstream's queue asks whether a
 * queued session may take a sandbox slot (`hardenMayStart`). A server without the fork's
 * sandboxes (tests that make services without them) gets no-ops.
 */

interface Entry {
  sandboxes: HardenSandboxService;
  lifecycle: SandboxLifecycle;
  project: (id: string) => Project | undefined;
  /** A session by id (the outside reviewer's gate reads its work key and autonomy). */
  session: (id: string) => Session | undefined;
  /** Each cloud backend's name, read from its driver once the lifecycle starts. */
  labels: Map<string, string>;
}

/** Each server's lifecycle, by its sandbox service, its runner hub and its database. */
const ENTRIES = new WeakMap<object, Entry>();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface StartLifecycleOptions {
  sandboxes: unknown;
  services: AppServices;
  store: EventStore;
  /** People watching a session's browser panel (`BrowserBridge.viewerCount`). */
  viewers: (sessionId: string) => number;
  /** The server's git broker, when one was given (tests): where a clone's `origin` points. */
  cloneUrl?: (project: Project) => Promise<string | null>;
  log?: (message: string) => void;
}

/**
 * Start the lifecycle: a tick every minute, the orphan sweep once reattach is done and then
 * hourly. The timers are unref'd and stopped with the server. One call site in `server.ts`.
 */
export function startHardenSandboxLifecycle(opts: StartLifecycleOptions): { stop(): void } {
  const { sandboxes, services, log } = opts;
  if (!(sandboxes instanceof HardenSandboxService)) return { stop: () => undefined };
  sandboxes.ledger.useTimezone(() => services.usage.timezone());
  const project = (id: string) => {
    try {
      return services.projects.get(id);
    } catch {
      return undefined;
    }
  };
  let stopped = false;
  const lifecycle = new SandboxLifecycle({
    sandboxes,
    session: (id) => services.sessionRepo.find(id)?.session,
    viewers: opts.viewers,
    delivering: (sessionId) => services.sessions.isDelivering(sessionId),
    // A dev preview in the sandbox keeps it in use only while it is used (a request through its
    // public link lately; final review, I-D), and ends with its stop or rollover (C5).
    previewRunning: (sessionId) => services.devPreview.inSandboxes.running(sessionId),
    previewEnded: (sessionId, message) => services.devPreview.inSandboxes.ended(sessionId, message),
    notes: new SandboxNotes({ store: opts.store, repo: services.sessionRepo, log }),
    requests: sandboxRequests({ db: sandboxes.db, store: opts.store, inbox: services.inbox }),
    drain: () =>
      setImmediate(() => {
        if (stopped) return;
        try {
          services.lifecycle.drainQueue();
        } catch (error) {
          log?.(`sandboxes: queue: ${errorMessage(error)}`);
        }
      }),
    alerts: () => {
      if (stopped) return;
      services.usage.checkAlerts().catch((error: unknown) => {
        log?.(`sandboxes: budget check: ${errorMessage(error)}`);
      });
    },
    sourceOf: (session) =>
      sourceOf(
        session.automationRunId ? "automation" : session.startedBy.kind,
        (session.projectId && project(session.projectId)?.autonomyMode) || null,
      ),
    now: () => Date.now(),
    log,
  });
  // Public preview links (C9): closed with their preview, a stop of their sandbox and a restart;
  // one whose close can't be confirmed stops its sandbox.
  const links = new PublicLinks({
    sandboxes,
    session: (id) => services.sessionRepo.find(id)?.session,
    preview: (id) => services.devPreview.inSandboxes.handle(id),
    runner: (id) => services.runners.forSession(id),
    stop: (backend, name, sessionId, why) => {
      const record = sandboxes
        .records()
        .find((r) => r.backend === backend.id && r.sandboxRef === name && r.state !== "deleted");
      const owner = services.sessionRepo.find(sessionId)?.session;
      return lifecycle.stop(backend, name, record, owner, "link_stop", why);
    },
    now: () => Date.now(),
    log,
  });
  sandboxes.publicLinks = links;
  // "Continue on …" (C10): a running session handed over to another place.
  sandboxes.handoffs = new HardenHandoffs({ sandboxes, services, cloneUrl: opts.cloneUrl, log });
  const entry: Entry = {
    sandboxes,
    lifecycle,
    project,
    session: (id) => services.sessionRepo.find(id)?.session,
    labels: new Map(),
  };
  for (const key of [sandboxes, sandboxes.hub, sandboxes.db, services.sessionRepo]) {
    ENTRIES.set(key, entry);
  }
  // Provider sign-in, install scripts and the push rule on every sandbox runner's link (C6).
  wireSandboxSignIn({ sandboxes, services, cloneUrl: opts.cloneUrl, lifecycle, log });
  void sandboxes.cloud
    .all()
    .then((all) => {
      for (const backend of all) {
        entry.labels.set(backend.id, backend.driver.label);
        // A runner image builder's run is booked before it is removed (review of C7, M5).
        backend.bookBuilder = (name, since) =>
          sandboxes.cloud.finish(backend, name, undefined, undefined, {
            since,
            kind: "image-build",
          });
      }
    })
    .catch((error: unknown) => log?.(`sandboxes: backends: ${errorMessage(error)}`));
  // Snapshot storage, booked hourly beside the sweep (review of C7, I3). Neither may end the
  // server: a failure (a keychain that refuses to be read, a backend that can't answer) is logged.
  const storage = () =>
    void sandboxes.cloud
      .all()
      .then(async (all) => {
        for (const backend of all) {
          await bookStorage({ ledger: sandboxes.ledger, now: () => Date.now(), log }, backend);
        }
      })
      .catch((error: unknown) => log?.(`sandboxes: storage: ${errorMessage(error)}`));
  const sweepOrphans = () =>
    lifecycle.sweep().catch((error: unknown) => log?.(`sandboxes: sweep: ${errorMessage(error)}`));
  const sweepLinks = () =>
    links
      .sweep()
      .catch((error: unknown) => log?.(`sandboxes: public links: ${errorMessage(error)}`));
  const tick = setInterval(() => {
    if (lifecycle.manual) return;
    void lifecycle.tick();
    void sweepLinks();
  }, MINUTE);
  const sweep = setInterval(() => {
    if (lifecycle.manual) return;
    void sweepOrphans();
    storage();
  }, HOUR);
  tick.unref?.();
  sweep.unref?.();
  // Upstream's pause and wake of a cloud sandbox go through the lifecycle's gates and notes.
  sandboxes.cloudPower = {
    wake: (sessionId) => lifecycle.wake(sessionId, "view"),
    stop: (backend, record, session) =>
      lifecycle.stop(backend, record.sandboxRef as string, record, session, "page_stop"),
  };
  void sandboxes.hardenReattached.then(() => {
    if (stopped) return;
    // Sandboxes reattach left stopped (the gate refused them) say why in their timeline.
    lifecycle.noteHeld();
    // A link the last run of the server left open closes: nothing of it is known any more.
    void sweepLinks();
    if (!lifecycle.manual) {
      void sweepOrphans();
      storage();
    }
  });
  return {
    stop() {
      stopped = true;
      sandboxes.cloudPower = null;
      clearInterval(tick);
      clearInterval(sweep);
    },
  };
}

/** The lifecycle of the server that owns `key` (its sandbox service, hub or database). */
export function hardenLifecycleOf(key: unknown): SandboxLifecycle | undefined {
  return key && typeof key === "object" ? ENTRIES.get(key)?.lifecycle : undefined;
}

/** The fork's sandbox service of the server that owns `key`, once its lifecycle started. */
export function hardenSandboxesOf(key: unknown): HardenSandboxService | undefined {
  return key && typeof key === "object" ? ENTRIES.get(key)?.sandboxes : undefined;
}

/** A cloud backend's name as its driver gives it (read at the lifecycle's start). */
export function hardenBackendLabel(key: unknown, backend: string): string | undefined {
  return key && typeof key === "object" ? ENTRIES.get(key)?.labels.get(backend) : undefined;
}

/**
 * Wake the session's cloud sandbox when the lifecycle stopped it, before a message (`turn`),
 * the files panel or a dev preview's start reaches it. A no-op for any other session. Throws
 * the reason when it can't be woken now (the spending or the concurrency cap); a `turn` is
 * refused at the spending cap even while the sandbox runs (no new paid work starts there).
 */
export function hardenWake(
  key: unknown,
  sessionId: string | undefined,
  mode: WakeMode = "view",
): Promise<void> | undefined {
  // A session that continues elsewhere (C10) is read-only, one being handed over takes no
  // message or answer, and a held one (F1) takes neither: no message, preview or turn there.
  if (mode === "turn") hardenAssertWritable(key, sessionId);
  // Undefined when there is nothing to wake, so a caller awaits nothing and its order holds.
  const woke = sessionId ? hardenLifecycleOf(key)?.wake(sessionId, mode) : undefined;
  // A resume takes seconds: a handoff or a hold that began meanwhile still refuses the turn
  // (the fixes' review, minor 8).
  return mode === "turn" && woke ? woke.then(() => hardenAssertWritable(key, sessionId)) : woke;
}

/**
 * An answer to a session's question or approval (`SessionService.respond`): true when it woke
 * the session's stopped sandbox, whose request ended with the stop (the turn continues through
 * recovery: a question's answer goes with it, an approval is asked again); the caller then has
 * nothing more to deliver. Throws the gate's reason when the sandbox can't be woken now.
 */
export async function hardenAnswerWake(
  key: unknown,
  sessionId: string,
  req?: RespondRequest,
  by?: Answerer,
): Promise<boolean> {
  hardenAssertWritable(key, sessionId);
  const woke = (await hardenLifecycleOf(key)?.answer(sessionId, req, by)) ?? false;
  // Held or handed over while the sandbox resumed (minor 8).
  if (woke) hardenAssertWritable(key, sessionId);
  return woke;
}

/**
 * The message recovery continues a cut-off turn with (`SessionRecovery.resume`), when the
 * session's sandbox was stopped to save cost and woken by an answer to its question: it carries
 * the answer, so the agent doesn't ask again. Undefined otherwise (recovery's own message).
 * Throws for a session that takes no turn now (a security hold, F1; a handoff): recovery then
 * ends the cut-off turn with that reason instead of continuing it (the fixes' review, minor 8).
 */
export function hardenContinueMessage(key: unknown, sessionId: string): string | undefined {
  hardenAssertWritable(key, sessionId);
  return hardenLifecycleOf(key)?.continueMessage(sessionId);
}

/**
 * Refused (409 `handed_off`, or `handing_over` while a handoff runs) for a session that
 * continues elsewhere (C10): it is read-only, so no write reaches it (final review, minor 15).
 * Refused too (409 `security_hold`) for a session a security notice holds (F1). A no-op for any
 * other session, and on a server without the fork's sandboxes.
 */
export function hardenAssertWritable(key: unknown, sessionId: string | undefined): void {
  if (!sessionId) return;
  const sandboxes = hardenSandboxesOf(key);
  sandboxes?.holds?.assertNotHeld(sessionId);
  sandboxes?.handoffs?.assertWritable(sessionId);
  // Verification's outside reviewer takes no message outside a confirmed sandbox (its design §3.1).
  const entry = key && typeof key === "object" ? ENTRIES.get(key) : undefined;
  const refusal = entry
    ? outsideReviewerRefusal(entry.session(sessionId), entry.sandboxes.placements.get(sessionId))
    : null;
  if (refusal) throw new ServiceError(409, "outside_reviewer_place", refusal);
}

/**
 * Why a session's MCP tool call is refused now, or null (`ToolRegistry.call`, one call site): a
 * session a security notice holds (F1), or one being handed over or continuing elsewhere (the
 * fixes' review, minor 10c: `create_pull_request` would otherwise commit and push past the
 * handoff's ticks). Every tool of that session is refused, from its agent and from the UI.
 */
export function hardenMcpRefusal(key: unknown, sessionId: string | undefined): string | null {
  if (!sessionId) return null;
  const sandboxes = hardenSandboxesOf(key);
  const held = sandboxes?.holds?.refusal(sessionId);
  if (held) return held;
  return sandboxes?.handoffs?.holds(sessionId)?.message ?? null;
}

/** Each server's terminals, by pty id, and the session each was opened or attached for. */
const PTY_SESSIONS = new WeakMap<Entry, Map<string, string>>();

function ptySessions(key: unknown): Map<string, string> | undefined {
  const entry = key && typeof key === "object" ? ENTRIES.get(key) : undefined;
  if (!entry) return undefined;
  let map = PTY_SESSIONS.get(entry);
  if (!map) {
    map = new Map();
    PTY_SESSIONS.set(entry, map);
  }
  return map;
}

/**
 * A terminal opened through this server: its session's sandbox wakes, and typing in it counts.
 * A read-only session (it continues elsewhere) gets no new terminal.
 */
export function hardenTerminalOpened(
  key: unknown,
  sessionId: string | undefined,
  ptyId: string,
): Promise<void> | undefined {
  if (!sessionId) return undefined;
  hardenAssertWritable(key, sessionId);
  ptySessions(key)?.set(ptyId, sessionId);
  return hardenLifecycleOf(key)?.terminalOpened(sessionId, ptyId);
}

/**
 * A terminal attached again (after a reload or a restart): its session is remembered. The
 * session it was opened for is kept: a client naming another one doesn't change whose terminal
 * it is (the fixes' review, minor 10a). After a restart nothing is known of it, so the session the
 * client names is taken; a sandbox's terminal is reached only through its own session's runner.
 */
export function hardenTerminalAttached(
  key: unknown,
  sessionId: string | undefined,
  ptyId: string,
): void {
  const map = ptySessions(key);
  if (sessionId && map && !map.has(ptyId)) map.set(ptyId, sessionId);
}

/**
 * Someone typed in a terminal: activity for its sandbox. Synchronous; throws only for a
 * terminal of a read-only session (no keystroke reaches it).
 */
export function hardenTerminalInput(key: unknown, ptyId: string): void {
  hardenAssertWritable(key, ptySessions(key)?.get(ptyId));
  hardenLifecycleOf(key)?.terminalInput(ptyId);
}

/**
 * Whether a queued message must stay queued now (`SessionService.flushOutbox`): its session's
 * sandbox is at its backend's spending cap, so no new turn starts there. It goes once a message
 * may (the next one sent after the cap allows delivers what waited). Synchronous.
 */
export function hardenTurnHeld(key: unknown, sessionId: string): boolean {
  // A session that is being handed over, or continues elsewhere, delivers nothing (C10); nor
  // does one a security notice holds (F1).
  const sandboxes = hardenSandboxesOf(key);
  if (sandboxes?.holds?.refusal(sessionId)) return true;
  if (sandboxes?.handoffs?.holds(sessionId)) return true;
  return (hardenLifecycleOf(key)?.turnRefusal(sessionId) ?? null) !== null;
}

/**
 * Upstream's queue (`SessionLifecycle.drainQueue`): whether a queued session whose blockers are
 * done may start now. A session that would run in a cloud sandbox takes a slot under its
 * backend's concurrency cap, or stays queued until one stops. Synchronous: the check and the
 * slot are one step.
 */
export function hardenMayStart(db: unknown, session: Session): boolean {
  const entry = db && typeof db === "object" ? ENTRIES.get(db) : undefined;
  if (!entry || session.role !== "agent" || !session.projectId) return true;
  const project = entry.project(session.projectId);
  const backend =
    entry.sandboxes.placements.get(session.id) ?? project?.execution?.backend ?? "local";
  if (!isCloudBackendId(backend)) return true;
  const settings = entry.sandboxes.config.store.backend(backend, true);
  return entry.sandboxes.capacity.tryHold(backend, session.id, settings.concurrency);
}

/**
 * A start's part in the concurrency cap (`SessionService.start`, through `hardenStartPlacement`):
 * true when the new session must wait in `queued` because its backend's sandboxes are at their
 * cap; otherwise a provisional slot is held and `keep` moves it to the session.
 */
export function hardenStartQueue(
  sandboxes: HardenSandboxService,
  req: Pick<StartSessionRequest, "role">,
  backend: string,
): {
  queued: boolean;
  keep: (sessionId: string, status: Session["status"] | undefined) => void;
} {
  if (req.role !== "agent" || !isCloudBackendId(backend)) {
    return { queued: false, keep: () => undefined };
  }
  const settings = sandboxes.config.store.backend(backend, true);
  const token = `start-${Math.random().toString(36).slice(2)}`;
  const held = sandboxes.capacity.tryHold(backend, token, settings.concurrency, true);
  return {
    queued: !held,
    keep: (sessionId, status) => {
      // A start queued behind other work takes its slot when the queue starts it.
      if (status === "queued") sandboxes.capacity.release(backend, token);
      else sandboxes.capacity.keep(backend, token, sessionId);
    },
  };
}
