import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import {
  HARDEN_HANDOFF_CHANGES_MAX,
  HARDEN_HANDOFF_TEXT,
  type HardenHandoffChangeKind,
  type HardenHandoffPathForm,
  type HardenRunnerChange,
  hardenEscapePath,
  type RunnerCommandOf,
  type RunnerCommandResult,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { type GitOptions, git, splitNul } from "../git/exec";
import {
  mismatchedBlob,
  readCommitted,
  readFilters,
  refuseFiltered,
  regularFiles,
} from "./handoff-filters";

/**
 * A handoff's `wip:` commit and push (`docs/codeharden-cloud-sandboxes.md` C10, final review
 * I-E). The person sees every path the commit would take and confirms a list; the commit takes
 * exactly that list, never `git add -A` of the whole tree:
 * - `harden.git.changes` lists every uncommitted path (untracked ones included, ignored ones
 *   never) with a fingerprint of the paths, their states and their contents;
 * - `harden.git.wip` lists again and refuses (`changes_changed`) when the fingerprint differs, so
 *   a file that changed between the listing and the commit is shown again; then it stages and
 *   commits only the given paths (with `--only`, so nothing staged before goes along), as literal
 *   paths (no glob or pathspec magic) read from stdin, never from the command line, and checks
 *   that the commit holds no other path (undone and refused otherwise);
 * - `harden.git.handoffPush` pushes a session's branch on this computer.
 *
 * Every git process here runs with an empty hooks path and no file-system monitor (final review
 * of the fixes, minor 7): `--no-verify` skips only `pre-commit` and `commit-msg`, and a
 * `prepare-commit-msg`, `post-commit`, `post-index-change`, `reference-transaction` or `pre-push`
 * hook, or a `core.fsmonitor` command, could otherwise add files to the commit or act on the
 * app's behalf. No filter driver of the repository's runs either, and the commit holds each
 * ticked file's bytes as they are on disk or is undone (minor N4, `./handoff-filters`).
 */

const COMMIT_MS = 5 * 60_000;
const PUSH_MS = 5 * 60_000;

/** No hook and no file-system monitor of the repository's runs for this one git process. */
const NO_HOOKS = ["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false"];

const quiet = (cwd: string, args: string[], opts?: GitOptions) =>
  git(cwd, [...NO_HOOKS, ...args], opts);

type Run = typeof quiet;

/** A file's content state for the fingerprint: its bytes' hash (read by stream), a link's target. */
async function contentOf(top: string, path: string): Promise<string> {
  const full = join(top, path);
  try {
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) return `link:${await readlink(full)}`;
    if (!stat.isFile()) return `other:${stat.mode}`;
    const hash = createHash("sha256");
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(full);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.once("error", reject);
      stream.once("end", () => resolve());
    });
    return `file:${hash.digest("hex")}`;
  } catch {
    return "absent";
  }
}

function kindOf(entry: string, xy: string): HardenHandoffChangeKind {
  if (entry === "?") return "untracked";
  if (entry === "u") return "conflicted";
  if (entry === "2") return "renamed";
  if (xy.includes("D")) return "deleted";
  if (xy[0] === "A") return "added";
  return "modified";
}

/** A tracked entry's form from git status's `<sub>` field and its modes. */
function trackedForm(sub: string, modes: string[]): HardenHandoffPathForm {
  if (sub.startsWith("S")) return "submodule";
  if (modes.includes("160000")) return "submodule";
  if (modes.includes("120000")) return "symlink";
  return "file";
}

interface Listed {
  top: string;
  files: HardenRunnerChange[];
  truncated: boolean;
  fingerprint: string;
  /** Git for this repository with no hook and no filter driver of its own. */
  run: Run;
  /** The repository's filter drivers (`./handoff-filters`). */
  drivers: Set<string>;
}

