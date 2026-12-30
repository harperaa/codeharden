import {
  type DenStay,
  FactoryLoop,
  type FactoryStatus,
  FactoryWorkItem,
  type Item,
  localWorkUrl,
  type PipelineStep,
  type Project,
  type Tutorial,
  tutorialMomentId,
  tutorialSpeaker,
} from "@codeden/contracts";
import type { FactoryApi } from "../factory-api";
import { makeSession } from "./fixtures/helpers";
import { cmd, edit, read, thought } from "./fixtures/item-builders";
import { Script, uid } from "./live";
import type { MockWorld } from "./world";

/**
 * The factory of the tutorial in the mock UI: its project, the work the person asks for and the
 * scout's first find, moved along so the Den's worlds have the same things to show as with a real
 * server. Mock only: nothing here runs anything.
 */

const at = () => new Date().toISOString();
const GITHUB = "https://github.com/hearth-co";
/** A tool call of the agent at work, this often. */
const ACT_MS = 2_200;

type Act = (id: string) => Item;
const BUILDING: Act[] = [
  (id) => read(id, "VISION.md"),
  (id) => read(id, "style.css"),
  (id) => thought(id, "The colours are all in one place"),
  (id) => edit(id, [{ path: "style.css", change: "modify", additions: 2, deletions: 2 }]),
  (id) => cmd(id, "node --test", "", null),
];
const REVIEWING: Act[] = [
  (id) => read(id, "style.css"),
  (id) => thought(id, "Checking the contrast of the new colour"),
  (id) => cmd(id, "node --test", "", null),
];
const SCOUTING: Act[] = [
  (id) => read(id, "VISION.md"),
  (id) => read(id, "app.js"),
  (id) => thought(id, "Removing a task can't be undone, and the vision says nothing is lost"),
];

/** Tool calls of one session, in turn, until it is stopped. */
function perform(world: MockWorld, sessionId: string, acts: Act[]): () => void {
  const threadId = world.transcript(sessionId).rootThreadId ?? `t-${sessionId}`;
  const turnId = uid("turn");
  world.emitAgent(sessionId, { type: "turn.started", threadId, turnId });
  let n = 0;
  const timer = setInterval(() => {
    const act = acts[n++ % acts.length];
    if (act)
      world.emitAgent(sessionId, { type: "item.started", threadId, turnId, item: act(uid("i")) });
  }, ACT_MS);
  return () => {
    clearInterval(timer);
    world.emitAgent(sessionId, {
      type: "turn.completed",
      threadId,
      turnId,
      forkPoint: turnId,
      stopReason: "end_turn",
    });
    world.updateSession(sessionId, { status: "idle" });
  };
}

export class TutorialFactory {
  private stopActing: (() => void) | null = null;
  private script: Script | null = null;
  private number = 0;

  constructor(
    private readonly world: MockWorld,
    private readonly factory: FactoryApi,
    /** The app's folder and repository: another one after starting over. */
    readonly name = "little-list",
  ) {}

  get projectId(): string {
    return `p-${this.name}`;
  }

  get project(): Project | undefined {
    return this.world.snapshot.projects.find((p) => p.id === this.projectId);
  }

  create(offer: Tutorial["offer"]): void {
    const like = this.world.snapshot.projects[0];
    if (!like || this.project) return;
    const project: Project = {
      ...like,
      id: this.projectId,
      kind: "local",
      name: offer.name,
      slug: this.name,
      path: offer.folder,
      autonomyMode: "assisted",
      killSwitch: false,
      pinned: false,
      sortOrder: this.world.snapshot.projects.length,
      createdAt: at(),
      updatedAt: at(),
    } as Project;
    this.world.emitDomain({ type: "project.created", sessionId: null, payload: { project } });
  }

