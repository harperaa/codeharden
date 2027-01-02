// Signs the macOS apps of a release, and has Apple notarize them. The one program that is given
// the Developer ID: the job "sign" of the Release CodeHarden workflow
// (.github/workflows/harden-release.yml) runs it, and nothing else in that job runs code of the
// repository or of a dependency. It uses only Node.js and macOS's own tools (codesign, security,
// notarytool, stapler, ditto), so it takes no install.
//
//   node mac-sign.mjs --in <dir> --out <dir> --entitlements <plist> --certificates <pem> [--allow-adhoc]
//
// `--in` holds the packed apps the build job made without any secret, `arm64.zip` and `x64.zip`,
// each one .app; `--out` gets the same two, signed, with Apple's ticket stapled. The installers
// are made from those afterwards, in a job without secrets
// (apps/desktop/scripts/harden-pack-signed.mjs).
//
// Read from the environment, and removed from it before any other program starts:
//   CSC_LINK, CSC_KEY_PASSWORD         the Developer ID Application certificate (.p12, base64)
//   APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID   the account that notarizes
// All five, or none with --allow-adhoc (a dry run, or a repository that publishes unsigned):
// then the apps are signed ad hoc and not notarized. Some of the five is an error that names the
// missing ones. A value is never printed.
//
// It writes `signed_with=developer-id` or `signed_with=adhoc` to GITHUB_OUTPUT.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

export const SECRETS = [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
];
export const ARCHS = ["arm64", "x64"];
const IDENTITY = "Developer ID Application:";

const run = promisify(execFile);
const OUTPUT_LIMIT = { maxBuffer: 64 * 1024 * 1024 };

/** Takes the five values out of `env`: `{ mode, secrets }`, or throws and names what is missing. */
export function takeSecrets(env, { allowAdhoc = false } = {}) {
  const secrets = {};
  for (const name of SECRETS) {
    secrets[name] = env[name]?.trim() ?? "";
    delete env[name];
  }
  const missing = SECRETS.filter((name) => secrets[name] === "");
  if (missing.length === 0) return { mode: "developer-id", secrets };
  if (missing.length < SECRETS.length) {
    throw new Error(
      `macOS signing is half configured. Missing secrets: ${missing.join(", ")}. Set all five or none: a signed app that is not notarized must not ship.`,
    );
  }
  if (!allowAdhoc) {
    throw new Error(
      `The environment "release" has no macOS signing secrets (${SECRETS.join(", ")}), and this run must sign the macOS app. Add them under Settings > Environments > release (docs/codeharden-desktop-release.md), or set the repository variable SIGNED_INSTALLERS to none to publish an app without a Developer ID.`,
    );
  }
  return { mode: "adhoc", secrets: null };
}

/** The certificate's bytes; throws, without quoting it, when the value is not base64. */
export function certificateBytes(value) {
  const text = value.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length < 100) {
    throw new Error("CSC_LINK is not the base64 text of a .p12 file.");
  }
  return Buffer.from(text, "base64");
}

/** Whether a file that starts with `head` is code for macOS (a Mach-O file, thin or universal). */
export function isMachO(head) {
  if (head.length < 8) return false;
  const magic = head.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true;
  // A universal file and a Java class start alike; the next number is a small count of
  // architectures in the first and a version (45 and up) in the second.
  return magic === 0xcafebabe && head.readUInt32BE(4) < 40;
}

function headOf(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(8);
    return head.subarray(0, readSync(fd, head, 0, 8, 0));
  } finally {
    closeSync(fd);
  }
}

/**
 * Everything in the app that carries a signature of its own, deepest first and the app last:
 * code files, frameworks and nested apps. A signature seals what is inside it, so the inner
 * ones come first. Links are not followed.
 */
export function signingOrder(app) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        if ([".app", ".framework"].includes(extname(path))) found.push(path);
      } else if (entry.isFile() && isMachO(headOf(path))) found.push(path);
    }
  };
  walk(join(app, "Contents"));
  const depth = (path) => path.split(sep).length;
  return [...found.sort((a, b) => depth(b) - depth(a)), app];
}

/** codesign's arguments for one file: the hardened runtime and the app's entitlements. */
export function codesignArgs(path, { identity, keychain, entitlements }) {
  return [
    "--sign",
    identity,
    "--force",
    ...(keychain ? ["--keychain", keychain] : []),
    // Apple's own time stamp, which notarization requires. An ad hoc signature has none.
    identity === "-" ? "--timestamp=none" : "--timestamp",
    "--options",
    "runtime",
    "--entitlements",
    entitlements,
    path,
  ];
}

/** The hash of the first Developer ID Application identity `security find-identity` lists. */
export function identityHash(listing) {
  for (const line of listing.split("\n")) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/.exec(line);
    if (match?.[2].startsWith(IDENTITY)) return match[1];
  }
  return null;
}

/** The one .app in a folder. */
function appIn(dir) {
  const apps = readdirSync(dir).filter((name) => name.endsWith(".app"));
  if (apps.length !== 1) throw new Error(`expected one .app, found ${apps.length}`);
  return join(dir, apps[0]);
}

