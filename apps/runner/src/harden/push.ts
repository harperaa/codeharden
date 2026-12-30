import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import { CommandError } from "../errors";
import { credentialArgs, credentialEnv, scrubCredential } from "../git/credentials";
import { git, gitText } from "../git/exec";
import { childEnv } from "../process/env";
import { killTree } from "../process/tree";

/**
 * A sandbox runner's push (`harden.git.push`, `docs/codeharden-cloud-sandboxes.md` §9.5). The
 * clone is the agent's: anything in its git configuration (a push mapping, `push.default`, a
 * `pushurl`, an `insteadOf`, an include, `core.hooksPath`, a credential helper, a proxy or a
 * certificate setting) or its hooks could decide where a push goes or what sees its credential.
 * So the push never runs in the clone. The runner:
 * 1. reads the commit of the clone's `refs/heads/<branch>` (no credential involved);
 * 2. makes a throwaway bare git folder with no configuration and no hooks, which borrows the
 *    clone's objects (`GIT_ALTERNATE_OBJECT_DIRECTORIES`);
 * 3. pushes `<commit>:refs/heads/<branch>` to the literal URL the server sent, with system and
 *    global configuration off, an empty home, an empty hooks folder and every `GIT_*` variable of
 *    the runner's environment dropped. With a full refspec git applies no mapping of its own;
 *    with a URL instead of a remote's name no `remote.*` key applies;
 * 4. records the pushed commit as the clone's `origin/<branch>` (and the branch's upstream).
 * The brokered credential goes to that one git process, as for every push (`git/credentials.ts`).
 */

const PUSH_TIMEOUT_MS = 5 * 60_000;

/** A full commit id (SHA-1 or SHA-256). */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The runner's environment without any `GIT_*` variable (none of them may steer the push). */
function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(childEnv())) {
    if (/^GIT_/i.test(key) || /^XDG_CONFIG_HOME$/i.test(key)) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

interface Ran {
  code: number;
  stderr: string;
}

/** Run git with exactly `env`; never throws for an exit code; kills the tree on timeout. */
function runGit(
  cwd: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs = PUSH_TIMEOUT_MS,
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) void killTree(child.pid, 200);
    }, timeoutMs);
    child.stdout.on("data", () => undefined);
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new CommandError("git_unavailable", `Could not run git: ${error.message}`));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new CommandError("git_timeout", "git push timed out"));
      else resolve({ code: code ?? -1, stderr: Buffer.concat(err).toString("utf8").trim() });
    });
  });
}

/** An absolute path for `git rev-parse --git-path <name>` in the clone. */
async function gitPath(cwd: string, name: string): Promise<string> {
  const path = await gitText(cwd, ["rev-parse", "--git-path", name]);
  return isAbsolute(path) ? path : join(cwd, path);
}

export async function hardenPush(
  command: RunnerCommandOf<"harden.git.push">,
): Promise<RunnerCommandResult<"harden.git.push">> {
  const { cwd, url, branch, credential } = command;
  const ref = `refs/heads/${branch}`;
  // The commit the server named (F2: what it expects the branch to become), or the branch's own.
  const commit = await gitText(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${command.commit ?? ref}^{commit}`,
  ]).catch(() => "");
  if (!COMMIT.test(commit)) {
    throw new CommandError(
      "git_failed",
      command.commit
        ? `The clone has no commit ${command.commit} to push`
        : `The clone has no branch ${branch} to push`,
    );
  }
  const objects = await gitPath(cwd, "objects");
  const shallow = await gitPath(cwd, "shallow");
  const scratch = mkdtempSync(join(tmpdir(), "harden-push-"));
  try {
    const home = join(scratch, "home");
    const hooks = join(scratch, "hooks");
    const template = join(scratch, "template");
    const repo = join(scratch, "repo.git");
    const empty = join(scratch, "empty-config");
    for (const dir of [home, hooks, template]) mkdirSync(dir);
    writeFileSync(empty, "");
    const base = {
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_SYSTEM: empty,
      GIT_CONFIG_GLOBAL: empty,
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
      GIT_TRACE_REDACT: "1",
      LC_ALL: "C",
    };
    const format = commit.length === 64 ? ["--object-format=sha256"] : [];
    const init = await runGit(
      scratch,
      ["init", "-q", "--bare", `--template=${template}`, ...format, repo],
      cleanEnv(base),
    );
    if (init.code !== 0) throw new CommandError("git_failed", `git init failed: ${init.stderr}`);
    // A shallow clone's boundary, so the push doesn't look for history the clone hasn't got.
    if (existsSync(shallow)) writeFileSync(join(repo, "shallow"), readFileSync(shallow));
    const env = cleanEnv({
      ...base,
      GIT_DIR: repo,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
      ...(credential ? credentialEnv(credential) : {}),
    });
    const args = [
      "-c",
      `core.hooksPath=${hooks}`,
      "-c",
      "push.recurseSubmodules=no",
      "-c",
      "core.quotepath=off",
      ...(credential ? credentialArgs(credential) : ["-c", "credential.helper="]),
      "push",
      "--no-verify",
      "--no-follow-tags",
      "--no-signed",
      "--",
      url,
      `${commit}:${ref}`,
    ];
    // The push's own window (final review, I-A): the server sized it to the push and removes
    // the token's rule at the proxy once it ends; git is killed past it.
    const pushed = await runGit(scratch, args, env, command.timeoutMs ?? PUSH_TIMEOUT_MS);
    if (pushed.code !== 0) {
      const why = scrubCredential(pushed.stderr, credential) || "no output";
      throw new CommandError("git_failed", `git push failed (${pushed.code}): ${why}`);
    }
    // What a push in the clone would have left there: its remote-tracking ref and the upstream,
    // written with the clone's hooks off (a reference-transaction hook would run otherwise).
    const quiet = ["-c", `core.hooksPath=${hooks}`];
    const tracking = `refs/remotes/origin/${branch}`;
    await git(cwd, [...quiet, "update-ref", tracking, commit]).catch(() => undefined);
    if (command.setUpstream !== false) {
      await git(cwd, [...quiet, "config", `branch.${branch}.remote`, "origin"]).catch(noop);
      await git(cwd, [...quiet, "config", `branch.${branch}.merge`, ref]).catch(noop);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { remote: "origin", branch };
}

const noop = () => undefined;