/** Every uncommitted path of the repository `cwd` is in, relative to its top folder. */
async function list(cwd: string): Promise<Listed> {
  const top = (
    await quiet(cwd, ["rev-parse", "--show-toplevel"]).then((r) => r.stdout.toString("utf8"))
  ).trim();
  // Read before anything else: `status` itself runs a clean filter on a file it re-reads.
  const filters = await readFilters(top, quiet);
  const run: Run = (dir, args, opts) =>
    quiet(dir, args, { ...opts, env: { ...filters.env, ...opts?.env } });
  const out = await run(top, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
  const fields = splitNul(out.stdout);
  const all: { change: HardenRunnerChange; line: string }[] = [];
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i] ?? "";
    const entry = line.slice(0, 1);
    let path = "";
    let from: string | null = null;
    let xy = "";
    let form: HardenHandoffPathForm = "file";
    if (entry === "1") {
      const parts = line.split(" ");
      xy = parts[1] ?? "";
      form = trackedForm(parts[2] ?? "", parts.slice(3, 6));
      path = parts.slice(8).join(" ");
    } else if (entry === "2") {
      const parts = line.split(" ");
      xy = parts[1] ?? "";
      form = trackedForm(parts[2] ?? "", parts.slice(3, 6));
      path = parts.slice(9).join(" ");
      from = fields[i + 1] ?? null;
      i++;
    } else if (entry === "u") {
      const parts = line.split(" ");
      xy = parts[1] ?? "";
      form = trackedForm(parts[2] ?? "", parts.slice(3, 7));
      path = parts.slice(10).join(" ");
    } else if (entry === "?") {
      path = line.slice(2);
      // With every untracked file listed, only a repository of its own shows as a folder.
      if (path.endsWith("/")) form = "repository";
    } else {
      continue;
    }
    if (!path) continue;
    all.push({
      change: { path, from, kind: kindOf(entry, xy), form },
      line: `${line}\0${from ?? ""}`,
    });
  }
  all.sort((a, b) => (a.change.path < b.change.path ? -1 : a.change.path > b.change.path ? 1 : 0));
  const hash = createHash("sha256");
  // Counted before anything is read (final review of the fixes, minor 13): a listing that is
  // too long is refused anyway, so its files aren't hashed.
  const truncated = all.length > HARDEN_HANDOFF_CHANGES_MAX;
  for (const { change, line } of all) {
    if (truncated) {
      hash.update(`${line}\n`);
      continue;
    }
    if (change.form === "file") {
      const stat = await lstat(join(top, change.path)).catch(() => null);
      if (stat?.isSymbolicLink()) change.form = "symlink";
    }
    hash.update(`${line}\0${await contentOf(top, change.path)}\n`);
  }
  hash.update(`count:${all.length}`);
  return {
    top,
    files: all.slice(0, HARDEN_HANDOFF_CHANGES_MAX).map((a) => a.change),
    truncated,
    fingerprint: hash.digest("hex"),
    run,
    drivers: filters.drivers,
  };
}

export async function hardenGitChanges(
  cmd: RunnerCommandOf<"harden.git.changes">,
): Promise<RunnerCommandResult<"harden.git.changes">> {
  const { files, truncated, fingerprint } = await list(cmd.cwd);
  return { files, truncated, fingerprint };
}

/** Paths for `--pathspec-from-file=- --pathspec-file-nul`, never on the command line. */
const pathspecInput = (paths: string[]) => Buffer.from(paths.map((p) => `${p}\0`).join(""));

const PATHSPEC_STDIN = ["--pathspec-from-file=-", "--pathspec-file-nul"];

/** A committed path as `diff-tree` names it (a folder's trailing slash dropped). */
const bare = (path: string) => path.replace(/\/+$/, "");

