import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ItemOf, Project, UserQuestion } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { questionOf } from "../src/harden/dashboard/questions";
import { HARDEN_SAVE_VISION } from "../src/harden/vision-ask";
import { SetupVision, visionVersion } from "../src/services/factory/setup-vision";
import type { AskOutcome } from "../src/services/sessions/questions";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

/**
 * Every change an agent makes to the vision waits for the person's yes to exactly that text
 * (`src/harden/vision-ask.ts`), over the real factory service and a scripted GitHub. The project
 * is on GitHub, so a save would also push.
 */
const TURN = { sessionId: "s", threadId: "t", turnId: "u" };
/** Made up, in the form of a GitHub token; in two parts so no scanner takes this file for one. */
const TOKEN = `ghp_${"a1B2".repeat(9)}`;

let env: FactoryEnv;
/** The project as it is now, for the setup and the factory alike. */
let project: Project;
let projects: { get: () => Project };
let vision: SetupVision;
let file: string;
let before: string;
let asked: Omit<UserQuestion, "id">[];
/** What comes of the next question; the person says nothing unless a test sets it. */
let outcome: (question: Omit<UserQuestion, "id">) => AskOutcome;
/** The question's item, for an answer that came after the tool returned. */
let item: ItemOf<"user_question"> | undefined;

const pending = (): AskOutcome => ({ status: "pending", requestId: "r1" });
const says =
  (answer: string, by: "user" | "pm" = "user") =>
  (): AskOutcome => ({ status: "answered", answers: { q1: [answer] }, text: answer, by });

beforeEach(() => {
  env = createFactoryEnv();
  project = env.project;
  projects = { get: () => project };
  file = join(env.project.path, ".codeden", "VISION.md");
  before = readFileSync(file, "utf8");
  asked = [];
  outcome = pending;
  item = undefined;
  vision = new SetupVision({
    projects,
    factory: env.factory,
    questions: {
      ask: async (_session, _turn, question) => {
        // Nothing may have happened by the time the person is asked.
        expect(onDisk()).toBe(before);
        expect(env.gh.visionCommits).toEqual([]);
        asked.push(question);
        return outcome(question);
      },
    },
    question: () => item,
  });
});
afterEach(() => env.close());

const onDisk = () => readFileSync(file, "utf8");
const edited = () => before.replace("## Goals\n", "## Goals\n- Share a list by link\n");
const change = (contents: string) =>
  vision.change(env.project.id, { contents, basedOn: visionVersion(before) }, TURN);
const nothingHappened = () => {
  expect(onDisk()).toBe(before);
  expect(env.gh.visionCommits).toEqual([]);
};

