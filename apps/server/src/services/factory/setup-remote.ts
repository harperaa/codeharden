import { constants } from "node:fs";
import { access as accessible } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { RepositoryProposal } from "@codeden/contracts";
import { conflict, errorMessage, ServiceError } from "../errors";
import { type Exec, resolveTool } from "../exec";
import type { GithubAuth } from "../github/auth";
import { GithubNotConnectedError } from "../github/client";
import { parseGitHubRemote, redactUrls } from "../projects/detect";
import { borrow } from "./setup-borrow";
import {
  git,
  gitLine,
  gitSettings,
  ownRepository,
  readOrigin,
  reasonOf,
  refuseLinkedWorktree,
  runGit,
} from "./setup-git";

/**
 * Pushing the agreed commit to the agreed repository, and connecting the project to it
 * (`setup-repository.ts`). The push starts in a repository of CodeDen's own (`setup-borrow.ts`), so
 * no setting, hook or attribute of the project decides where it goes or runs on the way, and
 * whether it got there is for GitHub to say.
 */

export interface SetupRemoteDeps {
  exec: Exec;
  /** CodeDen's home. */
  home: string;
  auth: Pick<GithubAuth, "token">;
}

type Target = Pick<RepositoryProposal, "owner" | "name">;
export const fullName = (p: Target) => `${p.owner}/${p.name}`;

/** Whether an address is this repository on GitHub, also over ssh through port 443. */
function leadsTo(address: string, p: Target): boolean {
  const at = parseGitHubRemote(address.replace(/@ssh\.github\.com\b/i, "@github.com"));
  return at !== null && `${at.owner}/${at.repo}`.toLowerCase() === fullName(p).toLowerCase();
}

/** A path that means the same place from every folder. */
const isAnywhere = (path: string) => isAbsolute(path) || path.startsWith("~");

const UNTOUCHED = "Nothing was pushed.";
/** GitHub can take a moment to tell of what it just got. */
const ARRIVAL_WAITS_MS = [0, 300, 700, 1_500];

export class SetupRemote {
  constructor(private readonly deps: SetupRemoteDeps) {}

  /** Whether the project's `origin` is this repository. */
  async isOrigin(p: Target, dir: string): Promise<boolean> {
    const origin = await readOrigin(this.deps.exec, dir);
    return origin !== null && leadsTo(origin, p);
  }

  /** Refuse what would keep the push from getting there, or the project from being connected. */
  async assertClear(p: Target, dir: string): Promise<void> {
    await this.assertOwnCheckout(dir);
    await this.assertOriginFree(p, dir);
  }

  /** The repository in the project's own folder, and nobody else's, is pushed. */
  private async assertOwnCheckout(dir: string): Promise<void> {
    if (!(await ownRepository(this.deps.exec, dir))) {
      throw conflict(`${dir} isn't a git repository any more. ${UNTOUCHED}`, "not_a_repo");
    }
    await refuseLinkedWorktree(this.deps.exec, dir);
  }

  private async assertOriginFree(p: Target, dir: string): Promise<void> {
    const origin = await readOrigin(this.deps.exec, dir);
    if (origin && !leadsTo(origin, p)) {
      throw conflict(
        `The project has a remote already, its \`origin\`: ${redactUrls(origin)}. ${UNTOUCHED} To put it in ${fullName(p)} instead, take that remote out in a terminal with \`git remote remove origin\`, then try again.`,
        "remote_exists",
      );
    }
    if (origin) return;
    const rest = await gitSettings(this.deps.exec, dir, "^remote\\.origin\\.", ["--local"]);
    if (rest.length === 0) return;
    throw conflict(
      `The project's git settings hold a remote called \`origin\` without an address, so the project couldn't be connected to GitHub. ${UNTOUCHED} Clear it in a terminal with \`git remote remove origin\`, then try again.`,
      "remote_incomplete",
    );
  }

