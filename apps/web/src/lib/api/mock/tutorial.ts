import type {
  Project,
  RepositoryProposal,
  Tutorial,
  TutorialAnswer,
  TutorialMoment,
  TutorialProblem,
} from "@codeden/contracts";
import type { FactoryApi } from "../factory-api";
import { ApiRequestError } from "../http";
import type { TutorialApi } from "../tutorial-api";
import { uid } from "./live";
import { appPage } from "./tutorial-app";
import { TutorialFactory } from "./tutorial-factory";
import type { MockWorld } from "./world";

/**
 * The factory tutorial in the mock UI (§13): the same steps and moments as the server's, with the
 * waiting cut short, so the whole of it can be seen in a few minutes without GitHub or an agent.
 * `?stumble=github` finds nobody signed in to GitHub and `?stumble=build` has the change turned
 * down once. With `?stumble=repository` it can't be pushed and with `?stumble=work` its build
 * stops, until the tutorial is started over.
 */

const GOALS = [
  "Writing a task down takes a second",
  "Nothing is lost by accident",
  "You see at a glance what is left to do",
  "It looks calm and finished, day and night",
];
const OWNER = "hearth-co";
const stumbles = (over: string) =>
  new URLSearchParams(globalThis.location?.search ?? "").get("stumble") === over;