describe("an agent's change to the vision", () => {
  it("waits for the person's yes, on a card with the changed lines, then saves and pushes", async () => {
    outcome = says(HARDEN_SAVE_VISION);
    expect(await change(edited())).toMatchObject({ status: "written", unprotected: [] });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.hardenDiff).toContain("\n+- Share a list by link\n");
    expect(asked[0]?.question).toContain("1 line added and 0 lines removed");
    expect(asked[0]?.question).toContain("pull request on GitHub");
    expect(onDisk()).toBe(edited());
    expect(env.gh.visionCommits).toHaveLength(1);
  });

  it("asks the same in every autonomy mode", async () => {
    for (const autonomyMode of [
      "manual",
      "assisted",
      "software_factory",
      "dark_factory",
    ] as const) {
      project = env.updateProject({ autonomyMode });
      expect(await change(edited()), autonomyMode).toEqual({ status: "pending" });
      nothingHappened();
      // Another question for the next mode, not the one that is open.
      item = undefined;
    }
    expect(asked).toHaveLength(4);
  });

  it("changes nothing on a no, words of their own, a dismissal, no answer or another agent's yes", async () => {
    const answers: [string, () => AskOutcome, string][] = [
      ["no", says("Don't save it"), "declined"],
      ["own words", says("yes, but shorter"), "declined"],
      ["dismissed", () => ({ status: "dismissed" }), "declined"],
      ["a project manager", says(HARDEN_SAVE_VISION, "pm"), "declined"],
      ["no answer", pending, "pending"],
    ];
    for (const [what, comes, status] of answers) {
      outcome = comes;
      expect(await change(edited()), what).toMatchObject({ status });
      nothingHappened();
    }
  });

  it("holds a late yes to the text it was given for", async () => {
    await change(edited());
    const [question] = asked;
    if (!question) throw new Error("nothing asked");
    item = {
      id: "ask-r1",
      kind: "user_question",
      status: "completed",
      requestId: "r1",
      questions: [{ ...question, id: "q1" }],
      answers: { q1: [HARDEN_SAVE_VISION] },
      decidedBy: "user",
    };
    expect(await change(`${edited()}\nOne more line.\n`)).toEqual({ status: "pending" });
    nothingHappened();
    expect(asked).toHaveLength(2);
    expect(await change(edited())).toMatchObject({ status: "written" });
    expect(onDisk()).toBe(edited());
  });

  it("saves nothing when the person edited the vision while they were asked", async () => {
    const theirs = `${before}\nMine.\n`;
    outcome = () => {
      writeFileSync(file, theirs);
      return says(HARDEN_SAVE_VISION)();
    };
    await expect(change(edited())).rejects.toMatchObject({ code: "vision_changed" });
    expect(onDisk()).toBe(theirs);
    expect(env.gh.visionCommits).toEqual([]);
  });

  it("keeps the question about protected areas, with the changed lines on its card", async () => {
    const less = before.replace("- payments\n", "");
    outcome = (question) => says(question.options[0]?.label ?? "")();
    expect(await change(less)).toMatchObject({ status: "written" });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.question).toContain("take the protection off");
    expect(asked[0]?.options[0]?.label).toContain("Stop protecting");
    expect(asked[0]?.hardenDiff).toContain("\n-- payments");
  });

  it("shows what can't be seen, and refuses a change too large to show", async () => {
    await change(before.replace("## Goals\n", "## Goals\n- Share\u202E a\u200B list\n"));
    expect(asked[0]?.hardenDiff).toContain("+- Share[U+202E] a[U+200B] list");
    const long = `${before}\n${"A long line of text. ".repeat(3000)}\n`;
    await expect(change(long)).rejects.toMatchObject({ code: "vision_too_large" });
    const many = `${before}\n${Array.from({ length: 5000 }, (_, i) => `${i}`).join("\n")}\n`;
    await expect(change(many)).rejects.toMatchObject({ code: "vision_too_large" });
    expect(asked).toHaveLength(1);
    nothingHappened();
  });

  it("says when line endings or the final newline change, which the lines don't show", async () => {
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");
    const lf = before;
    // Only the first line ends in CRLF, on purpose: a file with mixed line endings.
    const second = lf.indexOf("\n") + 1;
    const mixed = crlf(lf.slice(0, second)) + lf.slice(second);
    const added = "A newline is added at the end of the file.";
    const cases: [string, string, string[]][] = [
      [lf, crlf(lf), ["No line of its text changes.", "change from LF to CRLF."]],
      [crlf(lf), lf, ["No line of its text changes.", "change from CRLF to LF."]],
      [lf, mixed, ["change from LF to mixed CRLF and LF."]],
      [mixed, lf.replace(/\n$/, "\r\n"), ["Some of its line endings (mixed CRLF and LF) change."]],
      [lf.trimEnd(), lf, ["No line of its text changes.", added]],
      [lf.trimEnd(), lf.trimEnd(), [added]],
      [crlf(lf), crlf(lf).trimEnd(), ["change from CRLF to mixed CRLF and LF."]],
      [lf, crlf(edited()), ["1 line added", "change from LF to CRLF."]],
    ];
    const original = before;
    for (const [was, contents, says] of cases) {
      before = was;
      writeFileSync(file, was);
      asked = [];
      await change(contents);
      for (const text of says) expect(asked[0]?.question).toContain(text);
      nothingHappened();
    }
    // Neither is mentioned when neither changes; a save puts a left-out final newline back.
    before = original;
    writeFileSync(file, original);
    asked = [];
    await change(edited().trimEnd());
    expect(asked[0]?.question).not.toMatch(/line endings|newline/);
  });

  it("says that the pull request has the whole file, only where there is one", async () => {
    await change(edited());
    expect(asked[0]?.question).toContain("The pull request contains the whole file");
    project = env.updateProject({ kind: "local", github: null } as never);
    asked = [];
    await change(`${edited()}\nMore.\n`);
    expect(asked[0]?.question).not.toContain("pull request");
  });

  it("asks about a first vision too, with all of it on the card", async () => {
    // The scripted question compares with the file, so this one has its own.
    rmSync(file);
    const first = new SetupVision({
      projects,
      factory: env.factory,
      questions: {
        ask: async (_session, _turn, question) => {
          asked.push(question);
          return pending();
        },
      },
      question: () => undefined,
    });
    const contents = "# Vision\n\n## Goals\n- Add and tick off tasks\n";
    expect(await first.change(env.project.id, { contents }, TURN)).toEqual({ status: "pending" });
    expect(asked[0]?.hardenDiff).toBe(
      "@@ -1,0 +1,4 @@\n+# Vision\n+\n+## Goals\n+- Add and tick off tasks",
    );
    expect(existsSync(file)).toBe(false);
    expect(env.gh.visionCommits).toEqual([]);
  });
});

