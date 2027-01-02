// The check of a published release's installers (release-verify-files.mjs), with a made-up
// release page: every file an update file names is there with its size and SHA-512.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FEEDS, readFeed, verifyFiles } from "./release-verify-files.mjs";

const VERSION = "2026.105.518";
const sha512 = (text) => createHash("sha512").update(text).digest("base64");
const feed = (files, version = VERSION) =>
  [
    `version: ${version}`,
    "files:",
    ...Object.entries(files).flatMap(([name, text]) => [
      `  - url: ${name}`,
      `    sha512: ${sha512(text)}`,
      `    size: ${text.length}`,
      ...(name.endsWith(".AppImage") ? ["    blockMapSize: 12"] : []),
    ]),
    `path: ${Object.keys(files)[0]}`,
    `sha512: ${sha512(Object.values(files)[0])}`,
    "releaseDate: '2026-01-05T10:18:00.000Z'",
    "",
  ].join("\n");

const WINDOWS = { "App-Setup.exe": "windows" };
const MAC = { "App-x64.zip": "x64", "App-arm64.zip": "arm", "App-arm64.dmg": "dmg" };
const LINUX = { "App.AppImage": "linux", "app_amd64.deb": "deb" };
const PAGE = {
  ...{ ...WINDOWS, ...MAC, ...LINUX },
  "latest.yml": feed(WINDOWS),
  "latest-mac.yml": feed(MAC),
  "latest-linux.yml": feed(LINUX),
};

async function verify(page, { failures = 0 } = {}) {
  const log = [];
  let left = failures;
  const fetch = async (url) => {
    const [, name] = /^https:\/\/github\.com\/example\/app\/releases\/download\/v1\/(.+)$/.exec(
      url,
    );
    if (left-- > 0) throw new TypeError("fetch failed");
    return name in page ? new Response(page[name]) : new Response("", { status: 404 });
  };
  const env = { GITHUB_REPOSITORY: "example/app", TAG: "v1", NPM_VERSION: VERSION };
  const options = { fetch, sleep: async () => {}, log: (line) => log.push(line) };
  const error = await verifyFiles(env, options).then(
    () => null,
    (e) => e.message,
  );
  return { error, log };
}

describe("the installers of a published release", () => {
  it("passes when every named file is there as named, and looks at each", async () => {
    const { error, log } = await verify(PAGE);
    expect(error).toBeNull();
    expect(log).toHaveLength(6);
    expect((await verify(PAGE, { failures: 2 })).error).toBeNull();
  });

  it("stops on another file, a missing one and a missing update file", async () => {
    for (const name of [...Object.keys(WINDOWS), ...Object.keys(MAC), ...Object.keys(LINUX)]) {
      expect((await verify({ ...PAGE, [name]: "other" })).error).toContain(
        `${name} on the release`,
      );
    }
    for (const name of ["App-arm64.dmg", ...FEEDS]) {
      const { [name]: _, ...rest } = PAGE;
      expect((await verify(rest)).error).toContain(`${name} can't be downloaded (HTTP 404)`);
    }
  });

  it("stops on an update file of another version", async () => {
    const old = { ...PAGE, "latest.yml": feed(WINDOWS, "2026.104.1") };
    expect((await verify(old)).error).toContain("latest.yml is for version 2026.104.1");
  });

  it("does not skip an entry it can't read", () => {
    const text = feed(MAC);
    expect(readFeed(text).files).toHaveLength(3);
    expect(() => readFeed(text.replace("  - url: App-x64.zip", "  - url: ../x.zip"))).toThrow();
    expect(() => readFeed(text.replace(/ {4}size: 3\n/, ""))).toThrow();
    expect(() => readFeed(`version: ${VERSION}\nfiles:\n`)).toThrow();
    expect(() => readFeed("<html></html>")).toThrow();
  });
});
