import { describe, expect, it } from "vitest";
import {
  CloudBackendSettings,
  defaultCloudBackendSettings,
  HARDEN_PLACEHOLDER,
  HARDEN_PUBLIC_LINK_TOKEN,
  HardenGateCloseCommand,
  HardenGateOpenCommand,
  HardenGateOpened,
  HardenPublicLinkMade,
  HardenPublicLinkState,
  HardenPublicLinks,
  HardenPublicLinksFile,
  MakeHardenPublicLink,
  RunnerCommand,
  RunnerCommandResults,
} from "../src";

/** Phase C9: the public link's runner commands, API shapes and file round-trip; fake values. */

const SESSION = "11111111-1111-4111-8111-111111111111";
const info = {
  sessionId: SESSION,
  projectId: "proj-1",
  backend: "vercel-sandbox" as const,
  createdAt: "2026-11-29T10:00:00.000Z",
};

describe("public preview link contracts", () => {
  it("the gate's commands carry a digest, never a token, and are runner commands", () => {
    const open = {
      name: "harden.gate.open",
      sessionId: SESSION,
      run: "a".repeat(32),
      port: 43100,
      digest: "f".repeat(64),
      listen: "all",
    } as const;
    expect(HardenGateOpenCommand.parse(open)).toEqual(open);
    expect(RunnerCommand.parse(open)).toEqual(open);
    expect(HardenGateOpenCommand.safeParse({ ...open, digest: "x".repeat(43) }).success).toBe(
      false,
    );
    expect(HardenGateOpenCommand.safeParse({ ...open, port: 80 }).success).toBe(false);
    const close = { name: "harden.gate.close", sessionId: SESSION } as const;
    expect(HardenGateCloseCommand.parse(close)).toEqual(close);
    expect(RunnerCommandResults["harden.gate.open"].parse({ run: open.run, port: 41000 })).toEqual(
      HardenGateOpened.parse({ run: open.run, port: 41000 }),
    );
    expect(RunnerCommandResults["harden.gate.close"].parse({ closed: true })).toEqual({
      closed: true,
    });
  });

  it("a token's shape is not the proxy placeholder's", () => {
    const token = "A".repeat(43);
    expect(token).toMatch(HARDEN_PUBLIC_LINK_TOKEN);
    expect(token).not.toMatch(HARDEN_PLACEHOLDER);
    expect(`ch-ph-${"0".repeat(48)}`).not.toMatch(HARDEN_PUBLIC_LINK_TOKEN);
  });

  it("the API's shapes and the file round-trip; the file holds no URL or token field", () => {
    const state = { sessionId: SESSION, available: false, reason: "off", link: info, remote: true };
    expect(HardenPublicLinkState.parse(state)).toEqual(state);
    const made = { url: `https://x.vercel.run/?t=${"A".repeat(43)}`, state };
    expect(HardenPublicLinkMade.parse(made)).toEqual(made);
    expect(HardenPublicLinks.parse({ links: [info] })).toEqual({ links: [info] });
    const file = { version: 1, links: [{ ...info, sandbox: "ch-rec1", gatePort: 41000 }] };
    expect(HardenPublicLinksFile.parse(file)).toEqual(file);
    const parsed = HardenPublicLinksFile.parse({
      ...file,
      links: [{ ...file.links[0], url: made.url, token: "A".repeat(43) }],
    });
    expect(JSON.stringify(parsed)).not.toContain("A".repeat(43));
    expect(MakeHardenPublicLink.safeParse({}).success).toBe(false);
    expect(MakeHardenPublicLink.parse({ confirm: true })).toEqual({ confirm: true });
  });

  it("public links are off by default, and a settings file from before reads as off", () => {
    expect(defaultCloudBackendSettings(true).publicLinks).toBe(false);
    const { publicLinks: _, ...older } = defaultCloudBackendSettings(true);
    expect(CloudBackendSettings.parse(older).publicLinks).toBe(false);
  });
});
