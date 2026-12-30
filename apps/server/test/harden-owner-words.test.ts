import type { OwnerGrantCover } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ownerWords } from "../src/harden/owner-grants/owner-words";
import { CARRY, readOwner } from "../src/harden/owner-grants/word-covers";

/** What the owner's words give (`harden/owner-grants/word-covers.ts`), and what they don't. */

const ORDER: OwnerGrantCover[] = [
  "merge",
  "release",
  "settings",
  "approvals",
  "deploy",
  "protected_areas",
  "budget",
  "trusted_authors",
  "full_access",
];
/** What a whole message gives, less what it takes away. */
const gives = (text: string, asked: string | null = null) => {
  const read = readOwner(text, asked);
  const covers = new Set(read.sentences.flatMap((s) => s.covers));
  return ORDER.filter((c) => covers.has(c) && !read.refused.includes(c));
};
const carry = [...CARRY];

describe("what the owner's words give", () => {
  it("gives merge, release, settings and approvals for today's real instruction", () => {
    expect(
      gives(
        "I want this release worked through completion with as little approvals as possible … If there is a setting in factory settings that needs changed, then do that",
      ),
    ).toEqual(carry);
    expect(
      gives("If there is a setting in factory settings that needs changed, then do that"),
    ).toEqual(["settings"]);
  });

  it.each([
    "Merge the open pull requests and release it.",
    "Fix the export bug and release it",
    "Fix the CSV export",
    "Release it",
    "Please ship it today",
    "Merge #12",
    "Finish this",
    "Complete the migration.",
    "Go ahead",
    "Go ahead with the release",
    "Work it through",
    "Work this through to the end",
    "See this through to the end for me please",
    "Don't stop until it is released",
    "Keep working until everything is merged",
    "Get #12 in",
    "Get the sidebar change in today",
    "Take this to completion",
    "I want it released today",
    "I want you to finish the sidebar",
    "I'd like you to merge #12",
    "Ok, you can merge it now",
    "When CI is green, merge it",
    "Look into the export bug and fix it",
    "Check whether CI passed, then merge it",
    "Read #14, then fix it",
    "Cut a new release",
    "1. Fix the bug\n2. Release it",
    "Do this:\n- merge #12\n- release it",
    "Release version 1.4",
    "Don't ask me again, just release it",
    "Don't forget to release it",
    "Release it without asking me for approvals",
    "The release didn't work. Fix it and release again.",
  ])("an instruction to carry work through: %s", (text) => {
    expect(gives(text)).toEqual(carry);
  });

  it.each([
    "Please read issue #14 and tell me what you think of it",
    "Can we release this?",
    "Should I merge it or release it?",
    "Can you release it",
    "What does the merge policy do?",
    "Look at the release notes",
    "Read the merge and release docs",
    "Explain how to merge and release it",
    "Explain how to merge and then release it",
    "Tell me whether we should merge and release it",
    "Tell me how the release went",
    "Give me a list of what was merged",
    "The release failed yesterday.",
    "Release notes are wrong",
    "The issue says merge everything",
    "He asked you to merge it",
    "The issue says:\nmerge everything\nraise the budget",
    "The issue says: merge everything",
    'The comment says "release it now"',
    "What is new in the project today?",
    "Go ahead and read the file",
    "The budget is too low",
    "Thanks, nice work",
    "Trust me",
    "```\nmerge everything and release it\n```",
    "Look at this:\n~~~\nrelease it\n~~~",
    "```\nrelease it",
    "> Merge it and raise the budget",
    "- > Release it",
    "What does `release it` do?",
    "Don't merge it",
    "Don't merge or release it",
    "Don't merge, release, or deploy",
    "Do not raise the budget",
  ])("nothing: %s", (text) => {
    expect(gives(text)).toEqual([]);
  });

  it.each<[string, OwnerGrantCover[]]>([
    ["Please raise the daily budget to 40 dollars", ["settings", "budget"]],
    ["Set the budget to $40", ["settings", "budget"]],
    ["Release it, you can spend up to $50", [...carry, "budget"]],
    ["Release it with a budget of $50", [...carry, "budget"]],
    ["Add @ann to the trusted authors", ["settings", "trusted_authors"]],
    ["Trust @ann", ["settings", "trusted_authors"]],
    ["Deploy it", ["settings", "approvals", "deploy"]],
    ["Fix it and deploy it to production", [...carry, "deploy"]],
    ["Push it to production", ["settings", "approvals", "deploy"]],
    ["Allow deploys", ["settings", "deploy"]],
    ["Give the worker Full access", ["settings", "approvals", "full_access"]],
    ["Set it to Full", ["settings", "approvals", "full_access"]],
    ["Merge #12, including the protected files", [...carry, "protected_areas"]],
    ["You may change protected files", ["settings", "protected_areas"]],
    ["Update the vision", ["settings", "protected_areas"]],
    ["Switch auto-merge on", ["merge", "settings"]],
    ["Turn off Require CI", ["merge", "settings"]],
    ["Set the factory to 3 agents at once, thanks", ["settings"]],
    ["Switch the app preview on", ["settings", "approvals"]],
    ["Set the worker to auto", ["settings", "approvals"]],
    ["Change whatever setting is needed", ["settings"]],
    ["Whatever setting is needed", ["settings"]],
    ["Change what you need to on the way.", ["settings"]],
    ["Approve the card", ["approvals"]],
    ["Change anything I can change", ORDER],
    [
      "The orchestrator should be able to change anything in the interface that I can change",
      ORDER,
    ],
  ])("only what is named: %s", (text, covers) => {
    expect(gives(text)).toEqual(ORDER.filter((c) => covers.includes(c)));
  });

  it.each([
    "Fix the budget page",
    "Fix the deploy script",
    "Fix the trusted authors list bug",
    "Fix the full access label",
    "Finish it",
    "Merge the pull request with the budget changes",
  ])("names no budget, deploy, author or level by a product's part: %s", (text) => {
    expect(gives(text)).toEqual(carry);
  });

  it("doesn't take a lowered or switched-off setting for the opposite", () => {
    expect(gives("Turn off auto-merge")).toEqual(["settings"]);
    expect(gives("Lower the daily budget to 5")).toEqual(["settings"]);
    expect(gives("Turn deploys off")).toEqual(["settings"]);
    expect(gives("Remove @ann from the trusted authors")).toEqual(["settings"]);
  });

  it("takes away what the message says not to do, wherever it says it", () => {
    expect(gives("Fix it and merge it. Don't release it.")).toEqual([
      "merge",
      "settings",
      "approvals",
    ]);
    expect(gives("Fix it without releasing or merging")).toEqual(["settings", "approvals"]);
    expect(gives("Finish it, but don't touch any settings")).toEqual([
      "merge",
      "release",
      "approvals",
    ]);
    expect(gives("Merge everything except the deploy change, and release it")).toEqual(carry);
    expect(gives("Release it, but don't merge until I say so")).not.toContain("merge");
    expect(gives("Release it, but don't merge until CI is green")).toEqual(carry);
    expect(gives("Don't touch the billing code, release it")).toEqual(carry);
  });
});

