import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FactoryItem, isFactoryMode, type Session } from "@codeden/contracts";
import type { RunningServer } from "../../src";

/**
 * Plays the factory's agents in the rehearsal, the scout included. The Fake provider's sessions
 * only echo, so once one has had its turn this does what a real agent would: through the same
 * tools, on the real files in its worktree. Nothing here calls a model.
 */

/** A 1×1 picture, standing in for the screenshot an agent attaches. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const COLOURS: Record<string, string> = { green: "#2f8f4e", blue: "#2f6fde", pink: "#d6457f" };

export class Stagehand {
  private readonly done = new Set<string>();
  private readonly due = new Map<string, number>();

  constructor(
    private readonly server: RunningServer,
    /** How long each piece of work takes, so there is something to watch. */
    private readonly paceMs: number,
  ) {}

  start(): () => void {
    const { projects, store } = this.server.services;
    const each = (act: (projectId: string) => void) => {
      for (const project of projects.list())
        if (isFactoryMode(project.autonomyMode)) act(project.id);
    };
    const timer = setInterval(() => each((id) => this.look(id)), 500);
    // A scout plans during its turn, and the loop closes the round of one that ended two turns
    // without a plan. An echo's two turns take less than a second, whatever the pace of the
    // others, so this one acts on the event that its round is there and not on a timer.
    const off = store.subscribe((events) => {
      if (events.some((e) => e.type === "factory.loop.updated"))
        setImmediate(() => each((id) => this.scouts(id)));
    });
    return () => {
      clearInterval(timer);
      off();
    };
  }

  private scouts(projectId: string): void {
    const { factory, sessionRepo } = this.server.services;
    const { round, sessionId, rounds } = factory.data.loopOrNew(projectId).scout;
    const session = sessionId ? sessionRepo.find(sessionId)?.session : undefined;
    if (round?.phase !== "planning" || !session || this.done.has(round.id)) return;
    this.done.add(round.id);
    this.play("scout", () => this.scout(session, rounds));
  }

  private look(projectId: string): void {
    const { factory, sessionRepo } = this.server.services;
    const session = (id: string | null) => (id ? sessionRepo.find(id)?.session : undefined);
    for (const item of factory.data.items(projectId, ["building", "verifying"])) {
      const builder = session(item.builderSessionId);
      const reviewer = session(item.reviewerSessionId);
      if (item.stage === "building" && builder)
        item.investigation
          ? this.once(`build:${builder.id}`, builder, () => this.build(item, builder))
          : this.once(`plan:${builder.id}`, builder, () => this.plan(builder));
      if (item.stage === "verifying" && reviewer && !item.review)
        this.once(`review:${item.id}`, reviewer, () => this.review(reviewer));
    }
  }

  /** Runs it once, some time after the session's turn has ended. */
  private once(key: string, session: Session, act: () => Promise<void>): void {
    if (this.done.has(key) || session.status !== "idle") return;
    const due = this.due.get(key) ?? Date.now() + this.paceMs;
    this.due.set(key, due);
    if (Date.now() < due) return;
    this.done.add(key);
    this.play(key, act);
  }

  private play(what: string, act: () => Promise<void>): void {
    act().catch((error: unknown) => console.log(`[stagehand] ${what}: ${error}`));
  }

  private async tool(session: Session, name: string, input: object): Promise<void> {
    const result = await this.server.services.tools.call(name, input, {
      role: "agent",
      sessionId: session.id,
      projectId: session.projectId,
      caller: "mcp",
      signal: new AbortController().signal,
    });
    console.log(`[stagehand] ${name}: ${result.text.split("\n")[0]?.slice(0, 120)}`);
    if (result.isError) throw new Error(result.text);
  }

  private plan(session: Session): Promise<void> {
    return this.tool(session, "factory_submit_analysis", {
      decision: "implement",
      summary: "It isn't there yet and fits the vision.",
      spec: "Change it where the page says it, and nothing else.",
      acceptanceCriteria: ["The page shows the change", "node --test passes"],
    });
  }

  private async build(item: FactoryItem, session: Session): Promise<void> {
    const dir = session.worktreePath;
    if (!dir) throw new Error("no worktree");
    const change = (file: string, edit: (text: string) => string) =>
      writeFileSync(join(dir, file), edit(readFileSync(join(dir, file), "utf8")));
    const colour = Object.entries(COLOURS).find(([name]) =>
      item.title.toLowerCase().includes(name),
    );
    const name = /call it ([^.]+)/i.exec(item.title)?.[1];
    if (colour)
      change("style.css", (css) => css.replace(/--accent: [^;]+;/, `--accent: ${colour[1]};`));
    if (name) change("index.html", (html) => html.replaceAll("Little list", name));
    if (!colour && !name)
      change("index.html", (html) =>
        html.replace("</main>", `  <p>${item.title}</p>\n    </main>`),
      );
    change("tests/list-test.mjs", (test) => `${test}\n// Checked for: ${item.title}\n`);
    await this.tool(session, "create_pull_request", {
      title: item.title,
      body: "What was asked for, and nothing else.\n\n## Test results\n`node --test`: 6 passed",
      commitMessage: item.title,
    });
    writeFileSync(join(dir, "picture.png"), PIXEL);
    await this.tool(session, "attach_evidence", {
      files: [{ path: join(dir, "picture.png"), caption: "The page after it" }],
      testOutput: "6 passed",
    });
  }

  private review(session: Session): Promise<void> {
    return this.tool(session, "factory_submit_review", {
      verdict: "approve",
      summary: "It does what was asked, and nothing else.",
      criteria: [{ criterion: "The page shows the change", met: true }],
      vision: { aligned: true },
      tests: { adequate: true },
      security: { concerns: [] },
    });
  }

  private async scout(session: Session, round: number): Promise<void> {
    await this.tool(session, "factory_plan_round", { lenses: [] });
    await this.tool(session, "factory_file_issue", {
      title: round === 1 ? "Bring back a removed task" : `Say how many are left (${round})`,
      summary: "The vision says nothing is lost by accident, and a removed task is gone for good.",
      type: "feature",
      acceptanceCriteria: ["A removed task can be brought back"],
    });
  }
}