/** A keychain of its own for the certificate; `close` removes it and puts the search list back. */
async function openKeychain(work, secrets, certificates) {
  const path = join(work, "signing.keychain-db");
  const password = randomBytes(24).toString("hex");
  const security = async (...args) => {
    try {
      return (await run("security", args)).stdout;
    } catch (error) {
      // The error's own message repeats the command line, passwords included.
      throw new Error(`security ${args[0]} failed (exit ${error.code})`);
    }
  };
  const before = (await security("list-keychains", "-d", "user"))
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  const close = async () => {
    await security("list-keychains", "-d", "user", "-s", ...before).catch(() => undefined);
    await security("delete-keychain", path).catch(() => undefined);
  };
  try {
    await security("create-keychain", "-p", password, path);
    await security("set-keychain-settings", "-lut", "21600", path);
    await security("unlock-keychain", "-p", password, path);
    const p12 = join(work, "certificate.p12");
    writeFileSync(p12, certificateBytes(secrets.CSC_LINK), { mode: 0o600 });
    try {
      await security("import", certificates, "-k", path);
      await security(
        ...["import", p12, "-k", path, "-f", "pkcs12", "-P", secrets.CSC_KEY_PASSWORD],
        ...["-T", "/usr/bin/codesign"],
      );
    } finally {
      rmSync(p12, { force: true });
    }
    await security(
      ...["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, path],
    );
    await security("list-keychains", "-d", "user", "-s", path, ...before);
    const identity = identityHash(await security("find-identity", "-p", "codesigning", path));
    if (!identity) {
      throw new Error("The certificate in CSC_LINK is not a Developer ID Application certificate.");
    }
    return { path, identity, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function signApp(app, options) {
  const paths = signingOrder(app);
  for (const path of paths) {
    try {
      await run("codesign", codesignArgs(path, options));
    } catch (error) {
      throw new Error(`codesign failed on ${path}: ${String(error.stderr).trim()}`);
    }
  }
  await run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], OUTPUT_LIMIT);
  return paths.length;
}

/** Sends one app to Apple, waits for the answer and staples the ticket to the app. */
async function notarize(app, archive, secrets) {
  const account = [
    ...["--apple-id", secrets.APPLE_ID, "--team-id", secrets.APPLE_TEAM_ID],
    ...["--password", secrets.APPLE_APP_SPECIFIC_PASSWORD, "--output-format", "json"],
  ];
  const notarytool = async (...args) => {
    try {
      return (await run("xcrun", ["notarytool", ...args, ...account], OUTPUT_LIMIT)).stdout;
    } catch (error) {
      // Not error.message, which repeats the command line with the password in it.
      const said = `${error.stdout ?? ""}\n${error.stderr ?? ""}`.trim();
      throw new Error(`notarytool ${args[0]} failed (exit ${error.code}): ${said}`);
    }
  };
  await run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, archive]);
  const answer = JSON.parse(await notarytool("submit", archive, "--wait"));
  rmSync(archive, { force: true });
  if (answer.status !== "Accepted") {
    const log = await notarytool("log", answer.id).catch((error) => error.message);
    throw new Error(`Apple did not notarize the app (${answer.status}):\n${log}`);
  }
  await run("xcrun", ["stapler", "staple", app], OUTPUT_LIMIT);
  await run("xcrun", ["stapler", "validate", app], OUTPUT_LIMIT);
}

export async function main(argv, env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      in: { type: "string" },
      out: { type: "string" },
      entitlements: { type: "string" },
      certificates: { type: "string" },
      "allow-adhoc": { type: "boolean", default: false },
    },
  });
  for (const name of ["in", "out", "entitlements", "certificates"]) {
    if (!values[name]) throw new Error(`--${name} is missing`);
  }
  const { mode, secrets } = takeSecrets(env, { allowAdhoc: values["allow-adhoc"] });
  const entitlements = resolve(values.entitlements);
  const out = resolve(values.out);
  for (const arch of ARCHS) {
    if (!existsSync(join(values.in, `${arch}.zip`))) throw new Error(`${arch}.zip is missing`);
  }
  console.log(
    mode === "adhoc"
      ? "No signing secrets: the apps are signed ad hoc and not notarized."
      : "Signing with the Developer ID certificate and notarizing.",
  );

  const work = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "mac-sign-"));
  let keychain = null;
  try {
    const apps = [];
    for (const arch of ARCHS) {
      const dir = join(work, arch);
      mkdirSync(dir);
      await run("ditto", ["-x", "-k", resolve(values.in, `${arch}.zip`), dir]);
      apps.push({ arch, path: appIn(dir) });
    }
    if (mode === "developer-id") {
      keychain = await openKeychain(work, secrets, resolve(values.certificates));
    }
    for (const { arch, path } of apps) {
      const count = await signApp(path, {
        identity: keychain?.identity ?? "-",
        keychain: keychain?.path,
        entitlements,
      });
      console.log(`${arch}: signed (${count} signatures)`);
    }
    if (mode === "developer-id") {
      // Both at once: Apple's answer can take most of an hour.
      console.log("Waiting for Apple's notarization ...");
      await Promise.all(
        apps.map(async ({ arch, path }) => {
          await notarize(path, join(work, `${arch}-notarize.zip`), secrets);
          console.log(`${arch}: notarized and stapled`);
        }),
      );
    }
    mkdirSync(out, { recursive: true });
    for (const { arch, path } of apps) {
      const archive = join(out, `${arch}.zip`);
      await run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", path, archive]);
    }
  } finally {
    await keychain?.close();
    rmSync(work, { recursive: true, force: true });
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `signed_with=${mode}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`::error::${error.message.replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
    process.exitCode = 1;
  }
}