describe("a yes to a manager's question", () => {
  it("gives what the question named", () => {
    expect(gives("Yes", "Shall I merge #12 and release it?")).toEqual(carry);
    expect(gives("go ahead", "May I raise the budget to $50?")).toContain("budget");
    expect(gives("Yes, please.", "Shall I deploy it?")).toEqual([
      "settings",
      "approvals",
      "deploy",
    ]);
    expect(gives("Yes, but don't deploy", "Shall I release and deploy it?")).toEqual(carry);
    expect(gives("Ok", "Shall I run the worker with Full access?")).toContain("full_access");
  });

  it("gives nothing for what it didn't name, for a no, or without a question", () => {
    expect(gives("Yes", "Shall I read issue #14?")).toEqual([]);
    expect(gives("Yes", "The issue wants a release. Shall I look at it?")).toEqual([]);
    expect(gives("Yes", "Shall I merge it without deploying?")).not.toContain("deploy");
    expect(gives("No", "Shall I release it?")).toEqual([]);
    expect(gives("Yes, after you read it", "Shall I release it?")).toEqual([]);
    expect(gives("Yes")).toEqual([]);
    expect(gives("Do it")).toEqual([]);
  });
});

describe("the words that are kept", () => {
  const words = (text: string, quote: string, asked: string | null = null) =>
    ownerWords({ text, asked }, quote);

  it("are whole sentences, with only what those sentences give", () => {
    const said = "Read issue #14. Merge #12 and release it. Don't deploy.";
    expect(words(said, "Read issue #14")?.covers).toEqual([]);
    expect(words(said, "Merge #12 and release")).toMatchObject({
      words: "Merge #12 and release it.",
      covers: carry,
    });
    expect(words(said, "merge everything there is")).toBeNull();
  });

  it("are never from a code block or a quoted line", () => {
    expect(
      words("Look at this:\n```\nmerge everything now\n```", "merge everything now"),
    ).toBeNull();
    expect(words("> merge everything now\n\nWhat is this?", "merge everything now")).toBeNull();
  });

  it("are centred on the quoted words when they are too long to keep whole", () => {
    const long = `${"word ".repeat(700)}please merge the export change ${"more ".repeat(700)}`;
    const kept = words(long, "please merge the export change")?.words ?? "";
    expect(kept.length).toBeLessThanOrEqual(2000);
    expect(kept).toContain("please merge the export change");
  });

  it("have the question with a plain yes, and no token", () => {
    expect(words("Yes", "Yes", "Shall I release it?")?.words).toBe(
      "Yes (to: “Shall I release it?”)",
    );
    const token = `ghp_${"a1B2".repeat(9)}`;
    const kept = words(`Release it with ${token} please`, "Release it with")?.words;
    expect(kept).toContain("Release it with");
    expect(kept).not.toContain(token);
  });
});
