import { describe, expect, it } from "vitest";
import {
  HARDEN_TRANSLATED_STARTUP_TIMEOUT_MS,
  hardenServerStartupTimeoutMs,
} from "../src/main/harden-startup";

describe("the server's startup deadline", () => {
  it("is the long one for the x64 build under Rosetta on Apple silicon", () => {
    for (const cpuModel of ["Apple M1 (Virtual)", "VirtualApple @ 2.50GHz"]) {
      const host = { platform: "darwin" as const, arch: "x64", cpuModel };
      expect(hardenServerStartupTimeoutMs(host)).toBe(HARDEN_TRANSLATED_STARTUP_TIMEOUT_MS);
    }
    // The release check gives the whole translated launch 300 s; the server gets as long.
    expect(HARDEN_TRANSLATED_STARTUP_TIMEOUT_MS).toBeGreaterThanOrEqual(300_000);
  });

  it("keeps the server process's own default everywhere else", () => {
    const hosts = [
      { platform: "darwin" as const, arch: "arm64", cpuModel: "Apple M2" },
      { platform: "darwin" as const, arch: "x64", cpuModel: "Intel(R) Core(TM) i7-9750H CPU" },
      { platform: "linux" as const, arch: "x64", cpuModel: "AMD EPYC 7763" },
      { platform: "win32" as const, arch: "x64", cpuModel: "" },
    ];
    for (const host of hosts) expect(hardenServerStartupTimeoutMs(host)).toBeUndefined();
  });
});