  /** It has a repository on GitHub from here on. */
  connect(owner: string, repo: string): void {
    const { project } = this;
    if (!project) return;
    const remoteUrl = `https://github.com/${owner}/${repo}.git`;
    const github = { owner, repo, remoteUrl, defaultBranch: "main" };
    this.world.emitDomain({
      type: "project.updated",
      sessionId: null,
      payload: { project: { ...project, kind: "github", github } as Project },
    });
  }

  async switchTo(mode: "software_factory" | "dark_factory"): Promise<void> {
    const before = this.world.factory.get(this.projectId);
    const limits = { dailyBudget: { usd: 5 }, autoMerge: true, maxConcurrentSessions: 1 };
    await this.factory.setMode(this.projectId, { mode, limits });
    const fresh = await this.factory.status(this.projectId);
    this.set({
      ...fresh,
      scout: fresh.scout && { ...fresh.scout, phase: "idle", lenses: [], findings: 0 },
      ...(before ? { recent: before.recent, viewRecent: before.viewRecent } : {}),
      ...(before ? { mergesToday: before.mergesToday, spendToday: before.spendToday } : {}),
    });
  }

  async switchOff(): Promise<void> {
    await this.factory.killSwitch({ projectId: this.projectId }, true);
    await this.factory.setMode(this.projectId, { mode: "assisted" });
  }

  private set(status: FactoryStatus): void {
    this.world.factory.set(this.projectId, status);
    const loop = FactoryLoop.parse({
      projectId: this.projectId,
      state: status.loopState,
      pausedReason: null,
      consecutiveFailures: 0,
      day: at().slice(0, 10),
      mergesToday: status.mergesToday,
      lastDigestDay: null,
      enabledAt: null,
      lastTickAt: at(),
      updatedAt: at(),
    });
    this.world.emitDomain({ type: "factory.loop.updated", sessionId: null, payload: { loop } });
  }

  private patch(change: (s: FactoryStatus) => FactoryStatus): void {
    const status = this.world.factory.get(this.projectId);
    if (status) this.set(change(status));
  }

  /** The address of an issue or pull request, on GitHub or in CodeDen itself. */
  private urlOf(kind: "issues" | "pull", number: number): string {
    return this.project?.kind === "github"
      ? `${GITHUB}/${this.name}/${kind}/${number}`
      : localWorkUrl(this.projectId, number);
  }

  /** Files the work and returns its issue. `asked`: the moment of the person's words. */
  file(
    title: string,
    source: "issue" | "discovery",
    asked: { tutorial: Tutorial; moment: number } | null,
  ): { number: number; url: string; title: string } {
    this.number += 1;
    const issue = {
      number: this.number,
      url: this.urlOf("issues", this.number),
      title,
    };
    const id = `fw-tutorial-${this.number}`;
    const now = at();
    const work = FactoryWorkItem.parse({
      id,
      title,
      workKey: `issue:${issue.number}`,
      issue,
      pr: null,
      score: null,
      sessionId: null,
      stage: "backlog",
      step: "queued",
      type: "feature",
      source,
      reason: null,
      note: null,
      stepSince: now,
      updatedAt: now,
    });
    this.world.denItems.set(id, {
      createdAt: now,
      trail: [{ step: "queued", from: now, to: null, worked: false }],
      askedFor: asked && {
        sessionId: tutorialSpeaker(asked.tutorial.id),
        itemId: tutorialMomentId(asked.tutorial.id, asked.moment),
        at: now,
      },
    });
    this.patch((s) => ({ ...s, backlog: [...s.backlog, work] }));
    return issue;
  }

  private get item(): FactoryWorkItem | undefined {
    const s = this.world.factory.get(this.projectId);
    return s && [...s.backlog, ...s.inProgress].at(-1);
  }

