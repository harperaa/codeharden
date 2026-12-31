import { createHash } from "node:crypto";
import {
  type ParsedVision,
  type ProtectedAreas,
  parseProtectedAreas,
  parseVision,
  type VisionResponse,
} from "@codeden/contracts";
import { hardenVisionAsks, hardenVisionPlan, hardenVisionProposal } from "../../harden/vision-ask";
import { badRequest, conflict } from "../errors";
import type { ProjectService } from "../projects/project-service";
import type { FactoryService } from "./factory-service";
import { normalGlob } from "./globs";
import {
  type AgreementDeps,
  Agreements,
  type AskingTurn,
  type NotDone,
  type Proposal,
} from "./setup-agreement";
import { quoted, quotedExactly, quotedFolder, spelledOut } from "./setup-card";

/**
 * Writing a project's vision while it is set up as a factory (§10.1). The vision is the person's
 * document, and its protected areas are what always waits for them, also with auto-merge on. An
 * agent may have read a stranger's text in the turn the person started, so a text that protects
 * less than the project does now needs their own yes to exactly what loses its protection. What
 * counts is what the factory enforces (`parseVision`), not how the text looks: a renamed heading,
 * a commented line and a look-alike word all lose an area.
 */

export interface SetupVisionDeps extends AgreementDeps {
  projects: Pick<ProjectService, "get">;
  factory: Pick<FactoryService, "vision" | "putVision">;
}

export interface VisionRequest {
  contents: string;
  /** The version that was read (`visionVersion`), when the project has a vision. */
  basedOn?: string;
}

export interface VisionUpdate {
  vision: VisionResponse;
  /** Whether a vision was there before. */
  replaced: boolean;
  /** Protected paths and topics the earlier vision had and this one doesn't. */
  unprotected: string[];
}

/** What came of an agent's request to write a vision. Only `written` changed anything. */
export type VisionChange = ({ status: "written" } & VisionUpdate) | NotDone;

/** Names the contents a vision had when it was read, so a write never lands on newer ones. */
export function visionVersion(contents: string): string {
  return createHash("sha256").update(contents.replaceAll("\r\n", "\n")).digest("hex").slice(0, 12);
}

const NOTHING: ProtectedAreas = { globs: [], topics: [] };

/** The areas of `these` that `others` doesn't have; globs compared as the matcher reads them. */
function without(these: ProtectedAreas, others: ProtectedAreas): ProtectedAreas {
  const globs = new Set(others.globs.map(normalGlob));
  const topics = new Set(others.topics);
  return {
    globs: these.globs.filter((glob) => !globs.has(normalGlob(glob))),
    topics: these.topics.filter((topic) => !topics.has(topic)),
  };
}

/** An area an agent wrote, with a warning when it may only look like another one. */
function written(area: string): string {
  const spelled = spelledOut(area);
  return spelled
    ? `${quotedExactly(area)} (not all plain letters: ${spelled})`
    : quotedExactly(area);
}

/** Each area by name, a topic with the files it stood for. */
function named({ globs, topics }: ProtectedAreas): { name: string; full: string }[] {
  const rest = new Set(globs);
  const byTopic = topics.map((topic) => {
    const files = parseProtectedAreas([topic]).globs.filter((glob) => rest.delete(glob));
    const name = quotedExactly(topic);
    const with_ = files.map((file) => quotedExactly(file)).join(", ");
    return { name, full: with_ ? `${name} (with ${with_})` : name };
  });
  const paths = [...rest].map((glob) => quotedExactly(glob));
  return [...byTopic, ...paths.map((name) => ({ name, full: name }))];
}

interface VisionPlan {
  projectId: string;
  contents: string;
  before: VisionResponse;
  parsed: ParsedVision;
  /** What the project protects now and wouldn't any more. */
  lost: ProtectedAreas;
  /** What it would protect that it doesn't now. */
  added: ProtectedAreas;
}

