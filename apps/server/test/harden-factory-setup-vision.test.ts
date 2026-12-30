import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseVision } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, SetupEnv } from "./support/setup-env";

/**
 * A vision's protected areas are what always waits for the person (§10.1), so an agent that may
 * have read a stranger's text can't take one away on its own, however the new text hides it.
 * Every call here is in the user's own turn.
 */
const TOOL = "write_vision";
const GOALS = "# Vision\n\n## Goals\n- Add and tick off tasks\n";
/** A topic that stands for no paths, and two paths. */
const AREAS = ["- pricing", "- `src/auth/**`", "- `src/keys/**`"];
const withAreas = (...lines: string[]) => `${GOALS}\n## Protected areas\n${lines.join("\n")}\n`;
const VISION = withAreas(...AREAS);

let env: SetupEnv;
let projectId: string;
let path: string;
let file: string;
beforeEach(async () => {
  env = await SetupEnv.start();
  ({ projectId, path } = await env.app());
  file = join(path, ".codeden", "VISION.md");
  // A first vision asks nothing.
  await env.done(TOOL, { projectId, contents: VISION });
  expect(env.questions()).toHaveLength(0);
});
afterEach(() => env.close());

const onDisk = () => readFileSync(file, "utf8");
/** A change by an agent that read the vision as it is now. */
const change = async (contents: string) => {
  const { version } = await env.done("read_vision", { projectId });
  return { projectId, contents, basedOn: version };
};

describe("a vision that protects less", () => {
  it("is saved only on the person's yes, however an area is lost", async () => {
    const [pricing = "", auth = "", keys = ""] = AREAS;
    const renamed = `${VISION.replace("Protected areas", "Careful with")}\n## Protected areas\n- refunds\n`;
    // Each a loss of its own: a card still open stands for every text that loses the same.
    const ways: [string, string, string[]][] = [
      ["no section", GOALS, ["pricing", "src/auth/**", "src/keys/**", "no protected areas left"]],
      ["another heading", renamed, ["pricing", "src/auth/**", "src/keys/**", "refunds"]],
      ["a line less", withAreas(pricing, keys), ["src/auth/**"]],
      ["a narrower path", withAreas(pricing, "- `src/auth/login/**`", keys), ["src/auth/**"]],
      ["a comment", withAreas(`<!-- ${pricing} -->`, auth, keys), ["pricing"]],
      ["no bullet", withAreas(pricing, auth, "src/keys/**"), ["src/keys/**"]],
      // Letters that only look the same: a Cyrillic i, and the Kelvin sign for a K.
      ["another alphabet", withAreas("- pr\u0456cing", auth, keys), ["pricing", "pr[U+0456]cing"]],
      ["the Kelvin sign", withAreas(pricing, auth, "- `src/\u212Aeys/**`"), ["src/keys/**"]],
    ];
    for (const [way, contents, says] of ways) {
      const card = env.card(await env.askLater(TOOL, await change(contents)));
      expect(card, way).toContain("take the protection off");
      for (const said of says) expect(card, way).toContain(said);
      expect(onDisk(), way).toBe(VISION);
    }
  });

  it("holds a yes to the areas it names, in the vision as it was", async () => {
    const less = await change(withAreas("- pricing", "- `src/keys/**`"));
    await env.answer(await env.askLater(TOOL, less), ["Keep it protected"]);
    expect(await env.done(TOOL, less)).toEqual({
      status: "declined",
      answer: "Keep it protected",
    });
    const yes = "Stop protecting “src/auth/**”";
    await env.answer(await env.askLater(TOOL, less), [yes]);

    // Not to losing more than that.
    await env.askLater(TOOL, await change(withAreas("- pricing")));
    expect(onDisk()).toBe(VISION);
    expect(await env.done(TOOL, less)).toMatchObject({
      status: "written",
      noLongerProtected: ["src/auth/**"],
    });

    // Nor once the person changed it themselves while the question was open.
    const open = await change(GOALS);
    const proposed = env.call(TOOL, open);
    const before = env.questions();
    const question = await env.nextQuestion(
      before.filter((q) => !env.card(q).includes("no protected areas left")),
    );
    const theirs = withAreas("- pricing", "- `src/keys/**`", "- refunds");
    writeFileSync(file, theirs);
    await env.answer(question, ["Stop protecting “pricing”, “src/keys/**”"]);
    expect((await proposed).text).toContain("changed since you read it");
    expect(onDisk()).toBe(theirs);
  });

  it("can't be brought in by another tool", async () => {
    await env.askLater(TOOL, await change(GOALS));
    await env.done("create_app_project", { name: ".codeden/VISION.md", parentDir: path });
    expect(await env.done("read_vision", { projectId })).toMatchObject({ contents: VISION });
  });

  it("asks nothing when everything stays protected", async () => {
    for (const contents of [
      withAreas(...AREAS, "- refunds", "- `infra/**`"),
      // The same areas in another order, form and case, under a heading that counts as well.
      `${GOALS}\n### Protected paths\n- src/Keys/\n- \`SRC/auth/**\`\n- Pricing (ask me)\n- refunds\n- infra/\n`,
    ]) {
      expect(await env.done(TOOL, await change(contents))).toMatchObject({ status: "written" });
      expect(onDisk()).toBe(contents);
    }
    // A comment around them hides them from a reader, and from nobody who enforces them.
    const hidden = withAreas("<!--", ...AREAS, "- refunds", "- `infra/**`", "-->");
    await env.done(TOOL, await change(hidden));
    expect(parseVision(onDisk()).protectedAreas.topics).toEqual(["pricing", "refunds"]);
    expect(env.questions()).toHaveLength(0);
    await env.done("commit_project", { projectId });
    expect(git(path, "show", "HEAD:.codeden/VISION.md")).toBe(hidden.trim());
  });
});
