import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  VercelClient,
  VercelClientFactory,
  VercelCommand,
  VercelCredential,
  VercelSandbox,
} from "../src/harden/sandboxes/drivers/vercel/port";
import { BUILDER_TAG } from "../src/harden/sandboxes/drivers/vercel/prepare";

/**
 * The live check's own helpers (`harden-vercel-check.ts`): the short-lived credential, a recording
 * client (so every call the SDK was given can be searched for the token), commands run in a
 * sandbox with their output read back here, and the clean-up. Nothing here prints a credential.
 */

/** `vercel <args>`, without a shell; its output, which never holds a credential here. */
export function vercel(args: string[], cwd?: string): string {
  return execFileSync("vercel", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  }).trim();
}

/**
 * A 12-hour OIDC token for the linked project, the CLI's documented way (`vercel link` then
 * `vercel env pull`): in a fresh 0700 folder, the pulled file read once in this process and
 * deleted at once. The folder (with the CLI's link files) is removed by `dispose`. Nobody else
 * reads the file or the value; it goes only to the SDK.
 */
export function shortLivedCredential(scope: string, project: string) {
  const dir = mkdtempSync(join(tmpdir(), "codeharden-vercel-cred-"));
  chmodSync(dir, 0o700);
  const file = join(dir, ".env.check");
  try {
    vercel(["link", "--yes", "--project", project, "--scope", scope, "--cwd", dir]);
    vercel([
      "env",
      "pull",
      file,
      "--yes",
      "--environment",
      "development",
      "--scope",
      scope,
      "--cwd",
      dir,
    ]);
    let token: string | null = null;
    try {
      chmodSync(file, 0o600);
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const match = /^VERCEL_OIDC_TOKEN=(.*)$/.exec(line.trim());
        if (match?.[1]) token = match[1].replace(/^"|"$/g, "");
      }
    } finally {
      try {
        unlinkSync(file);
      } catch {
        // already gone
      }
    }
    const link = JSON.parse(readFileSync(join(dir, ".vercel", "project.json"), "utf8")) as {
      projectId?: string;
      orgId?: string;
    };
    if (!token || !link.projectId || !link.orgId) {
      throw new Error("The CLI gave no OIDC token for the project (is OIDC on for it?)");
    }
    const credential: VercelCredential = { token, teamId: link.orgId, projectId: link.projectId };
    return {
      credential,
      dispose: () => rmSync(dir, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Every argument the SDK was given through `clients`, as JSON, for the token grep. */
export function recordingClients(real: VercelClientFactory, calls: string[]): VercelClientFactory {
  const note = (op: string, args: unknown) => calls.push(`${op} ${JSON.stringify(args ?? null)}`);
  const command = (c: VercelCommand): VercelCommand => ({
    ...c,
    cmdId: c.cmdId,
    writeStdin: (data) => {
      note("writeStdin", Buffer.from(data).toString("utf8"));
      return c.writeStdin(data);
    },
  });
  const sandbox = (s: VercelSandbox): VercelSandbox => ({
    ...s,
    runCommand: async (p) => {
      note("runCommand", p);
      return command(await s.runCommand(p));
    },
    getCommand: async (id) => command(await s.getCommand(id)),
    writeFiles: (files) => {
      note(
        "writeFiles",
        files.map((f) => ({ path: f.path, content: Buffer.from(f.content).toString("latin1") })),
      );
      return s.writeFiles(files);
    },
  });
  return async (credential) => {
    const c = await real(credential);
    const wrapped: VercelClient = {
      ...c,
      create: async (p) => {
        note("create", p);
        return sandbox(await c.create(p));
      },
      get: async (name) => {
        const s = await c.get(name);
        return s ? sandbox(s) : null;
      },
      resume: async (name) => sandbox(await c.resume(name)),
    };
    return wrapped;
  };
}

/** Run `script` with `sh -c` in a running sandbox and read its output back here. */
export async function runIn(
  client: VercelClient,
  name: string,
  script: string,
  opts: { sudo?: boolean; timeoutMs?: number } = {},
): Promise<string> {
  const box = await client.get(name);
  if (box?.status !== "running") throw new Error(`${name} isn't running`);
  const cmd = await box.runCommand({ cmd: "sh", args: ["-c", script], sudo: opts.sudo });
  let out = "";
  for await (const line of cmd.logs(AbortSignal.timeout(opts.timeoutMs ?? 120_000))) {
    out += line.data;
  }
  return out;
}

/**
 * Delete every sandbox this check made (by the install's label and the builder's) with its
 * snapshots, and the runner snapshots it recorded. Returns what it deleted. Never throws.
 */
export async function cleanUp(
  client: VercelClient,
  installId: string,
  snapshots: string[],
  log: (line: string) => void,
): Promise<string[]> {
  const deleted: string[] = [];
  for (const key of ["codeharden.install", BUILDER_TAG]) {
    let listed: { name: string }[] = [];
    try {
      listed = await client.list({ key, value: installId });
    } catch (error) {
      log(`clean-up: listing by ${key} failed: ${String(error)}`);
    }
    for (const { name } of listed) {
      try {
        const box = await client.get(name);
        await box?.delete({ snapshots: true });
        deleted.push(`sandbox ${name}`);
      } catch (error) {
        log(`clean-up: deleting ${name} failed: ${String(error)}`);
      }
    }
  }
  for (const id of snapshots) {
    try {
      await client.deleteSnapshot(id);
      deleted.push(`snapshot ${id}`);
    } catch (error) {
      log(`clean-up: deleting snapshot ${id} failed: ${String(error)}`);
    }
  }
  return deleted;
}
