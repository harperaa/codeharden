// electron-builder configuration for the CodeDen desktop app (§17). Used by
// scripts/package.mjs, which first stages the app (dist + runtime dependencies) in .stage/app.
//
// Code signing is optional and driven by environment variables:
//   Windows: CSC_LINK + CSC_KEY_PASSWORD (or WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD), a .pfx.
//   macOS:   CSC_LINK + CSC_KEY_PASSWORD (a Developer ID Application .p12); notarization with
//            APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID.
// Without them, Windows builds are unsigned (SmartScreen warns) and macOS builds are signed
// ad hoc (identity "-"). macOS must not ship an unsigned app: Electron's binaries carry a
// linker signature that packaging invalidates, and a downloaded app with a missing or broken
// signature is reported as "damaged" with no way to open it. An ad-hoc signature is valid, so
// macOS only says it can't verify the developer, which the user can allow once (Privacy &
// Security > Open Anyway). Under the hardened runtime an ad-hoc app needs
// com.apple.security.cs.disable-library-validation (build/entitlements.mac.plist), since its
// frameworks have no Team ID to match. scripts/check-mac-signature.sh verifies the result.
// Only a Developer ID app can update itself on macOS.

import { existsSync } from "node:fs";
import { chmod, cp, readdir } from "node:fs/promises";
import { join } from "node:path";
import { readHardenChannel } from "../../scripts/harden/channel-define.mjs";
import { checkMacArch, pruneMacModules } from "./scripts/harden-mac-arch.mjs";
import { checkPackedRunnerBundle } from "./scripts/harden-runner-bundle.mjs";

/**
 * The GitHub repository the app updates from (CodeHarden's own, never upstream's) and the app's
 * identity: its name, id, link scheme and file names, so it installs beside upstream CodeDen.
 * Strict when installers are packed (scripts/package.mjs sets HARDEN_RELEASE_PACK first): a
 * fork without PACKAGE_NAME is refused there, and only warned when a test or a --dir build
 * loads this file.
 */
const channel = readHardenChannel();
const { productName, appId, slug } = channel;

/** electron-builder's `Arch` enum values, by name. */
const ARCH_NAMES = { 0: "ia32", 1: "x64", 2: "armv7l", 3: "arm64", 4: "universal" };

/** The keychain module's (`@napi-rs/keyring`) prebuilt binary package for a platform and arch. */
export function keyringBinary(platform, arch) {
  return {
    win32: `@napi-rs/keyring-win32-${arch}-msvc`,
    darwin: `@napi-rs/keyring-darwin-${arch}`,
    linux: `@napi-rs/keyring-linux-${arch}-gnu`,
  }[platform];
}

/**
 * Native module fixes on the packed app, before it is signed (`afterPack`):
 *
 * - node-pty starts every terminal through a prebuilt `spawn-helper` (macOS, Linux). npm no
 *   longer runs node-pty's install script, which set its executable bit, so terminals failed
 *   with "posix_spawnp failed".
 * - electron-builder leaves out platform binaries of a dependency that don't match the build
 *   machine, so the x64 macOS app (built on Apple silicon) had no keychain binary and kept
 *   API keys in memory only. scripts/package.mjs installs the binary for every target arch
 *   into the stage; copy the one for this arch into the app.
 * - a Mac app carries only its own architecture's native files: the others are removed, and a
 *   program for another system or architecture left anywhere in it fails the build (fork,
 *   scripts/harden-mac-arch.mjs).
 */
export async function prepareNativeModules(context) {
  await fixNativeModules(context);
  if (context.electronPlatformName !== "darwin") return;
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const arch = ARCH_NAMES[context.arch];
  pruneMacModules(join(app, "Contents", "Resources", "app", "node_modules"), arch);
  checkMacArch(app, arch);
}

