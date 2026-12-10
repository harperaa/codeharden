import { randomUUID } from "node:crypto";
import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChanges,
  type HardenHandoffOptions,
  type HardenHandoffRecord,
  type HardenHandoffResult,
  type HardenHandoffTarget,
  hardenWipMessage,
  type ListHardenHandoffChanges,
  type Project,
  type ProjectExecutionBackend,
  type Session,
  type StartHardenHandoff,
} from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { badRequest, conflict, errorMessage, ServiceError } from "../../../services/errors";
import { sessionWorkdir } from "../../../services/sessions/workdir";
import { hardenLifecycleOf, hardenWake } from "../hooks";
import type { HardenSandboxService } from "../wrapper";
import { HandoffBook } from "./book";
import { hardenHandoffBrief } from "./brief";
import { commitConfirmed, confirmedPaths, readChanges } from "./changes";
import { HandoffChecks } from "./checks";
import { concludeHandoff, recoverHandoffs, type Settled } from "./recover";
import { newSessionTitle, startContinuation } from "./start-new";

const BUSY = new Set<Session["status"]>(["created", "queued", "starting", "running", "waiting"]);
const STARTED = new Set<Session["status"]>([
  "running",
  "waiting",
  "idle",
  "completed",
  "interrupted",
]);
const FAILED = new Set<Session["status"]>(["failed", "stopped"]);
const GIT_MS = 5 * 60_000;

export interface HandoffDeps {
  sandboxes: HardenSandboxService;
  services: AppServices;
  /** The server's git broker's clone URL, when one was given (tests): where `origin` points. */
  cloneUrl?: (project: Project) => Promise<string | null>;
  /** How long a handoff's request waits for the new session's start (the rest goes on after). */
  waitMs?: number;
  /** Between two looks at the new session's status. */
  pollMs?: number;
  log?: (message: string) => void;
}

/** What every handoff step needs to know about the session and its places. */
interface Prepared {
  source: Session;
  project: Project;
  fromBackend: ProjectExecutionBackend;
  fromLabel: string;
  toLabel: string;
}

/**
 * "Continue on …" (phase C10, design §8.3 option B). Everything the target's start checks (the
 * placement, the provider's sign-in for sandboxes, the backend's readiness, its spending cap and
 * `CloudSandboxes.admit`) is asked before anything happens; a refusal changes nothing, and wakes
 * nothing. Then, in an order where every step can be undone or left as it is: the old session's
 * stopped sandbox is woken through the same gate (the dialog said so first), its uncommitted
 * paths are listed and only those the person confirmed go into a `wip:` commit (`changes.ts`),
 * its branch is pushed (from a sandbox only through the push rule and `harden.git.push`, never
 * forced), a new session starts on the target from that branch with the brief, and only once it
 * started is the old one made read-only and archived, its sandbox released by the archive rule.
 * From the first step to the last the old session takes no message or answer (`holds`). A failed
 * push or start leaves the old session usable; a restart in the middle completes or rolls back.
 */
export class HardenHandoffs {
  private readonly book: HandoffBook;
  private readonly inFlight = new Set<string>();
  readonly checks: HandoffChecks;
  /** Resolves once the handoffs the last server run left unfinished were settled (tests). */
  readonly recovered: Promise<void>;

  constructor(private readonly deps: HandoffDeps) {
    this.book = new HandoffBook(deps.sandboxes.home, deps.log);
    this.checks = new HandoffChecks(deps);
    this.recovered = recoverHandoffs({
      book: this.book,
      services: deps.services,
      inFlight: this.inFlight,
      settle: (id, ms) => this.settle(id, ms),
      finish: (source, record) => this.finish(source, record),
      conclude: (source, record, outcome) => this.conclude(source, record, outcome),
      log: deps.log,
    }).catch((error: unknown) => deps.log?.(`sandboxes: handoff recovery: ${errorMessage(error)}`));
  }

