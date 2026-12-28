import { DASHBOARD_ACK_PATHS_MAX, redactSecrets } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ackFilesOf } from "../src/harden/dashboard/ack-files";

/**
 * The files a Dashboard merge's "Protected and sensitive files" acknowledgement vouches for
 * (`ack-files.ts`): each once, with why, redacted when shown, capped with an honest count. A file
 * this leaves out is merged without anyone having been asked about it.
 */

describe("ackFilesOf", () => {
  it("leaves ordinary files out", () => {
    expect(ackFilesOf(["src/app.ts", "README.md", "test/app.test.ts"], [])).toEqual({
      files: [],
      count: 0,
    });
  });

  it("lists a file that is both protected and in an area once, with every reason", () => {
    const { files, count } = ackFilesOf(
      ["scripts/harden/release.sh", ".github/workflows/ci.yml", "src/auth/login.ts"],
      [],
    );
    expect(count).toBe(3);
    expect(files).toEqual([
      { path: "scripts/harden/release.sh", why: ["protected", "CI and release"] },
      { path: ".github/workflows/ci.yml", why: ["protected", "CI and release"] },
      { path: "src/auth/login.ts", why: ["Auth, tokens, secrets"] },
    ]);
  });

  it("protects what the project's own globs name", () => {
    expect(ackFilesOf(["config/app.yml"], []).files).toEqual([]);
    expect(ackFilesOf(["config/app.yml"], ["config/**"]).files).toEqual([
      { path: "config/app.yml", why: ["protected"] },
    ]);
  });

  it("protects license files and the agent instructions", () => {
    const { files } = ackFilesOf(["LICENSE", "AGENTS.md", ".codeden/VISION.md"], []);
    expect(files.map((f) => f.path)).toEqual(["LICENSE", "AGENTS.md", ".codeden/VISION.md"]);
    expect(files[0]?.why).toEqual(["protected"]);
    expect(files[1]?.why).toContain("Agent instructions and config");
    expect(files[2]?.why).toEqual(["protected", "Agent instructions and config"]);
  });

  it("marks a test file in a sensitive area, but never lists one for being a test alone", () => {
    expect(ackFilesOf(["src/auth/login.test.ts"], []).files).toEqual([
      { path: "src/auth/login.test.ts", why: ["Auth, tokens, secrets", "test"] },
    ]);
  });

  it("protects a name with unusual characters, which could pass for another file", () => {
    const rlo = "src/‮sts.nigol";
    const nbsp = "src/app .ts";
    const { files, count } = ackFilesOf([rlo, nbsp, "src/app .ts"], []);
    expect(count).toBe(2);
    expect(files).toEqual([
      { path: rlo, why: ["protected", "unusual characters"] },
      { path: nbsp, why: ["protected", "unusual characters"] },
    ]);
  });

  it("shows a path redacted and marks it hidden, so two files never look the same unsaid", () => {
    const secretish = `.github/workflows/ghp_${"A1b2C3d4E5".repeat(4).slice(0, 36)}.yml`;
    // The precondition: redaction changes this path.
    expect(redactSecrets(secretish)).not.toBe(secretish);
    const [file] = ackFilesOf([secretish], []).files;
    expect(file).toMatchObject({ hidden: true, why: ["protected", "CI and release"] });
    expect(file?.path).not.toContain("ghp_A1b2");
    expect(ackFilesOf([".github/workflows/ci.yml"], []).files[0]).not.toHaveProperty("hidden");
  });

  it("keeps a very long path within the contract's length", () => {
    const long = `.github/${"d/".repeat(300)}x.yml`;
    const [file] = ackFilesOf([long], []).files;
    expect(file?.path.length).toBe(300);
  });

  it("keeps the first ones up to the cap and counts every one", () => {
    const paths = Array.from(
      { length: DASHBOARD_ACK_PATHS_MAX + 25 },
      (_, i) => `.github/workflows/w${i}.yml`,
    );
    const { files, count } = ackFilesOf(["src/plain.ts", ...paths], []);
    expect(count).toBe(DASHBOARD_ACK_PATHS_MAX + 25);
    expect(files).toHaveLength(DASHBOARD_ACK_PATHS_MAX);
    expect(files[0]?.path).toBe(".github/workflows/w0.yml");
    expect(files.at(-1)?.path).toBe(`.github/workflows/w${DASHBOARD_ACK_PATHS_MAX - 1}.yml`);
  });
});
