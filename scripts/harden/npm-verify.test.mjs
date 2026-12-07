import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  expectedVersionLine,
  metadataProblem,
  metadataUrl,
  versionProblems,
} from "./npm-verify.mjs";

const release = {
  packageName: "codeharden",
  productName: "CodeHarden",
  hardenVersion: "2026.0105.0518",
  version: "2026.105.518",
  upstreamVersion: "0.7.11",
};
const LINE = "CodeHarden 2026.0105.0518 · CodeDen 0.7.11 (upstream)";

function metadata({ versions = ["2026.105.518"], latest = "2026.105.518" } = {}) {
  return {
    name: "codeharden",
    versions: Object.fromEntries(versions.map((v) => [v, { version: v }])),
    "dist-tags": latest ? { latest } : {},
  };
}

describe("the check of a published package", () => {
  it("writes the version line the build prints", () => {
    expect(expectedVersionLine(release)).toBe(LINE);
  });

  it("asks the registry for the package's document, a scoped name encoded whole", () => {
    const registry = "https://registry.npmjs.org";
    expect(metadataUrl(registry, "codeharden")).toBe(`${registry}/codeharden`);
    expect(metadataUrl(registry, "@acme/harden")).toBe(`${registry}/@acme%2fharden`);
    expect(metadataUrl(registry, "@acme/a/b")).toBe(`${registry}/@acme%2fa%2fb`);
  });

  it("accepts a published version that latest points to", () => {
    expect(metadataProblem(metadata(), release)).toBeNull();
  });

  it("names a missing package, a missing version and latest pointing elsewhere", () => {
    expect(metadataProblem(null, release)).toBe("codeharden is not on the registry");
    expect(metadataProblem(metadata({ versions: ["2026.105.400"] }), release)).toBe(
      "codeharden@2026.105.518 is not published",
    );
    const older = metadata({ versions: ["2026.105.400", "2026.105.518"], latest: "2026.105.400" });
    expect(metadataProblem(older, release)).toBe(
      "codeharden's latest points to 2026.105.400, not 2026.105.518",
    );
    expect(metadataProblem(older, { ...release, expectLatest: false })).toBeNull();
  });

  it("names each version the installed CLI got wrong", () => {
    expect(versionProblems({ bare: "2026.105.518", line: LINE }, release)).toEqual([]);
    expect(versionProblems({ bare: "0.7.11", line: LINE }, release)).toEqual([
      'the installed CLI reports the package version "0.7.11", not 2026.105.518',
    ]);
    const wrongLine = versionProblems(
      { bare: "2026.105.518", line: "CodeHarden 2026.0105.0518 · CodeDen 0.7.10 (upstream)" },
      release,
    );
    expect(wrongLine).toHaveLength(1);
    expect(wrongLine[0]).toContain("version line");
    expect(versionProblems({ bare: null, line: null }, release)).toHaveLength(2);
  });
});