  /**
   * Why the session takes no write now, or null: it continues elsewhere (read-only), or it is
   * being handed over (final review, minor 18). Synchronous.
   */
  holds(sessionId: string): { code: string; message: string } | null {
    const record = this.book.continuedAs(sessionId);
    if (record) {
      return {
        code: "handed_off",
        message: `${HARDEN_HANDOFF_TEXT.readOnly} Continue in its new session (${record.to}).`,
      };
    }
    if (this.inFlight.has(sessionId)) {
      return { code: "handing_over", message: HARDEN_HANDOFF_TEXT.handingOver };
    }
    // An unreadable book fails closed for every session it names (final review of the fixes).
    if (this.book.suspect(sessionId) || (this.book.blind && this.mayBeHandedOff(sessionId))) {
      return { code: "handoffs_unreadable", message: HARDEN_HANDOFF_TEXT.bookUnreadable };
    }
    return null;
  }

  /**
   * With a record that names nobody it can be read for (N11): a session that runs in a sandbox
   * (Docker or cloud), and an archived one (what a finished handoff leaves its old session as),
   * could each be a handed-off session, so each is held. Fails closed when it can't be told.
   */
  private mayBeHandedOff(sessionId: string): boolean {
    try {
      const session = this.deps.services.sessionRepo.find(sessionId)?.session;
      if (!session) return false;
      if (session.archivedAt) return true;
      const record = session.runnerId
        ? this.deps.sandboxes.runnerRecord(session.runnerId)
        : undefined;
      return !!record?.sandboxRef && record.state !== "deleted";
    } catch {
      return true;
    }
  }

  /** Refused for a session that continues elsewhere or is being handed over (409). */
  assertWritable(sessionId: string): void {
    const held = this.holds(sessionId);
    if (held) throw conflict(held.message, held.code);
  }

  async options(sessionId: string): Promise<HardenHandoffOptions> {
    const { checks } = this;
    const source = this.deps.services.sessionRepo.get(sessionId);
    const project = checks.project(source);
    const continuedAs = this.book.continuedAs(sessionId);
    const from = this.book.continuedFrom(sessionId);
    const blocked = this.blocked(source, project);
    const current = await checks.current(source, project);
    const targets: HardenHandoffTarget[] = [];
    if (project && source.role === "agent") {
      const list = await checks.view.list(project, checks.placementFor(source));
      for (const place of list.placements) {
        if (place.backend === current) continue;
        const reason = blocked ?? (await checks.precheck(source, project, place.backend));
        targets.push({ backend: place.backend, label: place.label, available: !reason, reason });
      }
    }
    return {
      sessionId,
      blocked,
      turnRunning: BUSY.has(source.status),
      inFlight: this.inFlight.has(sessionId),
      branch: source.branch,
      from: project
        ? { backend: current, label: await checks.label(current), stopped: this.stopped(sessionId) }
        : null,
      targets,
      continuedAs: continuedAs
        ? await checks.link(continuedAs.to, continuedAs.toBackend, continuedAs.at)
        : null,
      continuedFrom: from ? await checks.link(from.from, from.fromBackend, from.at) : null,
    };
  }

  /**
   * Every path a `wip:` commit could take, listed after the refusals a start makes (so a refused
   * target wakes nothing); a stopped sandbox is started to read them, and the answer says so.
   */
  async changes(sessionId: string, req: ListHardenHandoffChanges): Promise<HardenHandoffChanges> {
    if (this.inFlight.has(sessionId)) {
      throw conflict(HARDEN_HANDOFF_TEXT.inFlight, "handoff_in_flight");
    }
    await this.prepare(sessionId, req.to);
    return this.read(sessionId);
  }

