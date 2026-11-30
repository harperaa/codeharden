import { randomBytes } from "node:crypto";
import { VERCEL_RUNNER_BASE_IMAGE } from "@codeden/contracts";
import { deadline } from "./deadline";
import type { VercelClient, VercelSandbox } from "./port";
import { type RecipeFile, VERCEL_UPLOAD_DIR } from "./recipe";

/** How long a runner snapshot lasts after its last use: under the 14 days after which Vercel removes a sandbox it can't resume. */
export const RUNNER_SNAPSHOT_EXPIRATION_MS = 10 * 24 * 3_600_000;

/** The builder's tag: not the install's label, so the sweep never takes it for an orphan. */
export const BUILDER_TAG = "codeharden.builder";

/** How long the builder may run (the install takes a few minutes). */
const BUILDER_TIMEOUT_MS = 30 * 60_000;

/** At most this much per `writeFiles` request. */
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

/** A progress line: one line of text, bounded. */
function line(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

export interface PrepareInput {
  client: VercelClient;
  region: string;
  installId: string;
  files: RecipeFile[];
  digest: string;
  progress: (line: string) => void;
  /** Cleans a line of anything secret before it is shown (the driver's scrub). */
  scrub: (text: string) => string;
  /** Books the builder's run before it is deleted (review of C7, M5). */
  beforeRemove?: (name: string) => Promise<void>;
}

/**
 * Make the runner snapshot (`docs/codeharden-cloud-sandboxes.md` §5.4): a builder sandbox from the
 * managed Node 24 image with the network open (it installs from the OS archive and npm), the
 * bundle uploaded, the install script run as root, then `snapshot()` (which stops the builder)
 * and the builder deleted without its snapshots. The builder is removed whatever happens.
 */
export async function prepareRunnerSnapshot(
  input: PrepareInput,
): Promise<{ snapshotId: string; sizeBytes: number | null }> {
  const { client, progress } = input;
  const name = `ch-build-${input.digest.slice(0, 8)}-${randomBytes(3).toString("hex")}`;
  progress(`Making a builder sandbox from ${VERCEL_RUNNER_BASE_IMAGE} in ${input.region}`);
  let builder: VercelSandbox;
  try {
    builder = await deadline(
      client.create({
        name,
        source: { type: "image", image: VERCEL_RUNNER_BASE_IMAGE },
        vcpus: 1,
        region: input.region,
        timeoutMs: BUILDER_TIMEOUT_MS,
        networkPolicy: "allow-all",
        tags: { [BUILDER_TAG]: input.installId },
        persistent: false,
        snapshotExpirationMs: RUNNER_SNAPSHOT_EXPIRATION_MS,
      }),
      "Making the builder sandbox",
      2 * 60_000,
    );
  } catch (error) {
    // A create past its deadline may still have made it: it is deleted, never left billing.
    const made = await deadline(client.get(name), "Finding the builder").catch(() => null);
    await made?.delete({ snapshots: true }).catch(() => undefined);
    throw error;
  }
  let snapshotted = false;
  try {
    await upload(builder, input.files, progress);
    await install(builder, input);
    progress("Saving the snapshot (this stops the builder)");
    const snap = await deadline(
      builder.snapshot(RUNNER_SNAPSHOT_EXPIRATION_MS),
      "Saving the runner snapshot",
      15 * 60_000,
    );
    snapshotted = true;
    progress(`Snapshot ${snap.snapshotId} saved`);
    return snap;
  } finally {
    // Its run is booked first (the snapshot stopped it; a failed one is stopped by the booking).
    await input.beforeRemove?.(name).catch(() => undefined);
    // Without its snapshots: the one just made is the runner snapshot.
    await deadline(builder.delete({ snapshots: !snapshotted }), "Deleting the builder").catch(
      (error: unknown) => {
        progress(line(`The builder ${name} couldn't be deleted: ${input.scrub(String(error))}`));
      },
    );
  }
}

async function upload(builder: VercelSandbox, files: RecipeFile[], progress: (l: string) => void) {
  const total = files.reduce((n, f) => n + f.data.length, 0);
  progress(`Uploading the runner bundle (${files.length} files, ${(total / 1e6).toFixed(1)} MB)`);
  let batch: RecipeFile[] = [];
  let bytes = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    await deadline(
      builder.writeFiles(
        batch.map((f) => ({
          path: `${VERCEL_UPLOAD_DIR}/${f.path}`,
          content: new Uint8Array(f.data),
          ...(f.path.endsWith(".sh") ? { mode: 0o755 } : {}),
        })),
      ),
      "Uploading the runner bundle",
      5 * 60_000,
    );
    batch = [];
    bytes = 0;
  };
  for (const file of files) {
    if (bytes + file.data.length > UPLOAD_CHUNK_BYTES) await flush();
    batch.push(file);
    bytes += file.data.length;
  }
  await flush();
}

async function install(builder: VercelSandbox, input: PrepareInput) {
  input.progress("Installing (system packages, the runner, Chrome, the agent CLIs)");
  const cmd = await deadline(
    builder.runCommand({ cmd: "sh", args: [`${VERCEL_UPLOAD_DIR}/prepare.sh`], sudo: true }),
    "Starting the install",
  );
  const tail: string[] = [];
  let partial = "";
  // The steps are shown, and every line of the last one (the versions installed).
  let versions = false;
  for await (const out of cmd.logs(AbortSignal.timeout(BUILDER_TIMEOUT_MS))) {
    const text = partial + out.data;
    const lines = text.split("\n");
    partial = lines.pop() ?? "";
    for (const raw of lines) {
      const shown = line(input.scrub(raw));
      if (!shown) continue;
      tail.push(shown);
      if (tail.length > 20) tail.shift();
      if (shown === "step: versions") versions = true;
      if (versions || shown.startsWith("step: ")) input.progress(shown);
    }
  }
  const { exitCode } = await deadline(cmd.wait(), "The install's exit code", 2 * 60_000);
  if (exitCode !== 0) {
    throw new Error(
      `The runner snapshot's install failed (exit ${exitCode}): ${tail.slice(-5).join(" / ")}`,
    );
  }
}
