// Checks the installers of a published release as a person or the app's updater gets them: every
// file the three update files (latest.yml, latest-mac.yml, latest-linux.yml) name is on the
// release's public page, with the size and SHA-512 the update file gives for it. The last job of
// the Release CodeHarden workflow (.github/workflows/harden-release.yml) runs it, without a
// sign-in.
//
//   node release-verify-files.mjs
//
// Read from the environment: GITHUB_REPOSITORY, TAG (`v2026.0105.0518`) and NPM_VERSION
// (`2026.105.518`, the version the update files carry). Plain Node, no dependencies.
import { createHash } from "node:crypto";
import { setTimeout as sleepFor } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const FEEDS = ["latest.yml", "latest-mac.yml", "latest-linux.yml"];
/** A new file can take a moment to be served everywhere. */
const RETRY_SECONDS = [10, 30, 60];

/** An update file's version and files, `{ version, files: [{ name, sha512, size }] }`. */
export function readFeed(text) {
  const version = /^version: (\S+)$/m.exec(text)?.[1];
  const files = [
    ...text.matchAll(/^ {2}- url: ([\w.-]+)\n {4}sha512: ([\w+/=]+)\n {4}size: (\d+)$/gm),
  ].map(([, name, sha512, size]) => ({ name, sha512, size: Number(size) }));
  if (!version || files.length === 0 || files.length !== text.match(/^\s*- /gm)?.length) {
    throw new Error(`an update file does not have the expected form:\n${text}`);
  }
  return { version, files };
}

/** Reads `url` to its end with `use`, a few times when it can't be had; then it is an error. */
async function download(url, use, { fetch, sleep }) {
  for (const wait of [...RETRY_SECONDS, null]) {
    let problem;
    try {
      const response = await fetch(url);
      if (response.ok) return await use(response);
      problem = `HTTP ${response.status}`;
    } catch (error) {
      problem = error.message;
    }
    if (wait === null) throw new Error(`${url} can't be downloaded (${problem})`);
    await sleep(wait);
  }
}

async function digest(response) {
  const hash = createHash("sha512");
  let size = 0;
  for await (const chunk of response.body) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { sha512: hash.digest("base64"), size };
}

export async function verifyFiles(env, { fetch = globalThis.fetch, sleep, log }) {
  const base = `https://github.com/${env.GITHUB_REPOSITORY}/releases/download/${env.TAG}`;
  for (const feed of FEEDS) {
    const text = await download(`${base}/${feed}`, (r) => r.text(), { fetch, sleep });
    const { version, files } = readFeed(text);
    if (version !== env.NPM_VERSION) {
      throw new Error(`${feed} is for version ${version}, not ${env.NPM_VERSION}`);
    }
    for (const { name, sha512, size } of files) {
      const found = await download(`${base}/${name}`, digest, { fetch, sleep });
      if (found.sha512 !== sha512 || found.size !== size) {
        throw new Error(
          `${name} on the release is not the file ${feed} names: ${found.size} bytes with SHA-512 ${found.sha512}, expected ${size} bytes with ${sha512}`,
        );
      }
      log(`${name}: as ${feed} says (${size} bytes)`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyFiles(process.env, {
      sleep: (seconds) => sleepFor(seconds * 1000),
      log: console.log,
    });
  } catch (error) {
    console.error(`::error::${error.message.replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
    process.exitCode = 1;
  }
}
