import { HARDEN_REQUIRE_CI_LABEL, isFactoryMode, type Project } from "@codeden/contracts";
import { conflict } from "../services/errors";
import type { FactoryService } from "../services/factory/factory-service";
import type { FactoryPr } from "../services/factory/github-port";
import {
  type AgreementDeps,
  Agreements,
  type AskingTurn,
  type Proposal,
} from "../services/factory/setup-agreement";
import { quoted, quotedFolder } from "../services/factory/setup-card";
import type { ProjectService } from "../services/projects/project-service";

/**
 * A factory whose project has no CI (`docs/harden/UPSTREAM-DEVIATIONS.md`, row 9). A new app
 * starts without a workflow and "Require CI" is on, so its first pull request would stop
 * (`factory-ci.ts`). The guided setup says so once the factory is on, and the person picks a way
 * out on a card: CI as the factory's first issue, or "Require CI" off for this project. Nothing
 * is written to their repository here, and only their own answer turns the setting off.
 */

export const HARDEN_ADD_CI = "Add a CI workflow first";
export const HARDEN_CI_OFF = `Turn off "${HARDEN_REQUIRE_CI_LABEL}" for this project`;

/** For the agent that sets the factory up, in `factory_setup_status` and `set_autonomy_mode`. */
export const HARDEN_MISSING_CI_NOTICE = `This project has no CI workflow and "${HARDEN_REQUIRE_CI_LABEL}" is on, so its pull requests will stop instead of getting ready to merge. Say so in plain words (CI: checks GitHub runs on every pull request), then call choose_missing_ci before the first change is filed: it shows the user a card with the two ways out. Don't ask again when they already chose to add CI.`;

/** What the agent does after "add CI". */
export const HARDEN_ADD_CI_NEXT =
  "Nothing was changed yet. Have this filed as the factory's first issue (a PM: create_issue with requested: true; the orchestrator: pass it to the project's PM): a GitHub Actions workflow in .github/workflows/ that runs the project's checks on pull requests and on pushes to the default branch, and passes while there is little to check yet. The factory builds it, and its pull request runs the new workflow itself. Tell the user that this pull request may need them to merge it, even with auto-merge on: the starter vision protects .github/workflows/**. File other changes once it has merged: until then they stop for want of CI.";

/** A pull request as the factory opens them, before any exists: does CI apply to it? */
const NEXT_PR: FactoryPr = {
  ref: { number: 0, url: "", state: "open" },
  title: "",
  body: "",
  headSha: null,
  headBranch: "codeden/next",
  checks: "none",
  failedChecks: [],
  mergeable: "mergeable",
  mergeState: "clean",
  additions: 0,
  deletions: 0,
  files: [],
};

export type HardenCiChoice =
  | { status: "turned_off" }
  | { status: "add_ci"; next: string }
  | { status: "declined"; answer: string | null }
  | { status: "pending" };

export interface HardenSetupCiDeps extends AgreementDeps {
  projects: Pick<ProjectService, "get">;
  factory: Pick<FactoryService, "ctx" | "setMode">;
}

/** The card, in the chat and the inbox. */
export function missingCiQuestion(project: Pick<Project, "id" | "name" | "path">): Proposal {
  return {
    projectId: project.id,
    key: JSON.stringify([project.id, "require_ci_off"]),
    yes: HARDEN_CI_OFF,
    question: {
      header: "No CI yet",
      question: `The project ${quoted(project.name)} has no CI workflow, the checks GitHub runs on every pull request, and "${HARDEN_REQUIRE_CI_LABEL}" is on. So every pull request of its factory will stop and wait for you. What should happen? The project's folder is ${quotedFolder(project.path)}.`,
      options: [
        {
          label: HARDEN_ADD_CI,
          description:
            "It becomes the factory's first issue, and comes back as a pull request. That one may wait for you to merge it, even with auto-merge on, because the starter vision protects workflow files",
        },
        {
          label: HARDEN_CI_OFF,
          description:
            "Pull requests can merge before any check has reported, even if you add CI later. Turn it on again in the factory settings once you have CI",
        },
        { label: "Not now", description: "Nothing changes: pull requests stop until you decide" },
      ],
      multiSelect: false,
      allowFreeText: true,
    },
  };
}

export class HardenSetupCi {
  private readonly agreements: Agreements;

  constructor(private readonly deps: HardenSetupCiDeps) {
    this.agreements = new Agreements(deps);
  }

  /**
   * Whether the factory is on, requires CI, and no CI would run on its next pull request. It asks
   * what the factory itself asks, so both agree. When GitHub can't say, this says no.
   */
  async isMissing(projectId: string): Promise<boolean> {
    const project = this.deps.projects.get(projectId);
    const { ctx } = this.deps.factory;
    if (project.kind !== "github" || !isFactoryMode(project.autonomyMode)) return false;
    if (!ctx.store.loopOrNew(projectId, ctx.now()).tuning.requireCi) return false;
    const expected = await ctx.github.ciExpectation(projectId, NEXT_PR).catch(() => "unknown");
    return expected === "absent";
  }

  /** What a setup tool adds to its answer: the notice, or nothing. */
  async notice(projectId: string): Promise<{ ci?: string }> {
    return (await this.isMissing(projectId)) ? { ci: HARDEN_MISSING_CI_NOTICE } : {};
  }

  private async assertMissing(projectId: string): Promise<void> {
    if (await this.isMissing(projectId)) return;
    throw conflict(
      `There is nothing to choose: the factory is off, "${HARDEN_REQUIRE_CI_LABEL}" is off, the project has CI, or GitHub couldn't say.`,
      "ci_not_missing",
    );
  }

  private async setOff(projectId: string): Promise<void> {
    const mode = this.deps.projects.get(projectId).autonomyMode;
    await this.deps.factory.setMode(projectId, { mode, tuning: { requireCi: false } });
  }

  /** Off without a card: the person's own words name it (`owner-grants/factory-asks.ts`). */
  async turnOff(projectId: string): Promise<HardenCiChoice> {
    await this.assertMissing(projectId);
    await this.setOff(projectId);
    return { status: "turned_off" };
  }

  /** Ask the person which way out, and turn "Require CI" off on their own answer to that. */
  async choose(projectId: string, turn: AskingTurn, signal?: AbortSignal): Promise<HardenCiChoice> {
    await this.agreements.before(projectId, () => this.assertMissing(projectId));
    const proposal = missingCiQuestion(this.deps.projects.get(projectId));
    const decided = await this.agreements.decide(proposal, turn, signal, () =>
      this.setOff(projectId),
    );
    if (decided.status === "done") return { status: "turned_off" };
    if (decided.status === "declined" && decided.answer === HARDEN_ADD_CI)
      return { status: "add_ci", next: HARDEN_ADD_CI_NEXT };
    return decided;
  }
}
