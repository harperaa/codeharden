import type { FactoryItem, FactoryLimits, Project } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { FactoryContext } from "../src/services/factory/context";
import { failsOnlyWhatMainFails } from "../src/services/factory/inherited-ci";
import { allowance, overItemBudget } from "../src/services/factory/item-budget";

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

describe("allowance", () => {
  const cap = (itemBudget: FactoryLimits["itemBudget"]) => ({ itemBudget });

  it("names dollars only, tokens only, or both", () => {
    expect(allowance(cap({ usd: 5 }))).toBe("$5.00");
    expect(allowance(cap({ tokens: 1_000_000 }))).toBe("1,000,000 tokens");
    expect(allowance(cap({ usd: 2.5, tokens: 250_000 }))).toBe("$2.50 and 250,000 tokens");
  });

  it("is empty without a cap", () => {
    expect(allowance(cap({}))).toBe("");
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