type NewMoment = TutorialMoment extends infer M ? (M extends M ? Omit<M, "at"> : never) : never;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export function mockTutorialApi(world: MockWorld, api: FactoryApi): TutorialApi {
  let factory = new TutorialFactory(world, api);
  /** How often it was started, and whether this is the first time, which is the one to stumble. */
  let tries = 1;
  const stumblesNow = (over: string) => tries === 1 && stumbles(over);
  let t: Tutorial | null = null;
  let signedIn = !stumbles("github");
  /** Goes up when the tutorial is left or ended, so a story that was under way stops. */
  let telling = 0;
  /** The mode is being switched for it, which isn't another switch to notice. */
  let switching = false;

  const save = (change: Partial<Tutorial>, ...moments: NewMoment[]): Tutorial => {
    if (!t) throw new Error("There is no tutorial");
    const at = new Date().toISOString();
    const added = moments.map((m) => ({ ...m, at }) as TutorialMoment);
    t = { ...t, problem: null, ...change, moments: [...t.moments, ...added], updatedAt: at };
    world.emitDomain({ type: "tutorial.updated", sessionId: null, payload: { tutorial: t } });
    return t;
  };

  /** Steps with their waits; one that is left behind goes no further. */
  const tell = (beats: [wait: number, run: () => void | Promise<void>][]) => {
    telling += 1;
    const mine = telling;
    const go = async () => {
      for (const [ms, run] of beats) {
        await wait(ms);
        // A stopped factory moves nothing.
        while (factory.project?.killSwitch) await wait(400);
        if (mine !== telling || t?.status !== "active") return;
        await run();
      }
    };
    void go();
  };

  const asks = () => (t?.moments ?? []).flatMap((m) => (m.kind === "asked" ? [m.text] : []));

  const change = (text: string) => {
    if (!t) return;
    const tutorial = t;
    const moment = t.moments.findLastIndex((m) => m.kind === "asked");
    const title = text.charAt(0).toUpperCase() + text.slice(1);
    const fails = stumbles("build") && asks().length === 1;
    const stops = stumblesNow("work");
    tell([
      [
        900,
        () => {
          const { number, url } = factory.file(title, "issue", { tutorial, moment });
          save({}, { kind: "filed", number, url });
        },
      ],
      [
        3_600,
        () => {
          factory.plan();
          save({}, { kind: "picked_up", item: null });
        },
      ],
      [
        9_000,
        () => {
          factory.build();
          save({}, { kind: "building" });
        },
      ],
      ...(stops
        ? [
            [
              6_000,
              () => {
                const reason = "The review asked for changes twice";
                factory.fail(reason);
                save({ problem: { kind: "work", detail: reason, fix: null } });
              },
            ] satisfies [number, () => void],
          ]
        : fails
          ? [
              [
                6_000,
                () => {
                  factory.halt();
                  save({ step: "ask" }, { kind: "dropped", reason: "It is out of scope" });
                },
              ] satisfies [number, () => void],
            ]
          : ([
              [
                14_000,
                () => {
                  const { number, url } = factory.review();
                  save({}, { kind: "reviewing", number, url });
                },
              ],
              [
                12_000,
                () => {
                  factory.merge();
                  const reviewed = t?.moments.findLast((m) => m.kind === "reviewing");
                  if (reviewed?.kind === "reviewing")
                    save({}, { kind: "merged", number: reviewed.number, url: reviewed.url });
                },
              ],
              [
                3_000,
                async () => {
                  save({ step: "look", appUrl: await appPage(asks()) }, { kind: "live" });
                },
              ],
            ] satisfies [number, () => void | Promise<void>][])),
    ]);
  };

  const scout = () =>
    tell([
      [
        3_500,
        () => {
          factory.look("planning");
          save({}, { kind: "scouting" });
        },
      ],
      [9_000, () => factory.look("filing")],
      [
        3_500,
        () => {
          const title = "Bring back a removed task";
          const { number, url } = factory.file(title, "discovery", null);
          factory.look("idle");
          save({ step: "stop" }, { kind: "found", title, number, url });
          factory.carryOn();
        },
      ],
    ]);

  const nowDark = async (how: "guide" | "settings" | "before") => {
    switching = true;
    await factory.switchTo("dark_factory");
    switching = false;
    const looked = how === "before" ? [{ kind: "looked" as const }] : [];
    save({ step: "scout" }, ...looked, { kind: "dark_on", how });
    scout();
  };

  // Stopping, starting again and the mode are the Den's own; the tutorial only notices.
  world.subscribe(world.seq, (message) => {
    if (message.type !== "events") return;
    for (const { type, payload } of message.events) {
      if (type === "settings.updated" && t?.status === "active" && t.step === "offer")
        queueMicrotask(() => t && save({ offer: { ...t.offer, crew: crew() } }));
      if (type !== "project.updated" || t?.status !== "active") continue;
      const { project } = payload as { project: Project };
      if (project.id !== factory.projectId) continue;
      if (project.autonomyMode === "dark_factory" && t.step === "dark" && !switching)
        queueMicrotask(() => void nowDark("settings"));
      if (project.killSwitch && t.step === "stop")
        queueMicrotask(() =>
          save({ step: "stopped" }, { kind: "stopped", where: "in_den", others: [] }),
        );
      if (!project.killSwitch && t.step === "stopped")
        queueMicrotask(() => save({ step: "leave" }, { kind: "resumed" }));
    }
  });

  const standing = () => {
    if (!factory.project || factory.project.killSwitch) return "stopped";
    return factory.project.autonomyMode === "dark_factory" ? "dark" : "software";
  };

  const propose = (patch: Partial<RepositoryProposal>): RepositoryProposal => ({
    projectId: factory.projectId,
    owner: OWNER,
    name: factory.name,
    visibility: "private",
    branch: "main",
    commit: "5f1c".repeat(10),
    commits: 1,
    files: 11,
    ...t?.proposal,
    ...patch,
  });

  /** Who does the work, by the settings as they are. */
  const crew = (): Tutorial["offer"]["crew"] => {
    const { providers, factory: jobs } = world.snapshot.settings;
    const name = (
      { provider, model }: { provider: string; model: string | null },
      auto: string,
    ) => {
      const known = world.snapshot.runner.providers.find((p) => p.id === provider);
      if (!known) return auto;
      const label = model && (known.models.find((m) => m.id === model)?.label ?? model);
      return label ? `${known.displayName} (${label})` : known.displayName;
    };
    const builder = name(providers.agent, "Claude Code");
    const reviewer = name(jobs.reviewer, builder);
    return { builder, reviewer, scout: name(jobs.scout, builder) };
  };

  const offer = (): Tutorial => {
    const at = new Date().toISOString();
    return {
      id: uid("tutorial"),
      status: "active",
      step: "offer",
      offer: {
        name: tries === 1 ? "Little list" : `Little list ${tries}`,
        folder: `C:\\Code\\${factory.name}`,
        dailyBudgetUsd: 5,
        overUsd: 3,
        dailyTokens: 10_000_000,
        unpriced: [],
        minutes: 20,
        minutesUpTo: 30,
        agents: ["Claude Code", "Codex"],
        crew: crew(),
      },
      projectId: null,
      goals: [],
      proposal: null,
      connected: null,
      appUrl: null,
      appStopped: false,
      others: [],
      limits: null,
      cost: null,
      busy: false,
      problem: null,
      moments: [],
      createdAt: at,
      updatedAt: at,
    };
  };

  const github: TutorialProblem = {
    kind: "github",
    detail: "GitHub CLI is not logged in.",
    fix: { kind: "login", command: "gh auth login", url: null },
  };
  const makeApp = () => {
    if (t) factory.create(t.offer);
    return save(
      { step: "vision", projectId: factory.projectId, goals: GOALS },
      { kind: "app_made" },
    );
  };

  /** The factory on, wherever the app is kept, and the app coming up. */
  const switchOn = async (kept: NewMoment): Promise<Tutorial> => {
    await factory.switchTo("software_factory");
    const on = { kind: "factory_on" as const, limits: null, own: false };
    const next = save({ busy: false, step: "switch_on" }, kept, on);
    tell([
      [
        2_500,
        async () => {
          save({ step: "ask", appUrl: await appPage([]) }, { kind: "app_running" });
        },
      ],
    ]);
    return next;
  };

  const answer = async (a: TutorialAnswer): Promise<Tutorial> => {
    if (!t) throw new Error("There is no tutorial");
    switch (a.do) {
      case "agree":
        save({ step: "ready", busy: true }, { kind: "agreed" });
        await wait(900);
        save({ busy: false });
        return makeApp();
      case "decline":
        return save({ status: "declined" });
      case "check":
        if (t.problem?.kind === "github") signedIn = true;
        await wait(500);
        if (t.step === "repository") return save({ proposal: propose({}) });
        return t.step === "ready" ? makeApp() : save({});
      case "add_goal":
        return save({ goals: [a.goal, ...t.goals] }, { kind: "goal_added", goal: a.goal });
      case "keep_vision":
        await wait(500);
        return save(
          { step: "repository", proposal: signedIn ? propose({}) : null },
          { kind: "vision_kept" },
        );
      case "propose": {
        if (!signedIn) return save({ problem: github });
        const { do: _do, ...wanted } = a;
        return save({ proposal: propose(wanted) });
      }
      case "create_repository": {
        save({ busy: true });
        await wait(1_400);
        if (stumblesNow("repository")) {
          const detail = `${OWNER}/${a.proposal.name} exists on GitHub now but is still empty, because the push failed: remote: no route to host`;
          return save({ busy: false, problem: { kind: "setup", detail, fix: null } });
        }
        const { owner, name, visibility } = a.proposal;
        const repository = `${owner}/${name}`;
        const url = `https://github.com/${repository}`;
        factory.connect(owner, name);
        return switchOn({ kind: "repository_created", repository, url, visibility });
      }
      case "keep_local":
        save({ busy: true });
        await wait(600);
        return switchOn({ kind: "kept_local" });
      case "ask":
        save({ step: "change" }, { kind: "asked", text: a.text });
        change(a.text);
        return t;
      case "looked":
        if (standing() === "dark") await nowDark("before");
        else save({ step: "dark" }, { kind: "looked" });
        return t;
      case "go_dark":
        await nowDark("guide");
        return t;
      case "skip_dark":
        return save({ step: "stop" }, { kind: "dark_skipped" });
      case "leave_stopped":
        return save({ step: "leave" }, { kind: "left_stopped", others: null });
      case "shown_around":
        return save(
          { step: "end", cost: { usd: 1.84, billing: "subscription" } },
          { kind: "shown_around" },
        );
      // The mock's project is never connected or its app stopped elsewhere, so these ask nothing.
      case "use_repository":
      case "more_budget":
      case "settings":
      case "start_app":
        return save({});
      case "start_factory":
        await api.killSwitch({ projectId: factory.projectId }, false);
        return t;
      case "start_over": {
        const { project } = factory;
        const mode = project?.autonomyMode;
        const stopped = mode === "software_factory" || mode === "dark_factory";
        if (stopped) await factory.switchOff();
        factory.halt();
        const made = t.moments.findLast((m) => m.kind === "repository_created");
        const left = {
          folder: project ? t.offer.folder : null,
          repository: made?.kind === "repository_created" ? made.repository : null,
          stopped,
          appLeft: false,
        };
        save({ status: "ended", appUrl: null });
        tries += 1;
        factory = new TutorialFactory(world, api, `little-list-${tries}`);
        t = offer();
        return save({}, { kind: "started_over", ...left }, { kind: "offered" });
      }
      case "leave":
        return save({ status: "left" });
      case "finish": {
        const scope = { projectId: factory.projectId };
        if (a.choice === "keep") await api.killSwitch(scope, false);
        if (a.choice === "stop") await api.killSwitch(scope, true);
        if (a.choice === "remove") factory.remove();
        return save(
          { status: "ended" },
          {
            kind: "finished",
            choice: a.choice,
            now: a.choice === "remove" ? null : standing(),
            appLeft: false,
          },
        );
      }
    }
  };

  return {
    get: async () => structuredClone(t),
    async open() {
      await wait(150);
      if (t?.status === "active") return structuredClone(t);
      if (t?.status === "left") return structuredClone(save({ status: "active" }));
      t = offer();
      return structuredClone(save({}, { kind: "offered" }));
    },
    async answer({ tutorialId, step, answer: given }) {
      await wait(150);
      if (t?.id !== tutorialId || t.status !== "active" || t.step !== step)
        throw new ApiRequestError(409, "tutorial_moved_on", "The tutorial has moved on since.");
      return structuredClone(await answer(given));
    },
  };
}
