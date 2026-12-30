import type { Project, RepositoryProposal, StartedRepository } from "@codeden/contracts";
import { conflict, ServiceError } from "../errors";
import type { GithubClient } from "../github/client";
import {
  type AgreementDeps,
  Agreements,
  type AskingTurn,
  type NotDone,
  type Proposal,
} from "./setup-agreement";
import { quoted, quotedFolder } from "./setup-card";
import type { StartedRepositories } from "./setup-record";
import { fullName, SetupRemote, type SetupRemoteDeps } from "./setup-remote";

/**
 * Creating a project's GitHub repository (§10.1). It can't be quietly undone, and a public one
 * publishes the code, so it never happens on an agent's word: CodeDen itself asks the person
 * (`setup-agreement.ts`), naming the repository, who can see it, what is pushed and what is there
 * already, and only their own yes to that does exactly that. Anything that differs, in the
 * proposal or on GitHub, is a new question.
 *
 * The project gets its `origin`, which makes it a GitHub project, only once GitHub has the agreed
 * commit (`setup-remote.ts`). Until then CodeDen's own record names the repository it started
 * (`setup-record.ts`), so a try that was cut off, by a failed push or by the server ending, is
 * finished on that same one.
 */

export interface SetupRepositoryDeps extends AgreementDeps, SetupRemoteDeps {
  client: Pick<GithubClient, "run">;
  /** The GitHub account signed in now; an error when none is. */
  login: () => Promise<string>;
  started: StartedRepositories;
}

/** What came of the person's yes. */
export interface Published {
  url: string;
  /** Whether CodeDen made the repository now; false when it was there. */
  isNew: boolean;
}