async function fixNativeModules(context) {
  const platform = context.electronPlatformName === "mas" ? "darwin" : context.electronPlatformName;
  const resources =
    platform === "darwin"
      ? join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents",
          "Resources",
        )
      : join(context.appOutDir, "resources");
  const modules = join(resources, "app", "node_modules");
  checkPackedRunnerBundle(context.packager.info.appDir, join(resources, "app"));

  const pty = join(modules, "node-pty");
  const prebuilds = await readdir(join(pty, "prebuilds")).catch(() => []);
  for (const dir of ["build/Release", ...prebuilds.map((d) => `prebuilds/${d}`)]) {
    await chmod(join(pty, dir, "spawn-helper"), 0o755).catch(() => undefined);
  }

  const binary = keyringBinary(platform, ARCH_NAMES[context.arch]);
  if (!binary || existsSync(join(modules, ...binary.split("/")))) return;
  const staged = join(context.packager.info.appDir, "node_modules", ...binary.split("/"));
  if (!existsSync(staged)) throw new Error(`${binary} is not in the staged app (${staged})`);
  await cp(staged, join(modules, ...binary.split("/")), { recursive: true });
}

/** The product name as it appears in installer file names (GitHub turns spaces into dots). */
const fileName = productName.replace(/ /g, "-");

const macSigning = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
const notarize = Boolean(
  macSigning &&
    process.env.APPLE_ID &&
    process.env.APPLE_APP_SPECIFIC_PASSWORD &&
    process.env.APPLE_TEAM_ID,
);

/** @type {import("electron-builder").Configuration} */
export default {
  appId,
  productName,
  copyright: "Copyright © 2026 Leon van Zyl",
  directories: { app: ".stage/app", output: "release", buildResources: "build" },
  // The runner and server are started from files on disk with the app's binary as Node.js;
  // keeping them out of an asar archive keeps native modules and playwright-core simple.
  asar: false,
  // Native modules are Node-API (node-pty, @napi-rs/keyring): no rebuild for Electron needed.
  npmRebuild: false,
  files: ["**/*", "!**/*.map", "!**/*.d.ts"],
  afterPack: prepareNativeModules,
  protocols: [{ name: productName, schemes: [slug] }],
  publish: [
    { provider: "github", owner: channel.owner, repo: channel.repo, releaseType: "release" },
  ],
  electronFuses: {
    // The server and runner run on the app's binary as Node.js (ELECTRON_RUN_AS_NODE).
    runAsNode: true,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    onlyLoadAppFromAsar: false,
  },
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    executableName: productName,
    icon: "build/harden/icon.ico",
  },
  nsis: {
    // Per-user install: no admin prompt, installs to %LOCALAPPDATA%\Programs\<name>.
    oneClick: true,
    perMachine: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: productName,
    deleteAppDataOnUninstall: false,
    artifactName: `${fileName}-Setup-\${version}.\${ext}`,
  },
  mac: {
    target: [
      { target: "dmg", arch: ["arm64", "x64"] },
      // The zip is what the updater downloads on macOS.
      { target: "zip", arch: ["arm64", "x64"] },
    ],
    category: "public.app-category.developer-tools",
    icon: "build/harden/icon.icns",
    hardenedRuntime: true,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    // A Developer ID from CSC_LINK/CSC_NAME when configured, otherwise an ad-hoc signature.
    identity: macSigning ? undefined : "-",
    notarize,
    extendInfo: {
      NSMicrophoneUsageDescription: `${productName} uses the microphone for dictation.`,
    },
    artifactName: `${fileName}-\${version}-\${arch}.\${ext}`,
  },
  dmg: { artifactName: `${fileName}-\${version}-\${arch}.\${ext}` },
  linux: {
    target: ["AppImage", "deb"],
    category: "Development",
    icon: "build/harden/icons",
    executableName: slug,
    synopsis: "A local-first harness for coding agents",
    maintainer: "Leon van Zyl",
    artifactName: `${fileName}-\${version}-\${arch}.\${ext}`,
  },
  deb: { artifactName: `${slug}_\${version}_\${arch}.\${ext}` },
};
