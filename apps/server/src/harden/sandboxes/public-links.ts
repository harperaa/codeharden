import { createHash, randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import {
  type DevPreviewStatus,
  HARDEN_PUBLIC_LINK_REASONS,
  HARDEN_PUBLIC_LINK_TOKEN_BYTES,
  HardenGateOpened,
  type HardenPublicLinkInfo,
  type HardenPublicLinkMade,
  type HardenPublicLinkRecord,
  type HardenPublicLinkState,
  type HardenPublicLinks,
  HardenPublicLinksFile,
  isCloudBackendId,
  type Session,
  stripTerminalCodes,
} from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../json-file";
import { conflict, errorMessage, ServiceError } from "../../services/errors";
import type { RunnerPort } from "../../services/runner-port";
import type { CloudExecutionBackend } from "./backend";
import type { HardenSandboxService } from "./wrapper";

/** The file's name in the server's home. */
export const HARDEN_PUBLIC_LINKS_FILE = "harden-public-links.json";

const GATE_TIMEOUT_MS = 15_000;

/** What a link needs of the session's preview in its sandbox (`SandboxPreview`). */
export interface LinkedPreview {
  runId: string | null;
  status: DevPreviewStatus;
  url: string | null;
  ports: number[];
}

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

/** One plain line of a runner's or provider's words. */
function clean(text: string): string {
  return stripTerminalCodes(text).replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * Public links to dev previews in cloud sandboxes (phase C9, design §10.4, the owner's decision
 * of §14 question 4). The server decides everything: who may make one (a person, on this
 * computer, for a session a person started, on a backend that allows it and can open a port),
 * what the runner's gate gets (the token's digest, never the token), which port is opened (the
 * gate's, never the preview's), and when it closes (on demand, with the preview, with the
 * sandbox's stop or rollover, at a restart). The token is made here, put in the link that is
 * returned once, and kept nowhere: not in the file below, a log, an event or the journal.
 *
 * A close the provider can't confirm stops the sandbox (fail closed) and is tried again at the
 * next sweep. A link is never activity: it keeps nothing running.
 */
export class PublicLinks {
  private readonly file: string;
  private readonly records = new Map<string, HardenPublicLinkRecord>();
  /** The preview run each link of this server run belongs to; a record without one is left over. */
  private readonly runs = new Map<string, string>();
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: PublicLinksDeps) {
    this.file = join(deps.sandboxes.home, HARDEN_PUBLIC_LINKS_FILE);
    const raw = readJsonFile(this.file);
    const parsed = HardenPublicLinksFile.safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      deps.log?.(`sandboxes: ${HARDEN_PUBLIC_LINKS_FILE} couldn't be read`);
    }
    for (const link of parsed.success ? parsed.data.links : []) {
      this.records.set(link.sessionId, link);
    }
  }

  /** Every link that exists now (the Dev Servers page). Never a URL. */
  list(): HardenPublicLinks {
    return { links: [...this.records.values()].map(info) };
  }

  /** Whether the session's preview may get a link now, and the one it has. */
  async state(sessionId: string, remote: boolean): Promise<HardenPublicLinkState> {
    const record = this.records.get(sessionId);
    const reason = await this.refusal(sessionId, remote);
    return {
      sessionId,
      available: reason === null,
      reason,
      link: record ? info(record) : null,
      remote,
    };
  }

  /**
   * Make the session's link (a link it had is revoked first). The URL comes back once; the
   * server keeps no copy of its token.
   */
  make(sessionId: string, remote: boolean): Promise<HardenPublicLinkMade> {
    return this.serial(sessionId, async () => {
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
        createdAt: new Date(this.deps.now()).toISOString(),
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
      // The run may have ended while the port opened: the link goes with it.
      if (origin && this.deps.preview(sessionId)?.runId !== run)
        failure = HARDEN_PUBLIC_LINK_REASONS.notRunning;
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
   * Close every link whose preview run isn't running any more: left by a restart, by a stop the
   * server didn't see, or by a close that wasn't confirmed (tried again). The lifecycle's tick.
   */
  async sweep(): Promise<void> {
    for (const sessionId of [...this.records.keys()]) {
      const preview = this.deps.preview(sessionId);
      const live = preview?.status === "running" && this.runs.get(sessionId) === preview.runId;
      if (live) continue;
      await this.serial(sessionId, () =>
        this.revokeNow(sessionId, "its preview isn't running"),
      ).catch((error: unknown) =>
        this.deps.log?.(`sandboxes: a public link: ${errorMessage(error)}`),
      );
    }
  }

  /** Why the session's preview can't get a link now; null when it can. */
  private async refusal(sessionId: string, remote: boolean): Promise<string | null> {
    const R = HARDEN_PUBLIC_LINK_REASONS;
    if (remote) return R.remote;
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
    this.records.delete(sessionId);
    this.write();
    this.deps.log?.(`sandboxes: ${record.sandbox}: public link closed (${why})`);
  }

  /** The runner's gate for the session closes; a runner that can't be reached is no error. */
  private async closeGate(sessionId: string): Promise<void> {
    try {
      const runner = this.deps.runner(sessionId);
      if (!runner.isConnected()) return;
      await runner.request({ name: "harden.gate.close", sessionId }, GATE_TIMEOUT_MS);
    } catch {
      // The port's close below is what counts; the gate ends with the run anyway.
    }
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

function info(record: HardenPublicLinkRecord): HardenPublicLinkInfo {
  return {
    sessionId: record.sessionId,
    projectId: record.projectId,
    backend: record.backend,
    createdAt: record.createdAt,
  };
}

/** The preview's linked port: the one its strip opens, and one of the ports its run was given. */
function linkedPort(preview: LinkedPreview): number | null {
  if (!preview.url) return null;
  try {
    const port = Number(new URL(preview.url).port);
    return preview.ports.includes(port) ? port : null;
  } catch {
    return null;
  }
}

/**
 * The origin a driver gave the gate's port: https anywhere, or plain http on this machine's
 * loopback (the scripted backend, whose "sandbox" is this machine). Nothing else is handed out.
 */
function linkOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === "https:") return parsed.origin;
    if (parsed.protocol === "http:" && parsed.hostname === "127.0.0.1") return parsed.origin;
    return null;
  } catch {
    return null;
  }
}
