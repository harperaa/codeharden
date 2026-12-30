import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type FactoryLimits, FactoryLimits as Limits, parseVision } from "@codeden/contracts";
import { ServiceError } from "../../errors";

/**
 * What the tutorial starts with (§13): the little to-do app in `templates/tutorial-app`, how it is
 * started, and the factory's settings for it. Plain HTML, CSS and JavaScript with a check of its
 * own (`node --test`) and no CI, so a change goes from the request to the running app in minutes.
 */

export const APP_NAME = "Little list";
export const APP_DESCRIPTION = "A to-do list that stays small.";
export const APP_FOLDER = "little-list";

/** What starts the app. It runs on the person's yes to the offer, so only exactly this does. */
export const APP_COMMAND = "node dev-server.mjs";

/** Whether a launch plan is the app's own: its command, from its folder, installing nothing. */
export const startsTheApp = (plan: { command: string; cwd: string; setup: string[] }) =>
  plan.command === APP_COMMAND && plan.cwd === "." && plan.setup.length === 0;

const PROJECT_CONFIG = `${JSON.stringify({ devServer: APP_COMMAND, checks: ["node --test"] }, null, 2)}\n`;

/** Shown in the offer: enough for a change and the scout's first find, and low. */
export const DAILY_BUDGET_USD = 5;
/** Roughly the whole tutorial, most of it waiting for the agents. Never timed with real ones. */
export const MINUTES = { from: 20, upTo: 30 };

/**
 * What it may use. The daily budget only keeps new work from starting, so the cap per piece of
 * work bounds what is under way when it is reached. Both are also in tokens, since the turns of an
 * agent without a known price count as $0 and dollars alone would never stop it.
 *
 * Every agent's tokens count, so whichever limit is reached first holds, and the offer names both.
 * The tokens match the dollars at the prices of the largest models: more than nine tenths of an
 * agent's tokens are cached reads, which count too, so by the price table (`usage/prices.ts`) a
 * million costs about $0.50 to $0.70. 10 million are $5 to $7 then, and 6 million $3 to $4. With a
 * cheaper model the tokens come first. A small change in this app, with its plan, build and review,
 * should take 3 to 5 million; that is an estimate, not measured with real agents.
 */
export const DAILY_TOKENS = 10_000_000;
/** One agent works at a time, so this is also what a day can cost on top of its budget. */
export const PER_WORK = { usd: 3, tokens: 6_000_000 };

export const LIMITS: FactoryLimits = Limits.parse({
  dailyBudget: { usd: DAILY_BUDGET_USD, tokens: DAILY_TOKENS },
  itemBudget: PER_WORK,
  // One agent after the other: cheaper, and easier to follow the first time.
  maxConcurrentSessions: 1,
  // Said in the offer. Every check still has to pass, the review by another agent included.
  autoMerge: true,
});

/** The pipeline as it always is, without what a first look doesn't need. */
export const TUNING = {
  // The template has no workflows. Checks that do report still gate the merge.
  requireCi: false,
  maxReviewRounds: 2,
  learnFromReviews: false,
  spotCheckPercent: 0,
  // The scout looks by itself, finds one thing at a time and never gets ahead.
  minBacklog: 1,
  discoveryPerRound: 0,
  maxIssuesPerRound: 1,
} as const;

function templateDir(): string {
  const here = import.meta.dirname;
  const found = [
    // Beside the bundle, and in the repository.
    resolve(here, "templates/tutorial-app"),
    resolve(here, "../../../../templates/tutorial-app"),
  ].find((dir) => existsSync(dir));
  if (!found) throw new ServiceError(500, "template_missing", "The tutorial's app is missing.");
  return found;
}

const FILES = [
  "index.html",
  "style.css",
  "app.js",
  "list.js",
  "dev-server.mjs",
  "tests/list-test.mjs",
  "README.md",
  "VISION.md",
];

/** The app's files by their path in the project, as `FactorySetupService.createApp` takes them. */
export function appFiles(): Record<string, string> {
  const dir = templateDir();
  const read = (file: string) => readFileSync(join(dir, file), "utf8").replaceAll("\r\n", "\n");
  return {
    ...Object.fromEntries(FILES.map((file) => [file, read(file)])),
    ".codeden/project.json": PROJECT_CONFIG,
  };
}

/** The goals of a vision, in its order. */
export const goalsOf = (vision: string): string[] => parseVision(vision).goals;

/** The vision with one more goal, the first of its list; the rest stays as it is written. */
export function withGoal(vision: string, goal: string): string {
  const heading = /^##[ \t]+goals[ \t]*\r?\n/im;
  const line = `- ${goal.replace(/^[-*]\s+/, "")}\n`;
  return heading.test(vision)
    ? vision.replace(heading, (found) => `${found}${line}`)
    : `${vision.trimEnd()}\n\n## Goals\n${line}`;
}
