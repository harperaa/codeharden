import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VISION_TEMPLATE } from "../src/services/factory/vision";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * Issue #403: the docs pipeline skips the independent review only for documentation. A docs
 * item whose PR changes a manifest, a lock file, a CI workflow or a test (even deleting one) is
 * reviewed like any other PR, so auto-merge never lands it on CI alone.
 */

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, enable } = factorySteps(() => env);

/** A docs item, waiting for an agent (the docs pipeline has no analyze step). */
function docsItem() {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: "issue:5",
    title: "Document the setup",
    summary: "The setup guide is out of date",
    source: "issue",
    stage: "backlog",
    type: "docs",
    investigation: null,
    score: null,
    acceptanceCriteria: ["The guide matches the setup"],
    issue: { number: 5, url: "https://github.com/acme/app/issues/5", title: "Document the setup" },
  });
}

/**
 * The software factory with auto-merge on builds a docs item whose PR changes `files`. The
 * vision doesn't list CI workflows or licensing as protected (a user may take the template's
 * entries out), so the review is what stands between a workflow change and the merge, and
 * license files are protected whatever the vision says.
 */
async function build(files: string[]) {
  env = createFactoryEnv();
  const vision = join(env.project.path, env.project.visionPath);
  writeFileSync(
    vision,
    VISION_TEMPLATE.replace("- `.github/workflows/**`\n", "")
      .replace("- `LICENSE`\n", "")
      .replace("- licensing\n", ""),
  );
  await enable("software_factory", { autoMerge: true });
  const created = docsItem();
  await tick();
  const builder = item(created.id).builderSessionId as string;
  env.gh.openPr({ sessionId: builder, title: "Document the setup", files, checks: "success" });
  await env.setStatus(builder, "idle");
  await tick();
  await tick();
  return created.id;
}

const reviewCheck = (id: string) => item(id).checks.find((c) => c.name === "review");

describe("the docs pipeline with auto-merge on", () => {
  // Issue #405: MDX runs its JSX and imports when a docs site builds, and an SVG can carry
  // scripts and event handlers, so neither skips the review.

  // Issue #405: licensing goes to a person, like `.codeden/`, whatever the vision lists.
  it.each(["LICENSE.md", "LICENSE", "LICENSE.txt", "COPYING", "NOTICE", "packages/x/LICENSE.md"])(
    "escalates a change to %s and never merges it",
    async (file) => {
      const id = await build(["docs/guide.md", file]);
      expect(env.gh.merges).toEqual([]);
      expect(reviewCheck(id)?.state).not.toBe("skipped");
      expect(item(id).stage).toBe("escalated");
      expect(item(id).reason).toMatch(/protected areas/);
      expect(item(id).reason).toContain(`${file} (the project's license terms)`);
    },
  );
});
