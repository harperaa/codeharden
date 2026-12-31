import { AutonomyMode, isFactoryMode } from "@codeden/contracts";
import { type ServerToolContext, ToolError } from "../../mcp/define";
import type { AppServices } from "../../services/container";
import { verificationOf } from "../verification/routes";
import { factoryRule } from "./control-rules";
import { at, changeLines, type Doc, shownValue } from "./docs";
import type { Authority, Claim } from "./grants";
import { informChange } from "./inform";
import { endsVerification, unnamedIn } from "./named-changes";

/**
 * `set_autonomy_mode` and `choose_missing_ci` ask the owner on a card. When the owner's own
 * message in this turn, or a live grant, covers the change and names it, the change is made at
 * once and the owner is told. Null: it isn't, so the tool asks as before.
 */
export interface NamedChange {
  /** Call it after the change: one inbox message, from what to what. */
  inform: () => void;
}

/** For the two tools' descriptions. */
export const NAMED_CHANGE_ASKS_NOTHING =
  "When the owner's own message in this turn, or a live owner grant, names this very change (a budget with its amount), no card is shown: it is done at once and they are told.";

/** Whether verification is on for a project: by default too, and while that can't be read. */
export function verificationApplies(services: AppServices, projectId: string): boolean {
  const verification = verificationOf(services);
  return verification.modeActive(projectId) || verification.modeUnknown(projectId);
}

/** The factory's settings as the rules read them. */
function factoryNow(ctx: ServerToolContext, projectId: string): Doc {
  const project = ctx.services.projects.get(projectId);
  const { store, now } = ctx.services.factory.ctx;
  return {
    mode: project.autonomyMode,
    limits: structuredClone(project.factoryLimits),
    tuning: structuredClone(store.loopOrNew(projectId, now()).tuning),
    verification: verificationApplies(ctx.services, projectId),
  };
}

function named(ctx: ServerToolContext, projectId: string, change: Doc, now: Doc): Authority | null {
  const { ownerGrants } = ctx.services.orchestration;
  const manager = ownerGrants.manager(ctx);
  const claims: Claim[] = [
    ...ownerGrants.turns.said(manager.session.id).said.map((s) => ({ instruction: s.text })),
    ...ownerGrants.liveOf(manager.holder).map((g) => ({ grantId: g.id })),
  ];
  const need = { projectId, covers: ["settings" as const, ...factoryRule(change, now)] };
  for (const claim of claims) {
    try {
      const authority = ownerGrants.authorize(ctx, need, claim);
      if (unnamedIn(change, now, authority.named).length === 0) return authority;
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
    }
  }
  return null;
}

/** What a running factory may do now, changed or not: what the card would have said. */
function runsAs(now: Doc): string[] {
  const mode = AutonomyMode.safeParse(now.mode);
  if (!mode.success || !isFactoryMode(mode.data)) return [];
  const merges = at(now, "limits", "autoMerge") === true;
  return [
    `Now: ${merges ? "it merges by itself" : "you merge"}, daily budget ${shownValue(at(now, "limits", "dailyBudget"))}. Stop it any time with its kill switch.`,
  ];
}

function changeNamed(
  ctx: ServerToolContext,
  projectId: string,
  change: Doc,
  what: string,
): NamedChange | null {
  const before = factoryNow(ctx, projectId);
  const authority = named(ctx, projectId, change, before);
  if (!authority) return null;
  return {
    inform: () => {
      const after = factoryNow(ctx, projectId);
      const { lines } = changeLines(change, before, after);
      if (lines.length === 0) return;
      informChange(ctx.services.inbox, authority, {
        what,
        lines: [...lines, ...(change.mode === undefined ? [] : runsAs(after))],
        projectId,
      });
    },
  };
}

/** For `set_autonomy_mode`. */
export function hardenModeNamed(
  ctx: ServerToolContext,
  projectId: string,
  req: { mode: AutonomyMode; dailyBudgetUsd?: number | undefined; autoMerge?: boolean | undefined },
): NamedChange | null {
  const { autonomyMode, factoryLimits } = ctx.services.projects.get(projectId);
  // As the tool reads it: auto-merge kept from before a factory was off is not on.
  const autoMerge = req.autoMerge ?? (isFactoryMode(autonomyMode) && factoryLimits.autoMerge);
  const usd = req.dailyBudgetUsd;
  // Outside a factory mode the tool saves the mode only.
  const limits = { autoMerge, ...(usd === undefined ? {} : { dailyBudget: { usd } }) };
  const change = isFactoryMode(req.mode) ? { mode: req.mode, limits } : { mode: req.mode };
  const named = changeNamed(ctx, projectId, change, "Changed how the factory runs");
  // Less by itself shows no card, so this is where words for ending verification are asked for.
  if (!named && endsVerification(change, factoryNow(ctx, projectId), {})) {
    throw new ToolError(
      `Verification of pull requests is on, and it ends when the project leaves its factory mode. The owner's words name neither ${req.mode} mode nor verification. Nothing was changed. Quote the sentence that does. If there is none and the work needs it, ask the owner once, as the last question of your message: “${askToLeave(req.mode)}” A plain yes to it settles it.`,
    );
  }
  return named;
}

/** The question whose plain yes names the mode. */
export const askToLeave = (mode: AutonomyMode) =>
  `May I switch the project to ${mode} mode, which also ends verification?`;

/** For `choose_missing_ci`: only turning "Require CI" off is a change. */
export const hardenCiOffNamed = (ctx: ServerToolContext, projectId: string): NamedChange | null =>
  changeNamed(ctx, projectId, { tuning: { requireCi: false } }, "Turned “Require CI” off");
