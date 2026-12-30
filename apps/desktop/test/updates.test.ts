import { describe, expect, it, vi } from "vitest";
import { UpdateController, type Updater } from "../src/main/updates/controller";
import { updateSupport } from "../src/main/updates/policy";

/** A scripted electron-updater. */
function fakeUpdater(latest = "0.2.0") {
  let progress: ((info: { percent: number }) => void) | undefined;
  const calls: string[] = [];
  const updater: Updater & { failDownload?: boolean } = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    on: (_event, listener) => {
      progress = listener;
    },
    async checkForUpdates() {
      calls.push("check");
      return { updateInfo: { version: latest } };
    },
    async downloadUpdate() {
      calls.push("download");
      progress?.({ percent: 50 });
      if (updater.failDownload) throw new Error("net::ERR_INTERNET_DISCONNECTED\nstack");
      return [];
    },
    quitAndInstall(isSilent, isForceRunAfter) {
      calls.push(`quitAndInstall:${isSilent}:${isForceRunAfter}`);
    },
  };
  return { updater, calls };
}

describe("update policy", () => {
  it("only installed builds update, and on macOS only signed ones", () => {
    expect(updateSupport({ packaged: false, platform: "win32", macSigned: false })).toMatch(
      /installed builds/,
    );
    expect(updateSupport({ packaged: true, platform: "win32", macSigned: false })).toBeNull();
    expect(updateSupport({ packaged: true, platform: "linux", macSigned: false })).toBeNull();
    expect(updateSupport({ packaged: true, platform: "darwin", macSigned: false })).toMatch(
      /isn't signed with a Developer ID/,
    );
    expect(updateSupport({ packaged: true, platform: "darwin", macSigned: true })).toBeNull();
  });
});

describe("update controller", () => {
  const make = (latest = "0.2.0", unsupported: string | null = null) => {
    const { updater, calls } = fakeUpdater(latest);
    const beforeInstall = vi.fn(async () => {
      calls.push("beforeInstall");
    });
    const controller = new UpdateController({
      current: "0.1.1",
      unsupported,
      updater: () => updater,
      beforeInstall,
      now: () => Date.parse("2026-11-08T10:00:00.000Z"),
    });
    return { controller, updater, calls, beforeInstall };
  };

  it("takes over electron-updater's automatic download and install-on-quit", async () => {
    const { controller, updater } = make();
    await controller.run("check");
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(controller.state).toMatchObject({
      phase: "available",
      latest: "0.2.0",
      checkedAt: "2026-11-08T10:00:00.000Z",
    });
  });

  it("downloads with progress, then stops the runner before installing", async () => {
    const { controller, calls } = make();
    const percents: Array<number | null> = [];
    controller.onChange((s) => percents.push(s.percent));
    await controller.run("download");
    expect(percents).toContain(50);
    expect(controller.state.phase).toBe("downloaded");
    await controller.run("install");
    expect(calls).toEqual(["check", "download", "beforeInstall", "quitAndInstall:true:true"]);
    expect(controller.state.phase).toBe("installing");
  });

  it("refuses everything in a build that can't update and never loads the updater", async () => {
    const load = vi.fn();
    const controller = new UpdateController({
      current: "0.1.1",
      unsupported: "development run",
      updater: load,
      beforeInstall: async () => {},
    });
    await expect(controller.run("check")).rejects.toThrow("development run");
    await expect(controller.run("install")).rejects.toThrow("development run");
    expect(load).not.toHaveBeenCalled();
  });
});

describe("update checks against a release that's still publishing or a flaky GitHub", () => {
  const make = (failures: string[]) => {
    const { updater, calls } = fakeUpdater("0.2.0");
    const queue = [...failures];
    updater.checkForUpdates = async () => {
      calls.push("check");
      const next = queue.shift();
      if (next) throw new Error(next);
      return { updateInfo: { version: "0.2.0" } };
    };
    const sleeps: number[] = [];
    const controller = new UpdateController({
      current: "0.1.1",
      unsupported: null,
      updater: () => updater,
      beforeInstall: async () => undefined,
      now: () => Date.parse("2026-11-08T10:00:00.000Z"),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    return { controller, calls, sleeps };
  };

  it("treats a release without this platform's update file as up to date, not an error", async () => {
    const { controller } = make([
      "Cannot find latest.yml in the latest release artifacts (https://github.com/o/r/releases/download/v0.3.0/latest.yml): HttpError: 404\nstack",
    ]);
    await controller.run("check");
    expect(controller.state).toMatchObject({ phase: "idle", error: null, latest: "0.1.1" });
  });
});
