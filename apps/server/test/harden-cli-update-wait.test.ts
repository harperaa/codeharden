import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HARDEN_OWN_UPDATER,
  HARDEN_RELEASE_UNDATED,
  hardenAgedRelease,
  hardenCliPlan,
} from "../src/harden/cli-update-wait";

/**
 * CodeHarden offers an agent CLI's release once it has been public on npm for 48 hours, installs
 * it without npm's install scripts when the release declares none, and runs only a command that
 * names that release (`docs/harden/UPSTREAM-DEVIATIONS.md`). The last block runs upstream's own
 * update service when the tree has it.
 */

const REGISTRY = "https://registry.example";
const NOW = Date.parse("2026-12-16T12:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();

function registry(version: string, publishedHoursAgo: number | null, scripts?: object) {
  return vi.fn<typeof fetch>(async () =>
    Response.json({
      time: publishedHoursAgo === null ? {} : { [version]: hoursAgo(publishedHoursAgo) },
      versions: { [version]: { scripts } },
    }),
  );
}

describe("an agent CLI's release", () => {
  it("is offered once it has been public on npm for 48 hours", async () => {
    const fresh = registry("1.2.3", 47);
    const tooNew = await hardenAgedRelease(REGISTRY, "@acme/cli", "1.2.3", fresh, () => NOW);
    expect(tooNew).toEqual({
      latest: null,
      error: expect.stringMatching(/48 hours.*1 hour to go/),
    });
    expect(fresh).toHaveBeenCalledWith(
      "https://registry.example/@acme%2fcli",
      expect.objectContaining({ redirect: "error" }),
    );
    const aged = registry("1.2.3", 48);
    expect(await hardenAgedRelease(REGISTRY, "@acme/cli", "1.2.3", aged, () => NOW)).toEqual({
      latest: "1.2.3",
      error: null,
    });
  });

  it("is not offered when npm can't say when it was published", async () => {
    for (const fetcher of [
      registry("1.2.3", null),
      vi.fn<typeof fetch>(async () => new Response("nope", { status: 500 })),
      vi.fn<typeof fetch>(async () => {
        throw new Error("offline");
      }),
    ])
      expect(await hardenAgedRelease(REGISTRY, "acme", "1.2.3", fetcher, () => NOW)).toEqual({
        latest: null,
        error: HARDEN_RELEASE_UNDATED,
      });
  });
});

describe("the command CodeHarden runs", () => {
  const npm = (spec: string) => ({
    file: "npm",
    args: ["install", "--global", "--prefix", "/opt/node", spec],
    display: `npm install --global --prefix /opt/node ${spec}`,
  });

  it("skips install scripts when the release declares none, and keeps them when it needs them", async () => {
    await hardenAgedRelease(REGISTRY, "@acme/plain", "2.0.0", registry("2.0.0", 72), () => NOW);
    const plain = hardenCliPlan(npm("@acme/plain@2.0.0"), null, "2.0.0").command;
    expect(plain?.args).toEqual([
      "install",
      "--global",
      "--prefix",
      "/opt/node",
      "--ignore-scripts",
      "@acme/plain@2.0.0",
    ]);
    expect(plain?.display).toContain("--ignore-scripts");

    const needs = registry("3.0.0", 72, { postinstall: "node install.cjs" });
    await hardenAgedRelease(REGISTRY, "@acme/native", "3.0.0", needs, () => NOW);
    expect(hardenCliPlan(npm("@acme/native@3.0.0"), null, "3.0.0").command).toEqual(
      npm("@acme/native@3.0.0"),
    );
    // A release it never read is left as it is.
    expect(hardenCliPlan(npm("@acme/other@1.0.0"), null, "1.0.0").command).toEqual(
      npm("@acme/other@1.0.0"),
    );
  });

  it("runs a tool's own upgrade only when it names the release", () => {
    const upgrade = {
      file: "/bin/tool",
      args: ["upgrade", "2.0.0"],
      display: "tool upgrade 2.0.0",
    };
    expect(hardenCliPlan(upgrade, null, "2.0.0")).toEqual({ command: upgrade, error: null });
    const update = { file: "/bin/tool", args: ["update"], display: "tool update" };
    expect(hardenCliPlan(update, null, "2.0.0")).toEqual({
      command: null,
      error: HARDEN_OWN_UPDATER,
    });
    expect(hardenCliPlan(update, null, null)).toEqual({ command: null, error: HARDEN_OWN_UPDATER });
    expect(hardenCliPlan(null, "upstream's", "2.0.0")).toEqual({
      command: null,
      error: "upstream's",
    });
  });
});

const serviceUrl = new URL("../src/services/updates/cli-updates.ts", import.meta.url);

describe.runIf(existsSync(fileURLToPath(serviceUrl)) && process.platform !== "win32")(
  "upstream's update service, guarded",
  () => {
    let dir = "";
    afterEach(() => {
      if (dir) rmSync(dir, { recursive: true, force: true });
      vi.useRealTimers();
    });

    /** A global npm install of Codex at `<dir>/bin/codex`, as npm lays it out. */
    function npmCodex() {
      dir = mkdtempSync(join(tmpdir(), "harden-cli-"));
      const pkg = join(dir, "lib", "node_modules", "@openai", "codex", "bin");
      mkdirSync(pkg, { recursive: true });
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(pkg, "codex.js"), "#!/usr/bin/env node\n");
      chmodSync(join(pkg, "codex.js"), 0o755);
      symlinkSync(join(pkg, "codex.js"), join(dir, "bin", "codex"));
      return join(dir, "bin", "codex");
    }

    async function service(publishedHoursAgo: number, scripts?: object) {
      vi.useFakeTimers({ toFake: ["Date"], now: NOW });
      const { CliUpdateService } = await import(/* @vite-ignore */ serviceUrl.href);
      const executablePath = npmCodex();
      const check = {
        id: "codex",
        label: "Codex",
        installed: true,
        version: "1.0.0",
        executablePath,
      };
      const exec = vi.fn(async () => ({
        stdout: "",
        stderr: "",
        code: 0,
        timedOut: false,
        notFound: false,
        path: executablePath,
      }));
      const fetcher = vi.fn<typeof fetch>(async (url) =>
        Response.json(
          String(url).includes("/-/package/")
            ? { latest: "1.1.0" }
            : {
                time: { "1.1.0": hoursAgo(publishedHoursAgo) },
                versions: { "1.1.0": { scripts } },
              },
        ),
      );
      const updates = new CliUpdateService({
        setup: { status: async () => ({ checks: [check] }), checkTool: async () => check },
        enabled: () => true,
        exec,
        home: dir,
        fetch: fetcher,
      });
      return { updates, exec, executablePath };
    }

    it("doesn't offer a release younger than 48 hours", async () => {
      const { updates, exec } = await service(2);
      const [tool] = (await updates.status()).tools;
      expect(tool).toMatchObject({ latest: null, updateAvailable: false, command: null });
      expect(tool.error).toMatch(/48 hours/);
      await expect(
        updates.install({
          id: "codex",
          executablePath: tool.executablePath,
          current: "1.0.0",
          latest: "1.1.0",
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(exec).not.toHaveBeenCalled();
    });

    it("installs an aged release with npm, without install scripts", async () => {
      const { updates } = await service(72);
      const [tool] = (await updates.status()).tools;
      expect(tool).toMatchObject({ latest: "1.1.0", updateAvailable: true, error: null });
      expect(tool.command).toMatch(
        /npm install --global --prefix .* --ignore-scripts @openai\/codex@1\.1\.0/,
      );
    });
  },
);
