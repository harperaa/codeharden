import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The Docker backend's runner image installs the agent CLIs from npm (upstream 0.13 on). In
 * CodeHarden every package it installs names an exact release, one that had been public on npm
 * for 48 hours when it was pinned, so a build never takes whatever was published last
 * (`docs/harden/UPSTREAM-DEVIATIONS.md`). The Dockerfile is part of the image's build hash
 * (`execution/docker/image.ts`), so changing a pin builds the image again.
 *
 * To move a pin: pick the package's newest x.y.z release whose npm publish time (`npm view
 * <package> time --json`) is at least 48 hours old, write it in the Dockerfile, and say which
 * release and its publish time in the pull request.
 */

const DOCKERFILE = new URL("../../cli/docker/Dockerfile", import.meta.url);

/** The packages of every global npm install in a Dockerfile's RUN lines, with the line. */
function globalInstalls(dockerfile: string): { line: string; packages: string[] }[] {
  const joined = dockerfile.replace(/\\\r?\n/g, " ");
  const installs: { line: string; packages: string[] }[] = [];
  for (const line of joined.split(/\r?\n/)) {
    if (!/^\s*RUN\s/.test(line)) continue;
    for (const command of line.replace(/^\s*RUN\s+/, "").split(/&&|;|\|\|/)) {
      const words = command.trim().split(/\s+/);
      const npm = words.indexOf("npm");
      if (npm < 0 || !["install", "i", "add"].includes(words[npm + 1] ?? "")) continue;
      const args = words.slice(npm + 2);
      if (!args.includes("--global") && !args.includes("-g")) continue;
      installs.push({ line: command.trim(), packages: args.filter((a) => !a.startsWith("-")) });
    }
  }
  return installs;
}

/** An exact release: `name@x.y.z` or `@scope/name@x.y.z`. */
const PINNED = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*@\d+\.\d+\.\d+$/;

describe("the runner image's agent CLIs", () => {
  it("are each pinned to an exact release", () => {
    const loose = globalInstalls(readFileSync(DOCKERFILE, "utf8")).flatMap(({ line, packages }) =>
      packages.filter((pkg) => !PINNED.test(pkg)).map((pkg) => `${pkg} in: ${line}`),
    );
    expect(
      loose,
      "\nEvery package the runner image installs names an exact release (see this file's top comment).\n",
    ).toEqual([]);
  });

  it("finds unpinned and pinned installs", () => {
    const upstream =
      "RUN npm install --global --no-audit --no-fund @openai/codex @anthropic-ai/claude-code opencode-ai && npm cache clean --force";
    expect(globalInstalls(upstream)).toEqual([
      {
        line: "npm install --global --no-audit --no-fund @openai/codex @anthropic-ai/claude-code opencode-ai",
        packages: ["@openai/codex", "@anthropic-ai/claude-code", "opencode-ai"],
      },
    ]);
    const split = "RUN apt-get update \\\n  && npm i -g left-pad@1.3.0 tool@latest";
    expect(globalInstalls(split)[0]?.packages).toEqual(["left-pad@1.3.0", "tool@latest"]);
    for (const pkg of ["left-pad@1.3.0", "@openai/codex@0.177.4"]) expect(pkg).toMatch(PINNED);
    for (const pkg of ["tool@latest", "@openai/codex", "x@^1.2.3", "x@1.2"])
      expect(pkg).not.toMatch(PINNED);
    // A local install (the runner's own dependencies) is not a global one.
    expect(globalInstalls("RUN npm install --omit=dev --no-audit --no-fund")).toEqual([]);
  });
});