/** The card the person sees, in the chat and the inbox. Every area that is lost is on it. */
export function visionQuestion(
  plan: VisionPlan,
  project: { name: string; path: string },
): Proposal {
  const { lost, added, parsed } = plan;
  const areas = named(lost);
  const names = areas.map((area) => area.name);
  const short =
    names.length > 3
      ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
      : names.join(", ");
  const yes = `Stop protecting ${short}`;
  const left = parsed.protectedAreas.globs.length + parsed.protectedAreas.topics.length;
  const instead = [...added.topics, ...added.globs].map(written);
  return {
    projectId: plan.projectId,
    key: JSON.stringify([plan.projectId, visionVersion(plan.before.contents), lost, added]),
    yes,
    question: {
      header: "Vision",
      question: [
        `In the vision of the project ${quoted(project.name)}, take the protection off: ${areas.map((area) => area.full).join("; ")}?`,
        "Now a change that touches it always waits for you. After this it is checked and merged like any other.",
        ...(instead.length ? [`New among the protected areas: ${instead.join("; ")}.`] : []),
        ...(left === 0 ? ["The vision would have no protected areas left."] : []),
        `The project's folder is ${quotedFolder(project.path)}.`,
      ].join(" "),
      options: [
        { label: yes, description: "Saves the new vision" },
        { label: "Keep it protected", description: "The vision stays as it is" },
      ],
      multiSelect: false,
      allowFreeText: true,
    },
  };
}

export class SetupVision {
  private readonly agreements: Agreements;

  constructor(private readonly deps: SetupVisionDeps) {
    this.agreements = new Agreements(deps);
  }

  /** Write a vision the person decided on themselves, on a page of CodeDen's. */
  async write(projectId: string, req: VisionRequest): Promise<VisionUpdate> {
    return this.save(this.plan(projectId, req));
  }

  /**
   * Write a vision for an agent, in a turn the person's own message started (`assertUserAsked`).
   * One that protects less asks them first, on a card with the whole change.
   */
  async change(
    projectId: string,
    req: VisionRequest,
    turn: AskingTurn,
    signal?: AbortSignal,
  ): Promise<VisionChange> {
    // CodeHarden: no text that looks like a secret is pushed, and the card shows the whole change.
    const project = () => this.deps.projects.get(projectId);
    const planned = () => hardenVisionPlan(this.plan(projectId, req), project());
    const plan = await this.agreements.before(projectId, planned);
    if (!hardenVisionAsks(plan)) return { status: "written", ...(await this.save(plan)) };
    const question = hardenVisionProposal(plan, project(), visionQuestion);
    // Read again on the yes: the person may have edited it while they thought about the answer.
    const save = () => this.save(planned());
    const decided = await this.agreements.decide(question, turn, signal, save);
    return decided.status === "done" ? { status: "written", ...decided.value } : decided;
  }

  /** What writing it would do, refused when it can't go ahead. */
  private plan(projectId: string, { contents, basedOn }: VisionRequest): VisionPlan {
    const before = this.deps.factory.vision(projectId);
    if (before.exists && basedOn !== visionVersion(before.contents)) {
      throw conflict(
        basedOn
          ? "The vision changed since you read it, so nothing was written. Read it again, bring your change into the new text and show it to the person."
          : `This project has a vision already (${before.path}), so nothing was written. Read it first, change only what the person asked for, and pass its version as basedOn.`,
        "vision_changed",
      );
    }
    const parsed = parseVision(contents);
    if (parsed.goals.length === 0) {
      throw badRequest(
        "The vision needs at least one bullet under a `## Goals` heading: agents and the scout work from the bullets under its headings",
        "vision_incomplete",
      );
    }
    const now = before.exists ? before.parsed.protectedAreas : NOTHING;
    return {
      projectId,
      contents,
      before,
      parsed,
      lost: without(now, parsed.protectedAreas),
      added: without(parsed.protectedAreas, now),
    };
  }

  private async save({ projectId, contents, before, lost }: VisionPlan): Promise<VisionUpdate> {
    const vision = await this.deps.factory.putVision(projectId, contents);
    const unprotected = [...lost.globs, ...lost.topics];
    return { vision, replaced: before.exists, unprotected };
  }
}
