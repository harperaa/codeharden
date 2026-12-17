import { describe, expect, it } from "vitest";
import { hasUnusualPathCharacter, visibleUnusualPath } from "../src/harden-unusual-paths";

/** The one set of look-alike characters the server protects and the page shows. */
describe("unusual characters in a path", () => {
  it("flags control, format, surrogate, private-use, unassigned, separator and odd spaces", () => {
    for (const c of [
      "\n",
      "\u0000",
      "\u0085",
      "‍",
      "‮",
      "﻿",
      "\uD800",
      "\uDC00",
      "",
      "\u{F0000}",
      "͸",
      " ",
      " ",
      " ",
      " ",
      " ",
      "　",
    ]) {
      expect(hasUnusualPathCharacter(`src/a${c}b.ts`), JSON.stringify(c)).toBe(true);
    }
  });

  it("leaves a plain space, accented letters, other scripts and emoji alone", () => {
    for (const path of ["src/my file.ts", "docs/café.md", "src/日本語.ts", "img/🎉.png"]) {
      expect(hasUnusualPathCharacter(path), path).toBe(false);
      expect(visibleUnusualPath(path)).toBe(path);
    }
  });

  it("writes each one as its code point, every time", () => {
    expect(visibleUnusualPath("a b c")).toBe("a⟨U+00A0⟩b⟨U+00A0⟩c");
    expect(visibleUnusualPath("x\u{F0000}y")).toBe("x⟨U+F0000⟩y");
    expect(visibleUnusualPath("x\uD800y")).toBe("x⟨U+D800⟩y");
  });
});
