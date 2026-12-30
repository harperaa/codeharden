import type { SetupCommand, TutorialOffer, TutorialProblem } from "@codeden/contracts";
import type { Exec } from "../../exec";
import type { GithubService } from "../../github/github-service";
import type { SetupService } from "../../setup/setup-service";
import type { UsageService } from "../../usage/usage-service";
import type { FactoryContext } from "../context";
import type { FactoryService } from "../factory-service";
import { gitLine } from "../setup-git";
import { workerName, workersOf } from "../who-works";
import { problem } from "./machine";

/**
 * What the tutorial needs on this computer, one missing thing at a time and in the order it is
 * easiest to fix: an agent, Node.js for the app, a browser for the agents' screenshots, and a name
 * for the commits. Read again whenever the person says they fixed it. GitHub isn't among them: it
 * only matters to someone who chooses it (`signInToGithub`).
 */

export interface ReadinessDeps {
  exec: Exec;
  home: string;
  setup: Pick<SetupService, "status">;
  github: Pick<GithubService, "connection">;
  factory: Pick<FactoryService, "providerChoices" | "providerRunnableNow">;
  signInCommand: () => string;
  /** The switch that stops every factory. */
  globalStop: () => boolean;
}

/**
 * The person's own agents that can work now, by name, who of them would do what, and those among
 * them that no price is known for: a budget in dollars alone wouldn't hold them.
 */
export async function readyAgents(
  { factory }: Pick<ReadinessDeps, "factory">,
  usage: Pick<UsageService, "settingsResponse">,
  ctx: FactoryContext,
): Promise<Pick<TutorialOffer, "agents" | "unpriced" | "crew">> {
  const ready = (await factory.providerChoices()).filter((c) => c.runnable);
  const { settings, bundledPrices } = usage.settingsResponse();
  const priced = new Set([...settings.prices, ...bundledPrices].map((p) => p.provider));
  const { builds, reviewer, scout } = workersOf(ctx, null);
  const builder = workerName(ctx, builds[0]);
  return {
    crew: builder
      ? { builder, reviewer: workerName(ctx, reviewer), scout: workerName(ctx, scout) }
      : null,
    agents: ready.map((c) => c.name),
    unpriced: ready.filter((c) => !priced.has(c.id)).map((c) => c.name),
  };
}

/** `fresh`: the person says they fixed something, so nothing remembered counts. */
export async function missingHere(
  deps: ReadinessDeps,
  { fresh }: { fresh: boolean },
): Promise<TutorialProblem | null> {
  if (deps.globalStop()) return problem("all_stopped");
  const [choices, checks, node, name, email] = await Promise.all([
    agents(deps, fresh),
    checksOf(deps, fresh),
    deps.exec("node", ["--version"], { timeoutMs: 10_000 }).catch(() => null),
    gitLine(deps.exec, deps.home, ["config", "--get", "user.name"]),
    gitLine(deps.exec, deps.home, ["config", "--get", "user.email"]),
  ]);
  const fixOf = (id: string) => asFix(checks.find((c) => c.id === id)?.fix);

  if (!choices.some((c) => c.runnable)) {
    const [first] = choices;
    const fix = asFix(first?.fix) ?? (first ? fixOf(first.id) : null);
    return problem("agent", first?.message ?? null, fix);
  }
  if (node?.code !== 0)
    return problem("node", null, { kind: "install", command: null, url: "https://nodejs.org" });
  const browser = checks.find((c) => c.id === "browser");
  if (browser && browser.state !== "ok") return problem("browser", null, asFix(browser.fix));
  if (!name || !email) return problem("git_identity", null, fixOf("git"));
  return null;
}

/** What signing in to GitHub takes: its own tool first, where that is missing, then its sign-in. */
export async function signInToGithub(
  deps: Pick<ReadinessDeps, "setup" | "github" | "signInCommand">,
  { fresh }: { fresh: boolean },
): Promise<TutorialProblem> {
  const [{ message }, checks] = await Promise.all([
    deps.github.connection(),
    checksOf(deps, fresh),
  ]);
  const tool = checks.find((c) => c.id === "gh");
  const login = { kind: "login" as const, command: deps.signInCommand(), url: null };
  return problem("github", message, asFix(tool?.fix) ?? login);
}

/** What setup found on this computer; nothing when it couldn't look. */
const checksOf = ({ setup }: Pick<ReadinessDeps, "setup">, refresh: boolean) =>
  setup.status({ refresh }).then(
    (status) => status.checks,
    () => [],
  );

/** Every agent and whether it can work; after a fix, looked at afresh before it says no. */
async function agents({ factory }: Pick<ReadinessDeps, "factory">, fresh: boolean) {
  const known = await factory.providerChoices();
  if (!fresh || known.some((c) => c.runnable)) return known;
  return Promise.all(
    known.map(async (c) => ({ ...c, ...(await factory.providerRunnableNow(c.id)) })),
  );
}

const asFix = (command: SetupCommand | null | undefined): TutorialProblem["fix"] =>
  command ? { kind: command.kind, command: command.command, url: command.url ?? null } : null;
