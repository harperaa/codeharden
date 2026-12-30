/**
 * Rehearses the factory tutorial (§13) on a real server without GitHub, the network or a live
 * agent: the real loop, routes, git, preview and Fake provider, with a pretend GitHub over a
 * repository on disk and a stagehand playing the agents, the scout included, through their own
 * tools. Everything is in a new temporary folder.
 *
 *   node --import tsx scripts/tutorial-rehearsal/main.ts          (from apps/server) serves it
 *   node --import tsx scripts/tutorial-rehearsal/main.ts --auto   walks it by itself, then ends
 *
 * Serving, it prints how to open the web UI on it. `--pace 8` is the seconds each agent takes,
 * `--port 4318` the server's port and `--web 5173` the web UI's. `--slow-push 20` lets the first
 * push hang that long, to end the server in the middle of it, and `--root <folder>` goes on with
 * an earlier rehearsal where it was.
 */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tutorial, TutorialAnswer } from "@codeden/contracts";
import { ensureHome, startServer } from "../../src";
import { type Exec, runTool } from "../../src/services/exec";
import { ensureInstallToken } from "../../src/token";
import { PretendGithub } from "./pretend-github";
import { Stagehand } from "./stagehand";

const option = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? undefined : (process.argv[at + 1] ?? "");
};
const auto = process.argv.includes("--auto");
const web = option("web") ?? "5173";
const pace = Number(option("pace") ?? (auto ? 1 : 8)) * 1000;

const root = realpathSync.native(
  option("root") ?? mkdtempSync(join(tmpdir(), "codeden-rehearsal-")),
);
const github = new PretendGithub(join(root, "github"), Number(option("slow-push") ?? 0));
if (auto) console.log(`in ${root}`);
mkdirSync(join(root, "github", "octo"), { recursive: true });

// The runner and the worktrees push to github.com, which leads to the folder here. CodeDen's own
// commands see the addresses as they are, and only what talks to a remote is led there.
const plain = join(root, "gitconfig");
const led = join(root, "gitconfig-led");
const me = "[user]\n\tname = Ada\n\temail = ada@example.com\n";
writeFileSync(plain, me);
writeFileSync(led, `${me}[url "${github.rewrite}"]\n\tinsteadOf = https://github.com/\n`);
process.env.GIT_CONFIG_GLOBAL = led;
process.env.GIT_CONFIG_NOSYSTEM = "1";
const REMOTE = ["push", "fetch", "ls-remote", "clone"];

const exec: Exec = async (command, args, opts) => {
  const says = (stdout: string) => ({
    code: 0,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: command,
  });
  if (command === "gh")
    return says(args[0] === "auth" ? "tok-1" : args[0] === "config" ? "https" : "gh 2.90.0");
  if (command !== "git") return runTool(command, args, opts);
  const isRemote = args.some((arg) => REMOTE.includes(arg));
  const env = { ...opts?.env, GIT_CONFIG_GLOBAL: isRemote ? led : plain };
  return runTool("git", args, { ...opts, env });
};

const dataDir = join(root, "home");
const server = await startServer({
  port: auto ? 0 : Number(option("port") ?? 4318),
  dataDir,
  token: ensureInstallToken(ensureHome(dataDir).token),
  enableFakeProvider: true,
  builtinProviders: false,
  waitForRunner: true,
  secrets: "memory",
  checkSetupOnStart: false,
  userHome: root,
  projectsDir: join(root, "codeden-projects"),
  allowedOrigins: [`http://localhost:${web}`, `http://127.0.0.1:${web}`],
  exec,
  github: { fetch: github.serve, baseUrl: "https://api.github.test", activeIntervalMs: 2_000 },
  factory: { tickMs: 2_000, settleMs: 200 },
  log: (m) => process.env.VERBOSE && console.log(`[codeden] ${m}`),
});
server.services.settings.update({ setup: { completed: true } });
const stopActing = new Stagehand(server, pace).start();
const end = async (code = 0) => {
  stopActing();
  await server.close({ stopRunner: true });
  process.exit(code);
};
process.on("SIGINT", () => void end());
process.on("SIGTERM", () => void end());

