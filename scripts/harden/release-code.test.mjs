// The release code (scripts/harden/release-code.mjs): RFC 4226/6238 with SHA-1, the base32 key,
// the window, and the verdict on a run's approvals. Every time is passed in; no real clock.
import { describe, expect, it } from "vitest";
import {
  AHEAD_STEPS,
  BEHIND_STEPS,
  base32Decode,
  checkReleaseCode,
  codeMatches,
  hotp,
  main,
  totp,
} from "./release-code.mjs";

// RFC 6238, Appendix B: the SHA-1 key is the ASCII "12345678901234567890".
const RFC_KEY = Buffer.from("12345678901234567890", "ascii");
const RFC_KEY_BASE32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

// A key as the owner makes it (20 random bytes, base32), fixed here.
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const KEY = base32Decode(SECRET);
const NOW = 1_764_620_000; // seconds; any fixed instant
const codeAt = (seconds) => totp(KEY, seconds);

const approval = ({
  login = "harperaa",
  comment = codeAt(NOW),
  state = "approved",
  env = "release",
} = {}) => ({
  state,
  comment,
  user: { login },
  environments: [{ name: env }, { name: env }],
});

const check = (overrides = {}) =>
  checkReleaseCode({
    approvals: [approval()],
    owner: "harperaa",
    secret: SECRET,
    approval: "",
    seconds: NOW,
    ...overrides,
  });

describe("TOTP (RFC 6238, SHA-1)", () => {
  it("gives the RFC's test values", () => {
    for (const [seconds, expected] of [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1111111111, "14050471"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
      [20000000000, "65353130"],
    ]) {
      expect(totp(RFC_KEY, seconds, 8)).toBe(expected);
    }
  });

  it("gives the RFC 4226 HOTP values for six digits", () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676"];
    for (const [counter, value] of expected.entries()) {
      expect(hotp(RFC_KEY, counter)).toBe(value);
    }
  });

  it("changes every 30 seconds", () => {
    expect(codeAt(60)).toBe(codeAt(89));
    expect(codeAt(89)).not.toBe(codeAt(90));
  });
});

describe("the base32 key", () => {
  it("decodes the RFC key, with and without padding, in any case, with spaces", () => {
    expect(base32Decode(RFC_KEY_BASE32)).toEqual(RFC_KEY);
    expect(base32Decode(RFC_KEY_BASE32.toLowerCase())).toEqual(RFC_KEY);
    expect(base32Decode("GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ")).toEqual(RFC_KEY);
    // RFC 4648's own examples.
    expect(base32Decode("MZXW6YTBOI======").toString()).toBe("foobar");
    expect(base32Decode("MZXW6YTBOI").toString()).toBe("foobar");
    expect(base32Decode("mzxw6===").toString()).toBe("foo");
    expect(base32Decode("MY").toString()).toBe("f");
  });

  it("refuses an empty key and characters outside base32", () => {
    for (const bad of ["", "   ", "====", "GEZD1", "GEZD8", "GEZD-GNBV", "GEZ=DG"]) {
      expect(() => base32Decode(bad)).toThrow();
    }
  });
});

describe("the window", () => {
  it(`accepts the current step, ${BEHIND_STEPS} behind and ${AHEAD_STEPS} ahead`, () => {
    for (let s = -BEHIND_STEPS; s <= AHEAD_STEPS; s++) {
      expect(codeMatches(KEY, codeAt(NOW + s * 30), NOW)).toBe(true);
    }
  });

  it("refuses a step further out on either side", () => {
    expect(codeMatches(KEY, codeAt(NOW - (BEHIND_STEPS + 1) * 30), NOW)).toBe(false);
    expect(codeMatches(KEY, codeAt(NOW + (AHEAD_STEPS + 1) * 30), NOW)).toBe(false);
  });

  it("refuses anything that is not exactly six digits", () => {
    const code = codeAt(NOW);
    expect(codeMatches(KEY, ` ${code}\n`, NOW)).toBe(true);
    for (const bad of [
      "",
      code.slice(1),
      `${code}0`,
      `${code.slice(0, 3)} ${code.slice(3)}`,
      `code ${code}`,
      "12345a",
      "١٢٣٤٥٦", // digits, but not ASCII ones
    ]) {
      expect(codeMatches(KEY, bad, NOW)).toBe(false);
    }
  });
});