/** Who sees it. In an organization that isn't up to the person: its settings decide. */
function whoSees({ visibility, owner }: RepositoryProposal, ownAccount: boolean): string {
  if (visibility === "public") {
    return "Anyone on the internet can see the code, its whole history and its issues.";
  }
  if (ownAccount) return "Only you and people you invite can see it.";
  return `The owners of ${owner} can always see it, and its other members usually can too: that is up to the organization's settings.`;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** GitHub's repository of a name, as its API gives it. */
interface OnGithub {
  id: number;
  full_name: string;
  private: boolean;
  html_url: string;
  created_at?: string | null;
}

/** What stands on GitHub already when a repository is asked for. */
export interface Standing {
  /** GitHub's repository of that name; null when the name is free. */
  there: OnGithub | null;
  /** Why it is the project's to fill: CodeDen started it, or the project's `origin` is it. */
  unfinished: "started" | "origin" | null;
  /** Its branches, unless it is empty or holds the agreed commit and nothing else. */
  holds: { name: string; commit: string }[];
  /** Another one CodeDen started for the project, whose push never got through. */
  leftBehind: string | null;
}

/** Everything the person agrees to: another value in any of it is another question. */
const keyOf = (p: RepositoryProposal, { unfinished, holds }: Standing) =>
  JSON.stringify([
    ...[p.projectId, p.owner, p.name, p.visibility, p.branch, p.commit],
    ...[unfinished, holds],
  ]);

/** What is in a repository that isn't empty, for a person. */
function contents(holds: Standing["holds"]): string {
  const shown = holds
    .slice(0, 3)
    .map(({ name, commit }) => `the branch ${quoted(name, 40)} (commit ${commit.slice(0, 7)})`);
  return `${shown.join(", ")}${holds.length > 3 ? ` and ${holds.length - 3} more` : ""}`;
}

/** The card the person sees, in the chat and the inbox. */
export function repositoryQuestion(
  p: RepositoryProposal,
  project: Pick<Project, "name" | "path">,
  standing: Standing,
  { ownAccount, skipsHook }: { ownAccount: boolean; skipsHook: boolean },
): Proposal {
  const { unfinished, holds, leftBehind } = standing;
  const name = quoted(fullName(p), 150);
  const pushed = `${plural(p.commits, "commit")} on the branch ${quoted(p.branch)}, ${plural(p.files, "file")}`;
  const which =
    unfinished === "started"
      ? "which CodeDen started for it earlier and didn't finish"
      : "which the project's git settings name as its `origin`";
  const ask = unfinished
    ? `Push the project ${quoted(project.name)} to the ${p.visibility} GitHub repository ${name}, ${which}?`
    : `Create the ${p.visibility} GitHub repository ${name} and push the project ${quoted(project.name)} to it?`;
  const yes = `${unfinished ? "Push to" : "Create"} ${p.visibility} ${fullName(p)}`;
  return {
    projectId: p.projectId,
    key: keyOf(p, standing),
    yes,
    question: {
      header: "GitHub repository",
      question: [
        ask,
        ...(holds.length > 0
          ? [`It isn't empty: it has ${contents(holds)}. A push adds to that and replaces nothing.`]
          : []),
        `It gets everything committed so far in the folder ${quotedFolder(project.path)}: ${pushed}.`,
        whoSees(p, ownAccount),
        ...(skipsHook ? ["The project's `pre-push` hook doesn't run for this first upload."] : []),
        ...(leftBehind
          ? [
              `CodeDen started ${quoted(leftBehind, 150)} for it earlier and didn't finish; if that is on GitHub, it stays there.`,
            ]
          : []),
      ].join(" "),
      options: [
        { label: yes, description: `Pushes ${pushed}` },
        {
          label: "Not yet",
          description: `Nothing is ${unfinished ? "pushed" : "created"}. To change the name or who can see it, type it below.`,
        },
      ],
      multiSelect: false,
      allowFreeText: true,
    },
  };
}

const isOwn = (p: RepositoryProposal, login: string) =>
  p.owner.toLowerCase() === login.toLowerCase();

/** How far GitHub's clock may be behind this computer's. */
const CLOCK_MS = 5 * 60_000;

/** Whether GitHub's repository is the one CodeDen started, not another one of its name. */
function isStarted(started: StartedRepository | null, there: OnGithub): boolean {
  if (started?.githubId) return there.id === started.githubId;
  // GitHub's answer never came: then it can't be older than the asking.
  const made = Date.parse(there.created_at ?? "");
  return started !== null && !(made < Date.parse(started.startedAt) - CLOCK_MS);
}

export class SetupRepository {
  private readonly agreements: Agreements;
  private readonly remote: SetupRemote;

  constructor(private readonly deps: SetupRepositoryDeps) {
    this.agreements = new Agreements(deps);
    this.remote = new SetupRemote(deps);
  }

  /** Work out a proposal. When that fails, a yes given for an earlier one is used up. */
  propose<T>(projectId: string, run: () => Promise<T>): Promise<T> {
    return this.agreements.before(projectId, run);
  }

  /** What an earlier try left on GitHub, by CodeDen's own record of it and the project's `origin`. */
  private async standing(p: RepositoryProposal, dir: string): Promise<Standing> {
    const [there, isOrigin] = await Promise.all([this.find(p), this.remote.isOrigin(p, dir)]);
    const started = this.deps.started.find(p.projectId);
    const isIt = started && fullName(started).toLowerCase() === fullName(p).toLowerCase();
    const leftBehind = started && !isIt ? fullName(started) : null;
    if (!there) return { there, unfinished: null, holds: [], leftBehind };
    const origin = isOrigin ? "origin" : null;
    const unfinished = isIt && isStarted(started, there) ? "started" : origin;
    const branches = unfinished ? await this.branchesOf(p) : [];
    const isAgreed = branches.every((b) => b.name === p.branch && b.commit === p.commit);
    return { there, unfinished, holds: isAgreed ? [] : branches, leftBehind };
  }

  private find(p: RepositoryProposal): Promise<OnGithub | null> {
    return this.deps.client
      .run(async (o) => (await o.rest.repos.get({ owner: p.owner, repo: p.name })).data)
      .catch((error: unknown) => {
        if (isGone(error)) return null;
        throw error;
      });
  }

  private async branchesOf(p: RepositoryProposal): Promise<Standing["holds"]> {
    const where = { owner: p.owner, repo: p.name, per_page: 100 };
    const { data } = await this.deps.client.run((o) => o.rest.repos.listBranches(where));
    return data.map(({ name, commit }) => ({ name, commit: commit.sha }));
  }

  /** Whether GitHub's branch is at the agreed commit. */
  private async isThere(p: RepositoryProposal): Promise<boolean> {
    const branches = await this.branchesOf(p);
    return branches.some(({ name, commit }) => name === p.branch && commit === p.commit);
  }

  /** Refuse what can't go ahead, before anyone is asked about it. */
  async assertCanGo(p: RepositoryProposal, dir: string): Promise<void> {
    await this.remote.assertClear(p, dir);
    refuseTaken(p, await this.standing(p, dir));
  }

  /** Whether GitHub's repository has the branch, for a project whose `origin` is there already. */
  async hasBranch({ owner, repo }: { owner: string; repo: string }, branch: string) {
    try {
      await this.deps.client.run((o) => o.rest.repos.getBranch({ owner, repo, branch }));
      return true;
    } catch (error) {
      if (isGone(error)) return false;
      throw error;
    }
  }

  /** Ask the person about it and, on their own yes to exactly this, create it and push. */
  async ask(
    p: RepositoryProposal,
    project: Project,
    turn: AskingTurn,
    signal?: AbortSignal,
  ): Promise<{ status: "done"; value: Published } | NotDone> {
    const [login, standing] = await this.agreements.before(p.projectId, () =>
      Promise.all([this.deps.login(), this.standing(p, project.path)]),
    );
    const skipsHook = await this.remote.skipsHook(project.path);
    const question = repositoryQuestion(p, project, standing, {
      ownAccount: isOwn(p, login),
      skipsHook,
    });
    return this.agreements.decide(question, turn, signal, () => this.create(p, project, standing));
  }

  /**
   * The person said yes on a page that showed them this (`FactorySetupService.createAgreed`). The
   * page can't say what is in a repository, so their yes is to an empty one.
   */
  async agreedInPerson(p: RepositoryProposal, project: Project): Promise<Published> {
    const standing = await this.standing(p, project.path);
    if (standing.holds.length > 0) {
      throw conflict(
        `${fullName(p)} isn't empty any more: it has ${contents(standing.holds)}. Nothing was pushed. Look at it on GitHub, then clear it or pick another name.`,
        "repository_not_empty",
      );
    }
    const agreed = { key: keyOf(p, standing), projectId: p.projectId };
    return this.agreements.decidedInPerson(agreed, () => this.create(p, project, standing));
  }

  /**
   * Create the repository, or take up the unfinished one, and push the agreed commit. A push that
   * fails leaves the project without a remote, as it was. The next try pushes to the same
   * repository: without a second question while it is still empty, and the server didn't restart.
   */
  private async create(
    p: RepositoryProposal,
    project: Project,
    asked: Standing,
  ): Promise<Published> {
    const dir = project.path;
    await this.remote.assertClear(p, dir);
    const login = await this.deps.login();
    const now = await this.standing(p, dir);
    refuseTaken(p, now);
    if (keyOf(p, now) !== keyOf(p, asked)) {
      const what = now.there ? "changed" : "is gone";
      throw conflict(
        `${fullName(p)} ${what} on GitHub since the question was asked. Nothing was created or pushed; try again to be asked about it as it is now.`,
        now.there ? "repository_changed" : "repository_gone",
      );
    }
    const isNew = now.there === null;
    const data = now.there ?? (await this.make(p, login));
    // What GitHub has must be what was agreed to before any code goes there.
    const same = data.full_name.toLowerCase() === fullName(p).toLowerCase();
    if (!same || data.private !== (p.visibility === "private")) {
      throw conflict(
        `GitHub has ${data.full_name} as a ${data.private ? "private" : "public"} repository, which isn't what was agreed. Nothing was pushed. Check it at ${data.html_url}.`,
        "repository_mismatch",
      );
    }
    try {
      await this.remote.publish(p, dir, () => this.isThere(p));
    } catch (error) {
      // The repository they agreed to exists: what is left to do is what they said yes to, as
      // long as nobody else fills it meanwhile.
      const left: Standing = isNew ? { ...now, unfinished: "started", holds: [] } : now;
      this.agreements.keep({ key: keyOf(p, left), projectId: p.projectId });
      throw error;
    }
    this.deps.started.settle(p.projectId);
    return { url: data.html_url, isNew };
  }

  private async make(p: RepositoryProposal, login: string): Promise<OnGithub> {
    const { client, started } = this.deps;
    // Written first: when the server ends right after GitHub made it, the next try still knows.
    started.start(p);
    const repository = { name: p.name, private: p.visibility === "private" };
    const data = await client
      .run(async ({ rest: { repos } }) => {
        if (isOwn(p, login)) return (await repos.createForAuthenticatedUser(repository)).data;
        return (await repos.createInOrg({ org: p.owner, ...repository })).data;
      })
      .catch((error: unknown) => {
        // GitHub said no, so there is none. Without an answer there may be one.
        if (error instanceof ServiceError && error.status < 500) started.settle(p.projectId);
        throw error;
      });
    started.made(p.projectId, data.id);
    return data;
  }
}

/** Refuse a repository that isn't the project's to fill, or isn't what is asked for now. */
function refuseTaken(p: RepositoryProposal, { there, unfinished }: Standing): void {
  if (!there) return;
  if (unfinished && there.private !== (p.visibility === "private")) {
    throw conflict(
      `${fullName(p)}, the repository this project has there already, is ${there.private ? "private" : "public"} on GitHub, not ${p.visibility}. Nothing was pushed. Finish with it as it is, or change who can see it on GitHub first: ${there.html_url}.`,
      "repository_mismatch",
    );
  }
  if (unfinished) return;
  throw conflict(
    `${fullName(p)} already exists on GitHub. Pick another name, or add that repository to CodeDen as a project instead.`,
    "repository_exists",
  );
}

const isGone = (error: unknown) =>
  error instanceof ServiceError && error.code === "github_not_found";
