import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { FakeProvider, ProviderRegistry, type ProviderSession } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FALLBACK_PREFIX,
  MAX_TEMP_BYTES,
  prepareSessionTemp,
  removeSessionTemp,
  withSessionTemp,
} from "../src/harden/session-temp";
import { SessionHost } from "../src/session-host";

/** CodeHarden: each session's own temp folder (#235, `src/harden/session-temp.ts`). */

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "session-temp-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A worktree folder, and a place for sessions' own folders, both under the test's folder. */
function worktree(): { cwd: string; fallbackRoot: string } {
  const cwd = path.join(root, "wt");
  const fallbackRoot = path.join(root, "own");
  mkdirSync(cwd);
  mkdirSync(fallbackRoot);
  return { cwd, fallbackRoot };
}

describe("which folder a session gets", () => {
  it("uses the worktree's .tmp when its path is short enough, marked for git and Node", () => {
    const { cwd, fallbackRoot } = worktree();
    const temp = prepareSessionTemp(cwd, { maxBytes: 4096, fallbackRoot, platform: "linux" });
    expect(temp).toEqual({ dir: path.join(cwd, ".tmp"), own: false });
    expect(readFileSync(path.join(cwd, ".tmp", ".gitignore"), "utf8")).toMatch(/^\*$/m);
    expect(JSON.parse(readFileSync(path.join(cwd, ".tmp", "package.json"), "utf8"))).toEqual({});
  });

  it("uses the .tmp it made again, with what it holds", () => {
    const { cwd, fallbackRoot } = worktree();
    const opts = { maxBytes: 4096, fallbackRoot, platform: "linux" } as const;
    const first = prepareSessionTemp(cwd, opts);
    writeFileSync(path.join(cwd, ".tmp", "notes.txt"), "kept\n");
    expect(prepareSessionTemp(cwd, opts)).toEqual(first);
    expect(readFileSync(path.join(cwd, ".tmp", "notes.txt"), "utf8")).toBe("kept\n");
  });

  it("leaves a .tmp it didn't make alone and gives the session a folder of its own", () => {
    const { cwd, fallbackRoot } = worktree();
    const opts = { maxBytes: 4096, fallbackRoot, platform: "linux" } as const;
    mkdirSync(path.join(cwd, ".tmp"));
    expect(prepareSessionTemp(cwd, opts)?.own).toBe(true);
    expect(readdirSync(path.join(cwd, ".tmp"))).toEqual([]);
    writeFileSync(path.join(cwd, ".tmp", ".gitignore"), "*\n");
    expect(prepareSessionTemp(cwd, opts)?.own).toBe(true);
    expect(readdirSync(path.join(cwd, ".tmp"))).toEqual([".gitignore"]);
    expect(readFileSync(path.join(cwd, ".tmp", ".gitignore"), "utf8")).toBe("*\n");
  });

  it("makes a folder of the session's own when the worktree's .tmp is too long", () => {
    const { cwd, fallbackRoot } = worktree();
    const temp = prepareSessionTemp(cwd, { maxBytes: 10, fallbackRoot, platform: "darwin" });
    expect(temp?.own).toBe(true);
    expect(path.dirname(temp?.dir ?? "")).toBe(fallbackRoot);
    expect(path.basename(temp?.dir ?? "")).toMatch(new RegExp(`^${FALLBACK_PREFIX}\\w{6}$`));
    if (process.platform !== "win32") expect(statSync(temp?.dir ?? "").mode & 0o777).toBe(0o700);
    expect(existsSync(path.join(cwd, ".tmp"))).toBe(false);
  });

  it("never follows a .tmp that is a link, or uses one that is a file", () => {
    const { cwd, fallbackRoot } = worktree();
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, path.join(cwd, ".tmp"));
    const linked = prepareSessionTemp(cwd, { maxBytes: 4096, fallbackRoot, platform: "linux" });
    expect(linked?.own).toBe(true);
    expect(existsSync(path.join(elsewhere, ".gitignore"))).toBe(false);

    const other = path.join(root, "wt2");
    mkdirSync(other);
    writeFileSync(path.join(other, ".tmp"), "a file\n");
    expect(
      prepareSessionTemp(other, { maxBytes: 4096, fallbackRoot, platform: "linux" })?.own,
    ).toBe(true);
  });

  it("measures the default against macOS's own per-user temp folder", () => {
    // `/var/folders/<2>/<30>/T`, the shape macOS gives every user.
    expect(Buffer.byteLength(`/var/folders/xx/${"x".repeat(30)}/T`)).toBe(MAX_TEMP_BYTES);
    // A CodeHarden worktree's `.tmp` is longer on most computers (53 bytes here), so its
    // session gets a folder of its own.
    const long = "/Users/someone/.codeharden/wt/myproject/1a2b3c4d";
    const { fallbackRoot } = worktree();
    expect(prepareSessionTemp(long, { fallbackRoot, platform: "darwin" })?.own).toBe(true);
    expect(prepareSessionTemp(long, { fallbackRoot, platform: "linux" })?.own).toBe(true);
  });

  it("removes only a folder of the session's own", () => {
    const { cwd, fallbackRoot } = worktree();
    const own = prepareSessionTemp(cwd, { maxBytes: 10, fallbackRoot, platform: "linux" });
    writeFileSync(path.join(own?.dir ?? "", "scratch.log"), "x");
    removeSessionTemp(own);
    expect(existsSync(own?.dir ?? "")).toBe(false);
    const inside = prepareSessionTemp(cwd, { maxBytes: 4096, fallbackRoot, platform: "linux" });
    removeSessionTemp(inside);
    expect(existsSync(path.join(cwd, ".tmp"))).toBe(true);
  });
});

