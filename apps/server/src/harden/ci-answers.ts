import type { GithubPr } from "@codeden/contracts";
import type { AppServices } from "../services/container";
import { errorMessage } from "../services/errors";
import { GithubRateLimitError } from "../services/github/client";
import {
  CI_SETTLED_MS,
  type CiPassed,
  checksOutcome,
  hardenWithoutVerification,
} from "./ci-checks";

/**
 * The last answer of `CiPassed` for each open pull request, for those who can't wait for GitHub:
 * the Dashboard's merge rule and the Verification page. One answer for both, so they can't
 * disagree. It is asked in the background (`ci-wake.ts`'s timer), only for a head whose checks
 * have all finished without a failure, and holds for exactly those checks.
 */

/** Pull requests asked about in one pass at most; the rest wait for the next, half a minute later. */
const ASKED_PER_PASS = 4;
/** How long a "not passed" is left alone once it was asked twice. */
const NOT_PASSED_MS = 5 * 60_000;

interface Answer {
  /** The head and its checks the answer is about. */
  about: string;
  /** Null: asked, and GitHub couldn't say. */
  passed: boolean | null;
  at: number;
  asked: number;
}

const keyOf = (pr: GithubPr) => `${pr.projectId}:${pr.number}`;

/** What the answer depends on: the head, its base and every check but verification's own. */
function aboutOf(pr: GithubPr): string {
  const { checks } = hardenWithoutVerification(pr).checks;
  const states = checks.map((c) => `${c.name}:${c.status}:${c.conclusion}`).sort();
  return JSON.stringify([pr.headSha, pr.baseBranch, ...states]);
}

export class CiAnswers {
  private readonly answers = new Map<string, Answer>();

  /** Whether CI passed on the pull request's head as it stands; null when it isn't known. */
  of(pr: GithubPr): boolean | null {
    const answer = this.answers.get(keyOf(pr));
    return answer?.about === aboutOf(pr) ? answer.passed : null;
  }

  /** Ask about the open pull requests that need it, those asked longest ago first. */
  async refresh(
    open: readonly GithubPr[],
    ci: Pick<CiPassed, "count">,
    now: () => number,
    log: (message: string) => void = () => {},
  ): Promise<void> {
    const keys = new Set(open.map(keyOf));
    for (const key of this.answers.keys()) if (!keys.has(key)) this.answers.delete(key);
    const lastAsked = (pr: GithubPr) => this.answers.get(keyOf(pr))?.at ?? 0;
    const due = open
      .filter((pr) => this.due(pr, now()))
      .sort((a, b) => lastAsked(a) - lastAsked(b))
      .slice(0, ASKED_PER_PASS);
    for (const pr of due) {
      const about = aboutOf(pr);
      const before = this.answers.get(keyOf(pr));
      const asked = (before?.about === about ? before.asked : 0) + 1;
      let passed: boolean | null = null;
      let limited = false;
      try {
        passed = (await ci.count(pr)) !== null;
      } catch (error) {
        limited = error instanceof GithubRateLimitError;
        log(`checks of PR #${pr.number}: ${errorMessage(error)}`);
      }
      this.answers.set(keyOf(pr), { about, passed, at: now(), asked });
      if (limited) return;
    }
  }

  private due(pr: GithubPr, now: number): boolean {
    if (checksOutcome(hardenWithoutVerification(pr)) !== "quiet") return false;
    const answer = this.answers.get(keyOf(pr));
    if (answer?.about !== aboutOf(pr)) return true;
    if (answer.passed) return false;
    // Without a list of checks, the same result must be read twice, this long apart.
    return now - answer.at >= (answer.asked < 3 ? CI_SETTLED_MS : NOT_PASSED_MS);
  }
}

const kept = new WeakMap<AppServices, CiAnswers>();

/** The app's answers, made on first use. */
export function ciAnswersOf(s: AppServices): CiAnswers {
  let answers = kept.get(s);
  if (!answers) {
    answers = new CiAnswers();
    kept.set(s, answers);
  }
  return answers;
}
