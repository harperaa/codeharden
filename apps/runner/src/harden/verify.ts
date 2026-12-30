import { realpathSync, statSync } from "node:fs";
import type {
  HardenVerifyJobState,
  HardenVerifyStartCommand,
  HardenVerifyStarted,
  HardenVerifyStatusCommand,
  HardenVerifyStopCommand,
  HardenVerifyStopped,
  VerificationLocalJobResult,
} from "@codeden/contracts";
import { isInsidePath, systemTestJobDeps, TestJob, type TestJobDeps } from "@codeden/providers";
import type { RunnerCore } from "../commands";
import { CommandError } from "../errors";

/**
 * `harden.verify.start/status/stop` (CodeHarden, `docs/codeharden-verification-mode.md`, "Local
 * tests"): verification's local test job of a sandboxed project, run by the review session's
 * runner in a detached checkout of the pull request's head made from the session's clone.
 *
 * The command comes from the server, which reads it from the person's confirmed settings
 * (`<home>/harden-verification.json` on the app's computer) and nowhere else; this file never
 * reads one from the workspace, an agent or a tool. It runs with no shell, on the shared engine
 * (`TestJob` in `@codeden/providers`), whose processes end by the process-family rule only. One
 * job per session: a new start replaces the old one. Registered by one `case` group in
 * `commands.ts`; the runner's close stops them all.
 */

/** Test seams for one runner home: scripted git and processes. Never set in a product. */
const SEAMS = new Map<string, Partial<TestJobDeps>>();

/** Use scripted git and processes for the runner over `home` (tests); null removes them. */
export function hardenVerifySeam(home: string, seam: Partial<TestJobDeps> | null): void {
  if (seam) SEAMS.set(home, seam);
  else SEAMS.delete(home);
}

interface Entry {
  jobId: string;
  job: TestJob;
  result: VerificationLocalJobResult | null;
}

class RunnerVerifyJobs {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly core: RunnerCore) {}

  async start(cmd: HardenVerifyStartCommand): Promise<HardenVerifyStarted> {
    if (this.core.backend === "local") {
      throw new CommandError(
        "unsupported",
        "Local tests of a project on the app's own computer are run by the app",
      );
    }
    const repo = this.workspace(cmd.cwd);
    await this.stopSession(cmd.sessionId);
    const deps = { ...systemTestJobDeps(), ...SEAMS.get(this.core.home) };
    const job = new TestJob(
      {
        repo,
        headSha: cmd.headSha,
        kind: cmd.kind,
        command: cmd.command,
        files: cmd.files,
        timeoutMs: cmd.timeoutMs,
      },
      deps,
    );
    const entry: Entry = { jobId: cmd.jobId, job, result: null };
    this.entries.set(cmd.sessionId, entry);
    void job.done.then((result) => {
      entry.result = result;
    });
    return { jobId: cmd.jobId };
  }

  async status(cmd: HardenVerifyStatusCommand): Promise<HardenVerifyJobState> {
    const entry = this.entry(cmd.sessionId, cmd.jobId);
    if (!entry) return { jobId: cmd.jobId, known: false, result: null };
    return { jobId: entry.jobId, known: true, result: entry.result };
  }

  async stop(cmd: HardenVerifyStopCommand): Promise<HardenVerifyStopped> {
    if (!this.entry(cmd.sessionId, cmd.jobId)) return { stopped: false };
    await this.stopSession(cmd.sessionId);
    return { stopped: true };
  }

  async closeAll(): Promise<void> {
    const all = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(all.map((e) => e.job.stop().catch(() => undefined)));
  }

  private entry(sessionId: string, jobId: string): Entry | undefined {
    const entry = this.entries.get(sessionId);
    return entry?.jobId === jobId ? entry : undefined;
  }

  private async stopSession(sessionId: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    this.entries.delete(sessionId);
    await entry.job.stop().catch(() => undefined);
  }

  /** The session's clone: a folder inside this runner's home, as its workspaces all are. */
  private workspace(requested: string): string {
    let real: string;
    let home: string;
    try {
      real = realpathSync(requested);
      home = realpathSync(this.core.home);
    } catch {
      throw new CommandError("cwd_missing", "The session's workspace isn't there");
    }
    if (!isInsidePath(home, real) || real === home || !statSync(real).isDirectory()) {
      throw new CommandError("bad_request", "A test job runs only from a session's own workspace");
    }
    return real;
  }
}

const HOSTS = new WeakMap<RunnerCore, RunnerVerifyJobs>();

function jobsOf(core: RunnerCore): RunnerVerifyJobs {
  let host = HOSTS.get(core);
  if (!host) {
    host = new RunnerVerifyJobs(core);
    HOSTS.set(core, host);
  }
  return host;
}

type VerifyCommand = HardenVerifyStartCommand | HardenVerifyStatusCommand | HardenVerifyStopCommand;

/** One `harden.verify.*` command from the server (`commands.ts`). */
export function executeHardenVerify(
  core: RunnerCore,
  command: VerifyCommand,
): Promise<HardenVerifyStarted | HardenVerifyJobState | HardenVerifyStopped> {
  const host = jobsOf(core);
  switch (command.name) {
    case "harden.verify.start":
      return host.start(command);
    case "harden.verify.status":
      return host.status(command);
    case "harden.verify.stop":
      return host.stop(command);
  }
}

/** The runner closes: every test job it runs ends (`runner.ts`, beside the previews). */
export async function closeHardenVerifyJobs(core: RunnerCore): Promise<void> {
  const host = HOSTS.get(core);
  if (!host) return;
  HOSTS.delete(core);
  await host.closeAll();
}
