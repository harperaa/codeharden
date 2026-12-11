import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARDEN_WORKSPACE_PACKAGE } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { startRefusal } from "../src/harden/prod-preview/eligibility";
import { previewToken, readHomeNote } from "../src/harden/prod-preview/home";
import { recommendDevPreview, suggestDevCommand } from "../src/services/dev-preview/eligibility";
import {
  isHardenWorkspace,
  ROOT_PACKAGE_MAX_BYTES,
  rootPackage,
} from "../src/services/harden/checkout";
import { readPlainFile } from "../src/services/harden/plain-file";

/**
 * Files someone else's code can put in place (a session's worktree, a project folder, a preview's
 * home) are read only as small regular files (`services/harden/plain-file.ts`). A named pipe in
 * their place would hold a plain read on the server's own thread forever: each case here uses a
 * real one, and the read returns at once (if it didn't, the test itself would never end).
 */

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "plain-file-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PACKAGE = JSON.stringify({ name: HARDEN_WORKSPACE_PACKAGE, scripts: { dev: "vite" } });

/** A checkout whose `package.json` is `kind`; the CLI's package is there either way. */
function checkout(kind: "file" | "fifo" | "folder" | "link" | "huge"): string {
  const dir = temp();
  mkdirSync(join(dir, "apps", "cli"), { recursive: true });
  writeFileSync(join(dir, "apps", "cli", "package.json"), "{}");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
  const pkg = join(dir, "package.json");
  if (kind === "file") writeFileSync(pkg, PACKAGE);
  if (kind === "fifo") execFileSync("mkfifo", [pkg]);
  if (kind === "folder") mkdirSync(pkg);
  if (kind === "link") {
    const elsewhere = join(temp(), "package.json");
    writeFileSync(elsewhere, PACKAGE);
    symlinkSync(elsewhere, pkg);
  }
  if (kind === "huge") {
    writeFileSync(pkg, `${PACKAGE}${" ".repeat(ROOT_PACKAGE_MAX_BYTES)}`);
  }
  return dir;
}

const session = (worktreePath: string) =>
  ({ id: "s1", role: "agent", worktreePath }) as Parameters<typeof startRefusal>[0]["session"];

const refusal = (worktreePath: string) =>
  startRefusal({
    remote: false,
    platform: "darwin",
    previewInstance: false,
    session: session(worktreePath),
    sandboxed: false,
    othersActive: 0,
  });

describe("a project's package.json", () => {
  it("is read when it is a small regular file", () => {
    const dir = checkout("file");
    expect(rootPackage(dir)?.name).toBe(HARDEN_WORKSPACE_PACKAGE);
    expect(isHardenWorkspace(dir)).toBe(true);
    expect(refusal(dir)).toBeNull();
    expect(suggestDevCommand(dir)?.command).toBe("pnpm dev");
  });

  for (const kind of ["fifo", "folder", "link", "huge"] as const) {
    it(`isn't a checkout when it is a ${kind}, and nothing waits on it`, () => {
      const dir = checkout(kind);
      expect(rootPackage(dir)).toBeNull();
      expect(isHardenWorkspace(dir)).toBe(false);
      expect(refusal(dir)).toMatch(/isn't a checkout of this app's own repository/);
      // Dev preview's offered settings read it through the same function.
      expect(suggestDevCommand(dir)).toBeNull();
      expect(recommendDevPreview(dir)).toBeNull();
    });
  }

  it("a worktree that is a link isn't one of the session's own", () => {
    const real = checkout("file");
    const link = join(temp(), "worktree");
    symlinkSync(real, link);
    expect(refusal(link)).toMatch(/worktree isn't there/);
  });
});

describe("a preview's own small files", () => {
  it("are read only as regular files: a named pipe is none", () => {
    const previewDir = join(temp(), "s1");
    const home = join(previewDir, "home");
    mkdirSync(home, { recursive: true });
    execFileSync("mkfifo", [join(home, "install-token")]);
    execFileSync("mkfifo", [join(previewDir, "prod-preview.json")]);
    expect(previewToken(home)).toBeNull();
    expect(readHomeNote(previewDir)).toBeNull();
    rmSync(join(home, "install-token"));
    writeFileSync(join(home, "install-token"), "token\n");
    expect(previewToken(home)).toBe("token");
  });

  it("isn't offered as a kept home when its home is a link", () => {
    const previewDir = join(temp(), "s1");
    mkdirSync(previewDir, { recursive: true });
    const elsewhere = temp();
    symlinkSync(elsewhere, join(previewDir, "home"));
    writeFileSync(
      join(previewDir, "prod-preview.json"),
      JSON.stringify({ mode: "empty", credentials: false, at: "2026-12-01T10:00:00.000Z" }),
    );
    expect(readHomeNote(previewDir)).toBeNull();
  });
});

describe("readPlainFile", () => {
  it("refuses a file over its cap, and one that is a link to a small file", () => {
    const dir = temp();
    writeFileSync(join(dir, "big"), "x".repeat(101));
    writeFileSync(join(dir, "small"), "x".repeat(100));
    symlinkSync(join(dir, "small"), join(dir, "link"));
    expect(readPlainFile(join(dir, "big"), 100)).toBeNull();
    expect(readPlainFile(join(dir, "small"), 100)).toBe("x".repeat(100));
    expect(readPlainFile(join(dir, "link"), 100)).toBeNull();
    expect(readPlainFile(join(dir, "missing"), 100)).toBeNull();
  });
});
