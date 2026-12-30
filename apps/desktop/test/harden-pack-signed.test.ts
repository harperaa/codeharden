// The one update file of the macOS installers: electron-builder writes one per architecture
// when it packs apps that are signed already, and an installed app needs both in one.
import { describe, expect, it } from "vitest";
import { mergeUpdateFiles } from "../scripts/harden-pack-signed.mjs";

const feed = (arch: string, version = "2026.105.518") => `version: ${version}
files:
  - url: App-${version}-${arch}.zip
    sha512: ${arch}zip==
    size: 1
  - url: App-${version}-${arch}.dmg
    sha512: ${arch}dmg==
    size: 2
path: App-${version}-${arch}.zip
sha512: ${arch}zip==
releaseDate: '2026-01-05T10:18:00.000Z'
`;

describe("mergeUpdateFiles", () => {
  it("lists every architecture's files once and keeps the first one's own lines", () => {
    const merged = mergeUpdateFiles([feed("x64"), feed("arm64")]);
    expect(merged.match(/url: (\S+)/g)).toEqual([
      "url: App-2026.105.518-x64.zip",
      "url: App-2026.105.518-x64.dmg",
      "url: App-2026.105.518-arm64.zip",
      "url: App-2026.105.518-arm64.dmg",
    ]);
    expect(merged.startsWith("version: 2026.105.518\nfiles:\n")).toBe(true);
    expect(merged.endsWith(feed("x64").slice(feed("x64").indexOf("path: ")))).toBe(true);
    expect(merged.match(/^version: /gm)).toHaveLength(1);
  });

  it("refuses files of different versions, or of another form", () => {
    expect(() => mergeUpdateFiles([feed("x64"), feed("arm64", "2026.105.519")])).toThrow(
      "versions",
    );
    expect(() => mergeUpdateFiles([feed("x64"), "version: 1\n"])).toThrow("expected form");
    expect(() => mergeUpdateFiles([])).toThrow();
  });
});
