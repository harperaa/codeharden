import { expect, it } from "vitest";
import { failureReason } from "../src/browser/failure";
import { COVERED, coveringElement } from "../src/harden/covering-element";

/** Upstream's pattern, which the two readings below have to agree with. */
const UPSTREAM = /^(.+?)(?: from .+ subtree)? intercepts pointer events$/;

const read = (line: string) => {
  const text = COVERED.exec(line)?.[1];
  return text === undefined ? undefined : coveringElement(text);
};

const reason = (line: string) => failureReason(new Error(`Timeout 5000ms exceeded.\n  - ${line}`));

it("names the element that covers another, without the part of the page it is in", () => {
  const covers = "covers it. Close or dismiss what covers it, then try again";
  expect(reason("<b>x</b> intercepts pointer events")).toBe(`<b>x</b> ${covers}`);
  expect(reason("<b>x</b> from <div>…</div> subtree intercepts pointer events")).toBe(
    `<b>x</b> ${covers}`,
  );
  expect(reason("<b>mail from us</b> intercepts pointer events")).toBe(
    `<b>mail from us</b> ${covers}`,
  );
  expect(reason("<body>…</body> from <html>…</html> subtree intercepts pointer events")).toContain(
    "it doesn't take clicks itself",
  );
});

it("finds what upstream's pattern finds in every short line", () => {
  const parts = [" from ", " subtree", " intercepts pointer events", " ", "x", "from ", "\r"];
  let lines = [""];
  for (let length = 1; length <= 5; length++) {
    lines = lines.flatMap((line) => parts.map((part) => line + part));
    for (const line of lines) {
      for (const text of [line, `${line} intercepts pointer events`]) {
        if (read(text) !== UPSTREAM.exec(text)?.[1])
          expect(read(text), JSON.stringify(text)).toBe(UPSTREAM.exec(text)?.[1]);
      }
    }
  }
});

/**
 * The size does the measuring, not the clock: the line is long enough that only reading it in one
 * pass stays far below the limit, also on a busy machine.
 */
it("reads a long line in one pass", { timeout: 20_000 }, () => {
  const long = `<div a="${"from ".repeat(100_000)}"></div>`;
  const covers = "covers it. Close or dismiss what covers it, then try again";
  expect(reason(`${long} intercepts pointer events`)).toBe(`${long.slice(0, 160)}… ${covers}`);
  expect(reason(`${long} subtree intercepts pointer events`)).toBe(`<div a="from ${covers}`);
  expect(read(`${long} intercepts`)).toBeUndefined();
});