  private move(step: PipelineStep, change: Partial<FactoryWorkItem>): void {
    const { item } = this;
    if (!item) return;
    const now = at();
    const facts = this.world.denItems.get(item.id);
    const trail: DenStay[] = (facts?.trail ?? []).map((s) => ({ ...s, to: s.to ?? now }));
    if (step !== "done") trail.push({ step, from: now, to: null, worked: step !== "merge" });
    this.world.denItems.set(item.id, { ...facts, trail });
    const next = { ...item, step, ...change, stepSince: now, updatedAt: now };
    this.patch((s) => {
      const others = (list: FactoryWorkItem[]) => list.filter((w) => w.id !== item.id);
      const over = step === "done";
      return {
        ...s,
        loopState: over ? "idle" : "building",
        backlog: others(s.backlog),
        inProgress: over ? others(s.inProgress) : [...others(s.inProgress), next],
        recent: over ? [next, ...s.recent] : s.recent,
        viewRecent: over ? [next, ...s.viewRecent] : s.viewRecent,
        mergesToday: s.mergesToday + (over ? 1 : 0),
        spendToday: { usd: s.spendToday.usd + 0.31, tokens: s.spendToday.tokens + 90_000 },
      };
    });
  }

  private agent(purpose: string, provider: string, acts: Act[]): string {
    this.stopActing?.();
    const id = uid("s");
    const session = makeSession({
      id,
      projectId: this.projectId,
      role: "agent",
      status: "running",
      provider,
      purpose,
      workKey: this.item?.workKey ?? "factory:scout",
      createdAt: at(),
    });
    this.world.emitDomain({ type: "session.created", sessionId: null, payload: { session } });
    this.stopActing = perform(this.world, id, acts);
    return id;
  }

  // The steps of a piece of work, as the real loop takes them.
  plan(): void {
    const sessionId = this.agent("Plan the change", "claude", BUILDING.slice(0, 3));
    this.move("analyze", { stage: "building", sessionId, activeSessionId: sessionId });
  }
  build(): void {
    const sessionId = this.agent("Build the change", "claude", BUILDING);
    this.move("implement", { sessionId, activeSessionId: sessionId });
  }
  review(): { number: number; url: string } {
    this.number += 1;
    const pr = {
      number: this.number,
      url: this.urlOf("pull", this.number),
      state: "open" as const,
    };
    const reviewerSessionId = this.agent("Review the change", "codex", REVIEWING);
    this.move("review", {
      stage: "verifying",
      pr,
      reviewerSessionId,
      activeSessionId: reviewerSessionId,
    });
    return pr;
  }
  merge(): void {
    this.rest();
    this.move("merge", { activeSessionId: null });
    const pr = this.item?.pr;
    this.move("done", {
      stage: "merged",
      mergedAt: at(),
      finishedAt: at(),
      ...(pr ? { pr: { ...pr, state: "merged" } } : {}),
    });
  }

  look(phase: "planning" | "filing" | "idle"): void {
    if (phase === "planning") this.agent("Scout", "claude", SCOUTING);
    this.patch((s) => ({
      ...s,
      loopState: phase === "idle" ? "idle" : "discovering",
      scout: s.scout && { ...s.scout, phase, findings: phase === "filing" ? 1 : 0 },
    }));
    if (phase === "idle") this.rest();
  }

  /** The scout's own find goes through the factory like any other work. */
  carryOn(): void {
    const steps = [
      () => this.plan(),
      () => this.build(),
      () => void this.review(),
      () => this.merge(),
    ];
    this.script = new Script(steps.map((run, i) => ({ wait: [3e3, 9e3, 14e3, 9e3][i] ?? 0, run })));
    this.script.start();
  }

  rest(): void {
    this.stopActing?.();
    this.stopActing = null;
  }

  /** Its build stopped for good, as far as the mock goes. */
  fail(reason: string): void {
    this.rest();
    this.move("implement", { stage: "failed", reason, activeSessionId: null, finishedAt: at() });
  }

  halt(): void {
    this.script?.cancel();
    this.rest();
  }

  remove(): void {
    this.halt();
    this.world.factory.delete(this.projectId);
    this.world.emitDomain({
      type: "project.archived",
      sessionId: null,
      payload: { projectId: this.projectId },
    });
  }
}
