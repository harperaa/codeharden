import { describe, expect, it } from "vitest";
import * as contracts from "../src";
import {
  HARDEN_MIN_NODE_VERSION,
  hardenParseNodeVersion,
  meetsHardenNodeFloor,
} from "../src/harden-runtime-floor";

describe("the Node.js floor (post-quantum TLS)", () => {
  it("is 24.5.0, the first 24.x on OpenSSL 3.5", () => {
    expect(HARDEN_MIN_NODE_VERSION).toBe("24.5.0");
  });

  it("reads versions with or without the v and with a suffix", () => {
    expect(hardenParseNodeVersion("v24.22.1")).toEqual([24, 22, 1]);
    expect(hardenParseNodeVersion("24.5.0-pre")).toEqual([24, 5, 0]);
    expect(hardenParseNodeVersion("24")).toBeUndefined();
    expect(hardenParseNodeVersion("")).toBeUndefined();
  });

  it("accepts the floor and anything newer", () => {
    for (const v of ["24.5.0", "v24.5.0", "24.5.1", "24.10.0", "24.22.3", "26.0.0", "v100.0.0"]) {
      expect(meetsHardenNodeFloor(v), v).toBe(true);
    }
  });

  it("refuses older versions and unreadable ones", () => {
    for (const v of ["24.4.9", "v24.0.0", "23.11.0", "22.20.0", "18.20.4", "24", "", "lts"]) {
      expect(meetsHardenNodeFloor(v), v).toBe(false);
    }
  });

  it("is exported from the barrel under the fork's own names", () => {
    // Upstream's `node-runtime.ts` exports `parseNodeVersion` from the same barrel (0.13.4).
    expect(contracts.hardenParseNodeVersion).toBe(hardenParseNodeVersion);
    expect(contracts.meetsHardenNodeFloor).toBe(meetsHardenNodeFloor);
  });
});
