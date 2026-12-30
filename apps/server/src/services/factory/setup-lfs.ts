import { conflict, forbidden } from "../errors";
import type { Exec } from "../exec";
import { inBatches, type Located, listed, unhurried } from "./setup-files";
import { git, gitAnswer, gitPaths, LIST_MAX } from "./setup-git";

/**
 * What the secret checks (`setup-secrets.ts`) can't vouch for, so the guided setup leaves it to
 * the person (§10.1): files that something changes on their way into git, Git LFS first of all.
 * Git then holds only a short pointer, and git-lfs sends the file itself beside a push, to
 * whatever server the project's settings name. Following it there would mean going by settings
 * the project's agents can write. So CodeDen only finds out that it is so, and stops.
 *
 * Contents are read by their id with `git cat-file`, which prints the bytes as they are stored
 * whatever git's settings say.
 */

/** A version of a file, by git's id of its contents. */
export interface Blob {
  id: string;
  path: string;
}

const SLOW_MS = 120_000;
/** GitHub takes no file above this, and git searches no contents beyond a gigabyte for keys. */
const TOO_BIG = 100 * 1024 * 1024;
/** As much as is read at once. */
const READ_MAX = 32 * 1024 * 1024;
/** A pointer is shorter: git-lfs looks no further. */
const POINTER_MAX = 1024;

const YOURSELF =
  "CodeDen can't check such files for secrets, so it neither commits nor pushes this project. You can: in a terminal, commit, make the repository on GitHub, add it as `origin` and push to it. Then come back: the setup goes on from there, with that repository.";

/** Refuse what only the person themselves can commit and push. */
function leaveToPerson(files: string[], why: string): void {
  if (files.length === 0) return;
  throw forbidden(`Stopped: ${why}: ${listed(files)}. ${YOURSELF}`, "own_push");
}

/** The files each filter applies to, by the filter's name in the project's attributes. */
async function filtersOn(exec: Exec, dir: string, files: string[]): Promise<Map<string, string[]>> {
  const filters = new Map<string, string[]>();
  // Each file as its name, `filter` and the value.
  const said = await gitPaths(exec, dir, ["check-attr", "-z", "--stdin", "filter"], {
    input: files.map((file) => `${file}\0`).join(""),
  });
  await unhurried(inBatches(said, 3), ([file = "", , value = "unspecified"]) => {
    if (["unspecified", "unset", "set"].includes(value)) return;
    const on = filters.get(value);
    if (on) on.push(file);
    else filters.set(value, [file]);
  });
  return filters;
}

/**
 * Of these files, those the filter really changes; also those nobody can tell for, such as when the
 * project's own settings name the program: that isn't run.
 */
async function changedBy(
  exec: Exec,
  dir: string,
  filter: string,
  files: Located[],
): Promise<string[]> {
  const settings = ["clean", "process"].map((part) => `filter.${filter}.${part}`);
  // Each as `<scope>\t<command>`.
  const said = await Promise.all(
    settings.map((name) => gitAnswer(exec, dir, ["config", "--show-scope", "--get", name])),
  );
  const programs = said.flatMap((line) => (line?.includes("\t") ? [line] : []));
  // Named in the attributes, and nothing on this computer does it.
  if (programs.length === 0) return [];
  const isPersons = programs.every((program) => /^(global|system)\t/.test(program));
  if (!isPersons || filter.includes("=")) return files.map((file) => file.path);
  const here = files.filter((file) => file.exists && !file.path.includes("\n"));
  const hash = async (how: string[]) => {
    const input = here.map((file) => `${file.path}\n`).join("");
    const opts = { input, timeoutMs: SLOW_MS, maxOutput: LIST_MAX };
    return (await git(exec, dir, [...how, "hash-object", "--stdin-paths"], opts)).split("\n");
  };
  const off = [...settings.map((name) => `${name}=`), `filter.${filter}.required=false`];
  const [filtered, plain] = here.length
    ? await Promise.all([hash([]), hash(off.flatMap((setting) => ["-c", setting]))])
    : [[], []];
  const same = new Set(here.filter((_, n) => filtered[n] === plain[n]));
  return files.filter((file) => !same.has(file)).map((file) => file.path);
}

