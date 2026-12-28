import type { FactoryItem, FactoryLimits, Project } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import type { FactoryContext } from "../src/services/factory/context";
import { failsOnlyWhatMainFails } from "../src/services/factory/inherited-ci";
import { overItemBudget } from "../src/services/factory/item-budget";
import { stuckInboxId } from "../src/services/factory/stuck";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

describe("failsOnlyWhatMainFails", () => {
  it("is false when the PR fails no check", () => {
    expect(failsOnlyWhatMainFails([], [])).toBe(false);
    expect(failsOnlyWhatMainFails([], ["test"])).toBe(false);
  });

  it("is false when the PR fails a check the default branch doesn't", () => {
    expect(failsOnlyWhatMainFails(["test", "lint"], ["test"])).toBe(false);
    expect(failsOnlyWhatMainFails(["lint"], [])).toBe(false);
  });

  it("is true for an exact match or a subset", () => {
    expect(failsOnlyWhatMainFails(["test"], ["test"])).toBe(true);
    expect(failsOnlyWhatMainFails(["test"], ["lint", "test", "build"])).toBe(true);
  });

  it("is not thrown by duplicates in either list", () => {
    expect(failsOnlyWhatMainFails(["test", "test"], ["test"])).toBe(true);
    expect(failsOnlyWhatMainFails(["test"], ["test", "test"])).toBe(true);
    expect(failsOnlyWhatMainFails(["lint", "lint"], ["test", "test"])).toBe(false);
  });

  it("compares names exactly", () => {
    expect(failsOnlyWhatMainFails(["Test"], ["test"])).toBe(false);
  });
});

// The retry text an item over its cap stops with names what a retry gives it: the dollars, the
// tokens or both. Read from the stuck item's inbox entry, as a person sees it.
describe("the allowance a retry gives an item over its cap", () => {
  let env: FactoryEnv;
  afterEach(() => env?.close());
  const { item, tick, enable, backlogItem } = factorySteps(() => env);

  async function retryTextAtCap(
    itemBudget: FactoryLimits["itemBudget"],
    spend: { usd: number; tokens: number },
  ): Promise<string | null | undefined> {
    env = createFactoryEnv({ limits: { itemBudget } });
    await enable();
    const created = backlogItem();
    await tick();
    const builder = item(created.id).builderSessionId as string;
    expect(item(created.id).stage).toBe("building");
    env.spendOn(builder, spend.usd, { tokens: spend.tokens });
    await tick();
    expect(item(created.id)).toMatchObject({ stage: "failed", failureKind: "stuck" });
    return env.inbox.find(stuckInboxId(created.id))?.body;
  }

  it("names only the tokens for a tokens-only cap", async () => {
    const body = await retryTextAtCap({ tokens: 1_000 }, { usd: 0, tokens: 1_500 });
    expect(body).toMatch(/retry the item to give it a fresh 1,000 tokens\./);
    expect(body).not.toMatch(/fresh \$/);
  });

  it("names only the dollars for a dollars-only cap", async () => {
    const body = await retryTextAtCap({ usd: 2.5 }, { usd: 3, tokens: 10 });
    expect(body).toMatch(/retry the item to give it a fresh \$2\.50\./);
    expect(body).not.toMatch(/tokens\./);
  });

  it("names both when the cap has both", async () => {
    const body = await retryTextAtCap({ usd: 5, tokens: 250_000 }, { usd: 6, tokens: 10 });
    expect(body).toMatch(/retry the item to give it a fresh \$5\.00 and 250,000 tokens\./);
  });
});

describe("overItemBudget", () => {
  const project = {
    id: "p1",
    factoryLimits: { itemBudget: { usd: 1 } },
  } as unknown as Project;
  const item = { id: "i1", itemBudgetSince: null } as unknown as FactoryItem;

  it("is null without a usage ledger, even with a cap set", () => {
    const ctx = { usage: {} } as unknown as FactoryContext;
    expect(overItemBudget(ctx, project, item)).toBeNull();
  });

  it("is null without a cap", () => {
    const ctx = { usage: { turnsOf: () => [] } } as unknown as FactoryContext;
    const uncapped = { ...project, factoryLimits: { itemBudget: {} } } as unknown as Project;
    expect(overItemBudget(ctx, uncapped, item)).toBeNull();
  });
});