export async function hardenGitWip(
  cmd: RunnerCommandOf<"harden.git.wip">,
): Promise<RunnerCommandResult<"harden.git.wip">> {
  const now = await list(cmd.cwd);
  if (now.truncated) {
    throw new CommandError("changes_too_many", "Too many files changed to list them all");
  }
  if (now.fingerprint !== cmd.fingerprint) {
    throw new CommandError(
      "changes_changed",
      "The files changed since they were listed: list them again",
    );
  }
  const listed = new Map(now.files.map((f) => [f.path, f]));
  const paths = new Set<string>();
  for (const path of cmd.paths) {
    const change = listed.get(path);
    if (!change) throw new CommandError("bad_path", `${path} isn't one of the listed changes`);
    paths.add(path);
    // A rename's removal of its old path goes into the same commit.
    if (change.from) paths.add(change.from);
  }
  const spec = [...paths];
  // Untracked files are added first (a commit of given paths takes tracked ones only); a path
  // that is gone from the tree (a deletion, a rename's old name) is taken by the commit itself.
  const present: string[] = [];
  for (const path of spec) {
    if ((await contentOf(now.top, path)) !== "absent") present.push(path);
  }
  const { run } = now;
  // A ticked file a repository filter applies to is refused before anything is staged (N4).
  const files = await regularFiles(now.top, present);
  await refuseFiltered(now.top, run, now.drivers, files);
  if (present.length > 0) {
    await run(now.top, ["--literal-pathspecs", "add", "-A", ...PATHSPEC_STDIN], {
      input: pathspecInput(present),
    });
  }
  const before = await run(now.top, ["rev-parse", "--verify", "-q", "HEAD"], {
    okCodes: [0, 1],
  }).then((r) => (r.code === 0 ? r.stdout.toString("utf8").trim() : null));
  await run(
    now.top,
    [
      "--literal-pathspecs",
      "commit",
      "--only",
      "--no-verify",
      "-q",
      "-m",
      cmd.message,
      ...PATHSPEC_STDIN,
    ],
    { input: pathspecInput(spec), timeoutMs: COMMIT_MS },
  );
  const commit = (await run(now.top, ["rev-parse", "HEAD"])).stdout.toString("utf8").trim();
  const undo = async () => {
    if (before) await run(now.top, ["reset", "--soft", before]);
    else await run(now.top, ["update-ref", "-d", "HEAD"]);
  };
  // The commit holds the confirmed paths and nothing else, or it is undone and refused.
  const changed = await readCommitted(now.top, run, commit);
  const allowed = new Set(spec.map(bare));
  const extra = [...changed.keys()].filter((p) => p && !allowed.has(bare(p)));
  const parent = await run(now.top, ["rev-parse", "--verify", "-q", `${commit}^`], {
    okCodes: [0, 1],
  }).then((r) => (r.code === 0 ? r.stdout.toString("utf8").trim() : null));
  // And each ticked file's blob is its bytes on disk (N4); links and submodules aren't files.
  const mismatch =
    extra.length > 0 || parent !== before
      ? null
      : await mismatchedBlob(now.top, run, commit, changed, files);
  if (mismatch !== null) {
    await undo();
    throw new CommandError(
      "wip_converted",
      `${hardenEscapePath(mismatch)} ${HARDEN_HANDOFF_TEXT.wipConverted}`,
    );
  }
  if (extra.length > 0 || parent !== before) {
    await undo();
    throw new CommandError(
      "wip_unexpected",
      extra.length > 0
        ? `The wip: commit held ${extra.length} path(s) that weren't confirmed, so it was undone`
        : "The wip: commit wasn't made on the branch's last commit, so it was undone",
    );
  }
  return { commit };
}

/**
 * The handoff's push of a session on this computer: its branch to `origin` under the same name,
 * never forced, with the person's own git setup for the credential (as upstream's push) but no
 * hook of the repository's.
 */
export async function hardenHandoffPush(
  cmd: RunnerCommandOf<"harden.git.handoffPush">,
): Promise<RunnerCommandResult<"harden.git.handoffPush">> {
  const { branch } = cmd;
  const valid = await quiet(cmd.cwd, ["check-ref-format", "--branch", branch], {
    okCodes: [0, 1, 128],
  });
  if (valid.code !== 0 || branch.startsWith("-")) {
    throw new CommandError("bad_branch", "Not a branch name this push takes");
  }
  const args = ["push"];
  if (cmd.setUpstream !== false) args.push("-u");
  args.push("origin", `refs/heads/${branch}:refs/heads/${branch}`);
  await quiet(cmd.cwd, args, { timeoutMs: PUSH_MS });
  return { remote: "origin", branch };
}
