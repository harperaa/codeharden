import { linkSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSettings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hardenAllocateGate } from "../src/harden/allocate-gate";
import { type Size, StorageMeter } from "../src/services/sessions/storage-meter";
import { removeTree } from "./support/remove-tree";

/**
 * #224: the meter behind the storage check before every new worktree. A home with millions of
 * files took minutes to walk, and every start waited for a full walk of its own.
 */
let home: string;
let walks: string[];
/** Finish the walk of a folder with this size (pending walks wait for it). */
let finish: Map<string, (size: Size) => void>;

/** A walk that only ends when the test says so (a home with millions of files). */
const slowWalk = (root: string) => {
  walks.push(root);
  return new Promise<Size>((resolve) => finish.set(root, resolve));
};

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-meter-"));
  for (const dir of ["a", "b"]) mkdirSync(join(home, "wt", "app", dir), { recursive: true });
  walks = [];
  finish = new Map();
});

afterEach(async () => {
  vi.useRealTimers();
  await removeTree(home);
});

const policy = () => {
  const p = defaultSettings().worktrees;
  return { ...p, reserveGiB: 0, budgetGiB: 1 };
};

describe("the storage meter never makes a start wait for a walk (#224)", () => {
  it("lets a start through at once with no total yet, and a second start queues no second walk", async () => {
    const meter = new StorageMeter(home, slowWalk);
    const gate = hardenAllocateGate({ meter, sweep: async () => [], policy });
    // No timers involved: the start is through before any walk ended.
    await expect(gate()).resolves.toBeUndefined();
    await expect(gate()).resolves.toBeUndefined();
    await settle();
    // One walk in flight (the first folder), shared by both starts.
    expect(walks).toEqual([join(home, "wt", "app", "a")]);
    finish.get(join(home, "wt", "app", "a"))?.({ bytes: 1, singleLinkBytes: 1 });
    await settle();
    expect(walks).toHaveLength(2);
    expect(new Set(walks).size).toBe(2);
  });

  it("uses the last total once there is one, and refuses on it without walking again", async () => {
    const meter = new StorageMeter(home, async (root) => {
      walks.push(root);
      return { bytes: root.endsWith("a") ? 2 * 1024 ** 3 : 0, singleLinkBytes: 0 };
    });
    await meter.refresh();
    const before = walks.length;
    await expect(meter.blocked(policy())).resolves.toBe("Workspace storage budget reached");
    await expect(meter.blocked(policy())).resolves.toBe("Workspace storage budget reached");
    expect(walks).toHaveLength(before);
  });

  it("stamps a folder when its walk finished, not when it was queued", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const meter = new StorageMeter(home, slowWalk);
    const dir = join(home, "wt", "app", "a");
    const first = meter.size(dir);
    await settle();
    // The walk takes longer than an entry stays current.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    finish.get(dir)?.({ bytes: 5, singleLinkBytes: 5 });
    await first;
    await settle();
    await meter.size(dir);
    expect(walks).toEqual([dir]);
  });

  it("re-measures only the folder that changed, keeping the total", async () => {
    const meter = new StorageMeter(home, async (root) => {
      walks.push(root);
      return { bytes: 10, singleLinkBytes: 10 };
    });
    await meter.refresh();
    const total = meter.last();
    walks = [];
    meter.invalidate(join(home, "wt", "app", "b"));
    await settle();
    expect(walks).toEqual([join(home, "wt", "app", "b")]);
    expect(meter.last()).toEqual(total);
    // Still current: the next check walks nothing.
    await meter.blocked(policy());
    await settle();
    expect(walks).toEqual([join(home, "wt", "app", "b")]);
  });

  it("counts a hard-linked file once across the workspaces that share it", async () => {
    const file = join(home, "wt", "app", "a", "big.bin");
    writeFileSync(file, Buffer.alloc(4096));
    linkSync(file, join(home, "wt", "app", "b", "big.bin"));
    writeFileSync(join(home, "wt", "app", "b", "own.txt"), "x".repeat(100));
    const meter = new StorageMeter(home);
    expect(await meter.refresh()).toBe(4096 + 100);
  });
});
