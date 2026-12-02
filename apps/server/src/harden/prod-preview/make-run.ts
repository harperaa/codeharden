import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_PREVIEW_PARENT_ENV,
  HARDEN_PREVIEW_SECRETS_ENV,
  HARDEN_PREVIEW_SECRETS_NONE,
  PROD_PREVIEW_COMMANDS,
  type Session,
  type StartProdPreviewRequest,
} from "@codeden/contracts";
import { previewEnv } from "@codeden/providers";
import type { Exec } from "../../services/exec";
import { hardenHomeMark, isDefaultHardenHome } from "../keychain-namespace";
import { copyHome } from "./copy-home";
import { dataDir, freshHome, noteHome, readHomeNote } from "./home";
import { ProdPreviewRun, type RunDeps, shellQuote } from "./run";
import { verifyCopy } from "./verify";

/** Variables that carry a credential, removed from a preview without the credentials tick. */
export const CREDENTIAL_VARS = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "VERCEL_TOKEN",
  "VERCEL_OIDC_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
];

export interface MakeRunDeps extends RunDeps {
  appHome: string;
  exec: Exec;
  env: NodeJS.ProcessEnv;
  /** The app's own process id, which the preview watches. */
  pid: number;
}

/**
 * One prod preview, ready to begin (`docs/codeharden-prod-preview.md`): its environment (what it
 * may use of your credentials), its commands with its home and port filled in, how its home is
 * made, and what it must report back once it answers.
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
  const credentials = req.credentials;
  const mark = isDefaultHardenHome(deps.appHome) ? "default" : hardenHomeMark(deps.appHome);
  const emptyGh = join(previewDir, "gh-empty");
  const env = previewEnv(
    {
      [HARDEN_PREVIEW_SECRETS_ENV]: credentials ? `read:${mark}` : HARDEN_PREVIEW_SECRETS_NONE,
      [HARDEN_PREVIEW_PARENT_ENV]: String(deps.pid),
      ...(credentials ? {} : { GH_CONFIG_DIR: emptyGh }),
    },
    deps.env,
  );
  if (!credentials) for (const name of CREDENTIAL_VARS) delete env[name];
  const cli = "node apps/cli/dist/cli.js";
  const at = new Date(deps.now()).toISOString();
  // What the copy holds, as it was written: the preview must report these once it runs.
  let copied: { settings: unknown; sandboxes: unknown } | null = null;
  let run: ProdPreviewRun | null = null;
  run = new ProdPreviewRun(
    {
      sessionId: session.id,
      projectId: session.projectId ?? "",
      cwd: session.worktreePath ?? "",
      home,
      port,
      homeMode: req.homeMode,
      credentials,
      branch: input.branch,
      head: req.head,
      env,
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
        } else {
          freshHome(previewDir, { mode: req.homeMode, credentials, at });
        }
        if (!credentials) mkdirSync(emptyGh, { recursive: true, mode: 0o700 });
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