  /** Hand the session over to `req.to`. Throws `ServiceError`s; see the class comment for order. */
  async start(sessionId: string, req: StartHardenHandoff): Promise<HardenHandoffResult> {
    if (this.inFlight.has(sessionId)) {
      throw conflict(HARDEN_HANDOFF_TEXT.inFlight, "handoff_in_flight");
    }
    const { services } = this.deps;
    const { checks } = this;
    // Held from here: a message or an answer from any device is refused until this ends.
    this.inFlight.add(sessionId);
    let release = true;
    try {
      const { source, project, fromBackend, fromLabel, toLabel } = await this.prepare(
        sessionId,
        req.to,
      );
      const branch = source.branch as string;
      const changes = await this.read(sessionId);
      const paths = confirmedPaths(changes, req);
      if (this.busy(sessionId)) throw conflict(HARDEN_HANDOFF_TEXT.running, "turn_running");
      const runner = services.runners.forSession(sessionId);
      const cwd = sessionWorkdir(source);
      let wipCommitted = false;
      if (paths.length > 0) {
        const message = hardenWipMessage(toLabel);
        const made = await commitConfirmed(
          runner,
          cwd,
          message,
          paths,
          changes.fingerprint,
          GIT_MS,
        );
        wipCommitted = made !== null;
      }
      const committed = new Set(paths);
      const leftOut = changes.files.filter((f) => !committed.has(f.path)).length;
      const kept = wipCommitted ? " Its wip: commit is kept on the branch." : "";
      try {
        await checks.push(runner, project, cwd, branch, GIT_MS);
      } catch (error) {
        throw new ServiceError(
          502,
          "handoff_push_failed",
          `The branch couldn't be pushed: ${errorMessage(error)}. The session stays as it was.${kept}`,
        );
      }
      const commit = await runner
        .request({ name: "git.branches", cwd }, 30_000)
        .then((b) => b.branches.find((x) => !x.remote && x.name === branch)?.commit ?? null)
        .catch(() => null);
      const brief = await hardenHandoffBrief({
        repo: services.sessionRepo,
        utility: services.utility,
        source,
        providerName: checks.providerInfo(source)?.displayName ?? source.provider,
        from: fromLabel,
        to: toLabel,
        fromSandbox: fromBackend !== "local",
        toThisComputer: req.to === "local",
        branch,
        wipCommitted,
        leftOut,
        known: await checks.known(),
      });
      const at = new Date().toISOString();
      // Noted before the start is asked, so a restart in its middle still finds the new session.
      const title = newSessionTitle(source, toLabel);
      // Its own id: the start step writes the new session's id here the moment it exists.
      const id = randomUUID();
      this.book.intend({ from: sessionId, fromBackend, toBackend: req.to, title, at, id });
      let newId: string;
      try {
        newId = await startContinuation(services, source, project, req.to, toLabel, brief, (to) =>
          this.book.created(id, to),
        );
      } catch (error) {
        this.book.settled(sessionId);
        throw new ServiceError(
          502,
          "handoff_start_failed",
          `The new session couldn't start: ${errorMessage(error)}. This session stays usable.${kept}`,
        );
      }
      const record: HardenHandoffRecord = {
        from: sessionId,
        to: newId,
        fromBackend,
        toBackend: req.to,
        at,
        done: false,
      };
      this.book.add(record);
      const outcome = await this.settle(newId, this.deps.waitMs ?? 120_000);
      if (outcome === "failed") {
        this.book.drop(newId);
        throw new ServiceError(
          502,
          "handoff_start_failed",
          `The new session couldn't start on ${toLabel}. This session stays usable.${kept}`,
        );
      }
      if (outcome === "pending") {
        // Still starting (a clone, a setup command): the old one is held until it ran.
        release = false;
        void this.settle(newId, 30 * 60_000)
          .then((late) => this.conclude(source, record, late))
          // Held until it is settled one way or the other: never two live sessions.
          .then((done) => {
            if (done) this.inFlight.delete(sessionId);
          })
          .catch((e: unknown) => this.deps.log?.(`sandboxes: handoff: ${errorMessage(e)}`));
      } else {
        await this.finish(source, record);
      }
      return {
        status: outcome === "started" ? "started" : "starting",
        from: sessionId,
        to: await checks.link(newId, req.to, record.at),
        branch,
        commit,
        wipCommitted,
        leftOut,
      };
    } finally {
      if (release) this.inFlight.delete(sessionId);
    }
  }

  /** The refusals every step makes first, with nothing changed and nothing woken. */
  private async prepare(sessionId: string, to: ProjectExecutionBackend): Promise<Prepared> {
    // A session held by a security notice about its sandbox's push hands nothing over (F1).
    this.deps.sandboxes.holds?.assertNotHeld(sessionId);
    const { checks } = this;
    const source = this.deps.services.sessionRepo.get(sessionId);
    const project = checks.project(source);
    const blocked = this.blocked(source, project, true);
    if (blocked || !project || !source.branch) {
      throw conflict(blocked ?? HARDEN_HANDOFF_TEXT.noBranch, "handoff_refused");
    }
    if (BUSY.has(source.status)) throw conflict(HARDEN_HANDOFF_TEXT.running, "turn_running");
    const fromBackend = await checks.current(source, project);
    if (to === fromBackend) throw badRequest("The session already runs there", "same_place");
    const refused = await checks.precheck(source, project, to);
    if (refused) throw new ServiceError(409, "handoff_refused", refused);
    return {
      source,
      project,
      fromBackend,
      fromLabel: await checks.label(fromBackend),
      toLabel: await checks.label(to),
    };
  }

