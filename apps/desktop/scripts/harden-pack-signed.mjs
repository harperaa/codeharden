// Makes the macOS installers (.dmg, .zip, their .blockmap files and latest-mac.yml) from apps
// that are signed already. The Release CodeHarden workflow (.github/workflows/harden-release.yml)
// builds the apps without secrets, signs them in a job that does nothing else
// (scripts/harden/mac-sign.mjs), and runs this afterwards, again without secrets.
//
//   node scripts/harden-pack-signed.mjs --apps <dir>
//
// `<dir>` holds `arm64.zip`, `x64.zip` (one .app each) and `stage-package.json`, the staged
// app's package.json that scripts/package.mjs wrote for this build. The apps are packed as they
// are: electron-builder signs nothing in an app it is given (`prepackaged`).
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ARCHS = ["x64", "arm64"];

/**
 * One `latest-mac.yml` for both architectures. electron-builder writes the file once per run,
 * and an app is packed per run, so each has one architecture's files; the installed app picks
 * its own from the list. The first one's `path` and `sha512` (the zip an app that doesn't look
 * at the list would take) stay.
 */
export function mergeUpdateFiles(texts) {
  const parsed = texts.map((text) => {
    const match = /^(version: (.+)\nfiles:\n)((?: {2}.+\n)+)([\s\S]*)$/.exec(text);
    if (!match) throw new Error(`latest-mac.yml does not have the expected form:\n${text}`);
    return { head: match[1], version: match[2], files: match[3], rest: match[4] };
  });
  const [first] = parsed;
  if (!first || parsed.some((p) => p.version !== first.version)) {
    throw new Error("the update files are of different versions");
  }
  return first.head + parsed.map((p) => p.files).join("") + first.rest;
}

async function main() {
  const root = resolve(import.meta.dirname, "..");
  const { values } = parseArgs({ options: { apps: { type: "string" } } });
  if (!values.apps) throw new Error("--apps is missing");
  const apps = resolve(values.apps);
  // Installers are a release: read the channel strictly, as scripts/package.mjs does.
  process.env.HARDEN_RELEASE_PACK = "1";
  const { Arch, build, Platform } = await import("electron-builder");
  const require = createRequire(join(root, "package.json"));
  const electronVersion = JSON.parse(
    readFileSync(require.resolve("electron/package.json"), "utf8"),
  ).version;

  // electron-builder reads the app's name and version here; nothing else of the stage is used.
  const stage = join(root, ".stage", "app");
  mkdirSync(stage, { recursive: true });
  cpSync(join(apps, "stage-package.json"), join(stage, "package.json"));
  const release = join(root, "release");
  rmSync(release, { recursive: true, force: true });

  const work = mkdtempSync(join(tmpdir(), "harden-pack-signed-"));
  const feeds = [];
  try {
    for (const arch of ARCHS) {
      const dir = join(work, arch);
      mkdirSync(dir);
      const unpacked = spawnSync("ditto", ["-x", "-k", join(apps, `${arch}.zip`), dir], {
        stdio: "inherit",
      });
      if (unpacked.status !== 0) throw new Error(`could not unpack ${arch}.zip`);
      const [name, ...others] = readdirSync(dir).filter((entry) => entry.endsWith(".app"));
      if (!name || others.length > 0) throw new Error(`expected one .app in ${arch}.zip`);
      // Loaded anew for each run: electron-builder changes the configuration it is given.
      const { default: config } = await import(`../electron-builder.config.mjs?arch=${arch}`);
      const built = await build({
        projectDir: root,
        targets: Platform.MAC.createTarget(["dmg", "zip"], Arch[arch]),
        prepackaged: join(dir, name),
        publish: "never",
        config: { ...config, electronVersion },
      });
      for (const file of built) console.log(`built ${file}`);
      feeds.push(readFileSync(join(release, "latest-mac.yml"), "utf8"));
    }
    writeFileSync(join(release, "latest-mac.yml"), mergeUpdateFiles(feeds));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
