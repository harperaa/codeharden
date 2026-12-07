// apps/desktop/scripts/check-linux-launch.sh, run as written against stand-in apps: an app that
// answers and quits passes; one that exits at start, or ignores SIGTERM, fails the check with
// its output in the job summary. The stand-in is a small Node program that does what the app
// does that the check looks at: it writes the home's install token and runner lock, answers
// /api/health with that token, and quits on SIGTERM. (bash, curl and node; not on Windows.)
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const check = fileURLToPath(
  new URL("../../apps/desktop/scripts/check-linux-launch.sh", import.meta.url),
);

// STUB_MODE: ok (answers, quits on SIGTERM), crash (exits at once), hang (ignores SIGTERM),
// wrong-token (its protected routes refuse the home's install token).
const STUB = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const { join } = require("node:path");
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const mode = process.env.STUB_MODE;
if (process.env.CODEDEN_UPDATE_CHECK !== "0" || !process.argv.includes("--fake")) {
  console.error("stub: started without the Fake provider or with the update check on");
  process.exit(3);
}
if (mode === "crash") {
  console.error("stub: could not open the database");
  process.exit(1);
}
const home = arg("--home");
const runner = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
runner.unref();
mkdirSync(join(home, "runner"), { recursive: true });
writeFileSync(join(home, "install-token"), "tok");
writeFileSync(join(home, "runner", "runner.json"), JSON.stringify({ pid: runner.pid }));
http
  .createServer((req, res) => {
    // As the server: /api/health is public, everything else needs the install token.
    const token = mode === "wrong-token" ? "another" : "tok";
    const ok =
      req.url === "/api/health" ||
      (req.url === "/api/settings" && req.headers.authorization === "Bearer " + token);
    res.writeHead(ok ? 200 : 401).end();
  })
  .listen(Number(arg("--port")), "127.0.0.1");
process.on("SIGTERM", () => {
  if (mode === "hang") return;
  process.exit(0);
});
`;

let dirs = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

/** A release folder with a stand-in unpacked app and AppImage; runs the check on it. */
function run(mode) {
  const dir = mkdtempSync(join(tmpdir(), "launch-check-"));
  dirs.push(dir);
  const release = join(dir, "release");
  mkdirSync(join(release, "linux-unpacked"), { recursive: true });
  const stub = join(dir, "stub.js");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const app = join(release, "linux-unpacked", "codeharden");
  writeFileSync(app, STUB);
  chmodSync(app, 0o755);
  // An AppImage that unpacks itself into squashfs-root, whose AppRun is the stand-in.
  const image = join(release, "App-1.0.0-x86_64.AppImage");
  writeFileSync(
    image,
    `#!/usr/bin/env bash\n[ "$1" = --appimage-extract ] || exit 2\nmkdir -p squashfs-root && cp "${stub}" squashfs-root/AppRun\n`,
  );
  chmodSync(image, 0o755);
  const summary = join(dir, "summary.md");
  writeFileSync(summary, "");
  const result = spawnSync("bash", [check, release], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      DISPLAY: ":0",
      LAUNCH_LIMIT: "3",
      GITHUB_STEP_SUMMARY: summary,
      STUB_MODE: mode,
    },
  });
  return {
    status: result.status,
    log: result.stdout + result.stderr,
    summary: readFileSync(summary, "utf8"),
  };
}

describe.skipIf(process.platform === "win32")(
  "the Linux start-and-quit check, run as written",
  () => {
    it("passes an app that answers with its token, has a live runner and quits on SIGTERM", () => {
      const { status, log, summary } = run("ok");
      expect(log).toContain("linux-unpacked: quit on SIGTERM");
      expect(log).toContain("App-1.0.0-x86_64.AppImage: quit on SIGTERM");
      expect(status).toBe(0);
      expect(summary).toContain("`linux-unpacked/codeharden` started, answered and quit");
      expect(summary).toContain("`App-1.0.0-x86_64.AppImage` (extracted");
      expect(summary).toContain("The `.deb` is not started");
    });

    it("fails an app that exits at start, with its output in the job summary", () => {
      const { status, log, summary } = run("crash");
      expect(status).toBe(1);
      expect(log).toContain(
        "::error::linux-unpacked: the app exited before its server and runner answered",
      );
      expect(summary).toContain("stub: could not open the database");
      expect(summary).toContain("**2 check(s) failed.**");
    });

    it("fails an app whose server answers /api/health but refuses the home's install token", () => {
      const { status, log } = run("wrong-token");
      expect(status).toBe(1);
      expect(log).toContain(
        "::error::linux-unpacked: the app's server did not answer /api/health and, with the install token, /api/settings within 3 s",
      );
    });

    it("fails an app that does not quit on SIGTERM, and does not wait for it", () => {
      const { status, log } = run("hang");
      expect(status).toBe(1);
      expect(log).toContain("::error::linux-unpacked: the app did not quit within 3 s of SIGTERM");
    });
  },
);
