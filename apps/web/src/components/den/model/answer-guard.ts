import type { DenNeed, DenOption } from "./engine";

/**
 * When a press on an answer counts. The next question's answers can appear exactly where the last
 * ones were, so a second click of the same hand must never settle a question nobody has read.
 */

/** How long new answers are only there to be seen, in milliseconds. */
export const SETTLE_MS = 600;
/** After a press that came too early, the same hand gets at least this long to stop. */
const CALM_MS = 350;
/** However often the same answers change or are pressed too early, they count after this. */
const LONGEST_MS = 2000;

export class AnswerGuard {
  private readyAt = Number.NEGATIVE_INFINITY;
  private latest = Number.NEGATIVE_INFINITY;
  /** Whether the press that is under way began once the answers had settled. */
  private began: boolean | null = null;

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly settle = SETTLE_MS,
  ) {}

  /**
   * New answers have just appeared, or will be there `later` milliseconds from now. `isSame`: they
   * are answers to the same question, drawn again or in another place.
   */
  arrive(later = 0, isSame = false): void {
    const now = this.now();
    if (!isSame || this.isReady) this.latest = now + later + LONGEST_MS;
    this.readyAt = Math.min(this.latest, now + later + this.settle);
    this.began = null;
  }

  /** What is there now has nothing to wait for. */
  open(): void {
    this.readyAt = Number.NEGATIVE_INFINITY;
    this.began = null;
  }

  get isReady(): boolean {
    return this.now() >= this.readyAt;
  }

  /** A finger, a button or a key goes down on an answer. */
  press(): void {
    this.began = this.isReady;
    if (!this.began) this.refuse();
  }

  /** The press is complete. It counts if the answers had settled when it began. */
  accepts(): boolean {
    const counts = this.isReady && this.began !== false;
    this.began = null;
    if (!counts) this.refuse();
    return counts;
  }

  private refuse(): void {
    this.readyAt = Math.min(this.latest, Math.max(this.readyAt, this.now() + CALM_MS));
  }
}

/** Two needs with the same key are answered the same way, whichever snapshot they came from. */
export const answersKey = (need: DenNeed): string =>
  JSON.stringify([
    need.id,
    need.options.map(({ id, label, hint, primary, opens }) => [id, label, hint, primary, opens]),
  ]);

/** What says yes to something that has to be read first. */
export const isApproval = ({ kind }: DenNeed): boolean =>
  kind === "approval" || kind === "approve_spec";

const DECLINES = new Set(["deny", "later"]);
/** Whether an option of an approval lets nothing happen: those never have to wait for reading. */
export const isHarmless = ({ id, opens }: DenOption): boolean => opens === true || DECLINES.has(id);
