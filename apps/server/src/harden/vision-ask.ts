import { createHash } from "node:crypto";
import { redactAndCount, unseenMarked } from "@codeden/contracts";
import { structuredPatch } from "diff";
import { badRequest, forbidden } from "../services/errors";
import type { Proposal } from "../services/factory/setup-agreement";
import { quoted, quotedFolder } from "../services/factory/setup-card";
import { KEYS } from "../services/factory/setup-secrets";

/**
 * Every change an agent makes to a project's vision waits for the person's own yes to exactly that
 * text (`docs/harden/UPSTREAM-DEVIATIONS.md`). Upstream asks only when a protected area is lost;
 * that question stays as it is and is asked on the same card. Nothing is saved, committed or sent
 * to GitHub before the yes. What the person writes themselves, in the vision editor or the
 * tutorial, doesn't come through here.
 */

/** The answer that saves a vision which protects as much as before. */
export const HARDEN_SAVE_VISION = "Save this vision";

/** What the agents read about it, in the tool's description and the guide. */
export const HARDEN_VISION_ASKS =
  "Every save of a vision asks the user, in every project and mode: CodeDen shows them a card with the changed lines, and nothing is saved, or sent to GitHub, until they say yes to it. A `pending` or `declined` result means nothing was saved. In a GitHub project, a text with anything that looks like a key, a token or a password is refused.";

/** A change too large to read on a card is the person's to make, never shown cut short. */
const DIFF_MAX = 40_000;
/** Lines added and removed that are looked for before a change counts as too large. */
const EDITS_MAX = 2_000;

/** What `SetupVision` worked out about a write, by shape. */
interface VisionPlanShape {
  projectId: string;
  contents: string;
  before: { exists: boolean; contents: string };
  lost: { globs: readonly string[]; topics: readonly string[] };
}

interface ProjectShape {
  kind: string;
  name: string;
  path: string;
}

const ANY_KEY = new RegExp(KEYS);
const looksSecret = (text: string) => ANY_KEY.test(text) || redactAndCount(text).count > 0;

/**
 * An agent's plan as it is, or refused: saving in a GitHub project also pushes the text, so there
 * it may hold nothing the secret checks of the setup and of the exports would flag. Checked before
 * the person is asked and again on their yes. Names the lines, never what is on them.
 */
export function hardenVisionPlan<T extends { contents: string }>(
  plan: T,
  project: Pick<ProjectShape, "kind">,
): T {
  if (project.kind !== "github" || !looksSecret(plan.contents)) return plan;
  const lines = plan.contents.split("\n").flatMap((line, i) => (looksSecret(line) ? [i + 1] : []));
  const where =
    lines.length === 0
      ? ""
      : ` (line ${lines.slice(0, 5).join(", ")}${lines.length > 5 ? ` and ${lines.length - 5} more` : ""})`;
  throw forbidden(
    `The vision has what looks like a key, a token or a password${where}, and saving it in a GitHub project also pushes it there. Nothing was saved or pushed. Take it out, then try again.`,
    "vision_secret",
  );
}

/** The changed lines with a few around them, everything unseen in them by its number. */
function changedLines(before: string, after: string) {
  const text = (t: string) => {
    const lf = t.replaceAll("\r\n", "\n");
    return lf === "" || lf.endsWith("\n") ? lf : `${lf}\n`;
  };
  const patch = structuredPatch("", "", text(before), text(after), undefined, undefined, {
    context: 3,
    maxEditLength: EDITS_MAX,
  });
  const hunks = patch?.hunks ?? null;
  const lines = hunks?.flatMap((hunk) => [
    `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    ...hunk.lines.map(unseenMarked),
  ]);
  const diff = lines?.join("\n");
  if (!hunks || diff === undefined || diff.length > DIFF_MAX) {
    throw badRequest(
      "The change is too large for the user to read on a card, so nothing was saved. Make it smaller, or ask them to save the text themselves on the project's Vision page.",
      "vision_too_large",
    );
  }
  const starting = (sign: string) =>
    hunks.reduce((sum, hunk) => sum + hunk.lines.filter((l) => l.startsWith(sign)).length, 0);
  return { diff, added: starting("+"), removed: starting("-") };
}

/** How a text ends its lines, and each of its line ends in order. */
function lineEnds(text: string) {
  const ends = text.match(/\r?\n/g) ?? [];
  const crlf = ends.filter((end) => end === "\r\n").length;
  const kind = crlf === 0 ? "LF" : crlf === ends.length ? "CRLF" : "mixed CRLF and LF";
  return { kind, ends: ends.join("") };
}

/** What changes in how the lines end, which the changed lines don't show. */
function endingChanges(before: string, contents: string): string[] {
  if (before === "") return [];
  // A save ends the file with an LF when it has no final newline (`writeVision`), so one can only
  // be added.
  const newline = before.endsWith("\n") ? [] : ["A newline is added at the end of the file."];
  const was = lineEnds(before);
  const now = lineEnds(contents.endsWith("\n") ? contents : `${contents}\n`);
  if (was.ends === "") return newline;
  if (was.kind !== now.kind) {
    return [`Its line endings change from ${was.kind} to ${now.kind}.`, ...newline];
  }
  // Both mixed: which line has which ending can differ.
  const moved = was.kind !== "LF" && was.kind !== "CRLF" && was.ends !== now.ends;
  return moved ? ["Some of its line endings (mixed CRLF and LF) change.", ...newline] : newline;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const count = (n: number) => `${n} line${n === 1 ? "" : "s"}`;

/**
 * The card for an agent's change: the changed lines, and upstream's own question (`losing`) when
 * the text also protects less. A yes covers this exact text over the vision as it is now.
 */
export function hardenVisionProposal<T extends VisionPlanShape>(
  plan: T,
  project: ProjectShape,
  losing: (plan: T, project: ProjectShape) => Proposal,
): Proposal {
  const { projectId, before, contents, lost } = plan;
  const was = before.exists ? before.contents : "";
  const { diff, added, removed } = changedLines(was, contents);
  const upstream = lost.globs.length + lost.topics.length > 0 ? losing(plan, project) : null;
  const key = JSON.stringify([projectId, before.exists, digest(was), digest(contents)]);
  const changes = [
    diff
      ? `${count(added)} added and ${count(removed)} removed, all shown below.`
      : "No line of its text changes.",
    ...endingChanges(was, contents),
  ].join(" ");
  // The card compares with the file here; the pull request compares with the one on GitHub.
  const github =
    project.kind === "github"
      ? [
          "Saving it also opens or updates a pull request on GitHub, which you merge. The pull request contains the whole file, so also anything in it that isn't on GitHub yet.",
        ]
      : [];
  const card = { header: "Vision", multiSelect: false, allowFreeText: true };
  const hardenDiff = diff || undefined;
  if (upstream) {
    const question = [upstream.question.question, `The whole change: ${changes}`, ...github];
    return {
      ...upstream,
      key,
      question: { ...upstream.question, question: question.join(" "), hardenDiff },
    };
  }
  const name = quoted(project.name);
  return {
    projectId,
    key,
    yes: HARDEN_SAVE_VISION,
    question: {
      ...card,
      question: [
        before.exists
          ? `Save this change to the vision of the project ${name}?`
          : `Save this as the vision of the project ${name}?`,
        changes,
        "The factory and its agents work from the vision.",
        ...github,
        `The project's folder is ${quotedFolder(project.path)}.`,
      ].join(" "),
      options: [
        { label: HARDEN_SAVE_VISION, description: "Saves exactly this change" },
        { label: "Don't save it", description: "The vision stays as it is" },
      ],
      hardenDiff,
    },
  };
}
