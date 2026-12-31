import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { SKILL_COPY_MAX_BYTES, SKILL_COPY_MAX_ENTRIES } from "@codeden/contracts";
import { isGitFolderName } from "../../harden/real-path-guard";
import { errorMessage, ServiceError } from "../errors";

/** A skill folder read into memory: exactly what a copy writes. Paths are `/`-separated. */
export interface SkillContent {
  /** Permissions of the skill's own folder. */
  mode: number;
  /** Folders inside the skill, parents before children. */
  folders: Array<{ path: string; mode: number }>;
  files: Array<{ path: string; mode: number; data: Buffer }>;
  totalBytes: number;
  skippedGit: boolean;
  /** Changes whenever a path, a permission or a byte does. */
  digest: string;
}

const PERMISSIONS = 0o777;

/**
 * Read a skill folder for copying. It is untrusted content: a symbolic link is never followed
 * (the skill is refused, naming it), nothing in it is run, `.git` is left out, and the number of
 * entries and bytes is bounded.
 */
export function readSkillFolder(folder: string): SkillContent {
  const own = attempt("the skill folder", () => lstatSync(folder));
  if (own.isSymbolicLink()) throw linkRefused(folder);
  const content: SkillContent = {
    mode: own.mode & PERMISSIONS,
    folders: [],
    files: [],
    totalBytes: 0,
    skippedGit: false,
    digest: "",
  };
  // Counts everything seen, so a folder of endless entries stops here too.
  let seen = 0;

  const walk = (relative: string) => {
    for (const name of entryNames(join(folder, relative), relative, () => ++seen)) {
      const path = relative ? `${relative}/${name}` : name;
      const absolute = join(folder, path);
      const stat = attempt(path, () => lstatSync(absolute));
      if (stat.isSymbolicLink()) throw linkRefused(path);
      if (isGitFolderName(name)) {
        content.skippedGit = true;
      } else if (stat.isDirectory()) {
        content.folders.push({ path, mode: stat.mode & PERMISSIONS });
        walk(path);
      } else if (stat.isFile()) {
        const data = attempt(path, () => readPlainFile(absolute, path, content.totalBytes));
        content.totalBytes += data.length;
        if (content.totalBytes > SKILL_COPY_MAX_BYTES) throw tooManyBytes();
        content.files.push({ path, mode: stat.mode & PERMISSIONS, data });
      } else {
        throw specialFile(path);
      }
    }
  };
  walk("");
  content.digest = digestOf(content);
  return content;
}

/** The skill is, or holds, a symbolic link. */
export const linkRefused = (path: string) =>
  new ServiceError(
    422,
    "skill_has_link",
    `Not copied: ${path} is a symbolic link, and links in a skill aren't followed. Replace it with what it points to, or remove it, then try again.`,
  );

const specialFile = (path: string) =>
  new ServiceError(
    422,
    "skill_has_special_file",
    `Not copied: ${path} isn't a plain file or folder.`,
  );

const tooManyBytes = () =>
  new ServiceError(
    413,
    "skill_too_large",
    `Not copied: the skill's files add up to more than ${SKILL_COPY_MAX_BYTES / 1024 / 1024} MB.`,
  );

/** A folder's entry names in a fixed order, reading no more of them than the limit allows. */
function entryNames(absolute: string, relative: string, count: () => number): string[] {
  const names: string[] = [];
  attempt(relative || "the skill folder", () => {
    const dir = opendirSync(absolute);
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        if (count() > SKILL_COPY_MAX_ENTRIES) {
          throw new ServiceError(
            413,
            "skill_too_large",
            `Not copied: the skill holds more than ${SKILL_COPY_MAX_ENTRIES} files and folders.`,
          );
        }
        names.push(entry.name);
      }
    } finally {
      dir.closeSync();
    }
  });
  return names.sort();
}

/** Read a file without following a link put in its place since it was looked at. */
function readPlainFile(absolute: string, path: string, bytesSoFar: number): Buffer {
  // Windows has neither flag.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(absolute, flags);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw specialFile(path);
    if (bytesSoFar + stat.size > SKILL_COPY_MAX_BYTES) throw tooManyBytes();
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Turn a file system error (no access, gone since) into one that names the entry. */
function attempt<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError(
      422,
      "skill_unreadable",
      `Not copied: ${path} can't be read (${errorMessage(error)}).`,
    );
  }
}

function digestOf(content: SkillContent): string {
  const hash = createHash("sha256");
  hash.update(`${JSON.stringify(["skill", content.mode])}\n`);
  for (const f of content.folders) hash.update(`${JSON.stringify(["folder", f.path, f.mode])}\n`);
  for (const f of content.files) {
    const data = createHash("sha256").update(f.data).digest("hex");
    hash.update(`${JSON.stringify(["file", f.path, f.mode, data])}\n`);
  }
  return hash.digest("hex");
}