/** Refuse files that Git LFS or another filter changes on their way into git. */
export async function refuseFiltered(exec: Exec, dir: string, files: Located[]): Promise<void> {
  // Git stores a link as it is.
  const plain = new Map(files.filter((file) => !file.isLink).map((file) => [file.path, file]));
  const filters = await filtersOn(exec, dir, [...plain.keys()]);
  leaveToPerson(filters.get("lfs") ?? [], "this project keeps files in Git LFS");
  for (const [filter, paths] of filters) {
    const on = paths.flatMap((path) => plain.get(path) ?? []);
    const changed = await changedBy(exec, dir, filter, on);
    leaveToPerson(changed, "a filter in git's settings changes these files on their way into git");
  }
}

/** The size of each of these contents. */
async function sizesOf(exec: Exec, dir: string, ids: string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  for (const some of inBatches(ids, 10_000)) {
    const said = await git(exec, dir, ["cat-file", "--batch-check"], {
      input: `${some.join("\n")}\n`,
      maxOutput: LIST_MAX,
      timeoutMs: SLOW_MS,
    });
    // `<id> blob <size>`, or `<id> missing`.
    await unhurried(said.split("\n"), (line) => {
      const [id = "", type, size] = line.split(" ");
      if (type === "blob") sizes.set(id, Number(size));
    });
  }
  if (ids.some((id) => !sizes.has(id))) {
    throw conflict(
      "Git doesn't have the contents of some of the project's files on this computer, so they can't be checked. Nothing was created or pushed.",
      "git_unreadable",
    );
  }
  return sizes;
}

/** What `git cat-file --batch` printed: a line with the id, the kind and the size, then the bytes. */
function* contentsIn(said: string): Iterable<{ id: string; text: string }> {
  let at = 0;
  while (at < said.length) {
    const end = said.indexOf("\n", at);
    const [id = "", , size] = said.slice(at, end).split(" ");
    const from = end + 1;
    yield { id, text: said.slice(from, from + Number(size)) };
    at = from + Number(size) + 1;
  }
}

/** What git-lfs takes for one of its pointers. */
const isPointer = (text: string) =>
  /^\s*version https?:\/\/(git-lfs|git-media|hawser)\b/.test(text) && /^oid \S/m.test(text);

const DECLARES = /\bworking-tree-encoding=(\S+)/gi;
/** The encodings a `.gitattributes` declares. A `#` begins a comment only where a line begins. */
const encodingsIn = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .flatMap((line) => [...line.matchAll(DECLARES)].map(([, encoding = ""]) => encoding));

/**
 * Refuse files that are something else once they are checked out: `working-tree-encoding` in a
 * `.gitattributes` has git turn a file's bytes into other text on their way in, and back in every
 * clone. A key in a plain file that is said to be UTF-16 goes in as nonsense, and is plain to read
 * again in a clone. So where one is declared, anywhere in what goes out, all of it is searched the
 * way it would come out. Which other encodings hide what, nobody can say.
 */
