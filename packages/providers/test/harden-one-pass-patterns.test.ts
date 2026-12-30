import { describe, expect, it } from "vitest";
import {
  BUNDLE_NAME,
  LABEL_LEVEL,
  modelLine,
  NAME_VERSION,
  TRAILING_SLASHES,
} from "../src/harden/one-pass-patterns";

/** Every text of up to `parts` of these pieces. */
function* texts(pieces: readonly string[], parts: number): Generator<string> {
  yield "";
  if (parts === 0) return;
  for (const rest of texts(pieces, parts - 1)) for (const piece of pieces) yield piece + rest;
}

/** The texts for which the two differ. */
const differ = (
  pieces: readonly string[],
  parts: number,
  ours: (text: string) => unknown,
  upstreams: (text: string) => unknown,
) => {
  const all = [...new Set(texts(pieces, parts))];
  return all.filter((t) => JSON.stringify(ours(t)) !== JSON.stringify(upstreams(t)));
};

const LONG = 40_000;

describe("one-pass patterns find what upstream's do", () => {
  it("trailing slashes", () => {
    const [ours, upstreams] = [TRAILING_SLASHES, /\/+$/];
    const strip = (pattern: RegExp) => (t: string) => t.replace(pattern, "");
    expect(differ(["/", "a", "\n"], 7, strip(ours), strip(upstreams))).toEqual([]);
    expect("/wt/abcd///".replace(ours, "")).toBe("/wt/abcd");
  });

  it("the bundle of a macOS program", () => {
    const upstreams = /([^/]+\.app)\/Contents\/MacOS\/$/;
    const bundle = (pattern: RegExp) => (t: string) => pattern.exec(t)?.[1];
    const pieces = ["/", "a", ".app", "/Contents/MacOS/", " "];
    expect(differ(pieces, 6, bundle(BUNDLE_NAME), bundle(upstreams))).toEqual([]);
    expect(bundle(BUNDLE_NAME)("/Applications/My Code.app/Contents/MacOS/")).toBe("My Code.app");
  });

  it("the version in a program's name", () => {
    const strip = (pattern: RegExp) => (t: string) => t.replace(pattern, "");
    expect(differ(["-", "1", ".", "a"], 7, strip(NAME_VERSION), strip(/-?[\d.]+$/))).toEqual([]);
    const names = ["python3.12", "clang-18", "g++", "3-4"].map(strip(NAME_VERSION));
    expect(names).toEqual(["python", "clang", "g++", "3"]);
  });

  it("the level in a model's label", () => {
    const strip = (pattern: RegExp) => (t: string) => t.replace(pattern, "");
    const upstreams = /\s*\([^()]*\)$/;
    expect(differ([" ", "\t", "(", ")", "a"], 6, strip(LABEL_LEVEL), strip(upstreams))).toEqual([]);
    expect("Gemini Neon (High)".replace(LABEL_LEVEL, "")).toBe("Gemini Neon");
  });

  it("a model's id and name, but never a blank name", () => {
    const upstreams = (line: string) => {
      const [, id, name] = /^([A-Za-z0-9][\w.:/-]*)\t+(.+?)\s*$/.exec(line) ?? [];
      return id && name?.trim() ? { id, name } : undefined;
    };
    expect(differ(["a", "\t", " ", "-", "("], 6, modelLine, upstreams)).toEqual([]);
    expect(modelLine("gemini-4-high\tGemini 4 (High)  ")).toEqual({
      id: "gemini-4-high",
      name: "Gemini 4 (High)",
    });
    expect(modelLine("gemini-4\t\t")).toBeUndefined();
  });
});

describe("one-pass patterns read a long text in one pass", () => {
  const run = (piece: string) => piece.repeat(LONG);
  it.each([
    ["slashes", () => TRAILING_SLASHES.test(`${run("/")}x`)],
    ["one long name", () => BUNDLE_NAME.test(`/${run("a")}`)],
    ["dots", () => NAME_VERSION.test(`${run(".")}x`)],
    ["hyphens and digits", () => NAME_VERSION.test(`${run("-1")}x`)],
    ["spaces", () => LABEL_LEVEL.test(`${run(" ")}x`)],
    ["parentheses", () => LABEL_LEVEL.test(run(" ("))],
    ["tabs before a name", () => modelLine(`m${run("\t")}`) !== undefined],
    ["tabs inside a name", () => modelLine(`m\ta${run("\t")}x`) === undefined],
  ])("%s", { timeout: 1_000 }, (_what, found) => {
    expect(found()).toBe(false);
  });
});
