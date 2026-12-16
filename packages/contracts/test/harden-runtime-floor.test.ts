import { describe, expect, it } from "vitest";
import {
  HARDEN_MIN_NODE_VERSION,
  meetsHardenNodeFloor,
  parseNodeVersion,
} from "../src/harden-runtime-floor";

describe("the Node.js floor (post-quantum TLS)", () => {
  it("is 24.5.0, the first 24.x on OpenSSL 3.5", () => {
    expect(HARDEN_MIN_NODE_VERSION).toBe("24.5.0");
  });

  it("reads versions with or without the v and with a suffix", () => {
    expect(parseNodeVersion("v24.22.1")).toEqual([24, 22, 1]);
    expect(parseNodeVersion("24.5.0-pre")).toEqual([24, 5, 0]);
    expect(parseNodeVersion("24")).toBeUndefined();
    expect(parseNodeVersion("")).toBeUndefined();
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
});
