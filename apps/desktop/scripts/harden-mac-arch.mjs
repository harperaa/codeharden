// A packed Mac app carries native files for its own architecture only. node-pty ships its
// prebuilt files for every system it supports (macOS and Windows, x64 and arm64), and an app
// packed for a Mac of the other kind can carry the build machine's keychain binary too. They
// are never loaded, make the app bigger, and leave Intel programs inside the Apple silicon app.
//
// The afterPack hook (electron-builder.config.mjs) removes them and then reads every file of
// the .app: one for another system or architecture fails the build, before anything is signed.
import { closeSync, existsSync, openSync, readdirSync, readSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

/** Mach-O CPU types (`<mach/machine.h>`), by the names Node.js uses. */
const CPU_NAMES = { 7: "ia32", 12: "arm", 16777223: "x64", 16777228: "arm64" };
const cpuName = (type) => CPU_NAMES[type] ?? `cpu ${type}`;

/**
 * Remove what the app for `arch` never loads: node-pty's prebuilds for other systems and
 * architectures (its loader reads `prebuilds/<platform>-<arch>` only) and the keychain module's
 * binary packages for them. Fails when node-pty has no files for this architecture: the app
 * could not open a terminal. Returns the removed folders, relative to `modules`.
 */
export function pruneMacModules(modules, arch) {
  const removed = [];
  const prune = (dir, isForeign) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!isForeign(name)) continue;
      rmSync(join(dir, name), { recursive: true, force: true });
      removed.push(relative(modules, join(dir, name)));
    }
  };
  const pty = join(modules, "node-pty");
  const own = `darwin-${arch}`;
  if (
    existsSync(join(pty, "prebuilds")) &&
    !existsSync(join(pty, "prebuilds", own, "pty.node")) &&
    !existsSync(join(pty, "build", "Release", "pty.node"))
  ) {
    throw new Error(`node-pty has no ${own} files in the packed app (${pty})`);
  }
  prune(join(pty, "prebuilds"), (name) => name !== own);
  prune(
    join(modules, "@napi-rs"),
    (name) => name.startsWith("keyring-") && name !== `keyring-${own}`,
  );
  return removed;
}

/**
 * What a file is a program or library for, read from its first bytes: `darwin-arm64`,
 * `darwin-x64`, ... (a universal file lists several), `windows` or `linux`. Empty for anything
 * else.
 */
export function binaryTargets(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(4096);
    const size = readSync(fd, head, 0, head.length, 0);
    if (size < 8) return [];
    const magic = head.readUInt32BE(0);
    // One architecture, little-endian: 64-bit and 32-bit.
    if (magic === 0xcffaedfe || magic === 0xcefaedfe) {
      return [`darwin-${cpuName(head.readUInt32LE(4))}`];
    }
    // Universal, big-endian; Java class files share the first magic, with a version number of
    // 45 or more where the count of architectures is.
    if (magic === 0xcafebabe || magic === 0xcafebabf) {
      const count = head.readUInt32BE(4);
      const entry = magic === 0xcafebabe ? 20 : 32;
      if (count === 0 || count >= 45 || 8 + count * entry > size) return [];
      return Array.from(
        { length: count },
        (_, i) => `darwin-${cpuName(head.readUInt32BE(8 + i * entry))}`,
      );
    }
    if (magic === 0x7f454c46) return ["linux"];
    if (head.toString("latin1", 0, 2) === "MZ" && size >= 0x40) {
      const signature = Buffer.alloc(4);
      readSync(fd, signature, 0, 4, head.readUInt32LE(0x3c));
      if (signature.toString("latin1") === "PE\0\0") return ["windows"];
    }
    return [];
  } finally {
    closeSync(fd);
  }
}

/**
 * The programs and libraries under `dir` that don't run natively on a Mac of architecture
 * `arch`, each with what it is for. A universal file that includes `arch` is fine.
 */
export function foreignBinaries(dir, arch) {
  const found = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      // Links inside a framework lead to files this reads anyway.
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const targets = binaryTargets(path);
        if (targets.length && !targets.includes(`darwin-${arch}`)) {
          found.push(`${relative(dir, path)} (${targets.join(", ")})`);
        }
      }
    }
  };
  walk(dir);
  return found;
}

/** Throws when the packed `.app` holds a program for another system or architecture. */
export function checkMacArch(app, arch) {
  const found = foreignBinaries(app, arch);
  if (found.length) {
    throw new Error(
      `The packed ${arch} Mac app holds programs for another system or architecture (${app}):\n  ${found.join("\n  ")}`,
    );
  }
}
