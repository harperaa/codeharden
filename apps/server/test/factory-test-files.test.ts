import { describe, expect, it } from "vitest";
import { isTestFile } from "../src/services/factory/test-files";

/**
 * The merge checks' `tests` check asks `isTestFile` whether a changed file is a test. A file
 * wrongly taken for a test lets code through without one, so the names that are not tests
 * matter as much as the ones that are (the cases its header lists).
 */

const TESTS = [
  "src/__tests__/a.ts",
  "apps/x/test/y.ts",
  "a.test.ts",
  "a.spec.rb",
  "a.e2e-spec.ts",
  "a.cy.ts",
  "x_test.go",
  "x-test.js",
  "test_x.py",
  "tests.py",
  "conftest.py",
  "OrderServiceTest.java",
  "OrderServiceTests.cs",
  "OrderSpec.scala",
  "App.UnitTests/Foo.cs",
  "integration-tests/a.ts",
];

const NOT_TESTS = [
  "Contest.cs",
  "Latest.java",
  "TestOrder.java",
  "src/test.js",
  "order_unittest.cc",
  "README.test.md",
  "docs/spec.md",
  "src/latest.ts",
];

describe("isTestFile", () => {
  it.each(TESTS)("%s is a test", (path) => {
    expect(isTestFile(path)).toBe(true);
  });

  it.each(NOT_TESTS)("%s is not a test", (path) => {
    expect(isTestFile(path)).toBe(false);
  });
});
