import { describe, expect, it } from "vitest";
import { hardenHeadingText } from "../src/harden-vision-lines";
import { parseProtectedAreas, parseVision } from "../src/vision";

/** Every text of up to `length` of these characters. */
function* texts(chars: string[], length: number): Generator<string> {
  yield "";
  if (length === 0) return;
  for (const rest of texts(chars, length - 1)) {
    if (rest.length === length - 1) for (const c of chars) yield rest + c;
    if (rest !== "") yield rest;
  }
}

const LONG = 50_000;

describe("a vision file's lines are read in one pass", () => {
  it("finds the same heading text as the pattern it replaces", () => {
    const before = /^#{2,3}\s+(.+?)\s*#*\s*$/;
    let seen = 0;
    for (const text of new Set(texts(["#", " ", "a", "\r", "\u2028"], 6))) {
      for (const line of [text, `##${text}`, `## ${text}`]) {
        seen++;
        const want = before.exec(line)?.[1] ?? null;
        if (hardenHeadingText(line) !== want) {
          expect({ line, text: hardenHeadingText(line) }).toEqual({ line, text: want });
        }
      }
    }
    expect(seen).toBeGreaterThan(50_000);
  });

  it("reads bullets and protected areas as before", () => {
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
    for (const text of new Set(texts(["-", " ", "a", "\r", "1", "."], 5))) {
      const old = bullet.exec(text)?.[1]?.trim() || null;
      const goals = parseVision(`## Goals\n${text}`).goals;
      if ((goals[0] ?? null) !== old) expect({ text, goals }).toEqual({ text, goals: [old] });
    }
    for (const text of new Set(texts([" ", "a", "—", ":", ".", ","], 6))) {
      const first = text.split(/\s+[-:(]|\s+—\s+|,/)[0]?.trim() ?? "";
      const old = first.toLowerCase().replace(/[.:;]+$/, "");
      const { topics, globs } = parseProtectedAreas([text]);
      if (globs.length > 0) continue;
      if ((topics[0] ?? "") !== old) expect({ text, topics }).toEqual({ text, topics: [old] });
    }
  });

  it("reads long runs of the same character", () => {
    const run = " ".repeat(LONG);
    expect(parseVision(`## Goals${run}.\n- a`).goals).toEqual(["a"]);
    expect(parseVision(`## Goals${run}##${run}\n- a`).goals).toEqual(["a"]);
    expect(parseVision(`## Goals\n-${run}a\rb`).goals).toEqual([]);
    expect(parseProtectedAreas([`x${run}y`]).topics).toEqual([`x${run}y`]);
    expect(parseProtectedAreas([`x${".".repeat(LONG)}y z`]).topics).toEqual([
      `x${".".repeat(LONG)}y z`,
    ]);
  });
});
