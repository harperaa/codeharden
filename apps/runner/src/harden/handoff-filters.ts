import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { HARDEN_HANDOFF_TEXT, hardenEscapePath } from "@codeden/contracts";
import { CommandError } from "../errors";
import { type GitOptions, type GitResult, splitNul } from "../git/exec";

/**
 * The repository's git filters and the handoff's `wip:` commit (final review, minor N4: a
 * `filter.<x>.clean` in the repository's config, applied by an attribute, put an unticked file's
 * content into a ticked one's blob, since a clean filter runs on `git add` and prints anything).
 *
 * Git has no switch that turns every filter off for `add` or `commit`, but a driver's commands are
 * configuration, and configuration given to one process is read last and wins: so every filter
 * driver git reads for this repository (any scope, includes included) is named first, and each of
 * the handoff's git processes gets it with an empty `clean`, `smudge` and `process` and
 * `required=false` (`GIT_CONFIG_COUNT`, so a driver name needs no quoting). Then no repository
 * command runs for the listing or the commit, and a missed attribute stages raw bytes, never
 * another file's. On top of that:
 * - a ticked file that an attribute gives a configured driver is refused before anything is
 *   staged (`wip_filtered`): committing it raw would not be what the repository expects either
 *   (a Git LFS file would go in whole, not as its pointer);
 * - after the commit, every ticked regular file's blob is checked against its bytes on disk, hashed
 *   here as `git hash-object --no-filters` hashes them; a mismatch undoes the commit
 *   (`wip_converted`). That catches what attributes and settings still convert (`text`, `eol`,
 *   `core.autocrlf`, `ident`, `working-tree-encoding`): those are left as the repository and the
 *   person set them, so a file they would change is refused, never committed with other bytes.
 */

/** More drivers than this is refused (each costs four variables in every git process's env). */
const MAX_DRIVERS = 200;

type Run = (cwd: string, args: string[], opts?: GitOptions) => Promise<GitResult>;

export interface Filters {
  /** Every filter driver name git reads for this repository. */
  drivers: Set<string>;
  /** The environment that empties every one of them for a git process. */
  env: Record<string, string>;
}

/** The repository's filter drivers, read with `run` (before any of them is emptied). */
export async function readFilters(top: string, run: Run): Promise<Filters> {
  const out = await run(top, ["config", "-z", "--name-only", "--get-regexp", "^filter\\."], {
    okCodes: [0, 1],
  });
  const drivers = new Set<string>();
  for (const name of splitNul(out.stdout)) {
    const first = name.indexOf(".");
    const last = name.lastIndexOf(".");
    // `filter.<driver>.<key>`: a key without a driver names none.
    if (last > first) drivers.add(name.slice(first + 1, last));
  }
  if (drivers.size > MAX_DRIVERS) {
    throw new CommandError(
      "wip_filtered",
      `The repository's git config names ${drivers.size} filter drivers, more than a handoff takes`,
    );
  }
  const env: Record<string, string> = {};
  let n = 0;
  for (const driver of drivers) {
    for (const [key, value] of [
      ["clean", ""],
      ["smudge", ""],
      ["process", ""],
      ["required", "false"],
    ] as const) {
      env[`GIT_CONFIG_KEY_${n}`] = `filter.${driver}.${key}`;
      env[`GIT_CONFIG_VALUE_${n}`] = value;
      n++;
    }
  }
  if (n > 0) env.GIT_CONFIG_COUNT = String(n);
  return { drivers, env };
}

/** The ticked paths that are regular files on disk now (links, folders and gone paths aren't). */
export async function regularFiles(top: string, paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const path of paths) {
    const stat = await lstat(join(top, path)).catch(() => null);
    if (stat?.isFile()) out.push(path);
  }
  return out;
}

/** Refuse (`wip_filtered`) when an attribute gives one of `files` a configured filter driver. */
export async function refuseFiltered(
  top: string,
  run: Run,
  drivers: Set<string>,
  files: string[],
): Promise<void> {
  if (drivers.size === 0 || files.length === 0) return;
  const out = await run(top, ["check-attr", "-z", "--stdin", "filter"], {
    input: Buffer.from(files.map((p) => `${p}\0`).join("")),
  });
  const fields = splitNul(out.stdout);
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const path = fields[i] ?? "";
    // `unspecified`, `unset` and `set` name no driver, unless one is configured by that name.
    if (drivers.has(fields[i + 2] ?? "")) {
      throw new CommandError(
        "wip_filtered",
        `${hardenEscapePath(path)} ${HARDEN_HANDOFF_TEXT.wipFiltered}`,
      );
    }
  }
}

export interface CommittedEntry {
  mode: string;
  oid: string;
}

/** What `commit` changed against its parent (or the empty tree), by path. */
export async function readCommitted(
  top: string,
  run: Run,
  commit: string,
): Promise<Map<string, CommittedEntry>> {
  const out = await run(top, [
    "diff-tree",
    "--no-commit-id",
    "-r",
    "-z",
    "--root",
    "--no-renames",
    commit,
  ]);
  const fields = splitNul(out.stdout);
  const entries = new Map<string, CommittedEntry>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // `:<old mode> <new mode> <old id> <new id> <status>`, then the path.
    const meta = (fields[i] ?? "").split(" ");
    entries.set(fields[i + 1] ?? "", { mode: meta[1] ?? "", oid: meta[3] ?? "" });
  }
  return entries;
}

/** Every entry of `commit`'s tree, for a ticked file the commit left as it was. */
async function readTree(
  top: string,
  run: Run,
  commit: string,
): Promise<Map<string, CommittedEntry>> {
  const out = await run(top, ["ls-tree", "-r", "-z", "--full-tree", commit]);
  const entries = new Map<string, CommittedEntry>();
  for (const line of splitNul(out.stdout)) {
    const tab = line.indexOf("\t");
    const [mode = "", , oid = ""] = line.slice(0, tab).split(" ");
    entries.set(line.slice(tab + 1), { mode, oid });
  }
  return entries;
}

/** A file's blob id from its raw bytes, as `git hash-object --no-filters` gives it. */
async function rawBlobId(full: string, format: "sha1" | "sha256"): Promise<string | null> {
  const stat = await lstat(full).catch(() => null);
  if (!stat?.isFile()) return null;
  const hash = createHash(format);
  hash.update(`blob ${stat.size}\0`);
  let read = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(full);
    stream.on("data", (chunk) => {
      read += chunk.length;
      hash.update(chunk);
    });
    stream.once("error", reject);
    stream.once("end", () => resolve());
  });
  // A file that changed while it was read is no match.
  return read === stat.size ? hash.digest("hex") : null;
}

/**
 * The first of `files` whose blob in `commit` isn't its bytes on disk, or null when all match.
 * `changed` is `readCommitted`'s answer; a file it doesn't name is looked up in the whole tree.
 */
export async function mismatchedBlob(
  top: string,
  run: Run,
  commit: string,
  changed: Map<string, CommittedEntry>,
  files: string[],
): Promise<string | null> {
  const format = commit.length === 64 ? "sha256" : "sha1";
  let tree: Map<string, CommittedEntry> | null = null;
  for (const path of files) {
    let entry = changed.get(path);
    if (!entry) {
      tree ??= await readTree(top, run, commit);
      entry = tree.get(path);
    }
    if (!entry || (entry.mode !== "100644" && entry.mode !== "100755")) return path;
    if ((await rawBlobId(join(top, path), format)) !== entry.oid) return path;
  }
  return null;
}
