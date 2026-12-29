import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  capDictationHintText,
  DICTATION_HINT_TEXT_MAX_CHARS,
} from "../src/services/harden/dictation-hints-cap";

describe("capDictationHintText", () => {
  it("scans at most the last 500 characters of a message", () => {
    expect(DICTATION_HINT_TEXT_MAX_CHARS).toBe(500);
  });

  it("leaves a message up to the cap as it is", () => {
    expect(capDictationHintText("")).toBe("");
    expect(capDictationHintText("Rename `parseConfig` in config.ts")).toBe(
      "Rename `parseConfig` in config.ts",
    );
    const atCap = "a".repeat(DICTATION_HINT_TEXT_MAX_CHARS);
    expect(capDictationHintText(atCap)).toBe(atCap);
  });

  it("keeps the end of a longer message, at most the cap", () => {
    const end = " then call `loadSettings` from settings_store.ts";
    const long = `${"x ".repeat(50_000)}${end}`;
    const capped = capDictationHintText(long);
    expect(capped).toHaveLength(DICTATION_HINT_TEXT_MAX_CHARS);
    expect(capped.endsWith(end)).toBe(true);
    expect(long.endsWith(capped)).toBe(true);
  });

  it("works as an array callback", () => {
    const capped = ["short", "y".repeat(DICTATION_HINT_TEXT_MAX_CHARS + 10)].map(
      capDictationHintText,
    );
    expect(capped.map((t) => t.length)).toEqual([5, DICTATION_HINT_TEXT_MAX_CHARS]);
  });
});

const hintsUrl = new URL("../src/services/voice/hints/dictation-hints.ts", import.meta.url);

describe.runIf(existsSync(fileURLToPath(hintsUrl)))("upstream's dictation hints", () => {
  it("still finds the words said last in a very long message", async () => {
    const { sessionTerms } = await import(/* @vite-ignore */ hintsUrl.href);
    const long = `${"filler ".repeat(20_000)}rename parseConfig in settings_store.ts`;
    const terms: string[] = sessionTerms([capDictationHintText(long)]);
    expect(terms).toEqual(expect.arrayContaining(["parseConfig"]));
  });
});
