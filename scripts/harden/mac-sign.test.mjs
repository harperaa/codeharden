// What mac-sign.mjs decides before it signs: which secrets make a signed app, what is code, in
// which order it is signed. Signing itself needs a Mac and Apple; a dry run of the Release
// CodeHarden workflow does it ad hoc.
import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  certificateBytes,
  codesignArgs,
  identityHash,
  isMachO,
  SECRETS,
  signingOrder,
  takeSecrets,
} from "./mac-sign.mjs";

const full = () => Object.fromEntries(SECRETS.map((name) => [name, `value-of-${name}`]));
const MACHO = Buffer.from("cffaedfe0c000001", "hex");

describe("the signing secrets", () => {
  it("are taken out of the environment, so that no program started later inherits them", () => {
    const env = { PATH: "/bin", ...full() };
    const { mode, secrets } = takeSecrets(env);
    expect(mode).toBe("developer-id");
    expect(secrets).toEqual(full());
    expect(env).toEqual({ PATH: "/bin" });
  });

  it("are all there or none: a part of them stops the run and is named, never shown", () => {
    for (const missing of SECRETS) {
      const env = { ...full(), [missing]: "" };
      let message = "";
      try {
        takeSecrets(env, { allowAdhoc: true });
      } catch (error) {
        message = error.message;
      }
      expect(message).toContain(`Missing secrets: ${missing}.`);
      expect(message).not.toContain("value-of-");
      expect(env).toEqual({});
    }
  });

  it("may be missing only where an app without a Developer ID was asked for", () => {
    expect(takeSecrets({}, { allowAdhoc: true })).toEqual({ mode: "adhoc", secrets: null });
    expect(() => takeSecrets({})).toThrow('The environment "release" has no macOS signing secrets');
  });

  it("hold a certificate as base64, and the error does not repeat a wrong value", () => {
    const bytes = Buffer.alloc(120, 7);
    const text = bytes.toString("base64");
    expect(certificateBytes(`${text.slice(0, 60)}\n${text.slice(60)}\n`)).toEqual(bytes);
    for (const wrong of ["https://example.com/certificate.p12", "short", `${text}!`]) {
      expect(() => certificateBytes(wrong)).toThrow(/^CSC_LINK is not the base64 text/);
    }
  });
});

describe("what is signed", () => {
  it("tells code from other files, a universal one from a Java class", () => {
    expect(isMachO(MACHO)).toBe(true);
    expect(isMachO(Buffer.from("cafebabe00000002", "hex"))).toBe(true);
    expect(isMachO(Buffer.from("cafebabe00000034", "hex"))).toBe(false);
    expect(isMachO(Buffer.from("#!/bin/sh"))).toBe(false);
    expect(isMachO(Buffer.alloc(0))).toBe(false);
  });

  it("goes from the inside out, the app last, and follows no link", () => {
    const app = join(mkdtempSync(join(tmpdir(), "codeharden-mac-sign-")), "Example.app");
    const put = (path, content = MACHO) => {
      mkdirSync(dirname(join(app, path)), { recursive: true });
      writeFileSync(join(app, path), content);
    };
    const framework = "Contents/Frameworks/Core.framework";
    const helper = "Contents/Frameworks/Helper.app";
    put("Contents/MacOS/Example");
    put(`${framework}/Versions/A/Core`);
    put(`${framework}/Versions/A/Libraries/lib.dylib`);
    symlinkSync("Versions/A/Core", join(app, framework, "Core"));
    put(`${helper}/Contents/MacOS/Helper`);
    put("Contents/Resources/app/node_modules/pty/pty.node");
    put("Contents/Resources/app/package.json", "{}");
    const order = signingOrder(app).map((path) => path.slice(app.length + 1));
    expect([...order].sort()).toEqual(
      [
        "",
        "Contents/MacOS/Example",
        "Contents/Resources/app/node_modules/pty/pty.node",
        framework,
        `${framework}/Versions/A/Core`,
        `${framework}/Versions/A/Libraries/lib.dylib`,
        helper,
        `${helper}/Contents/MacOS/Helper`,
      ].sort(),
    );
    expect(order.at(-1)).toBe("");
    const signedBefore = (inner, outer) =>
      expect(order.indexOf(inner)).toBeLessThan(order.indexOf(outer));
    signedBefore(`${framework}/Versions/A/Libraries/lib.dylib`, framework);
    signedBefore(`${framework}/Versions/A/Core`, framework);
    signedBefore(`${helper}/Contents/MacOS/Helper`, helper);
  });

  it("gets the hardened runtime, the entitlements and, for notarization, Apple's time stamp", () => {
    const real = codesignArgs("App.app", { identity: "AB", keychain: "k", entitlements: "e" });
    expect(real.join(" ")).toBe(
      "--sign AB --force --keychain k --timestamp --options runtime --entitlements e App.app",
    );
    const adhoc = codesignArgs("App.app", { identity: "-", entitlements: "e" });
    expect(adhoc.join(" ")).toBe(
      "--sign - --force --timestamp=none --options runtime --entitlements e App.app",
    );
  });

  it("is signed with a Developer ID Application certificate and no other", () => {
    const [a, b] = ["A".repeat(40), "B".repeat(40)];
    const listing = `Policy: Code Signing\n  1) ${a} "Apple Development: Example (X)"\n  2) ${b} "Developer ID Application: Example (X)"\n     2 identities found\n`;
    expect(identityHash(listing)).toBe(b);
    expect(identityHash(`  1) ${a} "Apple Development: Developer ID Application: X"`)).toBeNull();
    expect(identityHash("     0 identities found\n")).toBeNull();
  });
});

describe("Apple's intermediate certificates", () => {
  it("are the two Apple publishes for Developer ID, and one is valid for years", () => {
    const text = readFileSync(new URL("./apple-developer-id-ca.pem", import.meta.url), "utf8");
    const certificates = text
      .match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)
      .map((pem) => new X509Certificate(pem));
    expect(certificates).toHaveLength(2);
    for (const certificate of certificates) {
      expect(certificate.subject).toContain("CN=Developer ID Certification Authority");
      expect(certificate.issuer).toContain("CN=Apple Root CA");
      expect(certificate.ca).toBe(true);
    }
    // G2 (until 2031) and G1 (until February 2027), by their SHA-256 fingerprints.
    expect(certificates.map((certificate) => certificate.fingerprint256)).toEqual([
      "F1:6C:D3:C5:4C:7F:83:CE:A4:BF:1A:3E:6A:08:19:C8:AA:A8:E4:A1:52:8F:D1:44:71:5F:35:06:43:D2:DF:3A",
      "7A:FC:9D:01:A6:2F:03:A2:DE:96:37:93:6D:4A:FE:68:09:0D:2D:E1:8D:03:F2:9C:88:CF:B0:B1:BA:63:58:7F",
    ]);
  });
});
