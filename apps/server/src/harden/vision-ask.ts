import { createHash } from "node:crypto";
import { redactAndCount, unseenMarked } from "@codeden/contracts";
import { structuredPatch } from "diff";
import { badRequest, forbidden } from "../services/errors";
import type { Proposal } from "../services/factory/setup-agreement";
import { KEYS } from "../services/factory/setup-secrets";

/**
 * What CodeHarden adds to an agent's change of a project's vision
 * (`docs/harden/UPSTREAM-DEVIATIONS.md`). As upstream, it is saved without a question in a turn the
 * person's own message started, and one that drops or narrows a protected area waits for their yes.
 * Here that yes is to exactly that text, on a card with every changed line, and in a GitHub project
 * a text that looks like it holds a secret is refused. What the person writes themselves, in the
 * vision editor or the tutorial, doesn't come through here.
 */

/** What the agents read about it, in the tool's description and the guide. */
export const HARDEN_VISION_ASKS =
  "A save that keeps every protected area asks nothing, so save only what the user agreed to in the chat. The card for one that doesn't shows every changed line, and nothing is saved, or sent to GitHub, until they say yes to it. In a GitHub project, a text with anything that looks like a key, a token or a password is refused.";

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

/** Whether an agent's change asks the person first: it drops or narrows a protected area. */
export function hardenVisionAsks({ lost }: Pick<VisionPlanShape, "lost">): boolean {
  return lost.globs.length + lost.topics.length > 0;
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
 * The card for a change that protects less: upstream's own question (`losing`) with every changed
 * line. A yes covers this exact text over the vision as it is now.
 */
export function hardenVisionProposal<T extends VisionPlanShape>(
  plan: T,
  project: ProjectShape,
  losing: (plan: T, project: ProjectShape) => Proposal,
): Proposal {
  const { projectId, before, contents } = plan;
  const was = before.exists ? before.contents : "";
  const { diff, added, removed } = changedLines(was, contents);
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
  const { question, ...upstream } = losing(plan, project);
  const text = [question.question, `The whole change: ${changes}`, ...github].join(" ");
  return {
    ...upstream,
    key,
    question: { ...question, question: text, hardenDiff: diff || undefined },
  };
}
