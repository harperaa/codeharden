import { createHash, randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import {
  type CloudBackendId,
  HARDEN_PUBLIC_LINK_ENDS,
  HARDEN_PUBLIC_LINK_REASONS,
  HARDEN_PUBLIC_LINK_TOKEN_BYTES,
  HardenGateOpened,
  type HardenPublicLinkMade,
  type HardenPublicLinkRecord,
  type HardenPublicLinkState,
  type HardenPublicLinks,
  HardenPublicLinksFile,
  isCloudBackendId,
  type Session,
} from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../json-file";
import { conflict, errorMessage, ServiceError } from "../../services/errors";
import type { RunnerPort } from "../../services/runner-port";
import type { CloudExecutionBackend } from "./backend";
import {
  clean,
  closeGate,
  expiresAt,
  GATE_TIMEOUT_MS,
  type LinkedPreview,
  linkedPort,
  linkInfo,
  linkOrigin,
  linksEndOn,
  tellOrigin,
} from "./public-link-parts";
import type { HardenSandboxService } from "./wrapper";

export type { LinkedPreview } from "./public-link-parts";

/** The file's name in the server's home. */
export const HARDEN_PUBLIC_LINKS_FILE = "harden-public-links.json";

export interface PublicLinksDeps {
  sandboxes: HardenSandboxService;
  session(id: string): Session | undefined;
  /** The session's preview, when it runs in a sandbox (`devPreview.inSandboxes.handle`). */
  preview(sessionId: string): LinkedPreview | undefined;
  /** The runner the session is routed to now. */
  runner(sessionId: string): RunnerPort;
  /** Fail closed: stop the sandbox through the lifecycle, its timeline saying why. */
  stop(backend: CloudExecutionBackend, name: string, sessionId: string, why: string): Promise<void>;
  now(): number;
  log?(message: string): void;
}

interface Placed {
  session: Session;
  backend: CloudExecutionBackend;
  name: string;
  preview: LinkedPreview | undefined;
}

/**
 * Public links to dev previews in cloud sandboxes (phase C9, design §10.4, the owner's decision
 * of §14 question 4). The server decides everything: who may make one (a person, on this
 * computer, for a session a person started, on a backend that allows it and can open a port),
 * what the runner's gate gets (the token's digest, never the token; then the origin its port got),
 * which port is opened (the gate's, never the preview's), and when it closes (on demand, with the
 * preview, with the sandbox's stop or rollover, when its lifetime is up, when public links, the
 * backend or its credential go, at a restart). The token is made here, put in the link that is
 * returned once, and kept nowhere: not in the file below, a log, an event or the journal.
 *
 * A close the provider can't confirm stops the sandbox (fail closed) and is tried again at the
 * next sweep, and before the sandbox is resumed (its port is saved with it at the provider). A
 * link is never activity by itself: only requests through it are (`SandboxPreviews.inUse`).
 */
export class PublicLinks {
  private readonly file: string;
  private readonly records = new Map<string, HardenPublicLinkRecord>();
  /** The preview run each link of this server run belongs to; a record without one is left over. */
  private readonly runs = new Map<string, string>();
  private readonly chains = new Map<string, Promise<unknown>>();
  /** The clock a link's lifetime is counted on; tests move it. */
  now: () => number;

  constructor(private readonly deps: PublicLinksDeps) {
    this.now = deps.now;
    this.file = join(deps.sandboxes.home, HARDEN_PUBLIC_LINKS_FILE);
    const raw = readJsonFile(this.file);
    const parsed = HardenPublicLinksFile.safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      deps.log?.(`sandboxes: ${HARDEN_PUBLIC_LINKS_FILE} couldn't be read`);
    }
    for (const link of parsed.success ? parsed.data.links : []) {
      this.records.set(link.sessionId, link);
    }
    // A port a failed close left open is closed before its sandbox runs again (minor 12): the
    // provider saves a sandbox's ports with it, so a resume would bring the address back.
    void deps.sandboxes.cloud
      .all()
      .then((all) => {
        for (const backend of all) {
          backend.guards.beforeResume.push((name) => this.beforeResume(backend, name));
        }
      })
      .catch(() => undefined);
  }

  /** Every link that exists now (the Dev Servers page). Never a URL. */
  list(): HardenPublicLinks {
    return { links: [...this.records.values()].map((r) => this.info(r)) };
  }

  /** Whether the server holds a link for the session now. */
  has(sessionId: string): boolean {
    return this.records.has(sessionId) && this.runs.has(sessionId);
  }

  /** Whether the session's preview may get a link now, and the one it has. */
  async state(sessionId: string, remote: boolean): Promise<HardenPublicLinkState> {
    const record = this.records.get(sessionId);
    const reason = await this.refusal(sessionId, remote);
    const placed = await this.placed(sessionId);
    return {
      sessionId,
      available: reason === null,
      reason,
      link: record ? this.info(record) : null,
      remote,
      maxMinutes: placed
        ? this.deps.sandboxes.config.settings(placed.backend.driver).publicLinkMinutes
        : null,
    };
  }

  /**
   * Make the session's link (a link it had is revoked first). The URL comes back once; the
   * server keeps no copy of its token.
   */
  make(sessionId: string, remote: boolean): Promise<HardenPublicLinkMade> {
    return this.serial(sessionId, async () => {
      // A session held by a security notice gets no link (F1), before anything is opened.
      this.deps.sandboxes.holds?.assertNotHeld(sessionId);
      const why = await this.refusal(sessionId, remote);
      if (why) {
        throw remote
          ? new ServiceError(403, "forbidden", why)
          : conflict(why, "public_link_unavailable");
      }
      const placed = (await this.placed(sessionId)) as Placed;
      const preview = placed.preview as LinkedPreview;
      await this.revokeNow(sessionId, "a new link was made");
      const target = linkedPort(preview);
      const run = preview.runId;
      if (target === null || !run)
        throw conflict(HARDEN_PUBLIC_LINK_REASONS.notRunning, "not_running");
      const token = randomBytes(HARDEN_PUBLIC_LINK_TOKEN_BYTES).toString("base64url");
      const digest = createHash("sha256").update(token, "utf8").digest("hex");
      const runner = this.deps.runner(sessionId);
      let reply: unknown;
      try {
        reply = await runner.request(
          {
            name: "harden.gate.open",
            sessionId,
            run,
            port: target,
            digest,
            listen: placed.backend.driver.publicListen ?? "all",
          },
          GATE_TIMEOUT_MS,
        );
      } catch (error) {
        throw conflict(
          `The sandbox's runner couldn't open the link's gate: ${clean(errorMessage(error))}`,
          "public_link_failed",
        );
      }
      const opened = HardenGateOpened.safeParse(reply);
      if (!opened.success || opened.data.run !== run || preview.ports.includes(opened.data.port)) {
        await this.closeGate(sessionId);
        throw conflict(
          "The sandbox's runner answered with something the app can't use.",
          "public_link_failed",
        );
      }
      const record: HardenPublicLinkRecord = {
        sessionId,
        projectId: placed.session.projectId ?? null,
        backend: placed.backend.id,
        sandbox: placed.name,
        gatePort: opened.data.port,
        createdAt: new Date(this.now()).toISOString(),
      };
      // Written before the port opens, so a crash in between still closes it at the restart.
      this.records.set(sessionId, record);
      this.runs.set(sessionId, run);
      this.write();
      let origin: string | null = null;
      let failure = "";
      try {
        const opened = await (
          placed.backend.driver.openPort as NonNullable<CloudExecutionBackend["driver"]["openPort"]>
        )(placed.name, record.gatePort);
        origin = linkOrigin(opened.url);
        if (!origin) failure = "the provider answered with an address the app doesn't know";
      } catch (error) {
        failure = clean(errorMessage(error));
      }
      // The gate trades no token until it knows the origin its port answers on (minor 10).
      if (origin && !failure) failure = await tellOrigin(runner, sessionId, run, origin);
      // The run may have ended while the port opened: the link goes with it.
      if (origin && this.deps.preview(sessionId)?.runId !== run)
        failure = HARDEN_PUBLIC_LINK_REASONS.notRunning;
      // Asked again now the port is open: links switched off, the backend off or the session
      // held while it opened close it here, not at the next sweep (the review of the fixes).
      if (origin && !failure) failure = (await this.refusal(sessionId, false)) ?? "";
      if (!origin || failure) {
        await this.revokeNow(sessionId, "making it failed").catch(() => undefined);
        throw new ServiceError(
          502,
          "public_link_failed",
          `The public link couldn't be made: ${failure}`,
        );
      }
      this.deps.log?.(`sandboxes: ${placed.name}: public link made for a preview`);
      return { url: `${origin}/?t=${token}`, state: await this.state(sessionId, false) };
    });
  }

  /** "Revoke link": from any device. Throws 503 when the close can't be confirmed (the sandbox stops). */
  revoke(sessionId: string, remote: boolean): Promise<HardenPublicLinkState> {
    return this.serial(sessionId, async () => {
      await this.revokeNow(sessionId, "revoked");
      return this.state(sessionId, remote);
    });
  }

  /** The session's preview stopped running (or started a new run): its link goes. Never throws. */
  ended(sessionId: string): void {
    if (!this.records.has(sessionId)) return;
    void this.serial(sessionId, () => this.revokeNow(sessionId, "the preview stopped")).catch(
      (error: unknown) => this.deps.log?.(`sandboxes: a public link: ${errorMessage(error)}`),
    );
  }

  /**
   * Close every link on `backend` now (its credential is about to go, I-C): a close needs the
   * provider, so it runs before the credential is removed. Never throws; a close that fails stops
   * the sandbox and is tried again at the next sweep.
   */
  async closeAllOn(backend: CloudBackendId, why: string): Promise<void> {
    for (const record of [...this.records.values()].filter((r) => r.backend === backend)) {
      await this.serial(record.sessionId, () => this.revokeNow(record.sessionId, why)).catch(
        (error: unknown) => this.deps.log?.(`sandboxes: a public link: ${errorMessage(error)}`),
      );
    }
  }

  /**
   * Close every link that may not stay open: its preview run isn't running any more (left by a
   * restart, by a stop the server didn't see, or by a close that wasn't confirmed: tried again),
   * its lifetime is up, or its backend no longer allows links (public links switched off, the
   * backend off, a credential it needs gone). The lifecycle's tick, and every settings save.
   */
  async sweep(): Promise<void> {
    for (const sessionId of [...this.records.keys()]) {
      const why = await this.endReason(sessionId);
      if (!why) continue;
      await this.serial(sessionId, () => this.revokeNow(sessionId, why)).catch((error: unknown) =>
        this.deps.log?.(`sandboxes: a public link: ${errorMessage(error)}`),
      );
    }
  }

  /** Why the session's link must close now, or null while it may stay open. */
  private async endReason(sessionId: string): Promise<string | null> {
    const record = this.records.get(sessionId);
    if (!record) return null;
    const preview = this.deps.preview(sessionId);
    const live = preview?.status === "running" && this.runs.get(sessionId) === preview.runId;
    if (!live) return "its preview isn't running";
    if (this.deps.sandboxes.holds?.refusal(sessionId)) return "its session is held";
    const backend = await this.deps.sandboxes.cloud.backend(record.backend);
    if (!backend) return HARDEN_PUBLIC_LINK_ENDS.off;
    const ends = await linksEndOn(this.deps.sandboxes, backend);
    if (ends) return ends;
    const settings = this.deps.sandboxes.config.settings(backend.driver);
    if (this.now() >= expiresAt(record.createdAt, settings)) return HARDEN_PUBLIC_LINK_ENDS.expired;
    return null;
  }

  /** Why the session's preview can't get a link now; null when it can. */
  private async refusal(sessionId: string, remote: boolean): Promise<string | null> {
    const R = HARDEN_PUBLIC_LINK_REASONS;
    if (remote) return R.remote;
    const held = this.deps.sandboxes.holds?.refusal(sessionId);
    if (held) return held;
    const placed = await this.placed(sessionId);
    if (!placed) return R.notSandbox;
    const { session, backend, name, preview } = placed;
    if (session.startedBy.kind !== "user" || session.automationRunId) return R.notPerson;
    const driver = backend.driver;
    if (driver.capabilities().publicPorts.max < 1 || !driver.openPort || !driver.closePort) {
      return R.notAvailable;
    }
    if (!this.deps.sandboxes.config.settings(driver).publicLinks) return R.notAllowed;
    if (this.deps.sandboxes.cloud.markedStopped(backend.id, name)) return R.stopped;
    if (preview?.status !== "running" || linkedPort(preview) === null) return R.notRunning;
    return null;
  }

  /** The session's cloud sandbox, by the server's own runner record, and its preview. */
  private async placed(sessionId: string): Promise<Placed | null> {
    const session = this.deps.session(sessionId);
    if (!session?.runnerId) return null;
    const record = this.deps.sandboxes.runnerRecord(session.runnerId);
    if (!record || record.home || !record.sandboxRef || record.state === "deleted") return null;
    if (record.sessionId !== sessionId || !isCloudBackendId(record.backend)) return null;
    const backend = await this.deps.sandboxes.cloud.backend(record.backend);
    if (!backend) return null;
    return { session, backend, name: record.sandboxRef, preview: this.deps.preview(sessionId) };
  }

  /**
   * Before a stopped sandbox is resumed: a link record still kept for it (a close that failed or
   * wasn't confirmed) has its port closed first; when that fails, the resume is refused.
   */
  private async beforeResume(backend: CloudExecutionBackend, name: string): Promise<void> {
    const left = [...this.records.values()].filter(
      (r) => r.backend === backend.id && r.sandbox === name,
    );
    for (const record of left) {
      await this.serial(record.sessionId, async () => {
        if (this.records.get(record.sessionId) !== record) return;
        try {
          if (!backend.driver.closePort) throw new Error("its backend can't close ports");
          await backend.driver.closePort(name, record.gatePort);
        } catch (error) {
          throw new ServiceError(
            503,
            "public_link_close_unconfirmed",
            `${name} isn't resumed: its preview's public link couldn't be confirmed closed (${clean(errorMessage(error))}), and a resume would open it again.`,
          );
        }
        this.forget(record.sessionId);
        this.deps.log?.(`sandboxes: ${name}: public link closed (before a resume)`);
      });
    }
  }

  /** The gate first (its cookie stops at once), then the port, confirmed or failed closed. */
  private async revokeNow(sessionId: string, why: string): Promise<void> {
    const record = this.records.get(sessionId);
    if (!record) return;
    await this.closeGate(sessionId);
    this.runs.delete(sessionId);
    const backend = await this.deps.sandboxes.cloud.backend(record.backend);
    try {
      if (!backend?.driver.closePort) throw new Error("its backend can't close ports");
      await backend.driver.closePort(record.sandbox, record.gatePort);
    } catch (error) {
      const reason = `its preview's public link couldn't be confirmed closed (${clean(errorMessage(error))})`;
      this.deps.log?.(`sandboxes: ${record.sandbox}: ${reason}; stopping it`);
      // Fail closed: stopping the sandbox ends the port's run. The close is tried again.
      if (backend && !this.deps.sandboxes.cloud.markedStopped(backend.id, record.sandbox)) {
        await this.deps
          .stop(backend, record.sandbox, sessionId, reason)
          .catch((e: unknown) =>
            this.deps.log?.(`sandboxes: ${record.sandbox}: stopping it failed: ${errorMessage(e)}`),
          );
      }
      throw new ServiceError(
        503,
        "public_link_close_unconfirmed",
        `The link's port couldn't be confirmed closed, so its sandbox was stopped. ${reason}.`,
      );
    }
    this.forget(sessionId);
    this.deps.log?.(`sandboxes: ${record.sandbox}: public link closed (${why})`);
  }

  private forget(sessionId: string): void {
    this.records.delete(sessionId);
    this.runs.delete(sessionId);
    this.write();
  }

  private closeGate(sessionId: string): Promise<void> {
    return closeGate(() => this.deps.runner(sessionId), sessionId);
  }

  /** One make or revoke at a time per session. */
  private serial<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const before = this.chains.get(sessionId) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(work);
    const settled = next.catch(() => undefined);
    this.chains.set(sessionId, settled);
    void settled.then(() => {
      if (this.chains.get(sessionId) === settled) this.chains.delete(sessionId);
    });
    return next;
  }

  private info(record: HardenPublicLinkRecord) {
    const backend = this.deps.sandboxes.config.store.backend(record.backend, false);
    return linkInfo(record, backend);
  }

  private write(): void {
    const value: HardenPublicLinksFile = { version: 1, links: [...this.records.values()] };
    writeJsonFile(this.file, value, 0o600);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
  }
}
