import { describe, expect, it } from "vitest";
import { HardenPrepareStatus, HardenServingBuild } from "../src";

const BASE = {
  backend: "vercel-sandbox",
  state: "idle",
  lines: [],
  startedAt: null,
  finishedAt: null,
  error: null,
  image: null,
} as const;

describe("a runner image's preparation status", () => {
  it("round-trips which build serves the page and why it can't prepare", () => {
    const status = {
      ...BASE,
      servedBy: { build: "desktop", version: "2026.1201.1514" },
      blocked: "The server behind this page is the desktop app, which has no runner bundle",
    };
    expect(HardenPrepareStatus.parse(JSON.parse(JSON.stringify(status)))).toEqual(status);
    const ready = { ...BASE, servedBy: { build: "package", version: "2026.1201.1417" } };
    expect(HardenPrepareStatus.parse({ ...ready, blocked: null })).toEqual({
      ...ready,
      blocked: null,
    });
  });

  it("still reads an older server's answer, without either field", () => {
    expect(HardenPrepareStatus.parse(BASE)).toEqual(BASE);
  });

  it("names only the three builds", () => {
    expect(HardenServingBuild.options).toEqual(["package", "desktop", "checkout"]);
    expect(() =>
      HardenPrepareStatus.parse({ ...BASE, servedBy: { build: "other", version: "1" } }),
    ).toThrow();
  });
});
