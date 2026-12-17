import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trialHomeRefusal } from "./home-guard.mjs";

// The trial refuses a home that is a real install's (this product's or upstream's), inside one,
// reached through a link or another case, and a CODEDEN_HOME that points at one. The "user home"
// here is a folder of the test's own: the real one is never looked at.

const DIRS = [".codeharden", ".codeden"];
let user;
let checkout;
beforeEach(() => {
  user = mkdtempSync(join(tmpdir(), "trial-home-guard-"));
  mkdirSync(join(user, ".codeharden"));
  mkdirSync(join(user, ".codeden"));
  checkout = join(user, "work", "codeharden");
  mkdirSync(checkout, { recursive: true });
});
afterEach(() => rmSync(user, { recursive: true, force: true }));

const refusal = (home, extra = {}) =>
  trialHomeRefusal({ home, userHome: user, protectedDirs: DIRS, ...extra });

describe("the trial's home", () => {
  it("may be a folder of the checkout's own", () => {
    expect(refusal(join(checkout, ".codeden-dev", "try-sandboxes", "home"))).toBeNull();
    // A name that only starts like a real home is another folder.
    expect(refusal(join(user, ".codeharden-trial"))).toBeNull();
  });

  it("is refused when it is a real home or inside one", () => {
    expect(refusal(join(user, ".codeharden"))).toMatch(/real home/);
    expect(refusal(join(user, ".codeden"))).toMatch(/real home/);
    expect(refusal(join(user, ".codeharden", "nested", "home"))).toMatch(/real home/);
    expect(refusal(join(user, ".codeden", "wt"))).toMatch(/real home/);
  });

  it("is refused through a link, and in another case where case doesn't count", () => {
    const link = join(checkout, "linked");
    symlinkSync(join(user, ".codeharden"), link, "junction");
    expect(refusal(join(link, "home"))).toMatch(/real home/);
    expect(refusal(join(user, ".CodeHarden"), { platform: "darwin" })).toMatch(/real home/);
    expect(refusal(join(user, ".CODEDEN", "x"), { platform: "win32" })).toMatch(/real home/);
  });

  it("is refused when CODEDEN_HOME names a real home", () => {
    const home = join(checkout, ".codeden-dev", "try-sandboxes", "home");
    expect(refusal(home, { envHome: join(user, ".codeharden") })).toMatch(/CODEDEN_HOME/);
    expect(refusal(home, { envHome: join(user, ".codeden", "sub") })).toMatch(/CODEDEN_HOME/);
    expect(refusal(home, { envHome: join(checkout, "other") })).toBeNull();
  });
});
