import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChange,
  type HardenHandoffChanges,
  type StartHardenHandoff,
} from "@codeden/contracts";
import { isSecretPath } from "@codeden/providers";
import { badRequest, conflict, errorMessage, ServiceError } from "../../../services/errors";
import { type RunnerPort, runnerErrorCode } from "../../../services/runner-port";

/**
 * What a handoff's `wip:` commit may take (C10, final review I-E): every uncommitted path,
 * listed by the session's runner (`harden.git.changes`), each marked when its name looks like a
 * credential file. The mark is the app's own secret-file list (`isSecretPath`, which the evidence
 * and sharing tools refuse by: `.env*` but not `.env.example`, SSH keys, `*.pem`, `*.key`,
 * `*.p12`, `credentials.json`, the agent CLIs' login files, …), plus any other `id_*` private key
 * name (`id_ed25519_sk`), which that list names one by one.
 */

/** A private key named like ssh-keygen's output (`id_<type>`), not its `.pub`. */
const SSH_KEY_NAME = /^id_[a-z0-9_-]+$/i;

/** Whether `path`'s name looks like a credential file's. */
export function hardenLooksLikeCredential(path: string): boolean {
  if (isSecretPath(path)) return true;
  const base = path.replace(/\\/g, "/").split("/").pop() ?? "";
  return SSH_KEY_NAME.test(base);
}

/** The session's uncommitted paths, listed by its runner, credential-looking ones marked. */
export async function readChanges(
  runner: RunnerPort,
  cwd: string,
  woke: boolean,
): Promise<HardenHandoffChanges> {
  const listed = await runner
    .request({ name: "harden.git.changes", cwd }, 60_000)
    .catch((error: unknown) => {
      throw new ServiceError(
        502,
        "handoff_failed",
        `The session's uncommitted changes couldn't be listed: ${errorMessage(error)}`,
      );
    });
  const files: HardenHandoffChange[] = listed.files.map((f) => ({
    ...f,
    credential:
      hardenLooksLikeCredential(f.path) || (f.from ? hardenLooksLikeCredential(f.from) : false),
  }));
  return { files, truncated: listed.truncated, fingerprint: listed.fingerprint, woke };
}

/**
 * The paths a confirmed handoff commits, checked against the fresh listing: refused unless the
 * person confirmed this very listing (its fingerprint), every path is one of it, and every
 * credential-looking path was ticked on its own (`includeCredentials`). Empty: nothing to commit.
 */
export function confirmedPaths(changes: HardenHandoffChanges, req: StartHardenHandoff): string[] {
  if (changes.truncated) {
    throw conflict(
      `More than ${changes.files.length} files changed: commit or clean up some in the session first.`,
      "changes_too_many",
    );
  }
  if (req.fingerprint !== undefined && req.fingerprint !== changes.fingerprint) {
    throw conflict(HARDEN_HANDOFF_TEXT.changesChanged, "changes_changed");
  }
  if (changes.files.length === 0) return [];
  if (req.uncommitted !== "commit") {
    throw conflict(
      `${changes.files.length} uncommitted change(s): choose which go into a wip: commit, or cancel.`,
      "uncommitted_changes",
    );
  }
  if (req.fingerprint === undefined) {
    throw badRequest(
      "A wip: commit needs the listing it was confirmed from (its fingerprint)",
      "changes_unconfirmed",
    );
  }
  const byPath = new Map(changes.files.map((f) => [f.path, f]));
  const ticked = new Set(req.includeCredentials);
  const out: string[] = [];
  for (const path of new Set(req.paths)) {
    const change = byPath.get(path);
    if (!change) throw badRequest(`${path} isn't one of the listed changes`, "changes_unconfirmed");
    if (change.credential && !ticked.has(path)) {
      throw badRequest(
        `${path} looks like a credential file: it is committed only when ticked on its own`,
        "credential_unconfirmed",
      );
    }
    out.push(path);
  }
  return out;
}

/** Commit exactly `paths` as the `wip:` commit, while the listing still holds. */
export async function commitConfirmed(
  runner: RunnerPort,
  cwd: string,
  message: string,
  paths: string[],
  fingerprint: string,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const done = await runner.request(
      { name: "harden.git.wip", cwd, message, paths, fingerprint },
      timeoutMs,
    );
    return done.commit;
  } catch (error) {
    if (runnerErrorCode(error) === "changes_changed") {
      throw conflict(HARDEN_HANDOFF_TEXT.changesChanged, "changes_changed");
    }
    throw new ServiceError(
      502,
      "handoff_failed",
      `The wip: commit couldn't be made: ${errorMessage(error)}. Nothing was pushed.`,
    );
  }
}
