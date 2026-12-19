import {
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChange,
  type HardenHandoffChanges,
  hardenEscapePath,
  hardenOddPathName,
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

/**
 * A private key named like ssh-keygen's output (`id_<type>`), not its `.pub`, or a backup of one
 * (`id_rsa.bak`, `id_rsa~`); a source file such as `id_generator.ts` isn't one.
 */
const SSH_KEY_NAME = /^id_[a-z0-9_-]+(\.(bak|old|orig|backup|save|copy|tmp|\d+))*~*$/i;

/** An example or template, left unmarked as `.env.example` is (`.env-example`, `.dev.vars.sample`). */
const SAFE_SUFFIX = /[-_.](example|sample|template|dist|defaults)$/i;

/**
 * Credential names the review's probes still missed (final review, nit 10), in any folder and
 * any case, examples and templates excepted: `.env` spelled with another separator or an editor's
 * backup mark (`.env-local`, `.env_production`, `.env~`), `env.local` and its kind, Cloudflare's
 * `.dev.vars`, kube configs by name, `*-key.json` and `key.json`, Google's `client_secret_*.json`,
 * and `secrets.*` and `credentials.*` in config formats (never source code: `secrets.ts` stays
 * unmarked, and so does Rails' encrypted `credentials.yml.enc`).
 */
const ENV_LIKE_NAMES = [
  /^\.env[-_~]/i,
  /^env[-_.](local|dev|development|prod|production|stage|staging|test|secrets?)$/i,
  /^\.dev\.vars(\..+)?$/i,
];
const MORE_CONFIG_NAMES = [
  /^kubeconfig([-_][a-z0-9_-]+)?(\.(ya?ml|json|conf))?$/i,
  /(^|[-_.])key\.json$/i,
  /^client[-_]secrets?([-_.].*)?\.json$/i,
  /^secrets?\.(json|ya?ml|toml|ini|conf|cfg|properties|txt)$/i,
  /^credentials?\.(ya?ml|toml|ini|conf|cfg|properties|xml|txt)$/i,
];

/**
 * More credential-looking names (final review of the fixes, minor 9), in any folder and any
 * case: direnv's `.envrc`, Apple's `.p8` keys, PuTTY's `.ppk`, Terraform's variables and state,
 * `.pgpass`, a kube config, service-account and Firebase admin keys, Vault's token, armoured
 * PGP keys (`.asc`), `.netrc`, `.npmrc` and `.pypirc`, keystores and `.htpasswd`.
 */
const MORE_CREDENTIAL_NAMES = [
  /^\.envrc$/i,
  /\.p8$/i,
  /\.ppk$/i,
  /\.tfvars(\.json)?$/i,
  /\.tfstate(\.backup)?$/i,
  /^\.pgpass$/i,
  /^\.vault-token$/i,
  /\.asc$/i,
  /service[-_]?account.*\.json$/i,
  /^firebase-adminsdk.*\.json$/i,
  /^_?\.netrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /\.(jks|keystore|kdbx)$/i,
  /^\.htpasswd$/i,
];

/** A kube config: `.kube/config`, in any folder. */
const KUBE_CONFIG = /(^|\/)\.kube\/config$/i;

/** Whether `path`'s name looks like a credential file's. */
export function hardenLooksLikeCredential(path: string): boolean {
  const normal = path.replace(/\\/g, "/");
  if (isSecretPath(normal) || isSecretPath(normal.toLowerCase())) return true;
  const base = normal.split("/").pop() ?? "";
  if (SSH_KEY_NAME.test(base)) return true;
  if (KUBE_CONFIG.test(normal)) return true;
  if (MORE_CONFIG_NAMES.some((pattern) => pattern.test(base))) return true;
  if (ENV_LIKE_NAMES.some((pattern) => pattern.test(base))) {
    return !SAFE_SUFFIX.test(base.replace(/~+$/, ""));
  }
  return MORE_CREDENTIAL_NAMES.some((pattern) => pattern.test(base));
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
    form: f.form ?? "file",
    credential:
      hardenLooksLikeCredential(f.path) || (f.from ? hardenLooksLikeCredential(f.from) : false),
    oddName: hardenOddPathName(f.path) || (f.from ? hardenOddPathName(f.from) : false),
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
    if (change.oddName && !ticked.has(path)) {
      throw badRequest(
        `${hardenEscapePath(path)} has invisible, control or look-alike characters in its name: it is committed only when ticked on its own`,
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
    const code = runnerErrorCode(error);
    if (code === "changes_changed") {
      throw conflict(HARDEN_HANDOFF_TEXT.changesChanged, "changes_changed");
    }
    // A repository filter or conversion on a ticked file (N4): the runner names the file, and
    // the dialog shows why nothing was committed.
    if (code === "wip_filtered" || code === "wip_converted") {
      throw conflict(errorMessage(error), code);
    }
    throw new ServiceError(
      502,
      "handoff_failed",
      `The wip: commit couldn't be made: ${errorMessage(error)}. Nothing was pushed.`,
    );
  }
}
