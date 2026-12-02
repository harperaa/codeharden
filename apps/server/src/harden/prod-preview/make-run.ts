import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_PREVIEW_HOME_ENV,
  HARDEN_PREVIEW_ID_ENV,
  HARDEN_PREVIEW_PARENT_ENV,
  HARDEN_PREVIEW_SECRETS_ENV,
  HARDEN_PREVIEW_SECRETS_NONE,
  PROD_PREVIEW_COMMANDS,
  type Session,
  type StartProdPreviewRequest,
} from "@codeden/contracts";
import type { Exec } from "../../services/exec";
import { hardenHomeMark, isDefaultHardenHome } from "../keychain-namespace";
import { exportCommit } from "./commit-facts";
import { copyHome } from "./copy-home";
import { previewEnvs } from "./env";
import { buildDir, dataDir, freshHome, noteHome, readHomeNote, removeBuild } from "./home";
import { ProdPreviewRun, type RunDeps, shellQuote } from "./run";
import { verifyCopy } from "./verify";

export interface MakeRunDeps extends RunDeps {
  appHome: string;
  exec: Exec;
  env: NodeJS.ProcessEnv;
  /** The app's own process id, which the preview watches. */
  pid: number;
}

/** A preview's id: 12 hex digits of the app's home and the session (`HARDEN_PREVIEW_ID_ENV`). */
export function previewId(appHome: string, sessionId: string): string {
  return createHash("sha256").update(`${appHome}\0${sessionId}`).digest("hex").slice(0, 12);
}

/**
 * The preview's own variables: its secrets, its parent, its id and its home (where it keeps which
 * projects may work from GitHub by themselves: none until a person turns one on there).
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
  },
): ProdPreviewRun {
  const { session, previewDir, port, req } = input;
  const home = dataDir(previewDir);
  const build = buildDir(previewDir);
  const credentials = req.credentials;
  const emptyGh = join(previewDir, "gh-empty");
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
  });
  const cli = "node apps/cli/dist/cli.js";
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
        install: PROD_PREVIEW_COMMANDS.install,
        build: PROD_PREVIEW_COMMANDS.build,
        start: `${cli} --home ${shellQuote(home)} --port ${port} --no-open`,
      },
      stopCommand: `${cli} stop --home ${shellQuote(home)}`,
      prepareHome: async (log) => {
        if (req.homeMode === "kept") {
          const note = readHomeNote(previewDir);
          noteHome(previewDir, { mode: note?.mode ?? "empty", credentials: false, at });
          removeBuild(previewDir);
        } else {
          freshHome(previewDir, { mode: req.homeMode, credentials, at });
        }
        mkdirSync(emptyGh, { recursive: true, mode: 0o700 });
        log(`Checking out ${req.head} to build (the session's worktree isn't used)`);
        await exportCommit(deps.exec, session.worktreePath ?? "", req.head, build);
        if (req.homeMode !== "copy") return;
        const result = await copyHome({
          from: deps.appHome,
          to: home,
          projectsDir: join(previewDir, "projects"),
          credentials,
          exec: deps.exec,
          now: () => new Date(deps.now()),
          progress: log,
          stopped: () => run?.status === "stopping" || run?.status === "off",
        });
        copied = result.copied;
        log(`Copied ${result.projects} projects (${result.cloned} cloned).`);
        for (const line of result.notCopied) log(line);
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