  /** The session's uncommitted paths, its stopped sandbox woken first (through the gate). */
  private async read(sessionId: string): Promise<HardenHandoffChanges> {
    const { services, sandboxes } = this.deps;
    const woke = this.stopped(sessionId);
    await hardenWake(sandboxes, sessionId, "view");
    const source = services.sessionRepo.get(sessionId);
    return readChanges(services.runners.forSession(sessionId), sessionWorkdir(source), woke);
  }

  /** The lifecycle stopped the session's sandbox: reading it means starting it. */
  private stopped(sessionId: string): boolean {
    return (hardenLifecycleOf(this.deps.sandboxes)?.stoppedReason(sessionId) ?? null) !== null;
  }

  /** A turn runs, or a message is on its way to the runner. */
  private busy(sessionId: string): boolean {
    const { services } = this.deps;
    return (
      BUSY.has(services.sessionRepo.get(sessionId).status) ||
      services.sessions.isDelivering(sessionId)
    );
  }

  /** The new session runs: it targets the old one's base branch, and the old one is archived. */
  private async finish(source: Session, record: HardenHandoffRecord): Promise<void> {
    const { services, log } = this.deps;
    this.book.finish(record.to);
    const base = source.baseBranch;
    if (base) {
      services.sessionRepo.update(record.to, (s) =>
        s.baseBranch === base ? s : { ...s, baseBranch: base },
      );
    }
    // Its agent's tools stop working with it: no MCP call of the read-only session goes through.
    try {
      services.mcpTokens.revokeSession(source.id);
    } catch (error) {
      log?.(`sandboxes: handoff: revoking ${source.id}'s tokens failed: ${errorMessage(error)}`);
    }
    // Released by the archive rule: a clone with work that exists nowhere else is kept.
    const archived = await services.worktreeCleanup
      .archive(source.id, { force: false })
      .catch((e: unknown) => {
        log?.(`sandboxes: handoff: archiving ${source.id} failed: ${errorMessage(e)}`);
        return null;
      });
    const kept = archived?.worktree.status ?? "unknown";
    log?.(`sandboxes: session ${source.id} continues as ${record.to}; its workspace: ${kept}`);
  }

  /** A handoff whose wait for its new session ended (`concludeHandoff`); true once settled. */
  conclude(source: Session, record: HardenHandoffRecord, outcome: Settled): Promise<boolean> {
    return concludeHandoff(
      {
        book: this.book,
        stop: (id) => this.deps.services.sessions.stop(id),
        settle: (id, ms) => this.settle(id, ms),
        finish: (s, r) => this.finish(s, r),
        log: this.deps.log,
      },
      source,
      record,
      outcome,
    );
  }

  /** `started`, `failed`, or `pending` when `ms` passed first. */
  private async settle(sessionId: string, ms: number): Promise<Settled> {
    const until = Date.now() + ms;
    const poll = this.deps.pollMs ?? 250;
    for (;;) {
      const status = this.deps.services.sessionRepo.find(sessionId)?.session.status;
      if (!status || FAILED.has(status)) return "failed";
      if (STARTED.has(status)) return "started";
      if (Date.now() >= until) return "pending";
      await new Promise((r) => setTimeout(r, poll).unref?.());
    }
  }

  /**
   * Why no handoff can start for the session now, whatever the target; null when one can.
   * `ours`: asked from inside a handoff, which holds the session itself.
   */
  private blocked(source: Session, project: Project | null, ours = false): string | null {
    if (source.role !== "agent") return HARDEN_HANDOFF_TEXT.locked;
    if (this.book.unreadable) return HARDEN_HANDOFF_TEXT.bookUnreadable;
    if (this.book.continuedAs(source.id)) return HARDEN_HANDOFF_TEXT.done;
    if (!ours && this.inFlight.has(source.id)) return HARDEN_HANDOFF_TEXT.inFlight;
    if (project?.kind !== "github") return HARDEN_HANDOFF_TEXT.notGithub;
    if (!source.branch || source.branch === source.baseBranch) return HARDEN_HANDOFF_TEXT.noBranch;
    return null;
  }
}
