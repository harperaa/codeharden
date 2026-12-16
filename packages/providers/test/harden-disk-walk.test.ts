import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Look, lookWith } from "../src/harden/disk-looks";
import {
  diskReading,
  isUnfinished,
  MAX_LINKS,
  MAX_STEPS,
  type Walker,
  walkTo,
} from "../src/harden/disk-walk";

/**
 * The walk of a path on disk, a part at a time (`disk-walk.ts`), over a scripted disk: where it
 * leads, and where it gives up (`Unfinished`), which the classifier reads as an ask.
 */

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

/** Looks answered by `disk` (an entry unless it says otherwise); every look is recorded. */
function scripted(disk: Record<string, Look> = {}) {
  const seen: string[] = [];
  // A second script in one test replaces the first, so the default comes back after it.
  restore?.();
  restore = lookWith((at) => {
    seen.push(at);
    return disk[at] ?? { kind: "entry" };
  });
  return seen;
}

function walker(followed: (at: string) => boolean = () => true): Walker {
  return {
    p: path.posix,
    win: false,
    darwin: false,
    followed,
    disk: diskReading(),
    key: "test",
    walks: new Map(),
  };
}

describe("walkTo", () => {
  it("leads a plain path to itself, looking at each part once", () => {
    const seen = scripted();
    expect(walkTo("/a/b/c", walker())).toBe("/a/b/c");
    expect(seen).toEqual(["/a", "/a/b", "/a/b/c"]);
  });

  it("climbs a `..` from where a link leads, as the file system does", () => {
    scripted({ "/w/link": { kind: "link", target: "/deep/inside" } });
    expect(walkTo("/w/link/../x", walker())).toBe("/deep/x");
  });

  it("follows a relative link from the folder it is in", () => {
    scripted({ "/w/link": { kind: "link", target: "../other" } });
    expect(walkTo("/w/link/f", walker())).toBe("/other/f");
  });

  it("reads the rest as written where a part isn't there", () => {
    const seen = scripted({ "/w/missing": { kind: "missing" } });
    expect(walkTo("/w/missing/a/b", walker())).toBe("/w/missing/a/b");
    expect(seen).not.toContain("/w/missing/a");
  });

  it("reads the rest as written outside the followed folders, without a look", () => {
    const seen = scripted({ "/out/link": { kind: "link", target: "/elsewhere" } });
    const w = walker((at) => at === "/w" || at.startsWith("/w/"));
    expect(walkTo("/out/link/x", w)).toBe("/out/link/x");
    expect(seen).toEqual([]);
  });

  it("never looks at a network location", () => {
    const seen = scripted({ "/w/share": { kind: "link", target: "/net/host/x" } });
    expect(walkTo("/w/share/a", walker())).toBe("/net/host/x/a");
    expect(seen.some((at) => at.startsWith("/net"))).toBe(false);
  });

  it("walks each path once per walker", () => {
    const seen = scripted();
    const w = walker();
    walkTo("/a/b", w);
    walkTo("/a/b", w);
    expect(seen).toEqual(["/a", "/a/b"]);
  });
});

describe("a walk that can't be finished", () => {
  it(`stops past ${MAX_STEPS} parts`, () => {
    scripted();
    const parts = Array.from({ length: MAX_STEPS }, (_, i) => `p${i}`);
    expect(walkTo(`/${parts.join("/")}`, walker())).toBe(`/${parts.join("/")}`);
    const led = walkTo(`/${parts.join("/")}/one-more`, walker());
    expect(isUnfinished(led)).toBe(true);
    expect(led).toEqual({ unfinished: expect.stringContaining(`more than ${MAX_STEPS} parts`) });
  });

  it("counts the `..` parts and the parts a link adds", () => {
    scripted({ "/w/l": { kind: "link", target: "a/".repeat(MAX_STEPS) } });
    expect(isUnfinished(walkTo("/w/l", walker()))).toBe(true);
    scripted();
    expect(isUnfinished(walkTo(`/w${"/a/..".repeat(MAX_STEPS)}`, walker()))).toBe(true);
  });

  it(`stops past ${MAX_LINKS} links`, () => {
    const chain: Record<string, Look> = {};
    for (let i = 0; i <= MAX_LINKS; i += 1) {
      chain[`/w/l${i}`] = { kind: "link", target: `/w/l${i + 1}` };
    }
    scripted(chain);
    const led = walkTo("/w/l0", walker());
    expect(led).toEqual({ unfinished: expect.stringContaining(`more than ${MAX_LINKS} links`) });

    // One link fewer is followed to its end.
    const shorter: Record<string, Look> = {};
    for (let i = 0; i < MAX_LINKS; i += 1) {
      shorter[`/v/l${i}`] = { kind: "link", target: `/v/l${i + 1}` };
    }
    scripted(shorter);
    expect(walkTo("/v/l0", walker())).toBe(`/v/l${MAX_LINKS}`);
  });

  it("stops at a loop of links", () => {
    scripted({
      "/w/a": { kind: "link", target: "b" },
      "/w/b": { kind: "link", target: "a" },
    });
    expect(isUnfinished(walkTo("/w/a/x", walker()))).toBe(true);
  });

  it("stops at a look that gets no answer, and says where", () => {
    scripted({ "/w/slow": { kind: "unknown", why: "slow", folder: "/w/slow" } });
    const led = walkTo("/w/slow/x", walker());
    expect(led).toEqual({ unfinished: expect.stringContaining("didn't answer in time") });
    expect(led).toEqual({ unfinished: expect.stringContaining("/w/slow") });

    scripted({ "/w/f": { kind: "unknown", why: "failed" } });
    expect(walkTo("/w/f", walker())).toEqual({
      unfinished: expect.stringContaining("a look on disk failed"),
    });

    scripted({ "/w/p": { kind: "unknown", why: "paused" } });
    expect(walkTo("/w/p", walker())).toEqual({ unfinished: expect.stringContaining("paused") });
  });
});

describe("isUnfinished", () => {
  it("is true only for a walk's reason", () => {
    expect(isUnfinished({ unfinished: "why" })).toBe(true);
    for (const led of ["/a/b", "", null, undefined, {}, { kind: "entry" }]) {
      expect(isUnfinished(led)).toBe(false);
    }
  });
});
