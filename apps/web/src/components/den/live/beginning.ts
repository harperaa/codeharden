import type { DenDoing, DenMessage } from "../model/engine";
import { nameFrom } from "../model/naming";
import { sameWords } from "../model/phrases";
import type { AskQueue } from "./ask-queue";
import type { Conversation } from "./conversation";
import { type LiveNeed, NEW_PROJECT, nameNeed } from "./needs";
import type { LiveActions } from "./ports";

const MAKING: Omit<DenDoing, "since"> = {
  who: "chat",
  act: "make",
  label: "Creating the project",
  detail: null,
};

/**
 * A new project before there is one: the Den itself asks what it is to be and what to call it, and
 * creates it. From then on the person talks to its own project manager, who has their words.
 */
export class Beginning {
  private idea: string | null = null;
  private naming: LiveNeed | null = null;
  private makingSince: number | null = null;

  constructor(
    private readonly talk: Conversation,
    private readonly queue: AskQueue,
    private readonly actions: Pick<LiveActions, "makeProject" | "leaveNew">,
    private readonly on: {
      /** What is asked now is something else. */
      changed: () => void;
      /** It didn't work: puts back what was said, and gives the reason to throw. */
      undone: (message: DenMessage, error: unknown) => Error;
    },
  ) {}

  /** What is asked now. */
  get needs(): LiveNeed[] {
    if (this.makingSince !== null) return [];
    return [this.naming ?? NEW_PROJECT];
  }

  get doing(): DenDoing | null {
    return this.makingSince === null ? null : { ...MAKING, since: this.makingSince };
  }

  isAbout = (needId: string): boolean => this.needs.some((need) => need.id === needId);

  async choose(optionId: string): Promise<void> {
    if (optionId === "leave") return this.actions.leaveNew();
    const { naming } = this;
    const name = naming?.options.find((option) => option.id === optionId)?.label;
    if (name) await this.make(name);
  }

  /** Whatever the person says answers what is asked, however they put it. */
  async say(text: string): Promise<void> {
    if (sameWords(text, "not now")) return this.actions.leaveNew();
    if (this.idea === null) {
      this.heard(NEW_PROJECT, text);
      this.idea = text;
      this.naming = nameNeed(nameFrom(text));
      this.on.changed();
    } else await this.make(text);
  }

  private async make(name: string): Promise<void> {
    const { naming, idea } = this;
    if (!naming || idea === null || this.makingSince !== null) return;
    const asked = this.talk.asking("need");
    const message = this.heard(naming, name);
    this.makingSince = Date.now();
    this.on.changed();
    try {
      await this.actions.makeProject(name.replace(/["“”.]+/g, "").trim() || name, idea);
    } catch (error) {
      this.makingSince = null;
      this.queue.reopen(naming.id);
      if (asked) asked.answered = null;
      throw this.on.undone(message, error);
    }
  }

  private heard(need: LiveNeed, text: string): DenMessage {
    const asked = this.talk.asking("need");
    this.queue.settle(need.id);
    const message = this.talk.hear(text);
    if (asked) this.talk.answered(asked, text);
    return message;
  }
}
