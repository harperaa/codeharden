// The post-quantum runtime floor and the guard that keeps the hybrid TLS default
// (docs/security/POST-QUANTUM-PLAN.md, PR a).
//
// Node.js 24.5.0 (OpenSSL 3.5) and Electron's BoringSSL offer the hybrid X25519MLKEM768 key
// exchange by default. This test holds every place that picks a runtime to that floor, and
// refuses the TLS and SSH options that would replace the default list with a classical one:
// `ecdhCurve`, `tls.DEFAULT_ECDH_CURVE`, a TLS `groups` option, `curl --curves`, `openssl
// -groups/-curves` and an SSH `KexAlgorithms` list that replaces the defaults (only `^` to put
// algorithms first and `+` to add them are allowed).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const read = (file) => readFileSync(`${ROOT}/${file}`, "utf8");

/** The newest Electron major measured offering X25519MLKEM768 from its own Node.js (2026-12-15). */
const MEASURED_ELECTRON_MAJOR = 45;

function trackedFiles() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

/** The floor as the contracts write it: one value, read as text so this test needs no build. */
function floorVersion() {
  const text = read("packages/contracts/src/harden-runtime-floor.ts");
  const match = /export const HARDEN_MIN_NODE_VERSION = "(\d+)\.(\d+)\.(\d+)";/.exec(text);
  if (!match) throw new Error("HARDEN_MIN_NODE_VERSION not found in harden-runtime-floor.ts");
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

const atLeast = (version, floor) => {
  for (let i = 0; i < 3; i += 1) {
    if ((version[i] ?? 0) !== floor[i]) return (version[i] ?? 0) > floor[i];
  }
  return true;
};

/**
 * Whether a Node.js version spec meets the floor. A bare major (`24`) resolves to the newest
 * release of that line, so it passes when the major is at least the floor's; a partial or full
 * version (`24.5`, `24.22.1`) must be at or above it. `lts/*`, `node`, `latest` and `current`
 * always resolve to a newer line.
 */
function specMeetsFloor(spec, floor) {
  const value = String(spec)
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^v/, "");
  if (["lts/*", "node", "latest", "current"].includes(value)) return true;
  const parts = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(value);
  if (!parts) return false;
  if (parts[2] === undefined) return Number(parts[1]) >= floor[0];
  return atLeast([Number(parts[1]), Number(parts[2]), Number(parts[3] ?? 0)], floor);
}

/** Files that carry runtime code, scripts or CI: the places a TLS or SSH option could be set. */
function scannedFiles(files) {
  return files.filter((file) => {
    if (/\.test\.|\/test\/|\/e2e\/|\/__tests__\//.test(file)) return false;
    if (/^(apps|packages)\/[^/]+\/(src|scripts|docker)\//.test(file)) {
      return /\.(ts|tsx|mts|cts|js|mjs|cjs|sh)$|Dockerfile$/.test(file);
    }
    if (file.startsWith("scripts/")) return /\.(mjs|js|cjs|ts|sh)$/.test(file);
    if (file.startsWith(".github/")) return /\.ya?ml$/.test(file);
    return /^[^/]+\.(config\.)?(mjs|js|cjs|ts)$/.test(file);
  });
}

const TLS_IMPORT =
  /from\s+["'](?:node:)?(?:tls|https|http2)["']|from\s+["']undici["']|require\(["'](?:node:)?(?:tls|https|http2)["']\)/;

/** The options that would replace the hybrid default, with what to do instead. */
const FORBIDDEN = [
  {
    name: "ecdhCurve",
    pattern: /\becdhCurve\b/,
    fix: "leave the TLS key exchange groups at the runtime's default",
  },
  {
    name: "tls.DEFAULT_ECDH_CURVE",
    pattern: /\bDEFAULT_ECDH_CURVE\b/,
    fix: "leave the TLS key exchange groups at the runtime's default",
  },
  {
    name: "TLS groups option",
    pattern: /\bgroups\s*:/,
    onlyWith: TLS_IMPORT,
    fix: "leave the TLS key exchange groups at the runtime's default",
  },
  {
    name: "curl --curves",
    pattern: /(?:^|\s)--curves\b/,
    fix: "drop --curves: curl's default offers the hybrid group where its TLS library has it",
  },
  {
    name: "openssl -groups/-curves",
    pattern: /\bopenssl\b[^\n]*\s-(?:groups|curves)\b/,
    fix: "keep openssl probes out of the product; measure with the check script",
  },
  {
    name: "ssh KexAlgorithms replacing the defaults",
    pattern: /KexAlgorithms[ \t]*[= \t][ \t]*(?![\^+])\S/,
    fix: "only prepend (^) or add (+) to KexAlgorithms, so mlkem768x25519-sha256 stays offered",
  },
];

