import { expect, it } from "vitest";
import { expandEnvVars } from "../src/mcp/resolve-spec";

const expand = (value: string) => {
  const missing = new Set<string>();
  return { text: expandEnvVars(value, { A: "1" }, missing), missing: [...missing] };
};

it("expands variables wherever they are, and leaves an unfinished one as it is", () => {
  expect(expand(`x\${A}y\${B:-2}z`)).toEqual({ text: "x1y2z", missing: [] });
  expect(expand(`\${B} \${A} \${B:-`)).toEqual({ text: `\${B} 1 \${B:-`, missing: ["B"] });
  expect(expand(`\${B:-\${A}}`)).toEqual({ text: `\${A}`, missing: [] });
  expect(expand(`\${A`)).toEqual({ text: `\${A`, missing: [] });
  expect(expand("plain")).toEqual({ text: "plain", missing: [] });
});

it("reads a long text in one pass", () => {
  const open = `\${B:-`.repeat(100_000);
  expect(expand(open).text).toBe(open);
  expect(expand(`${open}} ${open}`).text).toBe(`${open.slice(5)} ${open}`);
});