  /**
   * Push exactly the agreed commit, and connect the project only once GitHub has it (`isThere`).
   * Repeating it after it was cut off does no harm: GitHub has the commit, or gets it, and nothing
   * there is replaced.
   */
  async publish(
    p: RepositoryProposal,
    dir: string,
    isThere: () => Promise<boolean>,
  ): Promise<void> {
    const { exec, home } = this.deps;
    const address = await this.addressOf(p);
    const credentials = await this.credentials(address);
    await this.assertClear(p, dir);
    // Nothing besides it, whatever the person's git settings add to a push: what was checked for
    // secrets is what leaves.
    const alone = ["--no-follow-tags", "--recurse-submodules=no"];
    const push = ["push", "--quiet", ...alone, address, `${p.commit}:refs/heads/${p.branch}`];
    // A project with Git LFS never gets here; should one, git-lfs uploads nothing.
    const opts = { timeoutMs: 5 * 60_000, env: { GIT_LFS_SKIP_PUSH: "1" } };
    const result = await borrow(exec, dir, home, (own) =>
      runGit(own.exec, own.dir, [...credentials, ...push], opts),
    ).catch((error: unknown) => errorMessage(error));
    if (typeof result === "string" || result.code !== 0) {
      const reason = typeof result === "string" ? result : reasonOf(result);
      throw new ServiceError(
        502,
        "push_failed",
        `${fullName(p)} is on GitHub now, but the push to it failed, so the project isn't connected to it yet: ${reason}`,
      );
    }
    await this.assertArrived(p, isThere);
    if (!(await readOrigin(exec, dir))) await git(exec, dir, ["remote", "add", "origin", address]);
    if (!(await this.isOrigin(p, dir))) {
      throw conflict(
        `GitHub has the project's commits in ${fullName(p)} now, but the project's \`origin\` was set to another address meanwhile, so the project isn't connected to it. In a terminal, run \`git remote set-url origin ${address}\`, then check again.`,
        "remote_exists",
      );
    }
    await git(exec, dir, ["update-ref", `refs/remotes/origin/${p.branch}`, p.commit]);
    const upstream = `--set-upstream-to=origin/${p.branch}`;
    await gitLine(exec, dir, ["branch", "--quiet", upstream, p.branch]);
  }

  /**
   * Whether the project has a `pre-push` hook that this push won't run: one of its own, or one that
   * the person's settings look for in every project's files.
   */
  async skipsHook(dir: string): Promise<boolean> {
    const { exec } = this.deps;
    const said = await gitLine(exec, dir, [
      "config",
      "--show-scope",
      "--get-all",
      "core.hooksPath",
    ]);
    // Ours comes last, and says that a look at the project runs none.
    const set = (said ?? "").split("\n").filter((line) => !line.startsWith("command\t"));
    const [scope, path] = (set.at(-1) ?? "").split("\t");
    if ((scope === "global" || scope === "system") && path && isAnywhere(path)) return false;
    const hooks = path ?? (await gitLine(exec, dir, ["rev-parse", "--git-common-dir"]));
    if (!hooks) return false;
    const hook = join(resolve(dir, hooks), ...(path ? [] : ["hooks"]), "pre-push");
    const access = process.platform === "win32" ? constants.F_OK : constants.X_OK;
    return accessible(hook, access).then(
      () => true,
      () => false,
    );
  }

  /** Git said that it pushed; the person's own settings can still send that somewhere else. */
  private async assertArrived(p: Target, isThere: () => Promise<boolean>): Promise<void> {
    for (const wait of ARRIVAL_WAITS_MS) {
      await delay(wait);
      if (await isThere()) return;
    }
    throw new ServiceError(
      502,
      "push_not_there",
      `Git pushed, but GitHub doesn't have the project's commits in ${fullName(p)}, so the project isn't connected to it. Your own git settings may send a push somewhere else: \`git config --global --get-regexp "^url"\` in a terminal shows that.`,
    );
  }

  /** The address in the form the person's own `gh` uses for git, https unless they chose ssh. */
  private async addressOf(p: Target): Promise<string> {
    const args = ["config", "get", "git_protocol", "--host", "github.com"];
    const chosen = await this.deps.exec("gh", args, { timeoutMs: 10_000 }).catch(() => null);
    const isSsh = chosen?.code === 0 && chosen.stdout.trim() === "ssh";
    return `${isSsh ? "git@github.com:" : "https://github.com/"}${fullName(p)}.git`;
  }

  /**
   * Git asks `gh` for the login while it pushes, so it works on a machine where git itself was
   * never signed in, and no token is ever on a command line. A token kept in the OS keychain
   * instead of `gh` leaves git to the person's own setup.
   */
  private async credentials(address: string): Promise<string[]> {
    const token = await this.deps.auth.token();
    if (!token) throw new GithubNotConnectedError();
    if (token.source !== "gh" || !address.startsWith("https://")) return [];
    const gh = (resolveTool("gh") ?? "gh").replaceAll("\\", "/");
    return [
      "-c",
      "credential.helper=",
      "-c",
      `credential.helper=!'${gh.replaceAll("'", "'\\''")}' auth git-credential`,
    ];
  }
}