describe("the verdict on a run's approvals", () => {
  it("passes the owner's approval with the current code, naming only the approver", () => {
    const result = check();
    expect(result).toMatchObject({ ok: true, approver: "harperaa" });
    expect(result.message).not.toContain(codeAt(NOW));
  });

  it("compares the owner's login without regard to case", () => {
    expect(check({ owner: "HarperAA" }).ok).toBe(true);
  });

  it("passes a code typed up to two minutes before the job runs", () => {
    expect(check({ approvals: [approval({ comment: codeAt(NOW - 120) })] }).ok).toBe(true);
  });

  it("fails a wrong code, an old code, and a comment that is not a code", () => {
    const wrong = String((Number(codeAt(NOW)) + 1) % 1_000_000).padStart(6, "0");
    for (const comment of [wrong, codeAt(NOW - 600), "", "Ship it!", "123 456", "1234567"]) {
      const result = check({ approvals: [approval({ comment })] });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("The approval comment is not a valid code");
      if (comment) expect(result.message).not.toContain(comment);
    }
  });

  it("fails an approval by someone other than the owner, even with the right code", () => {
    const result = check({ approvals: [approval({ login: "someone-else" })] });
    expect(result.ok).toBe(false);
    expect(result.message).toContain(
      "approved by someone-else, not by the repository's owner harperaa",
    );
  });

  it("fails when there is no approval of the release environment", () => {
    for (const approvals of [
      [],
      [approval({ env: "sync-waiver" })],
      [approval({ state: "rejected" })],
      [approval({ state: "pending" })],
      [{ state: "approved", comment: codeAt(NOW), user: { login: "harperaa" } }],
    ]) {
      const result = check({ approvals });
      expect(result.ok).toBe(false);
      expect(result.message).toContain('no approval of the environment "release"');
    }
  });

  it("passes when one of several approvals (a re-run) is the owner's with a current code", () => {
    const earlier = approval({ comment: codeAt(NOW - 3600) });
    expect(check({ approvals: [earlier, approval()] }).ok).toBe(true);
    // A re-run approved without a code does not ride on the earlier approval's code.
    expect(check({ approvals: [earlier, approval({ comment: "" })] }).ok).toBe(false);
  });

  it("fails closed without the secret, or with a key that is not one", () => {
    for (const secret of [undefined, "", "   "]) {
      const result = check({ secret });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("has no secret RELEASE_TOTP_SECRET");
    }
    for (const secret of ["not base32!", "JBSWY3DP"]) {
      const result = check({ secret });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("is not a usable key");
      expect(result.message).not.toContain(secret);
    }
  });

  it("fails when the approvals could not be read or the owner is unknown", () => {
    expect(check({ approvals: undefined }).ok).toBe(false);
    expect(check({ approvals: { message: "Not Found" } }).ok).toBe(false);
    expect(check({ owner: "" }).ok).toBe(false);
  });

  it("with RELEASE_APPROVAL=none passes a run nobody approved, and checks any approval there is", () => {
    const none = check({ approval: "none", approvals: [], secret: "" });
    expect(none.ok).toBe(true);
    expect(none.message).toContain("RELEASE_APPROVAL is none");
    expect(check({ approval: "none" }).ok).toBe(true);
    expect(check({ approval: "none", approvals: [approval({ comment: "ok" })] }).ok).toBe(false);
    expect(check({ approval: "none", secret: "" }).ok).toBe(false);
    // Only the two documented values.
    for (const value of ["off", "None", "false"]) expect(check({ approval: value }).ok).toBe(false);
  });
});

describe("main, as the workflow step runs it", () => {
  const run = (env) => {
    const lines = [];
    const code = main(
      {
        OWNER: "harperaa",
        RELEASE_TOTP_SECRET: SECRET,
        APPROVALS: JSON.stringify([approval()]),
        ...env,
      },
      NOW * 1000,
      (line) => lines.push(line),
    );
    return { code, log: lines.join("\n") };
  };

  it("exits 0 on a valid code and 1 with an error annotation otherwise", () => {
    expect(run({})).toEqual({ code: 0, log: "The release code in harperaa's approval is valid." });
    const bad = run({ APPROVALS: JSON.stringify([approval({ comment: "000000x" })]) });
    expect(bad.code).toBe(1);
    expect(bad.log).toMatch(/^::error::The approval comment is not a valid code/);
    expect(run({ APPROVALS: "not json" }).code).toBe(1);
    expect(run({ APPROVALS: undefined }).code).toBe(1);
  });

  it("never prints the key, the expected code or the comment", () => {
    for (const comment of [codeAt(NOW), "999999", "my secret note"]) {
      const { log } = run({ APPROVALS: JSON.stringify([approval({ comment })]) });
      expect(log).not.toContain(SECRET);
      expect(log).not.toContain(codeAt(NOW));
      expect(log).not.toContain(comment);
    }
  });
});
