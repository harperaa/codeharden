import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_HANDOFF_CHANGES_MAX,
  type HardenHandoffChangeKind,
  type HardenRunnerChange,
  type RunnerCommandOf,
  type RunnerCommandResult,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { git, gitText, splitNul } from "../git/exec";

/**
 * A handoff's `wip:` commit (`docs/codeharden-cloud-sandboxes.md` C10, final review I-E). The
 * person sees every path the commit would take and confirms a list; the commit takes exactly that
 * list, never `git add -A` of the whole tree:
 * - `harden.git.changes` lists every uncommitted path (untracked ones included, ignored ones
 *   never) with a fingerprint of the paths, their states and their contents;
 * - `harden.git.wip` lists again and refuses (`changes_changed`) when the fingerprint differs, so
 *   a file that changed between the listing and the commit is shown again; then it stages and
 *   commits only the given paths (with `--only`, so nothing staged before goes along), as literal
 *   paths (no glob or pathspec magic), without the repository's commit hooks, which could add
 *   files.
 */

const COMMIT_MS = 5 * 60_000;

/** A file's content state for the fingerprint: its bytes' hash, a link's target, or absent. */
function contentOf(top: string, path: string): string {
  const full = join(top, path);
  try {
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) return `link:${readlinkSync(full)}`;
    if (stat.isFile())
      return `file:${createHash("sha256").update(readFileSync(full)).digest("hex")}`;
    return `other:${stat.mode}`;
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

interface Listed {
  top: string;
  files: HardenRunnerChange[];
  truncated: boolean;
  fingerprint: string;
}

/** Every uncommitted path of the repository `cwd` is in, relative to its top folder. */
async function list(cwd: string): Promise<Listed> {
  const top = await gitText(cwd, ["rev-parse", "--show-toplevel"]);
  const out = await git(top, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
  const fields = splitNul(out.stdout);
  const all: { change: HardenRunnerChange; line: string }[] = [];
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i] ?? "";
    const entry = line.slice(0, 1);
    let path = "";
    let from: string | null = null;
    let xy = "";
    if (entry === "1") {
      const parts = line.split(" ");
      xy = parts[1] ?? "";
      path = parts.slice(8).join(" ");
    } else if (entry === "2") {
      const parts = line.split(" ");
      xy = parts[1] ?? "";
      path = parts.slice(9).join(" ");
      from = fields[i + 1] ?? null;
      i++;
    } else if (entry === "u") {
      const parts = line.split(" ");
      xy = parts[1] ?? "";
      path = parts.slice(10).join(" ");
    } else if (entry === "?") {
      path = line.slice(2);
    } else {
      continue;
    }
    if (!path) continue;
    all.push({ change: { path, from, kind: kindOf(entry, xy) }, line: `${line}\0${from ?? ""}` });
  }
  all.sort((a, b) => (a.change.path < b.change.path ? -1 : a.change.path > b.change.path ? 1 : 0));
  const hash = createHash("sha256");
  for (const { change, line } of all) {
    hash.update(`${line}\0${contentOf(top, change.path)}\n`);
  }
  hash.update(`count:${all.length}`);
  return {
    top,
    files: all.slice(0, HARDEN_HANDOFF_CHANGES_MAX).map((a) => a.change),
    truncated: all.length > HARDEN_HANDOFF_CHANGES_MAX,
    fingerprint: hash.digest("hex"),
  };
}

export async function hardenGitChanges(
  cmd: RunnerCommandOf<"harden.git.changes">,
): Promise<RunnerCommandResult<"harden.git.changes">> {
  const { files, truncated, fingerprint } = await list(cmd.cwd);
  return { files, truncated, fingerprint };
}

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
  const present = spec.filter((path) => contentOf(now.top, path) !== "absent");
  if (present.length > 0) {
    await git(now.top, ["--literal-pathspecs", "add", "-A", "--", ...present]);
  }
  await git(
    now.top,
    ["--literal-pathspecs", "commit", "--only", "--no-verify", "-q", "-F", "-", "--", ...spec],
    { input: cmd.message, timeoutMs: COMMIT_MS },
  );
  return { commit: await gitText(now.top, ["rev-parse", "HEAD"]) };
}
