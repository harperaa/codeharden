// CodeHarden: puts the base branch's classifier beside the head's, for the classifier comparison
// (`./run.test.ts`, `docs/codeharden-classifier-compare.md`). Usage, from anywhere in the checkout:
//
//   node packages/providers/test/harden-compare/place-base.mjs <base commit>
//
// It writes, from `<base commit>` and nothing else (read with `git ls-tree` and `git show`, no
// checkout, nothing of the base run):
//
// - `packages/providers/.classifier-base/src`: the base's `packages/providers/src`, with every
//   `@codeden/contracts` import pointed at the base's own contracts below, so the base classifier
//   judges with the base's lists (credential file names, the preview variable), not the head's;
// - `packages/contracts/.classifier-base/src`: the base's `packages/contracts/src` (inside the
//   contracts package, so its own dependencies resolve);
// - `packages/providers/.classifier-base/harness/`: the base's `corpus.json` and `allowances.json`
//   from the harness, when the base has them, so a case the pull request removes is still judged
//   and an allowance it adds is shown.
//
// Both `.classifier-base` folders are removed first and are ignored by git.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROVIDERS = "packages/providers";
const CONTRACTS = "packages/contracts";
const HARNESS = `${PROVIDERS}/test/harden-compare`;
const HARNESS_FILES = ["corpus.json", "allowances.json"];

const git = (args, cwd) =>
  execFileSync("git", args, { cwd, maxBuffer: 1 << 30, encoding: "buffer" });

/** The files under `folder` at `ref`, relative to the repository's root. */
const filesAt = (root, ref, folder) =>
  git(["ls-tree", "-r", "--name-only", ref, "--", folder], root)
    .toString("utf8")
    .split("\n")
    .filter(Boolean);

/** Writes `file` at `ref` to `dest`. */
function copyOut(root, ref, file, dest) {
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, git(["show", `${ref}:${file}`], root));
}

/** `folder` at `ref`, copied to `dest`. */
function copyFolder(root, ref, folder, dest) {
  const files = filesAt(root, ref, folder);
  if (files.length === 0) throw new Error(`${folder} is not in ${ref}`);
  for (const file of files) copyOut(root, ref, file, path.join(dest, file.slice(folder.length)));
}

/** Every `.ts` file under `dir`. */
function tsFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const at = path.join(dir, name);
    if (statSync(at).isDirectory()) return tsFiles(at);
    return name.endsWith(".ts") ? [at] : [];
  });
}

/**
 * Points every `@codeden/contracts` (and `@codeden/contracts/<sub>`) import in `srcDir` at the
 * file the base's contracts package exports for it.
 */
export function pointAtContracts(srcDir, contractsDir, exportsMap) {
  const target = (sub) => {
    const entry = exportsMap[sub === "" ? "." : `.${sub}`];
    if (typeof entry !== "string") throw new Error(`@codeden/contracts${sub} is not exported`);
    return path.resolve(contractsDir, "..", entry);
  };
  for (const file of tsFiles(srcDir)) {
    const text = readFileSync(file, "utf8");
    const next = text.replace(/(["'])@codeden\/contracts((?:\/[\w-]+)*)\1/g, (_, q, sub) => {
      let rel = path.relative(path.dirname(file), target(sub)).split(path.sep).join("/");
      if (!rel.startsWith(".")) rel = `./${rel}`;
      return `${q}${rel}${q}`;
    });
    if (next !== text) writeFileSync(file, next);
  }
}

/** Places the base at `ref` in the checkout at `root`; returns whether the base had a harness. */
export function placeBase(root, ref) {
  const providersBase = path.join(root, PROVIDERS, ".classifier-base");
  const contractsBase = path.join(root, CONTRACTS, ".classifier-base");
  rmSync(providersBase, { recursive: true, force: true });
  rmSync(contractsBase, { recursive: true, force: true });

  copyFolder(root, ref, `${PROVIDERS}/src`, path.join(providersBase, "src"));
  copyFolder(root, ref, `${CONTRACTS}/src`, path.join(contractsBase, "src"));
  const contractsPackage = JSON.parse(
    git(["show", `${ref}:${CONTRACTS}/package.json`], root).toString("utf8"),
  );
  pointAtContracts(path.join(providersBase, "src"), path.join(contractsBase, "src"), {
    ...contractsPackage.exports,
  });

  const present = filesAt(root, ref, HARNESS);
  const harness = HARNESS_FILES.filter((name) => present.includes(`${HARNESS}/${name}`));
  for (const name of harness) {
    copyOut(root, ref, `${HARNESS}/${name}`, path.join(providersBase, "harness", name));
  }
  return harness.length > 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ref = process.argv[2];
  if (!ref) {
    console.error("usage: place-base.mjs <base commit>");
    process.exit(2);
  }
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const hadHarness = placeBase(root, ref);
  console.log(
    `Placed the classifier of ${ref}${hadHarness ? ", with its harness's corpus and allowances" : " (no harness there yet)"}.`,
  );
}