function findForbidden(file, text) {
  const hits = [];
  for (const rule of FORBIDDEN) {
    if (rule.onlyWith && !rule.onlyWith.test(text)) continue;
    text.split("\n").forEach((line, index) => {
      if (/^\s*(\/\/|\*|#)/.test(line)) return; // comments describe, they don't set
      if (rule.pattern.test(line)) hits.push(`${file}:${index + 1}: ${rule.name} (${rule.fix})`);
    });
  }
  return hits;
}

describe("post-quantum runtime floor", () => {
  const floor = floorVersion();
  const floorText = floor.join(".");
  const files = trackedFiles();

  it("engines.node is the floor in the root and the published CLI", () => {
    for (const file of ["package.json", "apps/cli/package.json"]) {
      const engines = JSON.parse(read(file)).engines ?? {};
      expect(engines.node, `${file} engines.node`).toBe(`>=${floorText}`);
    }
  });

  it("the CLI and the setup check refuse a Node.js below the floor", () => {
    expect(read("apps/cli/src/main.ts")).toMatch(
      /if \(!meetsHardenNodeFloor\(process\.versions\.node\)\) \{/,
    );
    expect(read("apps/server/src/services/setup/checks.ts")).toMatch(
      /if \(!meetsHardenNodeFloor\(nodeVersion\)\) \{/,
    );
  });

  it(".nvmrc names a line at or above the floor", () => {
    expect(existsSync(`${ROOT}/.nvmrc`)).toBe(true);
    const spec = read(".nvmrc").trim();
    expect(specMeetsFloor(spec, floor), `.nvmrc says ${spec}`).toBe(true);
  });

  it("every workflow's node-version is at or above the floor", () => {
    const ci = files.filter((f) => f.startsWith(".github/") && /\.ya?ml$/.test(f));
    expect(ci.length).toBeGreaterThan(0);
    const bad = [];
    for (const file of ci) {
      read(file)
        .split("\n")
        .forEach((line, index) => {
          const match = /^\s*node-version:\s*(\S+)/.exec(line);
          if (match && !specMeetsFloor(match[1], floor))
            bad.push(`${file}:${index + 1}: node-version ${match[1]}`);
        });
    }
    expect(bad, `below Node.js ${floorText}`).toEqual([]);
  });

  it("every Dockerfile's node image is at or above the floor", () => {
    const bad = [];
    for (const file of files.filter((f) => /(^|\/)Dockerfile[^/]*$/.test(f))) {
      read(file)
        .split("\n")
        .forEach((line, index) => {
          const match = /^\s*FROM\s+(?:--\S+\s+)?node:(\d+(?:\.\d+){0,2})/i.exec(line);
          if (match && !specMeetsFloor(match[1], floor))
            bad.push(`${file}:${index + 1}: node:${match[1]}`);
        });
    }
    expect(bad, `below Node.js ${floorText}`).toEqual([]);
  });

  it("Electron is at or above the line measured offering the hybrid group", () => {
    const pkg = JSON.parse(read("apps/desktop/package.json"));
    const spec = pkg.devDependencies?.electron ?? pkg.dependencies?.electron;
    const major = Number(/(\d+)/.exec(String(spec))?.[1]);
    expect(major, `electron ${spec}`).toBeGreaterThanOrEqual(MEASURED_ELECTRON_MAJOR);
  });

  it("nothing replaces the hybrid TLS or SSH key exchange default", () => {
    const scanned = scannedFiles(files);
    expect(scanned.length).toBeGreaterThan(100);
    const hits = scanned.flatMap((file) => findForbidden(file, read(file)));
    expect(hits).toEqual([]);
  });
});

describe("the guard's own matchers", () => {
  const floor = [24, 5, 0];

  it("reads version specs", () => {
    for (const ok of ["24", "26", "24.5", "24.5.0", "v24.22.1", "'24'", "lts/*", "node"]) {
      expect(specMeetsFloor(ok, floor), ok).toBe(true);
    }
    for (const bad of ["22", "23", "24.4", "24.4.9", "22.20.0", "18.x", "", "lts/iron"]) {
      expect(specMeetsFloor(bad, floor), bad).toBe(false);
    }
  });

  it("catches the options that replace the default", () => {
    const tls = 'import { connect } from "node:tls";\n';
    expect(findForbidden("a.ts", "tls.connect({ ecdhCurve: 'X25519' });")).toHaveLength(1);
    expect(findForbidden("a.ts", "tls.DEFAULT_ECDH_CURVE = 'prime256v1';")).toHaveLength(1);
    expect(findForbidden("a.ts", `${tls}connect({ host, groups: "X25519" });`)).toHaveLength(1);
    expect(findForbidden("a.sh", "curl --curves X25519 https://x")).toHaveLength(1);
    expect(findForbidden("a.sh", "openssl s_client -connect h:443 -groups X25519")).toHaveLength(1);
    expect(
      findForbidden("a.sh", "ssh -o KexAlgorithms=curve25519-sha256 git@github.com"),
    ).toHaveLength(1);
    expect(findForbidden("a.sh", "  KexAlgorithms ecdh-sha2-nistp256")).toHaveLength(1);
  });

  it("leaves alone what keeps the default", () => {
    const plain = "const groups: string[] = []; // a UI list, no TLS here";
    expect(findForbidden("a.ts", plain)).toEqual([]);
    expect(
      findForbidden("a.sh", "ssh -o KexAlgorithms=^mlkem768x25519-sha256 git@github.com"),
    ).toEqual([]);
    expect(
      findForbidden("a.sh", "ssh -o KexAlgorithms=+mlkem768x25519-sha256 git@github.com"),
    ).toEqual([]);
    expect(findForbidden("a.ts", "// never set ecdhCurve: it replaces the hybrid default")).toEqual(
      [],
    );
    expect(findForbidden("a.sh", "# curl --curves would replace the default")).toEqual([]);
  });
});
