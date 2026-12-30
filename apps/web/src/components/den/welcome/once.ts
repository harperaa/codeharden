import type { Settings } from "@codeden/contracts";

/**
 * What the Den asks or shows a person only once (§13, §14). Both answers are kept on the server
 * (`settings.den`), so the phone knows what the desk was told.
 */

/** Someone who only just finished setup has other things to do first. */
const SETTLED_MS = 24 * 60 * 60_000;

/**
 * Whether Home invites this person to the Den: people who already use CodeDen, one time. Never
 * again once they were asked, opened it some other way, or chose a view themselves.
 */
export function invites({ setup, den }: Pick<Settings, "setup" | "den">, now: number): boolean {
  if (!setup.completed || den.invitedAt !== null || den.introducedAt !== null) return false;
  if (den.home === "den") return false;
  return setup.completedAt === null || now - Date.parse(setup.completedAt) > SETTLED_MS;
}

/** Whether the Den introduces itself on this visit: the first one, once setup is behind them. */
export function needsIntroduction({ setup, den }: Pick<Settings, "setup" | "den">): boolean {
  return setup.completed && den.introducedAt === null;
}
