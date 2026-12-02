import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_PREVIEW_APP_HOME_ENV,
  HARDEN_PREVIEW_HOME_ENV,
  HARDEN_PREVIEW_ID_ENV,
  HARDEN_PREVIEW_PARENT_ENV,
  HARDEN_PREVIEW_SECRETS_ENV,
  HARDEN_PREVIEW_SECRETS_NONE,
  PROD_PREVIEW_COMMANDS,
  type Session,
  type StartProdPreviewRequest,
} from "@codeden/contracts";
import { isRealFolder } from "../../services/harden/plain-file";
import { hardenHomeMark, isDefaultHardenHome } from "../keychain-namespace";
import { exportCommit } from "./commit-facts";
import { copyHome } from "./copy-home";
import { previewEnvs } from "./env";
import type { GroupExec } from "./group-exec";
import { buildDir, dataDir, freshHome, noteHome, readHomeNote, removeBuild } from "./home";
import { PREVIEW_PROJECTS_FILE } from "./instance";
import { openIsolatedGit } from "./isolated-git";
import { ProdPreviewRun, type RunDeps, shellQuote } from "./run";
import { verifyCopy } from "./verify";

export interface MakeRunDeps extends RunDeps {
  appHome: string;
  /** Runs the previews' git: the app's is `groupExec` (cancellable, ends the whole call). */
  exec: GroupExec;
  env: NodeJS.ProcessEnv;
  /** The app's own process id, which the preview watches. */
  pid: number;
}

/** The built CLI, relative to the build folder. */
const CLI = "apps/cli/dist/cli.js";

/** A preview's id: 12 hex digits of the app's home and the session (`HARDEN_PREVIEW_ID_ENV`). */
export function previewId(appHome: string, sessionId: string): string {
  return createHash("sha256").update(`${appHome}\0${sessionId}`).digest("hex").slice(0, 12);
}

/**
 * The preview's own variables: its secrets, its parent, its id, its home (where it keeps which
 * projects may work from GitHub by themselves: none until a person turns one on there) and the
 * starting app's home (which its approval guard covers too).
 */
export function previewVariables(input: {
  appHome: string;
  sessionId: string;
  credentials: boolean;
  pid: number;
  home: string;
}): Record<string, string> {
  const mark = isDefaultHardenHome(input.appHome) ? "default" : hardenHomeMark(input.appHome);
  return {
    [HARDEN_PREVIEW_SECRETS_ENV]: input.credentials ? `read:${mark}` : HARDEN_PREVIEW_SECRETS_NONE,
    [HARDEN_PREVIEW_PARENT_ENV]: String(input.pid),
    [HARDEN_PREVIEW_ID_ENV]: previewId(input.appHome, input.sessionId),
    [HARDEN_PREVIEW_HOME_ENV]: input.home,
    [HARDEN_PREVIEW_APP_HOME_ENV]: input.appHome,
  };
}

/**
 * One prod preview, ready to begin (`docs/codeharden-prod-preview.md`): its environments (what
 * each step may use), its commands with its home and port filled in, how its home and its build
 * folder are made (the approved commit, checked out fresh), and what it must report back.
 */
export function makeRun(
  deps: MakeRunDeps,
  input: {
    session: Session;
    previewDir: string;
    port: number;
    req: StartProdPreviewRequest;
    branch: string | null;
    /** The project's recorded address, the build folder's `origin` (the build reads it). */
    originUrl: string | null;
  },
): ProdPreviewRun {
  const { session, previewDir, port, req } = input;
  const home = dataDir(previewDir);
  const build = buildDir(previewDir);
  const credentials = req.credentials;
  const emptyGh = join(previewDir, "gh-empty");
  const emptyShell = join(previewDir, "shell-empty");
  const envs = previewEnvs({
    base: deps.env,
    credentials,
    preview: previewVariables({
      appHome: deps.appHome,
      sessionId: session.id,
      credentials,
      pid: deps.pid,
      home,
    }),
    emptyGh,
    emptyShell,
  });
  const cli = `node ${CLI}`;
  const at = new Date(deps.now()).toISOString();
  // What the copy holds, as it was written: the preview must report these once it runs.
  let copied: { settings: unknown; sandboxes: unknown } | null = null;
  let run: ProdPreviewRun | null = null;
  run = new ProdPreviewRun(
    {
      sessionId: session.id,
      projectId: session.projectId ?? "",
      cwd: build,
      home,
      port,
      homeMode: req.homeMode,
      credentials,
      branch: input.branch,
      head: req.head,
      envs,
      commands: {
        install: {
          text: PROD_PREVIEW_COMMANDS.install,
          argv: { file: "pnpm", args: ["install", "--frozen-lockfile"] },
        },
        build: { text: PROD_PREVIEW_COMMANDS.build, argv: { file: "pnpm", args: ["build"] } },
        start: {
          text: `${cli} --home ${shellQuote(home)} --port ${port} --no-open`,
          argv: { file: "node", args: [CLI, "--home", home, "--port", String(port), "--no-open"] },
        },
      },
      stopCommand: {
        text: `${cli} stop --home ${shellQuote(home)}`,
        argv: { file: "node", args: [CLI, "stop", "--home", home] },
      },
      prepareHome: async (log, signal) => {
        if (req.homeMode === "kept") {
          // The kept home must still be the folder it was: a link put in its place (or in the
          // preview's folder's) would send the preview's data, and its removal, elsewhere.
          if (!isRealFolder(previewDir) || !isRealFolder(home)) {
            throw new Error("the kept home isn't a folder of the preview's own any more");
          }
          const note = readHomeNote(previewDir);
          noteHome(previewDir, { mode: note?.mode ?? "empty", credentials: false, at });
          await removeBuild(previewDir);
          // Automatic work from GitHub starts off again for every project (the dialog says so).
          rmSync(join(home, PREVIEW_PROJECTS_FILE), { force: true });
        } else {
          await freshHome(previewDir, { mode: req.homeMode, credentials, at });
        }
        mkdirSync(emptyGh, { recursive: true, mode: 0o700 });
        mkdirSync(emptyShell, { recursive: true, mode: 0o700 });
        log(`Checking out ${req.head} to build (the session's worktree isn't used)`);
        const isolated = await openIsolatedGit({
          exec: deps.exec,
          appHome: deps.appHome,
          token: null,
          signal,
        });
        try {
          const worktree = session.worktreePath ?? "";
          await exportCommit(isolated.in(build), worktree, req.head, build, input.originUrl);
          if (req.homeMode !== "copy") return;
          const result = await copyHome({
            from: deps.appHome,
            to: home,
            projectsDir: join(previewDir, "projects"),
            credentials,
            exec: isolated.exec,
            now: () => new Date(deps.now()),
            progress: log,
            stopped: () => run?.status === "stopping" || run?.status === "off",
          });
          copied = result.copied;
          log(`Copied ${result.projects} projects (${result.cloned} cloned).`);
          for (const line of result.notCopied) log(line);
        } finally {
          isolated.dispose();
        }
      },
      verify: (base, token) =>
        copied
          ? verifyCopy({ home, base, token, ...copied, fetch: deps.fetch })
          : Promise.resolve(null),
    },
    deps,
  );
  return run;
}