if (auto) await walk().then(() => end(), fail);
else
  console.log(`
The tutorial is ready to rehearse, in ${root}

In a second terminal, from the repository:
  CODEDEN_HOME="${dataDir.replaceAll("\\", "/")}" CODEDEN_SERVER_URL=${server.url} pnpm --filter @codeden/web exec vite --port ${web} --strictPort
then open http://localhost:${web}/den and choose "Show me with a small app".
(PowerShell: $env:CODEDEN_HOME="${dataDir}"; $env:CODEDEN_SERVER_URL="${server.url}"; pnpm --filter @codeden/web exec vite --port ${web} --strictPort)

Ctrl+C ends it. The folder stays for you to look at.
`);

function fail(error: unknown): Promise<void> {
  console.error(error);
  return end(1);
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** Says yes to everything and checks that the app really changed. */
async function walk(): Promise<void> {
  const { tutorial, factory, denSwitches } = server.services;
  let told = 0;
  let readAt = 0;
  const now = () => {
    // As the page does, which keeps it open: the rest has to come from what happens.
    const isDue = Date.now() - readAt > 20_000;
    if (isDue) readAt = Date.now();
    const t = (isDue ? tutorial.read() : tutorial.current()) as Tutorial;
    for (const m of t.moments.slice(told)) console.log(`  ${m.kind}`, JSON.stringify(m));
    told = t.moments.length;
    return t;
  };
  const until = async (step: Tutorial["step"]) => {
    const deadline = Date.now() + 180_000;
    for (let t = now(); t.step !== step; t = now()) {
      if (Date.now() > deadline || t.problem?.kind === "setup" || t.problem?.kind === "app")
        throw new Error(`stuck at ${t.step}, not ${step}: ${JSON.stringify(t.problem)}`);
      await pause(250);
    }
    console.log(`at ${step}`);
  };
  const say = async (answer: TutorialAnswer) => {
    const t = now();
    await tutorial.answer({ tutorialId: t.id, step: t.step, answer });
  };
  /** A stop from the full app, in the middle of a change: "go" leaves it, and the guide offers. */
  const stopElsewhere = async (id: string) => {
    while (!now().moments.some((m) => m.kind === "picked_up")) await pause(100);
    await factory.setKillSwitch(id, true);
    const told = () => now().problem?.kind === "stopped_elsewhere";
    for (const deadline = Date.now() + 20_000; !told(); await pause(100))
      if (Date.now() > deadline) throw new Error("nothing said about the stop in the full app");
    const { stayed } = await denSwitches.resume();
    await pause(1_000);
    if (stayed.length !== 1 || !told()) throw new Error("go started what the full app stopped");
    console.log("stopped in the full app: go leaves it, and the tutorial offers to start it");
    await say({ do: "start_factory" });
  };
  const page = async (file: string) => (await fetch(`${now().appUrl}${file}`)).text();

  if ((await tutorial.open()).step === "offer") {
    await say({ do: "agree" });
    await until("vision");
    await say({ do: "add_goal", goal: "I can see what I did yesterday" });
    await say({ do: "keep_vision" });
  }
  await until("repository");
  const { proposal } = now();
  if (!proposal) throw new Error("no proposal");
  await say({ do: "create_repository", proposal });
  await until("ask");
  if (!(await page("style.css")).includes("#e4572e")) throw new Error("not the app as it was made");
  await say({ do: "ask", text: "Make it green" });
  const id = now().projectId ?? "";
  await stopElsewhere(id);
  await until("dark");
  if (!(await page("style.css")).includes("#2f8f4e")) throw new Error("the change isn't live");
  console.log("the running app is green");
  await say({ do: "go_dark" });
  await until("stop");
  // The whole promise: it finds its own work, and that is built and live with nobody asking.
  const found = now().moments.findLast((m) => m.kind === "found");
  if (found?.kind !== "found") throw new Error("the scout found nothing");
  const own = () => factory.data.items(id).find((i) => i.issue?.number === found.number);
  for (const deadline = Date.now() + 180_000; !own()?.mergedAt; ) {
    if (Date.now() > deadline) throw new Error(`its own work is stuck at ${own()?.stage}`);
    await pause(250);
  }
  console.log(`it built what it found: ${found.title} (${own()?.source})`);
  // As the Den's own stop and "go" do it.
  await denSwitches.stop("now");
  await until("stopped");
  console.log("go:", JSON.stringify(await denSwitches.resume()));
  await until("leave");
  await say({ do: "shown_around" });
  await say({ do: "finish", choice: "remove" });
  console.log("ended:", now().status, JSON.stringify(now().cost));
}
