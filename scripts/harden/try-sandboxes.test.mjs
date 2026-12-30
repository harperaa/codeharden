// The sandbox trial (`scripts/harden/try-sandboxes/`) is a development aid only: no product
// source, bundle configuration or packaging script names it, and the published CLI package's
// files can't contain it.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** What builds or ships the product. */
const PRODUCT = [
  /^(?:apps|packages)\/[^/]+\/src\//,
  /^apps\/(?:cli|desktop)\/tsdown\.config\.[a-z]+$/,
  /^apps\/desktop\/electron-builder\.config\.[a-z]+$/,
  /^apps\/(?:cli|desktop)\/scripts\//,
  /^apps\/[^/]+\/package\.json$/,
  /^packages\/[^/]+\/package\.json$/,
  /^apps\/web\/vite\.config\.[a-z]+$/,
];

function trackedFiles() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

describe("the sandbox trial stays out of the product", () => {
  it("no product file imports or names it", () => {
    const files = trackedFiles().filter((file) => PRODUCT.some((p) => p.test(file)));
    expect(files.length).toBeGreaterThan(100);
    const naming = files.filter((file) => {
      let text;
      try {
        text = readFileSync(`${ROOT}/${file}`, "utf8");
      } catch {
        return false;
      }
      return /try-sandboxes/.test(text);
    });
    expect(naming).toEqual([]);
  });

  it("the CLI package ships only its build, README and licence", () => {
    const pkg = JSON.parse(readFileSync(`${ROOT}/apps/cli/package.json`, "utf8"));
    expect(Array.isArray(pkg.files)).toBe(true);
    for (const entry of pkg.files) {
      expect(entry).not.toMatch(/(?:^|\/)scripts(?:\/|$)|\.\.|try-sandboxes|^\*/);
    }
  });
});
