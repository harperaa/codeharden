import { describe, expect, it } from "vitest";
import {
  CloudBackendSettings,
  defaultCloudBackendSettings,
  HARDEN_PLACEHOLDER,
  HARDEN_PUBLIC_LINK_TOKEN,
  HARDEN_PUBLIC_LINK_WARNING,
  HardenGateCloseCommand,
  HardenGateOpenCommand,
  HardenGateOpened,
  HardenGateOriginCommand,
  HardenPreviewRunState,
  HardenPublicLinkMade,
  HardenPublicLinkState,
  HardenPublicLinks,
  HardenPublicLinksFile,
  isHardenGateOrigin,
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
    const shown = { ...info, expiresAt: "2026-11-29T11:00:00.000Z" };
    const state = {
      sessionId: SESSION,
      available: false,
      reason: "off",
      link: shown,
      remote: true,
      maxMinutes: 60,
    };
    expect(HardenPublicLinkState.parse(state)).toEqual(state);
    // An answer from before the lifetime reads without it.
    const { maxMinutes: _m, ...older } = state;
    expect(HardenPublicLinkState.parse(older).maxMinutes).toBeNull();
    const made = { url: `https://x.vercel.run/?t=${"A".repeat(43)}`, state };
    expect(HardenPublicLinkMade.parse(made)).toEqual(made);
    expect(HardenPublicLinks.parse({ links: [shown] })).toEqual({ links: [shown] });
    expect(HardenPublicLinks.safeParse({ links: [info] }).success).toBe(false);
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

  it("a link lives 60 minutes by default, within 5 minutes and a day; a file from before reads 60", () => {
    expect(defaultCloudBackendSettings(true).publicLinkMinutes).toBe(60);
    const { publicLinkMinutes: _, ...older } = defaultCloudBackendSettings(true);
    expect(CloudBackendSettings.parse(older).publicLinkMinutes).toBe(60);
    const settings = { ...defaultCloudBackendSettings(true), publicLinkMinutes: 15 };
    expect(CloudBackendSettings.parse(settings)).toEqual(settings);
    for (const bad of [4, 24 * 60 + 1, 7.5]) {
      expect(CloudBackendSettings.safeParse({ ...settings, publicLinkMinutes: bad }).success).toBe(
        false,
      );
    }
  });

  it("the gate is told its own origin: an https origin, or http on loopback, nothing more", () => {
    const cmd = {
      name: "harden.gate.origin",
      sessionId: SESSION,
      run: "a".repeat(32),
      origin: "https://sb-abc.vercel.run",
    } as const;
    expect(HardenGateOriginCommand.parse(cmd)).toEqual(cmd);
    expect(RunnerCommand.parse(cmd)).toEqual(cmd);
    expect(RunnerCommandResults["harden.gate.origin"].parse({ set: true })).toEqual({ set: true });
    expect(isHardenGateOrigin("http://127.0.0.1:41000")).toBe(true);
    for (const bad of [
      "https://sb-abc.vercel.run/",
      "https://sb-abc.vercel.run/x",
      "http://sb-abc.vercel.run",
      "http://localhost:41000",
      "https://user:pw@sb-abc.vercel.run",
      "null",
      "",
    ]) {
      expect(isHardenGateOrigin(bad), bad).toBe(false);
      expect(HardenGateOriginCommand.safeParse({ ...cmd, origin: bad }).success).toBe(false);
    }
  });

  it("a preview's status says how long ago its gate was used; an answer from before says nothing", () => {
    const state = {
      run: "a".repeat(32),
      known: true,
      status: "running",
      url: "http://localhost:4000/",
      message: null,
      lines: [],
      next: 0,
      partial: null,
    } as const;
    expect(HardenPreviewRunState.parse(state).gateIdleMs).toBeNull();
    expect(HardenPreviewRunState.parse({ ...state, gateIdleMs: 1500 }).gateIdleMs).toBe(1500);
    expect(HardenPreviewRunState.safeParse({ ...state, gateIdleMs: -1 }).success).toBe(false);
  });

  it("the dialog says the link has a lifetime and that only use keeps the sandbox running", () => {
    const text = HARDEN_PUBLIC_LINK_WARNING.join(" ");
    expect(text).toMatch(/time is up/);
    expect(text).toMatch(/only use does/);
    expect(text).not.toMatch(/doesn't keep the sandbox running\.$/);
  });
});