describe("text that looks like a secret", () => {
  it("is refused before anyone is asked in a GitHub project, without repeating it", async () => {
    outcome = says(HARDEN_SAVE_VISION);
    const url = "https://ada:hunter2hunter2@example.com/x";
    for (const secret of [TOKEN, url, "API_KEY=Zx81Zx81Zx81"]) {
      const text = `${before}\n${secret}\n`;
      const line = text.split("\n").indexOf(secret) + 1;
      const error = await change(text).catch((e: unknown) => e as Error & { code?: string });
      expect(error).toMatchObject({ code: "vision_secret" });
      expect((error as Error).message).toContain(`line ${line}`);
      expect((error as Error).message).not.toContain(secret);
    }
    expect(asked).toEqual([]);
    nothingHappened();
  });

  it("stays the ask's to decide where nothing is pushed", async () => {
    project = env.updateProject({ kind: "local", github: null } as never);
    outcome = says(HARDEN_SAVE_VISION);
    expect(await change(`${before}\n${TOKEN}\n`)).toMatchObject({ status: "written" });
    expect(asked).toHaveLength(1);
    expect(env.gh.visionCommits).toEqual([]);
  });
});

describe("the person's own edits", () => {
  it("are saved and shared as before, without a question", async () => {
    // The vision editor's save, then a page of the app's own (the tutorial).
    await env.factory.putVision(env.project.id, edited());
    expect(onDisk()).toBe(edited());
    expect(env.gh.visionCommits).toHaveLength(1);
    await vision.write(env.project.id, { contents: before, basedOn: visionVersion(edited()) });
    expect(onDisk()).toBe(before);
    expect(env.gh.visionCommits).toHaveLength(2);
    expect(asked).toEqual([]);
  });
});

describe("the Dashboard", () => {
  it("sends a question with changed lines to the inbox, which shows them", () => {
    const question = {
      id: "q1",
      question: "Save this?",
      options: [{ label: HARDEN_SAVE_VISION }, { label: "Don't save it" }],
      multiSelect: false,
      allowFreeText: true,
    };
    const asks = (hardenDiff?: string) =>
      questionOf(
        { kind: "question" } as never,
        {
          id: "i",
          kind: "user_question",
          status: "in_progress",
          requestId: "r",
          questions: [{ ...question, hardenDiff }],
        },
        { role: "orchestrator" } as never,
      );
    expect(asks().recommendation).not.toBeNull();
    expect(asks("@@ -1 +1 @@\n+x")).toMatchObject({
      recommendation: null,
      question: { needsInbox: true },
    });
  });
});