// The script end to end, against a registry on 127.0.0.1 and a stub npm: no network.
describe.skipIf(process.platform === "win32")("npm-verify.mjs", () => {
  const SCRIPT = fileURLToPath(new URL("./npm-verify.mjs", import.meta.url));
  let server;
  let registry;
  let served = metadata();

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/codeharden" && served) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(served));
      } else {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"Not found"}');
      }
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    registry = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise((done) => server.close(done)));

  /** Each run's own folder (the stub npm, its log and the script's TMPDIR), removed after the test. */
  const bases = [];
  afterEach(async () => {
    await Promise.all(bases.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /** A stub npm: `install` writes a CLI that prints the given versions, or fails. */
  function stubNpm(dir) {
    writeFileSync(
      join(dir, "npm"),
      `#!/bin/sh
echo "$* | cwd=$PWD | userconfig=$npm_config_userconfig | cache=$npm_config_cache | token=$npm_config__authToken | tmpdir=$TMPDIR | temp=$TEMP | tmp=$TMP | xdgcache=$XDG_CACHE_HOME | devdir=$npm_config_devdir | home=$HOME" >> "$STUB_CALLS"
[ "$1" = install ] || exit 1
if [ -n "$STUB_INSTALL_FAIL" ]; then echo "npm error 404 Not Found" >&2; exit 1; fi
mkdir -p node_modules/codeharden/dist
cat > node_modules/codeharden/dist/cli.js <<'JS'
if (process.env.CODEDEN_NO_SWITCH === "1") console.log(process.env.STUB_BARE);
else console.log(process.env.STUB_LINE);
JS
`,
    );
    chmodSync(join(dir, "npm"), 0o755);
  }

  async function run({
    meta = metadata(),
    bare = "2026.105.518",
    line = LINE,
    installFail = false,
    args = [],
  } = {}) {
    served = meta;
    const base = mkdtempSync(join(tmpdir(), "codeharden-npm-verify-test-"));
    bases.push(base);
    const bin = join(base, "bin");
    const temp = join(base, "tmp");
    for (const dir of [bin, temp]) mkdirSync(dir);
    stubNpm(bin);
    const calls = join(base, "calls");
    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: join(base, "home"),
      TMPDIR: temp,
      PACKAGE_NAME: "codeharden",
      RELEASE_REPOSITORY: "harperaa/codeharden",
      STUB_CALLS: calls,
      STUB_BARE: bare,
      STUB_LINE: line,
      // A sign-in in the caller's environment must never reach the install.
      npm_config__authToken: "secret-from-the-caller",
      // Places outside the folder that an install script would otherwise write to.
      TEMP: "/outside/temp",
      TMP: "/outside/tmp",
      XDG_CACHE_HOME: "/outside/xdg-cache",
      npm_config_devdir: "/outside/node-gyp",
      ...(installFail ? { STUB_INSTALL_FAIL: "1" } : {}),
    };
    const child = spawn(
      process.execPath,
      [
        SCRIPT,
        "--version",
        "2026.0105.0518",
        "--upstream-version",
        "0.7.11",
        "--registry",
        registry,
        "--retry-delay",
        "0",
        ...args,
      ],
      { env },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    const code = await new Promise((done) => child.on("close", done));
    let ran = [];
    try {
      ran = readFileSync(calls, "utf8").trim().split("\n");
    } catch {
      // npm was never called
    }
    return { code, out, err, ran, leftover: readdirSync(temp) };
  }

  it("passes a published version that installs and reports both versions", async () => {
    const result = await run();
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.out).toContain("The published codeharden@2026.105.518 installs and runs.");
    expect(result.ran).toHaveLength(1);
    const [call] = result.ran;
    expect(call).toContain(`install codeharden@2026.105.518 --registry ${registry} `);
    expect(call).not.toContain("secret-from-the-caller");
    // npm's config and cache live in the temporary folder, which is gone afterwards.
    expect(call).toMatch(/cwd=\S*codeharden-npm-verify-\w+\/project /);
    expect(call).toMatch(/userconfig=\S*codeharden-npm-verify-\w+\/npmrc /);
    expect(call).toMatch(/cache=\S*codeharden-npm-verify-\w+\/npm-cache /);
    for (const name of ["tmpdir", "temp", "tmp", "xdgcache", "devdir", "home"]) {
      expect(call).toMatch(new RegExp(`${name}=\\S*codeharden-npm-verify-\\w+/\\S+`));
    }
    expect(call).not.toContain("/outside/");
    expect(result.leftover).toEqual([]);
  });

  it("fails on a wrong version line", async () => {
    const result = await run({ line: "CodeHarden 2026.0105.0518 · CodeDen 0.7.10 (upstream)" });
    expect(result.code).toBe(1);
    expect(result.err).toContain("the installed CLI's version line is");
    expect(result.err).not.toContain("package version");
    expect(result.leftover).toEqual([]);
  });

  it("fails on a wrong package version", async () => {
    const result = await run({ bare: "0.7.11" });
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      'the installed CLI reports the package version "0.7.11", not 2026.105.518',
    );
  });

  it("fails on a version that is not published, and installs nothing", async () => {
    const result = await run({ meta: metadata({ versions: ["2026.105.400"] }) });
    expect(result.code).toBe(1);
    expect(result.err).toContain("codeharden@2026.105.518 is not published");
    expect(result.ran).toEqual([]);
  });

  it("fails on a package the registry doesn't have", async () => {
    const result = await run({ meta: null });
    expect(result.code).toBe(1);
    expect(result.err).toContain("codeharden is not on the registry");
  });

  it("fails when latest points elsewhere, unless told not to expect it", async () => {
    const meta = metadata({
      versions: ["2026.105.518", "2026.106.100"],
      latest: "2026.106.100",
    });
    const result = await run({ meta });
    expect(result.code).toBe(1);
    expect(result.err).toContain("codeharden's latest points to 2026.106.100, not 2026.105.518");
    expect((await run({ meta, args: ["--no-expect-latest"] })).code).toBe(0);
  });

  it("fails when the install fails, says so, and removes the folder", async () => {
    const result = await run({ installFail: true });
    expect(result.code).toBe(1);
    expect(result.err).toContain("the install of codeharden@2026.105.518 failed");
    expect(result.err).toContain("npm error 404 Not Found");
    expect(result.leftover).toEqual([]);
  });

  it("tries again while the registry catches up, but not when the CLI is wrong", async () => {
    const missing = await run({ installFail: true, args: ["--retries", "3"] });
    expect(missing.code).toBe(1);
    expect(missing.ran).toHaveLength(3);
    expect(missing.out).toContain("trying again in 0s");
    const wrong = await run({ bare: "0.7.11", args: ["--retries", "3"] });
    expect(wrong.code).toBe(1);
    expect(wrong.ran).toHaveLength(1);
  });
});

describe("publish.sh", () => {
  it("checks the published package after a publish and says it was published when that fails", () => {
    const script = readFileSync(new URL("./publish.sh", import.meta.url), "utf8");
    const publish = script.indexOf('node "$script" publish --confirm');
    const verify = script.indexOf("node scripts/harden/npm-verify.mjs --version");
    expect(publish).toBeGreaterThan(0);
    expect(verify).toBeGreaterThan(publish);
    expect(script.slice(verify)).toMatch(/--retries \d+ --retry-delay \d+/);
    expect(script.slice(verify)).toContain("WAS published, but the check");
    // A fork's command to copy names the package and repository publish.sh resolved.
    expect(script.slice(verify)).toMatch(
      /rerun="PACKAGE_NAME=\$\{PACKAGE_NAME\} RELEASE_REPOSITORY=\$\{RELEASE_REPOSITORY\} \$\{rerun\}"/,
    );
    expect(script.slice(verify)).toContain('"$PACKAGE_NAME" != "$CODEHARDEN_PACKAGE_NAME"');
  });
});