async function refuseReencoded(
  exec: Exec,
  dir: string,
  blobs: Blob[],
  sizes: Map<string, number>,
  holdsKey: (text: string) => boolean,
): Promise<void> {
  const isAttributes = ({ path }: Blob) => /(^|\/)\.gitattributes$/i.test(path);
  const attributes = blobs.filter(isAttributes);
  const declared = new Map<string, string>();
  await eachOf(exec, dir, attributes, sizes, ({ path }, text) => {
    for (const encoding of encodingsIn(text)) declared.set(encoding, path);
  });
  const others = [...declared].filter(
    ([encoding]) => !/^"?utf-?(8|16(le|be)?(-bom)?)"?$/i.test(encoding),
  );
  leaveToPerson(
    others.map(([encoding, path]) => `${path} (${encoding})`),
    "git is told to change files to another encoding on their way in",
  );
  if ([...declared.keys()].every((encoding) => /^"?utf-?8/i.test(encoding))) return;
  const found = new Set<string>();
  await eachOf(exec, dir, blobs, sizes, ({ path }, text) => {
    const out = Buffer.from(Buffer.from(text, "latin1").toString("utf8"), "utf16le");
    const swapped = Buffer.from(out).swap16();
    if (holdsKey(out.toString("latin1")) || holdsKey(swapped.toString("latin1"))) found.add(path);
  });
  if (found.size === 0) return;
  throw forbidden(
    `Stopped: these files look like secrets once they are checked out: ${listed([...found])}. A \`working-tree-encoding\` in the project's .gitattributes hides that they hold what looks like a private key or an access token. Take it out, then try again. Nothing was created or pushed.`,
    "secret_files",
  );
}

/** Reads each of these contents once, as one character for every byte, with its first name. */
async function eachOf(
  exec: Exec,
  dir: string,
  blobs: Blob[],
  sizes: Map<string, number>,
  each: (blob: Blob, text: string) => void,
): Promise<void> {
  const byId = new Map<string, Blob>();
  for (const blob of blobs) if (!byId.has(blob.id)) byId.set(blob.id, blob);
  const batches: string[][] = [];
  let room = 0;
  for (const id of byId.keys()) {
    const size = sizes.get(id) ?? 0;
    if (size > READ_MAX) {
      const { path } = byId.get(id) as Blob;
      leaveToPerson([path], "this file is too big to be checked where files change their encoding");
    }
    if (room < size) {
      batches.push([]);
      room = READ_MAX;
    }
    batches.at(-1)?.push(id);
    room -= size + 100;
  }
  for (const some of batches) {
    const said = await git(exec, dir, ["cat-file", "--batch"], {
      input: `${some.join("\n")}\n`,
      encoding: "latin1",
      maxOutput: LIST_MAX,
      timeoutMs: SLOW_MS,
    });
    await unhurried(contentsIn(said), ({ id, text }) => {
      const blob = byId.get(id);
      if (blob) each(blob, text);
    });
  }
}

/**
 * Refuse a commit or a history whose stored contents hold a Git LFS pointer, whatever the
 * attributes say now, a file too big for GitHub and for the search for keys, or a key (`holdsKey`)
 * that only a checkout shows.
 */
export async function refuseStored(
  exec: Exec,
  dir: string,
  blobs: Blob[],
  holdsKey: (text: string) => boolean,
): Promise<void> {
  const sizes = await sizesOf(exec, dir, [...new Set(blobs.map((blob) => blob.id))]);
  const pathsOf = (ids: Set<string>) => [
    ...new Set(blobs.filter((blob) => ids.has(blob.id)).map((blob) => blob.path)),
  ];
  const sized = [...sizes];
  const big = pathsOf(new Set(sized.filter(([, size]) => size > TOO_BIG).map(([id]) => id)));
  if (big.length > 0) {
    throw forbidden(
      `Stopped: these files are over 100 MB, which GitHub doesn't take: ${listed(big)}. Add them to .gitignore, and take them out of the history if they were committed, then try again. Nothing was created or pushed.`,
      "file_too_big",
    );
  }
  const pointers = new Set<string>();
  const small = sized.filter(([, size]) => size > 0 && size < POINTER_MAX).map(([id]) => id);
  for (const some of inBatches(small, 5_000)) {
    const said = await git(exec, dir, ["cat-file", "--batch"], {
      input: `${some.join("\n")}\n`,
      encoding: "latin1",
      maxOutput: LIST_MAX,
      timeoutMs: SLOW_MS,
    });
    await unhurried(contentsIn(said), ({ id, text }) => {
      if (isPointer(text)) pointers.add(id);
    });
  }
  leaveToPerson(pathsOf(pointers), "this project keeps files in Git LFS");
  await refuseReencoded(exec, dir, blobs, sizes, holdsKey);
}

/** The files of a tree; with `only`, just those. */
export async function blobsIn(
  exec: Exec,
  dir: string,
  tree: string,
  only?: string[],
): Promise<Blob[]> {
  const blobs: Blob[] = [];
  const these = only && new Set(only);
  await unhurried(await gitPaths(exec, dir, ["ls-tree", "-r", "-z", tree]), (entry) => {
    const [, id = "", path = ""] = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry) ?? [];
    if (id && (!these || these.has(path))) blobs.push({ id, path });
  });
  return blobs;
}

/** Every version of every file on the way to `commit`, by a `git log` that lists them all. */
export async function blobsOnTheWay(
  exec: Exec,
  dir: string,
  log: string[],
  commit: string,
): Promise<Blob[]> {
  const entries = await gitPaths(exec, dir, [...log, "--raw", "--no-abbrev", commit]);
  const blobs: Blob[] = [];
  let id = "";
  await unhurried(entries, (entry) => {
    // `:<old mode> <new mode> <old id> <new id> <status>`, then the path.
    const change = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) [A-Z]/.exec(entry);
    if (change && !id) {
      // Gone, or another repository inside this one, of which git holds no contents.
      id = change[1] === "160000" || /^0+$/.test(change[2] ?? "") ? "none" : (change[2] ?? "");
      return;
    }
    if (id && id !== "none") blobs.push({ id, path: entry });
    id = "";
  });
  return blobs;
}