describe("the options a session opens with", () => {
  const options: SessionOptions = {
    sessionId: "s1",
    role: "agent",
    cwd: "/w/s1",
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
  };

  it("names the folder and points TMPDIR, TMP and TEMP at it, over the project's own", () => {
    const out = withSessionTemp(
      { ...options, env: { TMPDIR: "/elsewhere", KEEP: "1" } },
      { dir: "/w/s1/.tmp", own: false },
    );
    expect(out.hardenTempDir).toBe("/w/s1/.tmp");
    expect(out.env).toEqual({
      KEEP: "1",
      TMPDIR: "/w/s1/.tmp",
      TMP: "/w/s1/.tmp",
      TEMP: "/w/s1/.tmp",
    });
  });

  it("drops a temp folder the options came with when none could be made", () => {
    expect(withSessionTemp({ ...options, hardenTempDir: "/etc" }, undefined).hardenTempDir).toBe(
      undefined,
    );
  });
});

/** The Fake provider, remembering the options each session was opened with. */
class RecordingProvider extends FakeProvider {
  opened: SessionOptions[] = [];

  override async openSession(opts: SessionOptions): Promise<ProviderSession> {
    this.opened.push(opts);
    return super.openSession(opts);
  }
}

describe("the session host", () => {
  it("opens each session with its temp folder and removes its own folder when it ends", async () => {
    const { cwd, fallbackRoot } = worktree();
    const provider = new RecordingProvider();
    const host = new SessionHost(new ProviderRegistry([provider]), () => {}, {
      hardenTempRoot: fallbackRoot,
    });
    await host.start({
      name: "session.start",
      sessionId: "s1",
      providerId: "fake",
      // A value the server sends is replaced.
      options: {
        sessionId: "s1",
        role: "agent",
        cwd,
        autonomy: "auto",
        mcpServers: [],
        additionalDirectories: [],
        planMode: false,
        hardenTempDir: "/etc",
      },
      checkpoints: false,
    });
    const opened = provider.opened[0];
    const dir = opened?.hardenTempDir ?? "";
    expect(dir).not.toBe("/etc");
    expect(opened?.env?.TMPDIR).toBe(dir);
    expect(existsSync(dir)).toBe(true);
    await host.closeAll();
    // The worktree's `.tmp` stays with the worktree; a folder of the session's own goes.
    const own = path.dirname(dir) === fallbackRoot;
    await expect.poll(() => existsSync(dir)).toBe(!own);
  });
});
